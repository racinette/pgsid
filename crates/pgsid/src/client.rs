//! The client generated queries run through: a tokio-postgres client or transaction, with the types
//! it looked up that tokio-postgres does not know whole.

use std::collections::HashMap;
use std::error::Error;
use std::fmt;
use std::future::Future;
use std::ops::Deref;
use std::sync::{Arc, PoisonError, RwLock};

use bytes::BytesMut;
use postgres_types::{Field, Format, FromSql, IsNull, Kind, ToSql, Type, WrongType};
use tokio_postgres::row::RowIndex;
use tokio_postgres::{GenericClient, Row, Statement, Transaction};

use super::connection::{known, ConnectError, Known, SettingGap, COLUMNS, QUERY};
use super::error::QueryError;
use super::server_encoding::{carried, carried_under, CarriesSettings};
use super::{Collation, Settings};

type BoxError = Box<dyn Error + Sync + Send>;

/// A tokio-postgres client or transaction, or a value that holds one, such as a reference to one
/// or a pool's connection, which a [`Client`] wraps.
pub trait AsClient {
    /// The tokio-postgres client or transaction.
    type Client: GenericClient;
    /// The tokio-postgres client or transaction this holds.
    fn as_client(&self) -> &Self::Client;
}
impl AsClient for tokio_postgres::Client {
    type Client = Self;
    fn as_client(&self) -> &Self {
        self
    }
}
impl AsClient for Transaction<'_> {
    type Client = Self;
    fn as_client(&self) -> &Self {
        self
    }
}
impl<T: AsClient + ?Sized> AsClient for &T {
    type Client = T::Client;
    fn as_client(&self) -> &T::Client {
        (**self).as_client()
    }
}
impl<T: AsClient + ?Sized> AsClient for &mut T {
    type Client = T::Client;
    fn as_client(&self) -> &T::Client {
        (**self).as_client()
    }
}
impl<T: AsClient + ?Sized> AsClient for Box<T> {
    type Client = T::Client;
    fn as_client(&self) -> &T::Client {
        (**self).as_client()
    }
}

/// A client that begins a transaction: a tokio-postgres client, or a transaction, which begins one
/// nested in it through a savepoint, or a value that holds one mutably.
pub trait Transact: AsClient {
    /// Begins a transaction.
    fn begin(&mut self) -> impl Future<Output = Result<Transaction<'_>, tokio_postgres::Error>> + Send;
}
impl Transact for tokio_postgres::Client {
    fn begin(&mut self) -> impl Future<Output = Result<Transaction<'_>, tokio_postgres::Error>> + Send {
        self.transaction()
    }
}
impl Transact for Transaction<'_> {
    fn begin(&mut self) -> impl Future<Output = Result<Transaction<'_>, tokio_postgres::Error>> + Send {
        self.transaction()
    }
}
impl<T: Transact + Send + ?Sized> Transact for &mut T {
    fn begin(&mut self) -> impl Future<Output = Result<Transaction<'_>, tokio_postgres::Error>> + Send {
        (**self).begin()
    }
}
impl<T: Transact + Send + ?Sized> Transact for Box<T> {
    fn begin(&mut self) -> impl Future<Output = Result<Transaction<'_>, tokio_postgres::Error>> + Send {
        (**self).begin()
    }
}

/// A tokio-postgres client or transaction that generated queries run through, with the
/// settings of its server and session, which their checks read, and the types it looked up. Its `prepare`, `query`, `query_one`, `query_opt` and `execute` run SQL with those
/// types, looking a statement's types up where they lack them; it dereferences to the
/// tokio-postgres client or transaction for anything else, and `get_ref` gives it whole. A
/// transaction it begins is a `Client` too, with the same settings and types.
#[derive(Debug, Clone)]
pub struct Client<C> {
    client: C,
    known: Arc<Known>,
    types: TypeCache,
}

impl<C: AsClient> Client<C> {
    /// Asks the server for its settings, in one query, and wraps the client with them. A setting
    /// given is compared with the server's, and holds where the server does not report it; one
    /// left out is filled in. One that contradicts the server fails, and so does one that stays
    /// empty where the settings are strict; otherwise [`Client::gaps`] says which do and why.
    pub async fn connect(client: C, given: Settings) -> Result<Self, ConnectError> {
        Self::connect_with_types(client, given, TypeCache::default()).await
    }
    /// [`Client::connect`], with types other clients share.
    pub async fn connect_with_types(client: C, given: Settings, types: TypeCache) -> Result<Self, ConnectError> {
        let rows = client.as_client().query_typed(QUERY, &[]).await?;
        let [row] = rows.as_slice() else {
            panic!("the server did not answer the settings query with one row");
        };
        let row = (0..COLUMNS).map(|column| row.try_get(column)).collect::<Result<Vec<Option<String>>, _>>()?;
        let known = Arc::new(known(&row, given)?);
        Ok(Self { client, known, types })
    }
}

impl<C> Client<C> {
    /// The same settings and types over another client whose session has those settings, such as
    /// another connection of the same pool. Nothing is sent.
    pub fn with<D>(&self, client: D) -> Client<D> {
        Client { client, known: self.known.clone(), types: self.types.clone() }
    }
    /// The settings the application gave and the server filled in; one that is a gap is absent.
    pub fn settings(&self) -> &Settings {
        &self.known.settings
    }
    /// The settings that are absent, and why.
    pub fn gaps(&self) -> &[SettingGap] {
        &self.known.gaps
    }
    /// The server's version, as the number its `server_version_num` is, such as 180006, or nothing
    /// where the server does not report one. No version is refused.
    pub fn server_version(&self) -> Option<u32> {
        self.known.server_version
    }
    /// The database's default collation, whose parts that are gaps are absent.
    pub fn default_collation(&self) -> Collation {
        self.known.default_collation()
    }
    /// The types the client looked up, which it shares with each client it was given them with.
    pub fn types(&self) -> &TypeCache {
        &self.types
    }
    /// The client this wraps.
    pub fn get_ref(&self) -> &C {
        &self.client
    }
    /// The client this wraps, mutably.
    pub fn get_mut(&mut self) -> &mut C {
        &mut self.client
    }
    /// The client this wraps, without its settings and types.
    pub fn into_inner(self) -> C {
        self.client
    }
}

impl<C: AsClient> Deref for Client<C> {
    type Target = C::Client;
    fn deref(&self) -> &C::Client {
        self.client.as_client()
    }
}

impl<C: Transact> Client<C> {
    /// Begins a transaction, or a nested one in a transaction, with the same settings and
    /// types.
    pub async fn transaction(&mut self) -> Result<Client<Transaction<'_>>, tokio_postgres::Error> {
        let (known, types) = (self.known.clone(), self.types.clone());
        Ok(Client { client: self.client.begin().await?, known, types })
    }
}

impl Client<Transaction<'_>> {
    /// Begins a nested transaction through a savepoint of the given name, with the same settings and
    /// types.
    pub async fn savepoint(
        &mut self,
        name: impl Into<String>,
    ) -> Result<Client<Transaction<'_>>, tokio_postgres::Error> {
        let (known, types) = (self.known.clone(), self.types.clone());
        Ok(Client { client: self.client.savepoint(name).await?, known, types })
    }
    /// Commits the transaction.
    pub async fn commit(self) -> Result<(), tokio_postgres::Error> {
        self.client.commit().await
    }
    /// Rolls the transaction back.
    pub async fn rollback(self) -> Result<(), tokio_postgres::Error> {
        self.client.rollback().await
    }
}

/// A statement a [`Client`] runs: its SQL, which the client prepares, or a statement prepared
/// already. This trait is sealed; `str`, `String` and `Statement` implement it, as they do
/// tokio-postgres's.
pub trait ToStatement: statement::Sealed {
    #[doc(hidden)]
    fn __statement(&self) -> statement::Given<'_>;
}
impl ToStatement for str {
    fn __statement(&self) -> statement::Given<'_> {
        statement::Given::Query(self)
    }
}
impl ToStatement for String {
    fn __statement(&self) -> statement::Given<'_> {
        statement::Given::Query(self)
    }
}
impl ToStatement for Statement {
    fn __statement(&self) -> statement::Given<'_> {
        statement::Given::Prepared(self)
    }
}

mod statement {
    use tokio_postgres::Statement;

    pub trait Sealed {}
    impl Sealed for str {}
    impl Sealed for String {}
    impl Sealed for Statement {}

    // A statement as it is given: its SQL, or prepared already.
    pub enum Given<'a> {
        Query(&'a str),
        Prepared(&'a Statement),
    }
}

impl<C: AsClient> Client<C> {
    /// Prepares a statement, looking its types up where the client's types lack them.
    pub async fn prepare(&self, query: &str) -> Result<Statement, tokio_postgres::Error> {
        let statement = self.client.as_client().prepare(query).await?;
        self.look_up_statement(&statement).await?;
        Ok(statement)
    }

    // The statement given, prepared where it is SQL, with its types looked up.
    async fn prepared<T: ?Sized + ToStatement>(&self, statement: &T) -> Result<Statement, tokio_postgres::Error> {
        match statement.__statement() {
            statement::Given::Query(query) => self.prepare(query).await,
            statement::Given::Prepared(statement) => {
                self.look_up_statement(statement).await?;
                Ok(statement.clone())
            }
        }
    }

    /// Runs a statement and returns its rows, as tokio-postgres does, with the client's types: the
    /// statement's types are looked up where the client's types lack them, and each parameter is
    /// sent as [`Client::parameter`] sends it. A column of a type the client rebuilds, a multirange
    /// type a schema declares, is read through [`Client::read_column`].
    pub async fn query<T: ?Sized + ToStatement>(
        &self,
        statement: &T,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Vec<Row>, tokio_postgres::Error> {
        let statement = self.prepared(statement).await?;
        let params: Vec<Resolved<'_>> = params.iter().map(|value| self.parameter(*value)).collect();
        self.client.as_client().query(&statement, &sent(&params)).await
    }
    /// Runs a statement that returns exactly one row, as [`Client::query`] does; any other number of
    /// rows is an error.
    pub async fn query_one<T: ?Sized + ToStatement>(
        &self,
        statement: &T,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Row, tokio_postgres::Error> {
        let statement = self.prepared(statement).await?;
        let params: Vec<Resolved<'_>> = params.iter().map(|value| self.parameter(*value)).collect();
        self.client.as_client().query_one(&statement, &sent(&params)).await
    }
    /// Runs a statement that returns at most one row, as [`Client::query`] does; more rows are an
    /// error.
    pub async fn query_opt<T: ?Sized + ToStatement>(
        &self,
        statement: &T,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<Option<Row>, tokio_postgres::Error> {
        let statement = self.prepared(statement).await?;
        let params: Vec<Resolved<'_>> = params.iter().map(|value| self.parameter(*value)).collect();
        self.client.as_client().query_opt(&statement, &sent(&params)).await
    }
    /// Runs a statement and returns the number of rows it affected, with the client's types as
    /// [`Client::query`] has them.
    pub async fn execute<T: ?Sized + ToStatement>(
        &self,
        statement: &T,
        params: &[&(dyn ToSql + Sync)],
    ) -> Result<u64, tokio_postgres::Error> {
        let statement = self.prepared(statement).await?;
        let params: Vec<Resolved<'_>> = params.iter().map(|value| self.parameter(*value)).collect();
        self.client.as_client().execute(&statement, &sent(&params)).await
    }

    /// Looks up the types a statement reads or writes that tokio-postgres does not know whole and
    /// the client's types lack, so that its parameters are sent through [`Client::parameter`].
    pub async fn look_up_statement(&self, statement: &Statement) -> Result<(), tokio_postgres::Error> {
        self.look_up(statement.params().iter().chain(statement.columns().iter().map(|column| column.type_()))).await
    }
    /// Looks up the types of a row's columns that tokio-postgres does not know whole and the
    /// client's types lack.
    pub async fn look_up_row(&self, row: &Row) -> Result<(), tokio_postgres::Error> {
        self.look_up(row.columns().iter().map(|column| column.type_())).await
    }

    // Looks up each type tokio-postgres knows only by its name, as it does an extension's base type
    // or a multirange type a schema declares, that the types are built from and the client's types
    // lack: whether it is a multirange, by its range in pg_range, and the subtype of each that is,
    // through a statement whose parameters have the subtypes where tokio-postgres does not know a
    // subtype by its OID. A type that is no multirange is kept as such, so it is not looked up again.
    async fn look_up<'t>(&self, types: impl Iterator<Item = &'t Type>) -> Result<(), tokio_postgres::Error> {
        let mut unknown = Vec::new();
        for ty in types {
            self.types.unknown(ty, &mut unknown);
        }
        if unknown.is_empty() {
            return Ok(());
        }
        let oids: Vec<u32> = unknown.iter().map(Type::oid).collect();
        let ranges = self
            .query_typed(
                "SELECT rngmultitypid, rngsubtype FROM pg_catalog.pg_range WHERE rngmultitypid = ANY($1)",
                &[(&oids, Type::OID_ARRAY)],
            )
            .await?
            .iter()
            .map(|row| Ok((row.try_get::<_, u32>(0)?, row.try_get::<_, u32>(1)?)))
            .collect::<Result<HashMap<u32, u32>, tokio_postgres::Error>>()?;
        let mut subtypes: HashMap<u32, Type> = HashMap::new();
        let mut named: Vec<Type> = Vec::new();
        for &oid in ranges.values() {
            match Type::from_oid(oid) {
                Some(ty) => {
                    subtypes.insert(oid, ty);
                }
                None if !named.iter().any(|ty| ty.oid() == oid) => {
                    named.push(Type::new(String::new(), oid, Kind::Pseudo, String::new()));
                }
                None => {}
            }
        }
        if !named.is_empty() {
            let placeholders: Vec<String> = (1..=named.len()).map(|number| format!("${number}")).collect();
            let statement = self.prepare_typed(&format!("SELECT {}", placeholders.join(", ")), &named).await?;
            subtypes.extend(statement.params().iter().map(|ty| (ty.oid(), ty.clone())));
        }
        let mut known = self.types.entries.write().unwrap_or_else(PoisonError::into_inner);
        for ty in unknown {
            let multirange = ranges
                .get(&ty.oid())
                .and_then(|subtype| subtypes.get(subtype))
                .map(|subtype| Type::new(ty.name().to_owned(), ty.oid(), Kind::Multirange(subtype.clone()), ty.schema().to_owned()));
            known.insert(ty.oid(), Entry { schema: ty.schema().to_owned(), name: ty.name().to_owned(), multirange });
        }
        Ok(())
    }

    /// A query parameter sent as the statement's type for it, with the client's types: a multirange
    /// type a schema declares as a multirange of its subtype, once the statement's types are looked
    /// up.
    pub fn parameter<'a>(&'a self, value: &'a (dyn ToSql + Sync)) -> Resolved<'a> {
        Resolved { value, types: &self.types }
    }

    /// A value read from a row, with this client's server encoding wherever one it is or holds, such
    /// as a [`Tsvector`](super::Tsvector), carries it, and the default collation a
    /// [`Jsonb`](super::Jsonb) carries. Read from the row alone it has neither, and what turns on them
    /// panics.
    pub fn carried<T: CarriesSettings>(&self, value: T) -> T {
        carried(self.settings(), value)
    }
    /// The same of a value read from a column of text arrays, which have the column's collation.
    pub fn carried_under<T: CarriesSettings>(&self, value: T, collation: Collation) -> T {
        carried_under(self.settings(), collation, value)
    }

    /// Reads a column of a row, by position or name, looking its type up first where the client's
    /// types lack it. A column whose type the client's types rebuild, a multirange type a schema
    /// declares or a type built from one, is read as that type, and a value that fails to read
    /// from it fails as the column; any other is read as tokio-postgres reads it.
    pub async fn read_column<'a, I, T>(&self, row: &'a Row, index: I) -> Result<T, QueryError>
    where
        I: RowIndex + fmt::Display,
        T: FromSql<'a>,
    {
        let Raw { ty, raw } = row.try_get::<_, Raw<'a>>(&index)?;
        self.look_up(std::iter::once(&ty)).await?;
        let Some(ty) = self.types.resolved(&ty) else {
            return Ok(row.try_get(index)?);
        };
        if !T::accepts(&ty) {
            return Err(QueryError::Column { column: index.to_string(), error: Box::new(WrongType::new::<T>(ty)) });
        }
        T::from_sql_nullable(&ty, raw).map_err(|error| QueryError::Column { column: index.to_string(), error })
    }
}

// A type tokio-postgres knows only by its name, as the client looked it up: its schema and name, and
// the type as a multirange of its subtype where it is a multirange type.
#[derive(Debug)]
struct Entry {
    schema: String,
    name: String,
    multirange: Option<Type>,
}

/// The types clients looked up that tokio-postgres does not know whole: the multirange types a
/// schema declares, which it knows only by their names, with their subtypes, by OID and checked
/// against their schemas and names, and the other types it knows only by their names, as no
/// multiranges. A clone shares what it holds, so one made beside a pool serves each of its
/// connections, and each type is looked up once.
#[derive(Debug, Clone, Default)]
pub struct TypeCache {
    entries: Arc<RwLock<HashMap<u32, Entry>>>,
}

impl TypeCache {
    /// Types none of which is looked up yet.
    pub fn new() -> Self {
        Self::default()
    }

    // Whether the types hold a type tokio-postgres knows only by its name, as looked up, and the
    // type as a multirange of its subtype where it is one.
    fn entry(&self, ty: &Type) -> Option<Option<Type>> {
        let known = self.entries.read().unwrap_or_else(PoisonError::into_inner);
        known
            .get(&ty.oid())
            .filter(|item| item.schema == ty.schema() && item.name == ty.name())
            .map(|item| item.multirange.clone())
    }

    // Each type tokio-postgres knows only by its name that a type is built from and these types
    // lack, added to `unknown` once.
    fn unknown(&self, ty: &Type, unknown: &mut Vec<Type>) {
        match ty.kind() {
            Kind::Simple => {
                if Type::from_oid(ty.oid()).is_none()
                    && self.entry(ty).is_none()
                    && !unknown.iter().any(|item| item.oid() == ty.oid())
                {
                    unknown.push(ty.clone());
                }
            }
            Kind::Array(inner) | Kind::Domain(inner) | Kind::Range(inner) | Kind::Multirange(inner) => {
                self.unknown(inner, unknown)
            }
            Kind::Composite(fields) => fields.iter().for_each(|field| self.unknown(field.type_(), unknown)),
            _ => {}
        }
    }

    // A type with each multirange type a schema declares that it is built from, and that was looked
    // up, as a multirange of its subtype; none where it holds no such type.
    fn resolved(&self, ty: &Type) -> Option<Type> {
        let kind = match ty.kind() {
            Kind::Simple => return self.entry(ty).flatten(),
            Kind::Array(inner) => Kind::Array(self.resolved(inner)?),
            Kind::Domain(inner) => Kind::Domain(self.resolved(inner)?),
            Kind::Range(inner) => Kind::Range(self.resolved(inner)?),
            Kind::Multirange(inner) => Kind::Multirange(self.resolved(inner)?),
            Kind::Composite(fields) => {
                let types: Vec<Option<Type>> = fields.iter().map(|field| self.resolved(field.type_())).collect();
                if types.iter().all(Option::is_none) {
                    return None;
                }
                Kind::Composite(
                    fields
                        .iter()
                        .zip(types)
                        .map(|(field, ty)| Field::new(field.name().to_owned(), ty.unwrap_or_else(|| field.type_().clone())))
                        .collect(),
                )
            }
            _ => return None,
        };
        Some(Type::new(ty.name().to_owned(), ty.oid(), kind, ty.schema().to_owned()))
    }
}

// Parameters as tokio-postgres takes them.
fn sent<'a>(params: &'a [Resolved<'a>]) -> Vec<&'a (dyn ToSql + Sync)> {
    params.iter().map(|value| value as &(dyn ToSql + Sync)).collect()
}

// A column's type and its raw value, or `None` for NULL.
struct Raw<'a> {
    ty: Type,
    raw: Option<&'a [u8]>,
}
impl<'a> FromSql<'a> for Raw<'a> {
    fn from_sql(ty: &Type, raw: &'a [u8]) -> Result<Self, BoxError> {
        Ok(Self { ty: ty.clone(), raw: Some(raw) })
    }
    fn from_sql_null(ty: &Type) -> Result<Self, BoxError> {
        Ok(Self { ty: ty.clone(), raw: None })
    }
    fn accepts(_: &Type) -> bool {
        true
    }
}

/// A query parameter sent as the statement's type for it, with the types a client looked up: a
/// multirange type a schema declares as a multirange of its subtype. An [`Xml`](crate::Xml) is sent as
/// text, whose declaration the server does not read it by, and so is what has no binary form: an OID
/// alias that holds a name, such as a [`Regclass`](crate::Regclass), and an empty vector. The value
/// checks the type.
#[derive(Debug)]
pub struct Resolved<'a> {
    value: &'a (dyn ToSql + Sync),
    types: &'a TypeCache,
}
impl Resolved<'_> {
    // The type the value is written by, where it is another than the statement's.
    fn written(&self, ty: &Type) -> Option<Type> {
        match crate::text_form::as_text(ty) {
            Some(text) if matches!(self.value.encode_format(&text), Format::Text) => Some(text),
            _ => self.types.resolved(ty),
        }
    }
}
impl ToSql for Resolved<'_> {
    // The value is a trait object, which writes itself only through its checked conversion.
    fn to_sql(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        self.to_sql_checked(ty, out)
    }
    fn accepts(_: &Type) -> bool {
        true
    }
    fn to_sql_checked(&self, ty: &Type, out: &mut BytesMut) -> Result<IsNull, BoxError> {
        match self.written(ty) {
            Some(ty) => self.value.to_sql_checked(&ty, out),
            None => self.value.to_sql_checked(ty, out),
        }
    }
    fn encode_format(&self, ty: &Type) -> Format {
        match self.written(ty) {
            Some(ty) => self.value.encode_format(&ty),
            None => self.value.encode_format(ty),
        }
    }
}

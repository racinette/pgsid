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

use super::error::QueryError;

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

/// A tokio-postgres client or transaction that generated queries run through, with the types it
/// looked up. It dereferences to the tokio-postgres client or transaction, which runs any other
/// statement; a transaction it begins is a `Client` too, with the same types.
#[derive(Debug, Clone)]
pub struct Client<C> {
    client: C,
    types: TypeCache,
}

impl<C> Client<C> {
    /// Wraps a client, with types of its own, none looked up yet.
    pub fn new(client: C) -> Self {
        Self::with_types(client, TypeCache::default())
    }
    /// Wraps a client with types other clients share, such as the other connections of its pool.
    pub fn with_types(client: C, types: TypeCache) -> Self {
        Self { client, types }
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
    /// The client this wraps, without its types.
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
    /// Begins a transaction, or a nested one in a transaction, with the same types.
    pub async fn transaction(&mut self) -> Result<Client<Transaction<'_>>, tokio_postgres::Error> {
        let types = self.types.clone();
        Ok(Client { client: self.client.begin().await?, types })
    }
}

impl Client<Transaction<'_>> {
    /// Begins a nested transaction through a savepoint of the given name, with the same types.
    pub async fn savepoint(
        &mut self,
        name: impl Into<String>,
    ) -> Result<Client<Transaction<'_>>, tokio_postgres::Error> {
        let types = self.types.clone();
        Ok(Client { client: self.client.savepoint(name).await?, types })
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

// A multirange type a schema declares, which tokio-postgres knows only by its name: its schema and
// name, and the type as a multirange of the subtype its range type has.
#[derive(Debug)]
struct DeclaredMultirange {
    schema: String,
    name: String,
    ty: Type,
}

/// The types clients looked up that tokio-postgres does not know whole: the multirange types a
/// schema declares, which it knows only by their names, with their subtypes, by OID and checked
/// against their schemas and names. A clone shares what it holds, so one made beside a pool serves
/// each of its connections, and each type is looked up once.
#[derive(Debug, Clone, Default)]
pub struct TypeCache {
    multiranges: Arc<RwLock<HashMap<u32, DeclaredMultirange>>>,
}

impl TypeCache {
    /// Types none of which is looked up yet.
    pub fn new() -> Self {
        Self::default()
    }

    // A multirange type a schema declares as looked up, if it was.
    fn multirange(&self, ty: &Type) -> Option<Type> {
        let known = self.multiranges.read().unwrap_or_else(PoisonError::into_inner);
        known
            .get(&ty.oid())
            .filter(|item| item.schema == ty.schema() && item.name == ty.name())
            .map(|item| item.ty.clone())
    }

    // A type with each multirange type a schema declares that it is built from, and that was looked
    // up, as a multirange of its subtype; none where it holds no such type.
    fn resolved(&self, ty: &Type) -> Option<Type> {
        let kind = match ty.kind() {
            Kind::Simple => return self.multirange(ty),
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

    // Whether a type, or one it is built from, is one of the named multirange types and not looked
    // up.
    fn undeclared(&self, ty: &Type, names: &[(&str, &str)]) -> bool {
        match ty.kind() {
            Kind::Simple => names.contains(&(ty.schema(), ty.name())) && self.multirange(ty).is_none(),
            Kind::Array(inner) | Kind::Domain(inner) | Kind::Range(inner) | Kind::Multirange(inner) => {
                self.undeclared(inner, names)
            }
            Kind::Composite(fields) => fields.iter().any(|field| self.undeclared(field.type_(), names)),
            _ => false,
        }
    }

    /// A query parameter sent as the statement's type for it, with the types looked up.
    pub fn parameter<'a>(&'a self, value: &'a (dyn ToSql + Sync)) -> Resolved<'a> {
        Resolved { value, types: self }
    }

    /// Reads a column of a row, by position or name, with the types looked up. A value that fails
    /// to read fails as the column.
    pub fn read_column<'a, I, T>(&self, row: &'a Row, index: I) -> Result<T, QueryError>
    where
        I: RowIndex + fmt::Display,
        T: FromSql<'a>,
    {
        let Raw { ty, raw } = row.try_get::<_, Raw<'a>>(&index)?;
        let ty = self.resolved(&ty).unwrap_or(ty);
        if !T::accepts(&ty) {
            return Err(QueryError::Column { column: index.to_string(), error: Box::new(WrongType::new::<T>(ty)) });
        }
        T::from_sql_nullable(&ty, raw).map_err(|error| QueryError::Column { column: index.to_string(), error })
    }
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
/// multirange type a schema declares as a multirange of its subtype. The value checks the type.
#[derive(Debug)]
pub struct Resolved<'a> {
    value: &'a (dyn ToSql + Sync),
    types: &'a TypeCache,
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
        match self.types.resolved(ty) {
            Some(ty) => self.value.to_sql_checked(&ty, out),
            None => self.value.to_sql_checked(ty, out),
        }
    }
    fn encode_format(&self, ty: &Type) -> Format {
        match self.types.resolved(ty) {
            Some(ty) => self.value.encode_format(&ty),
            None => self.value.encode_format(ty),
        }
    }
}

/// Looks up the multirange types a schema declares that a statement reads or writes, which
/// tokio-postgres knows only by their names: `names` holds each one's schema and name, and `lookup`
/// is a query whose columns are each one's range type and then it. A type the client's types hold
/// is not looked up again.
pub async fn declare_multiranges<C: AsClient>(
    client: &Client<C>,
    statement: &Statement,
    lookup: &str,
    names: &[(&str, &str)],
) -> Result<(), tokio_postgres::Error> {
    let types = client.types();
    let mut used = statement.params().iter().chain(statement.columns().iter().map(|column| column.type_()));
    if !used.any(|ty| types.undeclared(ty, names)) {
        return Ok(());
    }
    let found = client.prepare(lookup).await?;
    let mut known = types.multiranges.write().unwrap_or_else(PoisonError::into_inner);
    for pair in found.columns().chunks(2) {
        let [range, multirange] = pair else { continue };
        let Kind::Range(subtype) = range.type_().kind() else { continue };
        let ty = multirange.type_();
        known.insert(
            ty.oid(),
            DeclaredMultirange {
                schema: ty.schema().to_owned(),
                name: ty.name().to_owned(),
                ty: Type::new(ty.name().to_owned(), ty.oid(), Kind::Multirange(subtype.clone()), ty.schema().to_owned()),
            },
        );
    }
    Ok(())
}

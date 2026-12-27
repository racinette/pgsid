# Rust queries

Each query file becomes a Rust module of its own, which the crate declares
where it likes. A query module names the generated schema tree by its path in
the crate: the directories between the crate's source directory and the tree,
or the path the schema configuration gives when the tree lives elsewhere.
Queries therefore need the schema tree, which also holds the values module
every query's types come from. Because query modules are rendered apart from
the tree, the values module holds, beside the runtime crate's own types,
whatever a query may name once queries are configured: the dimension enums of
every set of counts the mappings declare or share, and a reader of each type a
writing query's parameter has whose reading may fail.

## What a query generates

A query has its SQL as a constant, a struct of its parameters where it takes
any, a struct of its row where it returns one, and an async function that runs
it through the values module's client, which wraps a tokio-postgres client or
transaction. A query returning one row gives the first row the server returns,
or none; one returning many gives every row in order; one executing gives
nothing, or the number of rows it affected. Every function fails with one error
type: the database's error, which also carries a value that failed to read; a
value that failed to read from a column whose type the client looked up; a
statement left unsent because the server would refuse it, for a constraint a
row it writes fails or a parameter the server cannot read; or a row that no
member of one of the query's groups describes.

## The client

Every query function takes `&pgsid::Client<C>`, where `C` is a tokio-postgres
client or transaction, a reference to one, or a box holding one. The client
holds the types it looked up that tokio-postgres does not know whole: a
multirange type a schema declares, which tokio-postgres knows only by its name,
without its subtype. Wherever such a type is read or written, the first time
the client's types lack it, the client looks it up: pg_range tells which of
the types tokio-postgres knows only by name are multiranges and their
subtypes, and tokio-postgres resolves a subtype it does not know by its OID
through a statement whose parameter has it. A type found to be no multirange,
such as an extension's base type, is kept as such and not looked up again.
The values are then sent and read as the client's types resolve them. The
types are a handle, `pgsid::TypeCache`, which its clones share and which holds
each entry by OID, checked against the type's schema and name, so a type found
under another name is looked up again. No query needs to be told about them,
and nothing is held outside the clients that share them.

`Client::connect` wraps a client with types of its own;
`Client::connect_with_types` wraps one with types it shares, such as one handle
made beside a pool for each connection it hands out. Both send the server one
read-only query for its settings, which generated queries decide CHECKs by. They
take the settings the application assumes: one the server contradicts is an
error, and one left out is filled in from the server's answer. Those that stay
unknown are listed with their reasons, or are an error where the application
asks for strictness. A server of any version is accepted, and
`server_version` gives its version. `with` wraps another client, of the same
server and session settings, with the settings, version and types known already
and sends nothing. A client runs SQL itself with `query`, `query_one`,
`query_opt` and `execute`, which take SQL or a statement prepared already, as
tokio-postgres's do, and `prepare`: each looks the statement's types up where
the client's types lack them and sends every parameter with those types, so a
declared multirange needs no other call. For anything else the client
dereferences to the tokio-postgres client or transaction it wraps; `get_ref`,
`get_mut` and `into_inner` give the wrapped value itself, which runs SQL
without the client's types. `transaction` begins a transaction,
or a nested one in a transaction, and `savepoint` a named nested one, each a
client sharing the same settings and types; `commit` and `rollback` end one.

A row a query returns, or a table's row, whose columns are built from a declared
multirange is read by an async `from_row` that takes the client first,
`from_row(&client, &row).await`, and looks the row's types up where the client's
types lack them. One with a column that is or holds a text search vector or
query, XML, a JSON document or an array of text takes the client first too and
reads the row at once, giving those values the client's server encoding, a jsonb
the default collation and an array of text its column's; `client.carried(value)` gives them to a value of SQL the client runs
itself. Every other `from_row` takes the row alone and reads it at once. A row
of SQL the client runs itself reads such a column through
`client.read_column(&row, index).await`, which looks its type up likewise. A
value that fails to read from a column whose type the client rebuilt is
`QueryError::Column`, naming the column; any other column fails as
tokio-postgres fails it. Beneath these, `client.look_up_statement(&statement)`
looks a prepared statement's types up and `client.parameter(&value)` sends a
value with the client's types, for SQL run through the wrapped client.

```rust
use db::pgsid::{Client, TypeCache};
use db::public::{Floatmultirange, Spans};

// One connection, with types of its own.
let (client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls).await?;
tokio::spawn(connection);
let mut client = Client::connect(client, pgsid::Settings::default()).await?;
let user = create_user(&client, &params).await?;

// A transaction shares the client's types.
let transaction = client.transaction().await?;
set_age(&transaction, &age).await?;
transaction.commit().await?;

// Each connection a pool hands out shares one handle, so a type is looked up
// once for the pool rather than once per connection. A deadpool-postgres
// connection holds its tokio_postgres::Client two dereferences down.
let types = TypeCache::new();
let mut pooled = pool.get().await?;
let settings = pgsid::Settings::default();
let mut client = Client::connect_with_types(&mut **pooled, settings, types.clone()).await?;
let user = create_user(&client, &params).await?;
let transaction = client.transaction().await?;
set_age(&transaction, &age).await?;
transaction.rollback().await?;

// SQL run directly, sending and reading a declared multirange, and a table's
// row holding one.
let rows = client.query("SELECT $1::floatmultirange AS f", &[&spans]).await?;
let back: Floatmultirange = client.read_column(&rows[0], "f").await?;
let rows = client.query("SELECT id, f FROM spans", &[]).await?;
let span = Spans::from_row(&client, &rows[0]).await?;
```

## Checks before sending

A function writing rows reads its parameters and checks those rows before it
sends the statement, in the order the server meets them, whatever its command.
The server reads every parameter by its type's input before it runs the
statement, so each is read that way in turn, whether the statement writes it to
a column or only filters by it: a NULL for a parameter of a domain through the
domain's NOT NULL and the checks that see one, a value of a domain not at all,
since its constructor or the server made it, and any other through the reader
the schema tree holds for its type, which reads a value as a CHECK input reads a
column of that type, an array whatever its depth. A refusal fails as the
parameter, named as the query names it or, where it is positional, as the server
does. A type no value of whose Rust type the input refuses is not read, and a
parameter of a type the evaluator does not read is undecided wherever it holds a
value. Each row then meets its table's constraints, each value it is given read
through its column's type modifier and none of a domain checked against it, told
which columns the statement leaves to the database that are never NULL and which
an UPDATE keeps. Once a step is undecided the server decides the rest, and the
statement is sent.

## Parameter and column types

A parameter has the type the server describes for it, optional unless the
analysis proves it set, and an array parameter written to columns with
declared dimension counts takes the counts they share. A column read straight
from a table or view has that column's own type, so a domain column is the
domain's type although the server describes it as its base type; any other
column has the type the server describes. A text or integer column whose
CHECKs admit only some literals has the enum its table's column has. A set
operation over columns of different lists has that of a column whose list is the
whole union, or else an enum of its own, named after the query and the column.
Reading a value outside the set fails.

## Row groups

An outer-joined relation, and columns a table's CHECKs tie together, are a
group: an enum the row holds in one field, in place of the group's first
column, with a variant for each member carrying the columns its rows hold.
Members, nesting and names follow the shared row-group model: an absent and a
present variant for a relation, a variant for each discriminant value the
CHECKs mention, one for the values they never mention, and one for NULL; a
relation holding one CHECK group adds its absent variant to that group, and a
present variant holding several carries each as a field of its own enum. A
variant field that is set in every row of the member is not an option.

A row is read by matching the group's columns, in member order, against
patterns that state each member's test: a column NULL or set, an enum or
boolean value by its variant or literal, an integer by its literal, and text
or a float by comparison. A row matching no member is the error naming the
query and the group, and the match leaves that arm out where the earlier
patterns already take every row. A group whose discriminant has a type no
pattern or comparison can test, such as a domain, is no group: its columns
stay in the row.

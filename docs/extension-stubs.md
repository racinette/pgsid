# Extension stubs

pgsid applies a project's migrations to a PostgreSQL embedded in it, which has
the server's own contributed extensions and none of anyone else's: pgvector,
PostGIS or TimescaleDB cannot be created there. A stub stands for such an
extension. It is an SQL file that declares the extension's types, functions,
operators and index methods without doing what they do, which is all that
generating types needs.

## Making one

The stub is written from a database that has the extension, such as the one the
project is developed against:

```sh
pgsid stub vector --from postgres://user@localhost/app
```

This writes `stubs/vector.sql`. The configuration names the file, by an entry the command prints
where it is missing:

```yaml
stubs:
  extensions:
    vector: stubs/vector.sql
```

The command reads the database's catalogs in a read-only transaction and
changes nothing there. What the URL leaves out, such as the password, is taken
from the environment as PostgreSQL's own clients take it, and none of it is
written to the file. A file that is there already is left alone without
`--force`, since it may have been edited.

The file is the project's: commit it, and write it again when the extension is
updated. pgsid never needs that database otherwise.

## What it does

Where a migration creates the extension, its stub runs in its place, in the
schema and the transaction of the statement. The embedded server knows it as an
extension of that name, so everything a migration does with one works: creating
it only if it is not there, with the ones it requires, updating it, moving it to
another schema, commenting on it, dropping it with what uses it.

One file stands for every version of the extension that the migrations name. An
update changes the version the server reports and nothing else.

A stub wins over an extension the embedded database has of its own.

An error in a stub is reported at its place in the stub, and a change of the file
is noticed as one of a migration is.

## What generated code says

A stub's types, tables and views are generated like any others. Of a function
its declaration is known, the types it takes and gives and whether it runs on a
NULL, and what a note in the stub says. What its body says is never read, so
without a note a value that comes of one may be NULL in generated code, whatever it
is given:

```sql
SELECT embedding, embedding <-> $1::text::vector AS distance FROM items;
```

Here `embedding` is as its column is declared, and `distance` may be NULL in every
language. The same goes for the columns of a stub's views. A CHECK that calls one
of a stub's functions is left to the server, as one that calls any extension's is.

An index or a constraint is what its statement says, and tells nothing more for
being of a stub's method.

A note above the function's statement in the stub says more:

```sql
-- @notnull
CREATE FUNCTION l2_distance(vector, vector) RETURNS float8
  LANGUAGE sql IMMUTABLE STRICT AS 'SELECT NULL::float8';
```

Now `distance` is NULL only where an argument is. Notes are read as in a migration,
for functions, aggregates, views and the columns of tables. They stay on the
objects of the statements that carry them, so `pgsid stub --force`, which writes the
file anew, loses them.

## Options of the extension

An extension may add storage options, as in `WITH (m = 16)` of an index. The
embedded server would refuse them, so they are left out of the statement before it
runs, and only these:

- those of an index or a table whose method the stub declares, and those of an
  operator class it declares;
- those with a prefix the stub declares, as `timescaledb` is in
  `WITH (timescaledb.compress)`, on tables, indexes and materialized views, and
  where they are altered.

Every other option is the server's to judge, so a misspelt `fillfactor` is an
error as before. A statement that does nothing but set such options is not run.
Each option left out is reported with its place, as information. The
migrations' files are not changed.

A stub declares prefixes by a setting:

```sql
SET LOCAL pgsid.option_prefixes = 'timescaledb, tsdb';
```

The command writes one where the extension's settings show it. A database does not
tell the others, so any that the migrations use has to be added by hand.

An option inside a statement that a block of procedural code or a function runs is
out of reach, and is an error.

## Editing one

A function's body matters where calling it changes the schema or fills a table. A
stub's functions give NULL and do nothing, so a call in a migration runs and has no
effect. To have one, give the function a body. TimescaleDB makes the time
column of a hypertable NOT NULL, and this body does so too:

```sql
CREATE FUNCTION create_hypertable(relation regclass, time_column_name name)
RETURNS TABLE (hypertable_id integer, created boolean) LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ALTER COLUMN %I SET NOT NULL', relation, time_column_name);
END $$;
```

Only the body is to be changed: the arguments and the result stay those of the
extension. Without it the column is nullable in generated code, which is wider than
the truth and not wrong. The form that makes a hypertable by an option has no
function to edit; a separate `NOT NULL` in the migration says it.

A migration that inserts what a stub's function gives inserts NULL, which a NOT
NULL column refuses. A body that gives any value of the type is enough.

## Writing one by hand

A stub is what an extension's own script is: statements that PostgreSQL runs, with
nothing in them of transactions. A small one that declares only what the project
uses is as good as a whole one.

```sql
SET LOCAL pgsid.extension_version = '0.8.1';

CREATE TYPE vector;
CREATE FUNCTION vector_in(cstring, oid, integer) RETURNS vector
  LANGUAGE internal IMMUTABLE STRICT AS 'textin';
CREATE FUNCTION vector_out(vector) RETURNS cstring
  LANGUAGE internal IMMUTABLE STRICT AS 'textout';
CREATE TYPE vector (INPUT = vector_in, OUTPUT = vector_out, LIKE = text);

CREATE FUNCTION l2_distance(vector, vector) RETURNS float8
  LANGUAGE sql IMMUTABLE STRICT AS 'SELECT NULL::float8';
CREATE OPERATOR <-> (LEFTARG = vector, RIGHTARG = vector, FUNCTION = l2_distance);
```

A type borrows the functions of text to read and print its values. Where the real
type has a binary form, `RECEIVE` and `SEND` belong in the stub too, over those of
text, since Rust reads columns in that form and refuses a type without one. A
type with a modifier borrows those of `varchar` for one number, those of `numeric`
for two.

An index method borrows the handler of btree, and a table method that of heap. An
operator class over a borrowed btree needs a comparison as its first function and
lists no operators.

Three settings and one statement say what is of the extension itself. All are
optional, and a setting of another name is an error:

- `pgsid.extension_version`: the version it has where a migration names none.
- `pgsid.extension_schema`: the one schema it can be created in.
- `pgsid.option_prefixes`: the prefixes above.
- `CREATE EXTENSION other;`: an extension it requires, which may have a stub or be one
  the embedded database has.

## What it cannot tell

A stub knows no behaviour. A migration that reads what an extension computes, or a
table an extension fills, reads nothing. Views and functions a project makes with
the extension's are analyzed with what their declarations tell. Subscripts of a type
that an extension reads itself are not declared, nor are its event triggers; the
command lists at the end of the file what it left out.

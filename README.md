# pgsid

pgsid reads a PostgreSQL project's migrations and SQL queries and generates
typed code for TypeScript, Go and Rust. It applies the migrations to an
embedded PostgreSQL, so it needs no database server, and analyzes each query
against the resulting catalog: parameter and column types, and which result
columns can be NULL. It also translates the schema's CHECK constraints into
code that evaluates them in your application, the way PostgreSQL 18.6 would,
so a write that would certainly fail is rejected before it is sent.

- **PostgreSQL:** the semantics of PostgreSQL 18.6, which is also the embedded
  server. The generated code connects to other versions too and can ask the
  connection for the server's version; results can differ where PostgreSQL
  itself changed.
- **Targets:** TypeScript, Go (pgx v5) and Rust (tokio-postgres), all three
  stable.

## Install

pgsid is an npm package. Install it into the project as a development
dependency and run it with `npx`:

```sh
npm install --save-dev pgsid
npx pgsid --version
```

The generated TypeScript is ES modules only, so a project with TypeScript
output needs `"type": "module"` in its `package.json` (`npm pkg set
type=module`). Without it, `"module": "nodenext"` compiles the generated files
as CommonJS, which `verbatimModuleSyntax` rejects (TS1295), and the top-level
`await` of the example below needs an ES module too.

### Build from a clone

The build compiles the CHECK translator to WebAssembly, so it needs Node.js
with pnpm, a Rust toolchain with the `wasm32-unknown-unknown` target, and
TinyGo 0.42.0. Its Rust steps build offline, so fetch the crates first.

```sh
pnpm install
for lock in $(git ls-files '*/Cargo.lock'); do
  cargo fetch --locked --manifest-path "$(dirname "$lock")/Cargo.toml"
done
pnpm build
node dist/bin.js --help
```

## Quickstart

A project is a config file, migrations and query files:

```text
myapp/
  package.json   # with "type": "module", for TypeScript output
  pgsid.yaml
  migrations/001_users.sql
  queries/users.sql
  go.mod         # for Go output
  Cargo.toml     # for Rust output
  src/main.rs    # for Rust output
```

Go output goes inside a Go module, whose path gives the generated packages'
import paths, and Rust output inside a crate's `src` directory, whose place
gives the generated modules' paths; generation fails without them unless the
config sets those paths (see [Configuration](#configuration)). Create them
first:

```sh
go mod init example.com/myapp   # go.mod, for Go output
cargo init --name myapp         # Cargo.toml and src/main.rs, for Rust output
```

```sql
-- migrations/001_users.sql
CREATE TABLE users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL CHECK (email LIKE '%@%'),
  age integer CHECK (age >= 18)
);
```

Each query is named with a sqlc-style line, `:one`, `:many`, `:exec` or
`:execrows`, and takes named (`@email`) or positional (`$1`) parameters:

```sql
-- queries/users.sql
-- name: CreateUser :one
INSERT INTO users (email, age) VALUES (@email, @age)
RETURNING id, email, age;

-- name: GetUser :one
SELECT id, email, age FROM users WHERE id = @id;

-- name: SetAge :exec
UPDATE users SET age = @age WHERE id = @id;
```

The config names the inputs and, for each target you want, where its code goes.
Keep only the targets you need:

```yaml
# pgsid.yaml
migrations:
  - { tool: sql, paths: [migrations/*.sql] } # or goose, dbmate, golang-migrate, sql-migrate, tern
sql:
  paths: [queries/*.sql]
  codegen:
    typescript:
      schema: { outDir: gen/ts/schema }
      queries:
        out:
          queries: { types: gen/ts/types, runtime: gen/ts/queries }
    go:
      schema: { outDir: gen/go/schema }
      queries:
        out:
          queries: gen/go/queries
    rust:
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
```

Run it from the project directory:

```sh
npx pgsid generate # build once and write the generated code; the default command
npx pgsid check    # build once and report, writing nothing
npx pgsid watch    # generate, and again whenever an input changes
npx pgsid stub vector --from postgres://user@localhost/app
                   # declare an extension that PostgreSQL does not come with
```

Each prints every diagnostic with its file and position, or
`pgsid: check passed`; `generate` and `check` exit 1 when there are errors.
A build with an error writes nothing and removes nothing, so the generated code
on disk stays that of the last build without one; `generate` and `watch` say so
after the summary line, and the next build without errors writes everything
that changed meanwhile. Warnings do not stop a build from writing.
Diagnostics go to standard output, also those of a migration that stops the
build; a failure that comes with no diagnostic, such as an invalid config or
an unknown argument, is printed to standard error.
`--strict` turns query-analysis warnings into errors, which then stop the
build from writing too, and
`-c path/to/pgsid.yaml` uses a config elsewhere.
`-v` (`--version`) prints the version and `-h` (`--help`) the usage, each
instead of running a command; an unknown argument beside either is still an
error.

Every file pgsid generates starts with a header comment: `// Code generated by
pgsid. DO NOT EDIT.` in Go and TypeScript, `// @generated by pgsid. DO NOT
EDIT.` in Rust. A build without errors writes each file that changed, then
removes, and reports, a file under an output directory that starts with that
header and was not generated this time, such as the module of a renamed or
deleted query file, with the directories that leaves empty (reported after the
files, each ending with `/`). Each file is first written beside its place and
all are renamed into place once every one is written, so a write that fails,
such as on a full disk, changes nothing. A file without the header is never
touched, so hand-written files can sit beside generated ones, such as a Go file
adding methods to a generated type; neither is a symbolic link. An output directory belongs to one pgsid config, since two
configs sharing one would remove each other's files. Files under a directory
that stops being an output directory are left for you to remove.

### What gets generated

- **Schema output:** for each PostgreSQL schema, the types of its tables,
  views, enums and domains, the collation of each text column, and CHECK
  validators for its tables and domains.
- **Query output:** for each query file, a module with each query's parameter
  and row types and a function that runs it. A result column that cannot be
  NULL is not nullable, and a column read straight from a table keeps its
  domain or enum type.

TypeScript writes `gen/ts/schema/public/{tables.ts,checks.ts}`, the types
`gen/ts/types/users/CreateUser.ts`, and the function
`gen/ts/queries/users/CreateUser.ts`. The checks of the tables the queries
write (`checks.ts`) are written once beside them, in `gen/ts/queries/pgsid/`;
the client adapters, the value types and the codecs that send parameters and
read rows come from the `@pgsid/runtime` package:

```ts
export type CreateUserParams = {
  email: string | pg.Typed<'text', string>
  age: pg.Int4 | pg.Typed<'int4', pg.Int4> | null | pg.Typed<'int4', null>
}
export type CreateUserRow = {
  id: pg.Int8
  email: string
  age: pg.Int4 | null
}
```

`pg.Int4` is a number that has been checked to be an `integer`, and `pg.Int8` a
bigint that has been checked to be a `bigint`; both are read as any number is.

Go writes the packages `gen/go/schema/public` and `gen/go/queries/users`, and
takes the connection, the value types and the errors from the
`github.com/racinette/pgsid/go` module. Rust writes the module tree `src/db`
(`mod.rs`, `public.rs` and the `pgsid` module) and the module
`src/queries/users.rs`, and takes the same from the `pgsid` crate.

### Using it

TypeScript, with node-postgres. A query function returns its rows or the
error that stopped it as a value:

```ts
import pg from 'pg'
import { connect } from '@pgsid/runtime/connection'
import { int4, must } from '@pgsid/runtime/pg'
import { fromPg } from '@pgsid/runtime/queryable'
import { createUser } from './gen/ts/queries/users/CreateUser.js'

const client = new pg.Client(process.env['DATABASE_URL'])
await client.connect()
// asks the server its settings, which queries read values and decide CHECKs by
const connected = await connect(fromPg(client))
if (!connected.ok) throw connected.error
const db = connected.value

// int4 returns the value or the error for a number that is no integer of the type; must throws it
const age = must(int4(36)).value
const created = await createUser(db, { email: 'ada@example.com', age })
if (created.ok) console.log(created.value) // { id: 1n, email: 'ada@example.com', age: 36 }

const rejected = await createUser(db, { email: 'ada', age })
if (!rejected.ok) console.log(rejected.error.kind, rejected.error.message)
// sql new row for relation "users" violates check constraint "users_email_check"
// The CHECK failed in the generated code; the statement was never sent.
```

Go, with pgx v5:

```go
import (
	"errors"
	"fmt"

	"example.com/myapp/gen/go/queries/users"
	"example.com/myapp/gen/go/schema/public"
	pgsid "github.com/racinette/pgsid/go"
)

// conn is a *pgx.Conn or a pool; the server is asked its settings, which queries
// decide CHECKs by, and connection.With(tx) shares them with a transaction
connection, err := pgsid.Connect(ctx, conn, pgsid.Settings{})
if err != nil {
	return err
}
q := users.New(connection)

// a nullable value is a value and whether it is one
age := pgsid.Null[int32]{V: 36, Valid: true}
user, err := q.CreateUser(ctx, users.CreateUserParams{Email: "ada@example.com", Age: age})

young := pgsid.Null[int32]{V: 12, Valid: true}
err = q.SetAge(ctx, users.SetAgeParams{Id: pgsid.NullFromPtr(&user.Id), Age: young})
var violation *pgsid.CheckViolation
if errors.As(err, &violation) {
	fmt.Println(violation) // new row for relation "users" violates check constraint "users_age_check"
}

// Each column given is a value or NULL; one left out is unknown.
input := public.PublicUsersCheckInput{
	Email: pgsid.KnownCheckValue("ada@example.com"),
	Age:   pgsid.KnownCheckValue(int32(12)),
}
if failure := public.ValidatePublicUsersChecks(connection.Settings(), input); failure != nil {
	fmt.Println(failure) // new row for relation "users" violates check constraint "users_age_check"
}
```

Beside the query packages, the helper package `<queries out>/pgsid/pgx`
(package `pgsidpgx`, here `gen/go/queries/pgsid/pgx`) holds what they share:
the `DBTX` interface queries are sent through, and `RegisterTypes(ctx, conn)`,
which registers the schema's own domains, enums, composite and range types on
a connection. Call it on each connection before running queries that use such
types; with pgxpool, set it as the pool config's `AfterConnect`.

Rust, with tokio-postgres. The crate declares the generated modules:

```rust
mod db;
mod queries {
    pub mod users;
}

use pgsid::{CheckError, CheckValue, Client};
use queries::users::{create_user, CreateUserParams};

// inside an async function, with a connected tokio_postgres::Client, wrapped
// with the settings the server is asked for, which queries decide CHECKs by, and
// the types it looks up as it first reads or writes them (a multirange a schema
// declares); its transactions share both
let mut client = Client::connect(client, pgsid::Settings::default()).await?;
let params = CreateUserParams { email: "ada@example.com".into(), age: Some(36) };
let user = create_user(&client, &params).await?;
let transaction = client.transaction().await?;
let grace = CreateUserParams { email: "grace@example.com".into(), age: None };
create_user(&transaction, &grace).await?;
transaction.commit().await?;
// SQL of its own runs through the client too, with the same types
let removed = client.execute("DELETE FROM users WHERE age < $1", &[&18]).await?;

let input = db::public::UsersCheckInput {
    email: CheckValue::Value("ada@example.com".into()),
    age: CheckValue::Value(12),
    ..Default::default()
};
if let Err(CheckError::Violation { constraint, .. }) = input.validate(client.settings()) {
    println!("violates {constraint}"); // violates users_age_check
}
```

Each target needs its runtime package at pgsid's own version, and generation
stops where the project lacks it or has another version. The generated Go needs
the module `github.com/racinette/pgsid/go`, and `github.com/jackc/pgx/v5`, which
it brings (`go get github.com/racinette/pgsid/go`). The generated Rust needs the
crate `pgsid`, and the crates `tokio-postgres`, `postgres-types` and `serde`
(both with the `derive` feature), `postgres-protocol`, `serde_json` and `bytes`,
plus an async runtime such as `tokio` for the example above:

```sh
cargo add pgsid
cargo add tokio-postgres postgres-protocol serde_json bytes
cargo add postgres-types serde --features postgres-types/derive,serde/derive
cargo add tokio --features rt-multi-thread,macros
```

The generated TypeScript needs `@pgsid/runtime` (`npm install @pgsid/runtime`),
in the `node_modules` the output is under, and `zod` where zod schemas are
enabled.

## CHECK validation

Each table and domain with CHECK constraints gets a validator in every target.
It takes the columns you have (a column you leave out is not NULL, it is
unknown), evaluates each constraint as PostgreSQL would, in the order the
server reaches them, and reports the first one the server would fail.

Every constraint has one of these outcomes:

- **Decided:** true or NULL passes, false is a violation, and an evaluation
  error carries the SQLSTATE and message the server would raise.
- **Undecided, for the database:** only the server can answer, because a value
  was left out or the answer depends on its catalog, session settings or
  platform. The result says why and names the settings it waits on.
- **Unsupported:** the constraint uses something the generator cannot
  translate yet, and the result says what.

Validation reports the first constraint that certainly fails, in the order
PostgreSQL reaches them. Undecided or unsupported constraints are skipped so
any later definite failure is still reported (even if the database might raise
an earlier undecided constraint first): a validator that passes means nothing
certainly fails. The database stays the final authority.

Where validation runs:

- Generated queries check the parameters and rows a statement writes before
  sending it, whatever the command (`:one`, `:many`, `:exec`, `:execrows`). A
  statement certain to fail is not sent and the query returns the error the
  server would raise: in TypeScript a failed result, in Go the validator's
  error, in Rust `QueryError::Check` (a constraint) or `QueryError::Parameter`
  (a parameter the server cannot read). One that is undecided is sent.
- A parameter the server cannot read, such as text holding a NUL byte or a
  number out of its type's range, is the one the server names in the error's
  context, and the failure names it by the query's name for it (in TypeScript
  and Go, `$1` where it has none): a TypeScript failed result carries it as
  `parameter` beside the `sql` error; in Go the error is a
  `*pgsid.ParameterReadingError`, whose `Parameter()` names it and which
  unwraps to the SQL error, so `errors.As` finds either; Rust's `QueryError::Parameter` holds it as `parameter`. A constraint's
  failure, a domain's included, names no parameter.
- Whether text reaches the server as written depends on the session's
  encodings, which a connection learns from the server. The Rust client
  always sets `client_encoding` to UTF8, so a NUL byte in otherwise ASCII text
  is caught there as it is; TypeScript and Go catch it only where the client
  encoding is known to be UTF8, and text beyond ASCII before the NUL byte needs
  the server encoding known too, in every target. Otherwise the statement is
  sent, and the server's error comes back as an SQL error
  naming no parameter.
- Parameters are read before sending only by a query that runs a check, since
  the server reads every parameter before it evaluates any constraint. A query
  that runs none is sent as it is, whatever the settings, and a parameter the
  server cannot read comes back as an SQL error naming no parameter.
- The schema output's validators can be called directly in every target.

Limits:

- A validator sees the values you give it, not the row the server finally
  writes: defaults, generated columns and triggers are applied after it. For
  a table with a row-level `BEFORE` trigger, TypeScript and Go generation
  warns with `check-before-trigger`, since the trigger may change the row.
- A row is checked even when the statement might not write it, such as an
  `UPDATE` that matches nothing, and is rejected only when its own values
  would fail on any row.
- Results that depend on the deployment (its time zone, encodings, collation,
  output styles, math library) are decided by the settings the connection
  learned from the server, or those a validator's caller gives it. What the
  server does not report, or reports with a value pgsid does not implement,
  stays undecided unless the application gives it when it connects.
  [Every setting](https://github.com/racinette/pgsid/blob/main/docs/settings.md)
  is listed with its values and what it decides.

## Configuration

Every key, with its type, default, allowed values and an example (the links
lead to the repository, since the package holds no `docs/`):

- [The project](https://github.com/racinette/pgsid/blob/main/docs/configuration.md):
  migrations, stubs, JSON Schemas, query and expression files, search path,
  nullability analysis.
- [TypeScript](https://github.com/racinette/pgsid/blob/main/docs/configuration-typescript.md)
- [Go](https://github.com/racinette/pgsid/blob/main/docs/configuration-go.md)
- [Rust](https://github.com/racinette/pgsid/blob/main/docs/configuration-rust.md)
- [Extension stubs](https://github.com/racinette/pgsid/blob/main/docs/extension-stubs.md),
  for a schema with pgvector, PostGIS, TimescaleDB or another extension that
  PostgreSQL does not come with
- [Notes in SQL](https://github.com/racinette/pgsid/blob/main/docs/notes.md),
  for what a declaration does not say of one column, view or function: `@check`,
  `@notnull`, `@json` and `@unchecked`

## For contributors

[AGENTS.md](https://github.com/racinette/pgsid/blob/main/AGENTS.md) holds the
working rules. The other files in
[docs/](https://github.com/racinette/pgsid/tree/main/docs) describe how pgsid
works inside, and [TODO.md](https://github.com/racinette/pgsid/blob/main/TODO.md)
lists the remaining work.

## License

Licensed under either of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE) at
your option (`MIT OR Apache-2.0`).

pgsid's CHECK evaluator ports PostgreSQL's algorithms. The evaluator files pgsid
writes into generated TypeScript, Go and Rust code each begin with PostgreSQL's
copyright notice; keep it when you copy or redistribute them.
[LICENSE-POSTGRESQL](LICENSE-POSTGRESQL) lists the parts derived from PostgreSQL
and holds the notice. Other notices for code the evaluator ports are in
[crates/check-evaluator/THIRD-PARTY-NOTICES](crates/check-evaluator/THIRD-PARTY-NOTICES).

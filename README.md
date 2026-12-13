# pgsid

pgsid reads a PostgreSQL project's migrations and SQL queries and generates
typed code for TypeScript, Go and Rust. It applies the migrations to an
embedded PostgreSQL, so it needs no database server, and analyzes each query
against the resulting catalog: parameter and column types, and which result
columns can be NULL. It also translates the schema's CHECK constraints into
code that evaluates them in your application, the way PostgreSQL 18.6 would,
so a write that would certainly fail is rejected before it is sent.

- **PostgreSQL:** the semantics of PostgreSQL 18.6, which is also the embedded
  server.
- **Targets:** TypeScript, Go (pgx v5) and Rust (tokio-postgres), all three
  stable.

## Install

pgsid is not published to a package registry yet; build it from a clone. The
build compiles the CHECK translator to WebAssembly, so it needs Node.js with
pnpm, a Rust toolchain with the `wasm32-unknown-unknown` target, and TinyGo
0.42.0. Its Rust steps build offline, so fetch the crates first.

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
  pgsid.yaml
  migrations/001_users.sql
  queries/users.sql
  go.mod       # for Go output
  Cargo.toml   # for Rust output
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
schema: migrations/*.sql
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
pgsid generate # build once and write the generated code; the default command
pgsid check    # build once and report, writing nothing
pgsid watch    # generate, and again whenever an input changes
```

Each prints every diagnostic with its file and position, or
`pgsid: check passed`; `generate` and `check` exit 1 when there are errors.
`--strict` turns query-analysis warnings into errors, and
`-c path/to/pgsid.yaml` uses a config elsewhere.

`generate` and `watch` record the files they write in `.pgsid/` beside the
config. A file recorded there that is no longer generated, such as the module
of a renamed or deleted query file, is removed and reported, unless it changed
after pgsid wrote it: then it is left in place and reported. pgsid removes no
file it has not recorded, so keep `.pgsid/` wherever the generated code is
kept, committed or ignored alike. A query file with an error keeps the code
last generated from it, until the error is fixed.

### What gets generated

- **Schema output:** for each PostgreSQL schema, the types of its tables,
  views, enums and domains, and CHECK validators for its tables and domains.
- **Query output:** for each query file, a module with each query's parameter
  and row types and a function that runs it. A result column that cannot be
  NULL is not nullable, and a column read straight from a table keeps its
  domain or enum type.

TypeScript writes `gen/ts/schema/public/{tables.d.ts,checks.ts}`, the types
`gen/ts/types/users/CreateUser.d.ts`, and the function
`gen/ts/queries/users/CreateUser.ts`:

```ts
export type CreateUserParams = {
  email: string
  age: number | null
}
export type CreateUserRow = {
  id: bigint
  email: string
  age: number | null
}
```

Go writes the packages `gen/go/schema/public` and `gen/go/queries/users`, with
shared value types in `gen/go/schema/pgsid`. Rust writes the module tree `src/db`
(`mod.rs`, `public.rs` and the `pgsid` module) and the module
`src/queries/users.rs`.

### Using it

TypeScript, with node-postgres. A query function returns its rows or the
error that stopped it as a value:

```ts
import pg from 'pg'
import { fromPg } from './gen/ts/queries/users/pgsid/queryable.js'
import { createUser } from './gen/ts/queries/users/CreateUser.js'

const client = new pg.Client(process.env.DATABASE_URL)
await client.connect()
const db = fromPg(client)

const created = await createUser(db, { email: 'ada@example.com', age: 36 })
if (created.ok) console.log(created.value) // { id: 1n, email: 'ada@example.com', age: 36 }

const rejected = await createUser(db, { email: 'ada', age: 36 })
if (!rejected.ok) console.log(rejected.error.kind, rejected.error.message)
// sql new row for relation "users" violates check constraint "users_email_check"
// The CHECK failed in the generated code; the statement was never sent.
```

Go, with pgx v5:

```go
q := users.New(conn) // conn is a *pgx.Conn, a pool or a transaction

age := int32(36)
user, err := q.CreateUser(ctx, users.CreateUserParams{Email: "ada@example.com", Age: &age})

young := int32(12)
err = q.SetAge(ctx, users.SetAgeParams{Id: &user.Id, Age: &young})
var violation *pgsid.CheckViolation
if errors.As(err, &violation) {
	fmt.Println(violation) // new row for relation "users" violates check constraint "users_age_check"
}
```

Rust, with tokio-postgres. The crate declares the generated modules:

```rust
mod db;
mod queries {
    pub mod users;
}

use db::pgsid::{CheckError, CheckValue};
use queries::users::{create_user, CreateUserParams};

// inside an async function, with a connected tokio_postgres::Client
let params = CreateUserParams { email: "ada@example.com".into(), age: Some(36) };
let user = create_user(&client, &params).await?;

let input = db::public::UsersCheckInput {
    email: CheckValue::Value("ada@example.com".into()),
    age: CheckValue::Value(12),
    ..Default::default()
};
if let Err(CheckError::Violation { constraint, .. }) = input.validate() {
    println!("violates {constraint}"); // violates users_age_check
}
```

The generated Rust needs the crates `tokio-postgres`, `postgres-types` and
`serde` (both with the `derive` feature), `postgres-protocol`, `chrono`,
`serde_json` and `bytes`. The generated TypeScript needs no package unless zod
schemas are enabled.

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
  platform. The result says why and names the settings in
  `sql.codegen.checks` that would decide it.
- **Unsupported:** the constraint uses something the generator cannot
  translate yet, and the result says what.

Validation stops at the first constraint that fails. An undecided or
unsupported one passes, and so does every constraint after it, because the
server may fail there first: a validator that passes means only that nothing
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
  `*ParameterReadingError` of the query's helper package, whose `Parameter()`
  names it and which unwraps to the SQL error, so `errors.As` finds either;
  Rust's `QueryError::Parameter` holds it as `parameter`. A constraint's
  failure, a domain's included, names no parameter.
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
  output styles, math library) stay undecided until you declare those settings
  under `sql.codegen.checks`. pgsid trusts the declaration.

## Configuration

Every key, with its type, default, allowed values and an example:

- [The project](docs/configuration.md): migrations, query and expression
  files, search path, PL/pgSQL checks, nullability analysis.
- [CHECK settings](docs/configuration-checks.md): what CHECK evaluation may
  assume about the deployment.
- [TypeScript](docs/configuration-typescript.md)
- [Go](docs/configuration-go.md) and [its type mappings](docs/configuration-go-mappings.md)
- [Rust](docs/configuration-rust.md)

## For contributors

[AGENTS.md](AGENTS.md) holds the working rules. The other files in
[docs/](docs/) describe how pgsid works inside, and [TODO.md](TODO.md) lists
the remaining work.

## License

Licensed under either of [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE) at
your option (`MIT OR Apache-2.0`).

pgsid's CHECK evaluator ports PostgreSQL's algorithms. The evaluator files pgsid
writes into generated TypeScript, Go and Rust code each begin with PostgreSQL's
copyright notice; keep it when you copy or redistribute them.
[LICENSE-POSTGRESQL](LICENSE-POSTGRESQL) lists the parts derived from PostgreSQL
and holds the notice. Other notices for code the evaluator ports are in
[crates/check-evaluator/THIRD-PARTY-NOTICES](crates/check-evaluator/THIRD-PARTY-NOTICES).

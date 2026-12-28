# Configuration: Rust

The `sql.codegen.rust` object generates Rust for tokio-postgres: a module tree
of the schema, with a module per PostgreSQL schema holding its tables, enums,
composites, domains and CHECK validators, and a module per query file holding
an async function per query. Output paths are relative to the config file's
directory.

The crate declares the generated modules where it likes; pgsid writes no `mod`
lines into the crate's own files. Query modules name the schema tree by its
path in the crate, which pgsid finds when the tree lies under the `src`
directory of a crate (the nearest `Cargo.toml` above it), or takes from
`schema.module`. The crate depends on `pgsid` at the version of pgsid that
generates the code, and generation stops where it does not; that crate holds
the client, the value types, the errors and the CHECK evaluator. Generated code
also uses `tokio-postgres`, `postgres-types` (with the `derive` feature),
`postgres-protocol`, `serde` (with the `derive` feature), `serde_json` and
`bytes`.

Rust query functions run through the values module's `Client`, which wraps a
tokio-postgres client or transaction with the types it looks up (see
[Rust queries](rust-queries.md#the-client)). They check the rows a statement <!-- espalier-debt: names_document (what the client looks up has to be said here in a few words) -->
writes before sending it, as the schema module's CHECK validators do, and leave
a statement certain to fail unsent.

```yaml
sql:
  codegen:
    rust:
      schema: { outDir: src/db }
      queries:
        out:
          queries: src/queries
```

## Routes

`queries.out` and `expressions.out` map a source path to an output directory.
A key is a directory or file path relative to the config file; `.` matches
every file. A file takes the longest key it lies under; a file under none
generates nothing for this target. A query file `queries/admin/users.sql`
under the key `queries` becomes `<out>/admin/users.rs`.

## Keys

### `sql.codegen.rust`

Type: object. Optional.

Present, even empty, generates Rust. Example: `rust: {}`.

### `sql.codegen.rust.schema`

Type: object. Optional.

Generates the schema tree. Query and expression modules need it. Example:
`schema: { outDir: src/db }`.

### `sql.codegen.rust.schema.outDir`

Type: path. Required.

The tree's directory: a `mod.rs`, a file per PostgreSQL schema, and the
`pgsid` module, which gives the runtime crate's types and holds the project's
own translated checks. Example:
`outDir: src/db`.

### `sql.codegen.rust.schema.module`

Type: path from `crate`, such as `crate::db`. Optional.

The tree's module path in the crate, for query modules to name it. Unset, it is
found from the crate holding `outDir`. pgsid does not check it against where
the crate mounts the tree. Example: `module: crate::generated::db`.

### `sql.codegen.rust.schema.names`

Type: map from a PostgreSQL schema to a module name. Optional.

Module names for schemas whose own names do not make a good one.

### `sql.codegen.rust.schema.names.<schema>`

Type: lowercase Rust identifier, not `self`, `super`, `crate` or `_`.

The module name of one PostgreSQL schema; a key naming no schema is an error.
Unset, it is the schema's name in snake case. The name `pgsid` belongs to the
values module, so a schema whose module would take it needs another here.
Example: `billing.extra: billing_extra`.

### `sql.codegen.rust.queries`

Type: object. Optional.

Which query files generate code, and where.

### `sql.codegen.rust.queries.out`

Type: map from a source path to an output directory. Default: `{}`, no query
output.

The query routes described above. Example: `out: { queries: src/queries }`.

### `sql.codegen.rust.queries.out.<path>`

Type: path.

The directory a route writes its query modules to. Example:
`queries: src/queries`.

### `sql.codegen.rust.expressions`

Type: object. Optional.

Where expression files generate code.

### `sql.codegen.rust.expressions.out`

Type: map from a source path to an output directory. Default: `{}`.

Routes for `sql.expressions` files, matched as query routes are. Example:
`out: { expressions: src/expr }`.

### `sql.codegen.rust.expressions.out.<path>`

Type: path.

The directory a route writes its expression modules to. Example:
`expressions: src/expr`.

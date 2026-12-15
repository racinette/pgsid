# Configuration: Go

The `sql.codegen.go` object generates Go for pgx v5: a package per PostgreSQL
schema with its tables, enums, domains and CHECK validators, and for each query
file a package with a `Queries` type whose methods run its queries. Output paths
are relative to the config file's directory.

Generated packages import each other, so each output needs its Go import path:
pgsid finds it from the nearest enclosing `go.mod`, or takes `importPath`. The
module needs `github.com/jackc/pgx/v5`; JSON Schema validation also needs
`github.com/santhosh-tekuri/jsonschema/v6` and `github.com/dlclark/regexp2`.

```yaml
sql:
  codegen:
    go:
      nulls: pointers
      schema: { outDir: internal/db/schema }
      queries:
        out:
          queries: internal/db/queries
```

## Routes

`queries.out` and `expressions.out` map a source path to an output directory.
A key is a directory or file path relative to the config file; `.` matches
every file. A file takes the longest key it lies under; a file under none
generates nothing for this target. A query file `queries/admin/users.sql` under
the key `queries` becomes the package in `<out>/admin/users/`. Each route also
writes shared helpers under `<out>/pgsid/`.

## Keys

### `sql.codegen.go`

Type: object. Optional.

Present, even empty, generates Go. Example: `go: {}`.

### `sql.codegen.go.package`

Type: Go identifier, not a keyword. Optional.

The package name of every query and expression package. Unset, each takes its
directory's name. Schema packages are named after their directories. Example:
`package: db`.

### `sql.codegen.go.domains`

Type: boolean. Default: `true`.

Whether each domain becomes a named Go type that its columns use. `false`
types those columns as the domain's base type. Example: `domains: false`.

### `sql.codegen.go.nulls`

Values: `pointers`, `structs`. Default: `pointers`.

How a nullable column, parameter or array element is typed: a pointer (`*T`),
or the generated `pgsid.Null[T]`. Example: `nulls: structs`.

### `sql.codegen.go.jsonSchemas`

Type: object. Optional.

The JSON Schema types and validators.

### `sql.codegen.go.jsonSchemas.nulls`

Values: `pointers`, `structs`. Optional.

How the generated JSON Schema types express a nullable or absent property:
pointers with `omitempty`, or `pgsid.Null`, `pgsid.Undefined` and
`pgsid.NullOrUndefined`. Unset, it follows `nulls`. Example: `nulls: structs`.

### `sql.codegen.go.jsonSchemas.runtime`

Type: object. Optional.

Generates `Validate<Name>` functions for the mapped JSON Schemas, and validation
in query methods. Example: `runtime: { validate: true }`.

### `sql.codegen.go.jsonSchemas.runtime.validate`

Type: boolean. Default: `true`.

Whether query methods validate mapped columns that do not set their own
`runtime.validate`, on input and output. Without `jsonSchemas.runtime`, no
column is validated unless it sets its own. Example: `validate: false`.

### `sql.codegen.go.schema`

Type: object. Optional.

Generates the schema packages. Unset, each query or expression output holds the
value types it needs in its value package, the enums and composites it names
among them, declared as a schema package declares them, so that the queries,
the CHECK inputs and the expressions of one output take one type for each; a
domain is written as its base type. Example:
`schema: { outDir: internal/db/schema }`.

### `sql.codegen.go.schema.outDir`

Type: path. Required.

A package per PostgreSQL schema: tables and views as structs, enums, domains,
and the CHECK validators of its tables and domains. The shared value package
goes in its `pgsid` directory, and JSON Schema types in its `jsonschemas`
directory, so a PostgreSQL schema whose directory would take one of those names
needs another from `schema.names`. Example: `outDir: internal/db/schema`.

### `sql.codegen.go.schema.importPath`

Type: import path. Optional.

The import path of `outDir`. Unset, it comes from the nearest enclosing
`go.mod`. Example: `importPath: example.com/app/internal/db/schema`.

### `sql.codegen.go.schema.names`

Type: map from a PostgreSQL schema to a directory name. Optional.

Directory names for schemas whose own names do not make one.

### `sql.codegen.go.schema.names.<schema>`

Type: lowercase portable path segment.

The directory, and so the package, for one PostgreSQL schema; a key naming no
schema is an error. Unset, a schema whose name is not a portable segment gets
`schema_` and the hex of its bytes.
Example: `提供: supplied`.

### `sql.codegen.go.queries`

Type: object. Optional.

Which query files generate code, and where.

### `sql.codegen.go.queries.exclude`

Type: list of globs. Default: `[]`.

Query files, by path relative to the config file, that generate no Go. They
are still analyzed. Example: `exclude: [queries/legacy/**]`.

### `sql.codegen.go.queries.out`

Type: map from a source path to an output. Default: `{}`, no query output.

The query routes described above. Example: `out: { queries: internal/db/queries }`.

### `sql.codegen.go.queries.out.<path>`

Type: path, or object of `outDir` and `importPath`.

Where a route writes. A method checks its parameters against the CHECKs it
writes before sending the statement, whatever its command. Example:
`queries: internal/db/queries`.

### `sql.codegen.go.queries.out.<path>.outDir`

Type: path. Required in this form.

Example: `outDir: internal/db/queries`.

### `sql.codegen.go.queries.out.<path>.importPath`

Type: import path. Optional.

The import path of `outDir`. Unset, it comes from the nearest enclosing
`go.mod`. Example: `importPath: example.com/app/internal/db/queries`.

### `sql.codegen.go.expressions`

Type: object. Optional.

Where expression files generate code.

### `sql.codegen.go.expressions.out`

Type: map from a source path to an output. Default: `{}`.

Routes for `sql.expressions` files, matched as query routes are. Example:
`out: { expressions: internal/expr }`.

### `sql.codegen.go.expressions.out.<path>`

Type: path, or object of `outDir` and `importPath`.

Example: `expressions: internal/expr`.

### `sql.codegen.go.expressions.out.<path>.outDir`

Type: path. Required in this form.

Example: `outDir: internal/expr`.

### `sql.codegen.go.expressions.out.<path>.importPath`

Type: import path. Optional.

As for queries. Example: `importPath: example.com/app/internal/expr`.

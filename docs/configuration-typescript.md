# Configuration: TypeScript

The `sql.codegen.typescript` object generates TypeScript: types of the
schema's tables, enums and domains with their CHECK validators, and for each
query its parameter and row types and a function that runs it. Output paths are
relative to the config file's directory.

The generated code imports the `@pgsid/runtime` package, which the project
installs at the version of pgsid that generates it (`npm install
@pgsid/runtime`); generation stops where the nearest `node_modules` at or above
an output lacks the package or holds another version. A query function takes a
connection, which `connect`, in `@pgsid/runtime/connection`, makes of any client
behind a one-method interface, `Queryable`; the package's `fromPg` and
`fromPglite`, in `@pgsid/runtime/queryable`, adapt a node-postgres client or pool
and a PGlite database. Connecting sends one read-only query for the server's
settings. Zod schemas, when enabled, import `zod/v4`, which `zod`
4, or 3.25 and later, provides; the package itself does not depend on zod.

```yaml
sql:
  codegen:
    typescript:
      schema: { outDir: src/db/schema, zod: true }
      queries:
        out:
          queries: { types: src/db/types, runtime: src/db/queries }
      mappings:
        column:
          public.events.payload: { jsonSchema: Payload }
      jsonSchemas: { runtime: src/db/jsonschemas }
```

## Routes

`queries.out` and `expressions.out` map a source path to output directories. A
key is a directory or file path relative to the config file; `.` matches every
file. A file takes the longest key it lies under; a file under none generates
nothing for this target. A query file `queries/admin/users.sql` under the key
`queries` writes to `<out>/admin/users/`, one module per query, named after it.
The CHECK validators and result types of the tables and domains the queries
write, in `<runtime>/pgsid/checks.ts`, are written once per runtime directory
and shared by every query file routed there, holding only what some module
calls. The client adapters, the codecs, the parameter readers, the `numeric`
module and the CHECK evaluator are the `@pgsid/runtime` package's, which every
module imports and none copies. The project's own translated checks and
expressions, in `evaluations.ts`, and the version of the package it was
generated for, in `version.ts`, live once under `<schema outDir>/pgsid/` when a
schema output is configured, shared by schema, query and expression outputs
alike, or under `<runtime>/pgsid/` when there is no schema output. The schema
output has validators of its own, and a queries output needs no schema output.

## Keys

### `sql.codegen.typescript`

Type: object. Optional.

Present, even empty, generates TypeScript. Example: `typescript: {}`.

### `sql.codegen.typescript.brands`

Type: list of property names. Default: `[__brand]`.

A domain's type is its base type intersected with one read-only property per
name, valued with the domain's qualified name, so values of different domains
do not mix. `[]` makes a domain a plain alias of its base. Example:
`brands: [__brand]` gives `bigint & { readonly "__brand": "public.user_id" }`.

### `sql.codegen.typescript.mappings`

Type: object. Optional.

Refinements of how columns are represented.

### `sql.codegen.typescript.mappings.column`

Type: map from a column to a mapping. Optional.

Per-column refinements. A query parameter written to the column and a result
read from it take the refinement too.

### `sql.codegen.typescript.mappings.column.<column>`

Type: object with either `dimensions`, or `jsonSchema` and `runtime`.

A column of a table, view or materialized view, keyed `schema.table.column`
with the schema always given. A key naming no column is an error. Example:
`public.events.payload: { jsonSchema: Payload }`.

### `sql.codegen.typescript.mappings.column.<column>.dimensions`

Type: integer from `1` to `6`, or a list of distinct ones. Required in this form.

The array column's dimension count: PostgreSQL types do not record it. A list
types the column as a union of those depths. The column must be an array.
Example: `public.grids.cells: { dimensions: 2 }`.

### `sql.codegen.typescript.mappings.column.<column>.jsonSchema`

Type: name of a `types.jsonSchemas` entry. Required in this form.

Types a `json` or `jsonb` column's value as the schema's generated type. An
unknown name is an error. Example: `jsonSchema: Payload`.

### `sql.codegen.typescript.mappings.column.<column>.runtime`

Type: object. Optional.

Runtime handling of the mapped JSON value. Example: `runtime: { validate: false }`.

### `sql.codegen.typescript.mappings.column.<column>.runtime.validate`

Type: boolean. Optional.

Whether query functions validate this column's JSON against its schema, on the
way in and out; a failure is a `validation` error. Unset, it follows
`jsonSchemas.runtime.validate`. Setting it `true` without `jsonSchemas.runtime`
is an error.
Example: `validate: true`.

### `sql.codegen.typescript.jsonSchemas`

Type: object. Optional.

Where the JSON Schema types and validators go.

### `sql.codegen.typescript.jsonSchemas.types`

Type: path. Optional.

The directory of the JSON Schema types. Unset, it is a `jsonschemas`
directory inside `schema.outDir`, or else inside a query route's types
directory; a PostgreSQL schema named `jsonschemas` then needs this set.
Example: `types: src/db/jsonschemas-types`.

### `sql.codegen.typescript.jsonSchemas.runtime`

Type: path, or object of `outDir` and `validate`. Optional.

Generates validators for the mapped JSON Schemas, which need no schema library,
with constructors that check a json or jsonb value as they make it, and turns on
validation in query functions. A path is short for `{ outDir: <path>, validate:
true }`. Unset, no column is validated. Example: `runtime: src/db/jsonschemas`.

### `sql.codegen.typescript.jsonSchemas.runtime.outDir`

Type: path. Required in this form.

The validators' directory, which must differ from `jsonSchemas.types`. Example:
`outDir: src/db/jsonschemas`.

### `sql.codegen.typescript.jsonSchemas.runtime.validate`

Type: boolean. Default: `true`.

Whether query functions validate mapped columns that do not set their own
`runtime.validate`. Example: `validate: false`.

### `sql.codegen.typescript.schema`

Type: object. Optional.

Generates the schema module. Unset, each query's module declares the
enums it names and spells domains out, and there are no constants of an enum's
labels. Example: `schema: { outDir: src/db/schema }`.

### `sql.codegen.typescript.schema.outDir`

Type: path. Required.

The schema module's directory: a directory per PostgreSQL schema holding the
types of its tables (select, insert and update shapes), enums and domains, and
the CHECK validators of its tables and domains. Example: `outDir: src/db/schema`.

### `sql.codegen.typescript.schema.zod`

Type: boolean. Default: `false`.

Adds zod schemas of each table's select, insert and update shapes, beside its
CHECK validators. Example: `zod: true`.

### `sql.codegen.typescript.queries`

Type: object. Optional.

Which query files generate code, and where.

### `sql.codegen.typescript.queries.exclude`

Type: list of globs. Default: `[]`.

Query files, by path relative to the config file, that generate no TypeScript.
They are still analyzed. Example: `exclude: [queries/legacy/**]`.

### `sql.codegen.typescript.queries.out`

Type: map from a source path to an output. Default: `{}`, no query output.

The query routes described above. Example: `out: { queries: src/db/types }`.

### `sql.codegen.typescript.queries.out.<path>`

Type: path, or object of `types` and `runtime`.

A path, or `types` alone, writes each query's parameter and row types only.
With `runtime`, each query also gets a function that runs it, checks its
parameters against the CHECKs it writes and returns its rows or an error as a
value. Example: `queries: { types: src/db/types, runtime: src/db/queries }`.

### `sql.codegen.typescript.queries.out.<path>.types`

Type: path. Required in this form.

The directory of the type modules: TypeScript modules that declare only types, so
a library build emits them beside its runtime. Example: `types: src/db/types`.

### `sql.codegen.typescript.queries.out.<path>.runtime`

Type: path. Optional.

The directory of the query functions, which must differ from `types`. Example:
`runtime: src/db/queries`.

### `sql.codegen.typescript.queries.zod`

Type: boolean. Default: `false`.

Adds zod schemas of each query's parameters and rows to its runtime module.
Routes without `runtime` get none, and `true` with no route that has `runtime`
is an error. Example: `zod: true`.

### `sql.codegen.typescript.expressions`

Type: object. Optional.

Where expression files generate code.

### `sql.codegen.typescript.expressions.out`

Type: map from a source path to an output. Default: `{}`.

Routes for `sql.expressions` files, matched as query routes are. Example:
`out: { expressions: { types: src/expr/types, runtime: src/expr } }`.

### `sql.codegen.typescript.expressions.out.<path>`

Type: object of `types` and `runtime`.

An expression runs in the generated code, so a route always has both. Example:
`expressions: { types: src/expr/types, runtime: src/expr }`.

### `sql.codegen.typescript.expressions.out.<path>.types`

Type: path. Required.

The directory of the expressions' type modules. Example: `types: src/expr/types`.

### `sql.codegen.typescript.expressions.out.<path>.runtime`

Type: path. Required.

The directory of the expression functions, which must differ from `types`.
Example: `runtime: src/expr`.

# Configuration: the project

pgsid reads one YAML file. Without `--config`, it looks for `pgsid.yaml`, then
`pgsid.yml`, in the current directory only. Every relative path in the file is
resolved against the directory that holds it.

Every object is strict: a key it does not define is an error, so a misspelt key
fails loudly. An optional object written with an empty YAML value (`rust:`) is
`null`, which is also an error; write `rust: {}` instead.

These are the keys that describe the project, and `sql.codegen`, which holds
the generated targets and the settings CHECK evaluation assumes.

```yaml
schema: migrations/*.sql
types:
  jsonSchemas:
    Payload: { file: schemas/payload.json }
sql:
  paths: [queries/**/*.sql]
  expressions: [expressions/*.sql]
  searchPath: [public]
  typecheck: { plpgsql: true }
  analysis:
    nullability:
      materializedViews:
        default: definition
        overrides: { public.daily_totals: conservative }
  codegen:
    typescript: {}
```

## Keys

### `schema`

Type: glob, or list of globs. Required.

The migrations. pgsid applies them in order to an embedded PostgreSQL 18.6 and
reads the resulting catalog. Globs apply in the order listed. The files one
glob matches apply in path order, directory by directory, where a run of digits
compares by its value: `2_x.sql` before `10_x.sql`, version prefixes of any
width and timestamps in order, and `V1.9__x.sql` before `V1.10__x.sql`. Names
equal but for leading zeros, such as `1_x.sql` and `01_x.sql`, follow byte
order. Each file runs in a transaction of its own.

Rollbacks are not applied. A file named `*.down.sql` is skipped, and a file
stops at the line that starts its rollback: `-- +goose Down`,
`-- +migrate Down`, `-- migrate:down` or `---- create above / drop below ----`.

An entry starting with `!` excludes its matches from every glob. Every other
entry must match at least one file that is not a `*.down.sql`, and no file may
be matched twice. Example: `schema: [db/base.sql, db/migrations/*.sql]`.

### `types`

Type: object. Optional.

Definitions shared by the targets.

### `types.jsonSchemas`

Type: map from a name to a JSON Schema. Optional.

JSON Schemas that a column mapping can name. Code is generated only for those a
mapping names, but every one is loaded and must be valid. Example: see
`types.jsonSchemas.<name>`.

### `types.jsonSchemas.<name>`

Type: object with exactly one of `file` or `schema`.

A JSON Schema, named by its key. The name becomes the generated type's name.
Example: `Payload: { file: schemas/payload.json }`.

### `types.jsonSchemas.<name>.file`

Type: path. Required in this form.

A JSON file holding the schema. It must be JSON, not YAML. Example:
`file: schemas/payload.json`.

### `types.jsonSchemas.<name>.schema`

Type: JSON Schema, as a YAML object or boolean. Required in this form.

The schema written inline. Example: `schema: { type: object, required: [id] }`.

### `sql`

Type: object. Optional.

Queries, their analysis and code generation. With `schema` alone, pgsid applies
the migrations, checks PL/pgSQL functions and reports what it finds.

### `sql.paths`

Type: list of globs. Default: `[]`.

The query files. Each holds named statements:

```sql
-- name: GetUser :one
SELECT id, email FROM users WHERE id = @id;
```

A name line is `-- name: <Name> :one|:many|:exec|:execrows` and is followed by
exactly one statement. Every comment line starting `-- name:` is a name line,
so one of another form, such as one naming another sqlc command, is an
error. Parameters are named, `@id`, or positional, `$1`, but
not both in one statement. An entry starting with `!` excludes its matches from
every glob; every other entry must match at least one file. Every matched file
is analyzed, whether or not a target generates code for it. Example:
`paths: [queries/**/*.sql]`.

### `sql.expressions`

Type: list of globs. Default: `[]`.

Expression files: named SQL expressions that the generated code evaluates
itself, without a database. An entry is `-- name: <Name>` with no command,
followed by one `SELECT` of a single expression over its parameters, without
`FROM`, `WHERE` or other clauses. An expression may call only immutable
built-in functions and operators. Globs work as in `paths`: each entry not
starting with `!` must match a file. A file may not match both `paths` and
`expressions`. Example: `expressions: [expressions/*.sql]`.

### `sql.searchPath`

Type: list of schema names. Default: `[public]`.

The `search_path` under which queries are analyzed, and so how unqualified
names in them resolve and how types print in generated code. Migrations do not
use it: they run under the embedded server's default and their own `SET`
statements. Example: `searchPath: [app, public]`.

### `sql.typecheck`

Type: object. Optional.

Static checks of the migrations.

### `sql.typecheck.plpgsql`

Type: boolean. Default: `true`.

Runs `plpgsql_check` over every PL/pgSQL function and `DO` block of the
migrations and reports what it finds against the migration file. Example:
`typecheck: { plpgsql: false }`.

### `sql.analysis`

Type: object. Optional.

How queries are analyzed.

### `sql.analysis.nullability`

Type: object. Optional.

How the nullability of result columns is inferred.

### `sql.analysis.nullability.materializedViews`

Type: object. Optional.

How a query reading a materialized view infers nullability. Ordinary views are
always analyzed through their definitions.

### `sql.analysis.nullability.materializedViews.default`

Values: `definition`, `conservative`. Default: `definition`.

`definition` infers through the view's current definition, which holds when the
view is refreshed after every schema change. `conservative` infers nothing from
the definition, treating the view as stored rows that may predate it: use it
for snapshots that can outlive a change to their sources. Example:
`default: conservative`.

### `sql.analysis.nullability.materializedViews.overrides`

Type: map from a materialized view to a mode. Optional.

Per-view exceptions to `default`.

### `sql.analysis.nullability.materializedViews.overrides.<view>`

Values: `definition`, `conservative`.

The mode for one view, keyed `schema.view` with the schema always given. A key
that names no materialized view is an error. Example:
`public.daily_totals: conservative`.

### `sql.codegen`

Type: object. Optional.

The generated code. It holds `checks`, the settings that CHECK evaluation
assumes of the deployment, and one object per target: `typescript`, `go` and
`rust`. A target is generated exactly when its object is present, even empty.
Every file a target generates lies under the output paths its object names. An
output path may not be empty, nor name the project directory or a directory
holding it. Without `sql.codegen`, pgsid only checks the project. Example:
`codegen: { typescript: {}, go: {} }`.

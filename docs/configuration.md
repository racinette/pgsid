# Configuration: the project

pgsid reads one YAML file. Without `--config`, it looks for `pgsid.yaml`, then
`pgsid.yml`, in the current directory only. Every relative path in the file is
resolved against the directory that holds it.

Every object is strict: a key it does not define is an error, so a misspelt key
fails loudly. An optional object written with an empty YAML value (`rust:`) is
`null`, which is also an error; write `rust: {}` instead.

The file says what pgsid reads, where output goes and how it is generated. A
fact about one table, column, view or function stands beside it in the SQL, as a
note, and has no key here.

These are the keys that describe the project, and `sql.codegen`, which holds
the generated targets.

```yaml
migrations:
  - { tool: goose, dir: db/migrations }
stubs:
  extensions:
    vector: stubs/vector.sql
  schema: [stubs/schema/*.sql]
jsonSchemas: [schemas/*.json]
sql:
  paths: [queries/**/*.sql]
  expressions: [expressions/*.sql]
  searchPath: [public]
  analysis:
    nullability:
      materializedViews:
        default: definition
  codegen:
    typescript: {}
```

## Keys

### `migrations`

Type: list of migration sources. Required, at least one.

The migrations. pgsid applies them in order to an embedded PostgreSQL 18.6 and
reads the resulting catalog. Sources apply in the order listed, and each file
runs in a transaction of its own. No file may belong to two sources.

A source names the tool that runs its files, under `tool`, because the tool
decides which files are migrations, the order they apply in, and which part of
each file sets the schema up. pgsid follows that tool's rules and refuses a
file the tool would refuse. Rollbacks are never applied. Only tools whose files
are PostgreSQL SQL are supported; a file that a tool would turn into other text
before running it is refused.

Example:

```yaml
migrations:
  - { tool: sql, paths: [db/base.sql] }
  - { tool: dbmate, dir: [db/migrations, db/seeds] }
```

### `migrations[].tool: sql`

Keys: `paths`, a list of globs, at least one. Every file a glob matches applies
whole, so a rollback kept in the same file or beside it is applied too.

Globs apply in the order listed. The files one glob matches apply in path
order, directory by directory, where a run of digits compares by its value:
`2_x.sql` before `10_x.sql`, version prefixes of any width and timestamps in
order, and `V1.9__x.sql` before `V1.10__x.sql`. Names equal but for leading
zeros, such as `1_x.sql` and `01_x.sql`, follow byte order. An entry starting
with `!` excludes its matches from the source's other globs. Every other entry
must match at least one file, and no file may be matched twice.

### `migrations[].tool: golang-migrate`

Keys: `dir`, a directory. The files named `<version>_<title>.up.<ext>` apply,
by version; the `.down.` files and files named otherwise are skipped. Two up
files of one version are refused.

### `migrations[].tool: goose`

Keys: `dir`, a directory. Every `*.sql` file applies, by the version its name
starts with: a positive number and an underscore. A SQL file named otherwise
is refused, and so is a migration written in Go; other Go files are skipped.
A file applies from `-- +goose Up` to `-- +goose Down`. A file that substitutes
environment variables into its up part (`-- +goose ENVSUB ON`) is refused.

### `migrations[].tool: dbmate`

Keys: `dir`, a directory or a list of them. Every file named `<digits>….sql`
applies, in byte order of the file names across all the directories, so
`10_x.sql` precedes `2_x.sql`, as dbmate orders them. A file may hold several
blocks; each applies from `-- migrate:up` to its `-- migrate:down`, and every up
block needs one.

### `migrations[].tool: sql-migrate`

Keys: `dir`, a directory. Every `*.sql` file applies: those whose name starts
with a number first, by that number, then the rest by name. A file applies the
lines after each `-- +migrate Up` up to the next `-- +migrate Down`, and
nothing before the first of them. The annotations are case-sensitive, as
sql-migrate reads them.

### `migrations[].tool: tern`

Keys: `dir`, a directory. The files named `<number>_<title>.sql` apply, by
number, which must run from 1 without a gap. A file applies up to
`---- create above / drop below ----`. tern evaluates the up part as a Go
template, so one holding `{{` is refused.

### `stubs`

Type: object. Optional.

Files that stand for what the analysis cannot see for itself.

### `stubs.extensions`

Type: map from the name of an extension to a path. Default: `{}`.

Extensions the embedded PostgreSQL does not have, or is to take from a file
instead; it has the server's own contributed ones. Example: see
`stubs.extensions.<name>`.

### `stubs.extensions.<name>`

Type: path. Required.

The stub of an extension, whose name is as `CREATE EXTENSION` spells it. It is SQL that declares what the extension does, and
runs where a migration creates it. `pgsid stub <name> --from <url>` writes one to
`stubs/<name>.sql` from a database that has the extension. Example:
`vector: stubs/vector.sql`.

### `stubs.schema`

Type: list of globs. Default: `[]`.

SQL files that declare what a database has beside what the migrations make, such
as a function made by hand or a table that a session creates. They are applied
after the last migration, in the order migrations of globs are, and entries read
as those of `migrations[].paths` do. Example: `schema: [stubs/schema/*.sql]`.

A file declares and does nothing else: schemas, types, domains, sequences, tables,
views, functions, aggregates, operators, collations and casts, with changes to
tables such files declare. What the body of a declared function or view says is not
read, as in the stub of an extension: a note says more. Any other statement is an
error, and so is an object that the migrations make too, with both places, unless
the declaration has notes: it then gives them to that object and is not applied. A
temporary table is known to every query and to the check of every PL/pgSQL body, so
one that reads what the session creates is checked against its columns.

### `jsonSchemas`

Type: list of globs. Default: `[]`.

The JSON Schemas that a column's `-- @json <Name>` can name. A schema is a JSON
file, and its name is the file's without `.json`: `schemas/Payload.json` is
`Payload`, whatever its `title` says. The name becomes the generated type's. Two
files of one name are an error. An entry starting with `!` excludes its matches;
every other entry must match at least one file. Code is generated only for the
schemas a note names, but every one must be valid. Example:
`jsonSchemas: [schemas/*.json]`.

### `sql`

Type: object. Optional.

Queries, their analysis and code generation. With `migrations` alone, pgsid applies
the migrations, checks every PL/pgSQL function and `DO` block with
`plpgsql_check` and reports what it finds.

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

### `sql.analysis`

Type: object. Optional.

How queries are analyzed.

### `sql.analysis.nullability`

Type: object. Optional.

How the nullability of result columns is inferred.

### `sql.analysis.nullability.materializedViews`

Type: object. Optional.

How a query reading a materialized view infers nullability. Ordinary views are
always analyzed through their definitions. Above one materialized view,
`-- @definition` or `-- @conservative` chooses its mode, and other notes say what
holds of its rows in either.

### `sql.analysis.nullability.materializedViews.default`

Values: `definition`, `conservative`. Default: `definition`.

`definition` infers through the view's current definition, which holds when the
view is refreshed after every schema change. `conservative` infers nothing from
the definition, treating the view as stored rows that may predate it: use it
for snapshots that can outlive a change to their sources. Example:
`default: conservative`.

### `sql.codegen`

Type: object. Optional.

The generated code. It holds one object per target: `typescript`, `go` and
`rust`. A target is generated exactly when its object is present, even empty.
Every file a target generates lies under the output paths its object names. An
output path may not be empty, nor name the project directory or a directory
holding it. Without `sql.codegen`, pgsid only checks the project. Example:
`codegen: { typescript: {}, go: {} }`.

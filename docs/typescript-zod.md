# zod schemas

With `schema: { outDir, zod: true }` under `sql.codegen.typescript`, each
schema directory gets a `zod.ts` of zod v4 schemas beside `checks.ts`. It
imports `zod/v4`, which zod 4 and zod 3.25 both provide.

```ts
import { paymentsInsertSchema, withPaymentsChecks } from './generated/schema/public/zod.js'

const insert = withPaymentsChecks(paymentsInsertSchema)
const patch = withPaymentsChecks(paymentsInsertSchema.partial())
```

Per table there are `<table>SelectSchema`, `<table>InsertSchema` and
`<table>UpdateSchema`, object schemas with the fields of the select, insert and
update table types: nullable where the column is, optional where an insert may
leave the column to its default or NULL and everywhere in an update, and
without generated and always-identity columns where writes cannot set them.

A field accepts exactly what the generated queries send. Booleans, safe
integers, bigints and text are native zod; an enum or a column whose CHECKs
admit only some literals is a `z.enum` or literal union, and the label of an enum
it parses is typed as one. Every other shape
(dates, timestamps, numerics, arrays, ranges, records, geometry) is a `z.custom`
checked by the query codec's own encoder and typed as the table type's field. A
field of a domain also takes the domain's literals and meets the domain's
CHECKs. A field of json or jsonb is a value of that type; its JSON Schema, if
the column has one, is checked when the value is decoded, as for rows.

A schema is made before any connection, so a field's domain CHECK that turns on a
server setting is left to the server.

`with<Table>Checks(schema)` adds the table's CHECKs as a refinement to any
shape picked from these schemas, so `.partial()`, `.pick()` and `.omit()`
shapes check too: a column a value leaves out leaves the checks reading it
undecided, and only a check that comes out FALSE or raises reports an issue,
with the constraint and its SQLSTATE in `params`; a NULL a NOT NULL constraint
refuses reports an issue at its column with SQLSTATE 23502, ahead of every check,
and a column left out that the database may fill with NULL leaves the checks
undecided. Each such check reports its
own issue, not only the first the server would report, so one parse lists
everything to fix, up to a check that is undecided: the server may fail there
first, so no check after it reports one. A value of the right shape
that the server's input rejects, such as month 13 in a date, fails the checks
that read it with the server's error. Refinements run once the fields parse. Where a
table's checks read a server setting, the settings come first,
`with<Table>Checks(settings, schema)`.

A table with inheritance children stores a row an UPDATE or MERGE through it
changes in whichever relation of the tree already held it, and checks it there.
Its `with<Table>Checks(schema, write)` takes which write the row is: `'insert'`
for a row stored in the table itself (an INSERT, an UPDATE ONLY, a conflict's
update), checked against every CHECK of the table and named by it; `'update'`
(and a call that leaves `write` out) for a row an UPDATE through the table may
change, checked only against what every relation of the tree shares, without
the table's NO INHERIT checks, and naming no relation. Its update schema
likewise takes what any relation of the tree takes: a NO INHERIT CHECK's
literals and a NO INHERIT NOT NULL do not narrow it. A read of the table reads
every relation of the tree, so its select schema is nullable wherever any of
them may hold a NULL.

The server checks no constraint of a row it hands a foreign table's wrapper to
write, and no partition bound: only a domain's NOT NULL and CHECKs, which it
applies as it coerces each value. A foreign table has no CHECK refinement, and
its insert and update schemas take NULL wherever the column's domain does. A
partitioned table with a foreign partition routes an INSERT's row by its key,
and a row routed to the foreign partition meets nothing there, so its insert
schema takes NULL the same way. An UPDATE through a partitioned table with a
foreign partition, or through a table with a foreign table in its inheritance
tree, may change a row the wrapper writes in place: its
`with<Table>Checks(schema, write)` takes which write the row is, the
`'update'` refinement keeps only the domains' checks, and the update schema
takes no CHECK literals and NULL wherever the domain does. A select schema
keeps a foreign table's NOT NULL, which the server's planner also takes as
holding for the rows it reads.

The inferred types are the flat field types; the case unions CHECKs derive
(see `check-unions.md`) are checked by the refinement, not carried by zod's <!-- espalier-debt: names_document (the sentence stands without the reference; the unions are named before it) -->
types.

## Query parameters and rows

With `queries: { zod: true }`, each query's runtime module also exports
`<query>ParamsSchema` and `<query>RowSchema`. A parameter list is an object
schema keyed by the parameters' names, or a readonly tuple where the query
numbers its parameters; a row is an object schema keyed by its columns. Their
fields follow the same rule as the table fields: a CHECK literal set or an
enum's labels as literals, booleans, safe integers, bigints and text natively
where the field's type is that plain type, and every other shape checked by the
query codec's encoder and typed as the generated field, so the inferred types
are the generated parameter and row types. A column that is always NULL is
`z.null()`. The CHECKs a query's writes meet are not part of the parameter
schema; the generated function evaluates them before it sends the query.

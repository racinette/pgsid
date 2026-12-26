# Configuration: Go type mappings

The `sql.codegen.go.mappings` object replaces the Go types pgsid picks, for a
PostgreSQL type everywhere or for one column, and refines columns whose type
does not say enough: an array's dimension count, or the JSON Schema of a JSON
value.

```yaml
sql:
  codegen:
    go:
      mappings:
        pgType:
          pg_catalog.numeric:
            type: decimal.Decimal
            imports: [{ path: github.com/shopspring/decimal }]
        column:
          public.grids.cells: { dimensions: 2 }
          public.events.payload: { jsonSchema: Payload }
```

A column is keyed `schema.table.column`, with the schema always given, and may
be a column of a table, view or materialized view. A key naming no column is an
error. A dimension count or JSON Schema also applies to a query parameter
written to the column and to a result read from it.

## Mapped values in CHECK validators

A generated CHECK validator reads a column's or domain's value in the Go type
its mapping gives it. pgx sends a Go `string` as text, so a plain `string`
mapped for `numeric`, `tsvector`, `tsquery`, `xml`, `jsonpath`, `aclitem`, `pg_lsn`, `tid`, a
snapshot, `int2vector`, `oidvector`, a type such as `regclass` or a geometric type (`point`,
`line`, `lseg`, `box`, `path`, `polygon`, `circle`) is read through that type's input function, as
the server reads it. The evaluator does not read a `string` mapped for `date`,
`time`, `timetz`, `timestamp`, `timestamptz`, `interval` or `money`, whose
inputs depend on session settings, nor a value mapped to any other Go type, such as
`decimal.Decimal`, which pgx sends as the codecs the application registers
decide. The same holds for `xid`, `cid`, `xid8`, `oid` and `"char"` mapped to a
type other than pgsid's own, and for a mapped value inside an array, range or
composite. A CHECK that reads such a value is unsupported.

A domain over a type with a mapping has a value of the mapped Go type beneath
it, which its constructor takes. A type modifier the domain declares is left to
the server, and a check that reads a value the evaluator does not leaves the
domain without a constructor, as any check without a translation does.

## Keys

### `sql.codegen.go.mappings`

Type: object. Optional.

Replacements for the Go types pgsid picks.

### `sql.codegen.go.mappings.pgType`

Type: map from a PostgreSQL type to a Go type. Optional.

Replaces the Go type of every value of a PostgreSQL type. An array of the type
becomes an array of the mapped type.

### `sql.codegen.go.mappings.pgType.<type>`

Type: Go type, or object of `type` and `imports`.

A type named as `pg_catalog.<name>` (`pg_catalog.int8`, `pg_catalog.numeric`)
or as the catalog prints it (`bigint`, `character varying(20)`). Example:
`pg_catalog.numeric: { type: decimal.Decimal, imports: [{ path: github.com/shopspring/decimal }] }`.

### `sql.codegen.go.mappings.pgType.<type>.type`

Type: Go type expression. Required in this form.

The Go type. Example: `type: decimal.Decimal`.

### `sql.codegen.go.mappings.pgType.<type>.imports`

Type: list of imports. Optional.

The packages the type needs, imported by each file that uses it. Example:
`imports: [{ path: github.com/shopspring/decimal }]`.

### `sql.codegen.go.mappings.pgType.<type>.imports[].path`

Type: import path. Required.

Example: `path: github.com/shopspring/decimal`.

### `sql.codegen.go.mappings.pgType.<type>.imports[].as`

Type: package name. Optional.

An alias for the import. Example: `as: decimal`.

### `sql.codegen.go.mappings.column`

Type: map from a column to a mapping. Optional.

Per-column replacements and refinements.

### `sql.codegen.go.mappings.column.<column>`

Type: Go type, object of `type` and `imports`, `{ dimensions }`, or
`{ jsonSchema, runtime }`.

One column's mapping. A Go type replaces the column's type in the schema's structs and in results read
straight from it. Example:
`public.invoices.total: { type: decimal.Decimal, imports: [{ path: github.com/shopspring/decimal }] }`.

### `sql.codegen.go.mappings.column.<column>.type`

Type: Go type expression. Required in this form.

Example: `type: decimal.Decimal`.

### `sql.codegen.go.mappings.column.<column>.imports`

Type: list of imports. Optional.

As for `pgType`. Example: `imports: [{ path: github.com/shopspring/decimal }]`.

### `sql.codegen.go.mappings.column.<column>.imports[].path`

Type: import path. Required.

Example: `path: github.com/shopspring/decimal`.

### `sql.codegen.go.mappings.column.<column>.imports[].as`

Type: package name. Optional.

Example: `as: decimal`.

### `sql.codegen.go.mappings.column.<column>.dimensions`

Type: integer from `1` to `6`, or a list of distinct ones. Required in this form.

The array column's dimension count, which PostgreSQL types do not record. The
column must be an array. Example: `public.grids.cells: { dimensions: 2 }`.

### `sql.codegen.go.mappings.column.<column>.jsonSchema`

Type: name of a `types.jsonSchemas` entry. Required in this form.

Types a `json` or `jsonb` column as `pgsid.JSON` or `pgsid.JSONB` of the
schema's generated type. An unknown name is an error. Example: `jsonSchema:
Payload`.

### `sql.codegen.go.mappings.column.<column>.runtime`

Type: object. Optional.

Runtime handling of the mapped JSON value. Example: `runtime: { validate: true }`.

### `sql.codegen.go.mappings.column.<column>.runtime.validate`

Type: boolean. Optional.

Whether query methods validate this column's JSON. Unset, it follows
`jsonSchemas.runtime.validate`. Example: `validate: false`.

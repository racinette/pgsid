# JSON Schema validation in generated Go

A column of `json` or `jsonb` takes a JSON Schema by a note, `-- @json EventPayload`
beside its definition, and its values are then read and written as the schema's
generated type. Validation is opt-in for a target: requesting runtime support
enables it unless `validate` is false.

```yaml
jsonSchemas: [schemas/*.json]
sql:
  codegen:
    go:
      jsonSchemas:
        runtime: { validate: true }
```

Write inputs receive the column's schema's generated type when a parameter flows
unchanged into the column. Enabled validation runs before the database call,
including writes without returned rows. The value keeps which schemas its
document was checked against, so sending it again checks nothing. Repeated
parameters must satisfy all enabled destination schemas; different named schema
types use a general input value when they cannot share a Go type.

Direct assignments through CTEs, multi-row values, JSON casts, conflict updates,
and merge arms carry destination contracts. Partial assignments, conditional
choices, and functions that transform a parameter report unsupported input
coverage. They retain their described parameter types. An input contract is
checked before execution even when the write would match no rows. It does not
validate values subsequently produced by database functions or triggers.

Reusable validators accept Go values or original JSON independently of query
execution. Their shared runtime package has no database driver dependency. Raw
JSON validation preserves required-property and additional-property evidence
that may be lost when JSON is decoded into a struct first. For a schema
`Payload` they are `ValidatePayload` and `ValidatePayloadJSON`, beside its
types.

The constructors `NewPayloadJSON` and `NewPayloadJSONB`, with a form of each
that panics, take the settings and a value of the schema's type, check its
document once and give a value that no query with the same schema checks again.
They need the driver's types, so they lie in a package of their own,
`jsonvalues`, beneath the schema types.

Reading a column checks nothing until its value is asked for. Validation then
runs against the original JSON before decoding into generated Go values.
Required properties and additional properties remain visible at this point.
Defaults are annotations; validation does not insert them into results. Integer
bounds are checked without converting numbers to floating point.

SQL NULL bypasses JSON validation. The JSON literal `null` is a JSON value and
must satisfy the column's schema. The null wrappers keep the two apart.

A JSON projection is checked against the selected part of its source schema.
References resolve within the original document, including recursive definitions.
Text projections use the database driver's string decoding. Unsupported
transformations do not receive automatic JSON validation.

Each embedded schema is registered in a shared compiler. Standalone validators,
query inputs, and query outputs reuse compiled schemas by resource and path.
Combined contracts reuse their referenced compiled schemas. Compilation is lazy,
serialized, and cached, including failures; validation uses the cached schemas.
Runtime validation uses santhosh-tekuri/jsonschema with an ECMAScript regular
expression engine provided by regexp2. Generated validation support imports these Go modules; targets
that generate only types do not import them. Requesting standalone runtime
support also emits reusable validators when automatic query checking is disabled.
Schemas are embedded in generated code, and reference resolution does not load
external resources at runtime.
Generated resource identifiers use an internal URI scheme; schema-provided
identifiers retain their reference-resolution behavior.
Formats retain their annotation behavior.

A query validation failure identifies the query and input parameter or output
column and wraps the underlying error.
Consumers can unwrap it to inspect schema keywords, instance paths, and nested
causes. Compilation and decoding failures retain the same query context.
A failed scan does not replace the destination JSON value. A failed batch closes
its rows and returns an error without partial results.

# JSON Schema validation in generated TypeScript

Validation checks are generated ahead of time. The application executes ordinary
TypeScript functions without a runtime schema compiler or schema loader.

Each mapped document produces a graph of reusable checks indexed by JSON pointer.
Named type guards, standalone diagnostic validators, and query projections call
those checks. Scalar projections share checks as well as objects and arrays.
Query choices compose source contracts rather than copying their assertions.
Diagnostic paths remain relative to the validated value and are prefixed when
contracts are composed.

Static regular expressions are initialized when the schema module loads.
Identical patterns within a document share an expression. Property checks,
structural equality, and diagnostic operations use shared runtime helpers.

Error arrays and recursive-value tracking belong to each validation call.
Reentrant calls receive separate state. Repeated references to an object in
separate branches are permitted; cycles encountered by recursive checks report
an error. Recursive checks remove their active values when they return.

Boolean guards provide the successful-query fast path. When a guard rejects a
value, a diagnostic validator collects paths, keywords, and expected values for
the query error. Standalone callers can request diagnostics directly.

Runtime modules and type declarations have separate output destinations.
Requesting JSON Schema runtime output enables automatic query validation unless
disabled globally or for an individual column mapping. Standalone validators
remain available when automatic checking is disabled.

## Generated functions

For a schema `Payload`, `validatePayload(value)` gives a result, the value typed
or a `ValidationError` that lists each issue with its path and keyword, and
`isPayload(value)` is a type guard. A named definition within the schema has
both.

`payloadJson(settings, value)` and `payloadJsonb(settings, value)`, in the
module `jsonvalues/index.js` beneath, make a json or jsonb value of the schema's
type, or give the validation error, or the server's. The module is apart because
it brings the parser, which checking a document does without.

A value keeps which schemas its document was checked against. A query checks a
parameter bound to a schema before the statement is sent, unless the value was
made by the schema's own constructor or was checked before. So a document is
checked once, however often it is sent. Reading a column checks nothing until
`value()` is called, which gives the error in place of a document the schema
refuses. A document handed out can be changed by whoever holds it, so a check
that comes later reads the value's own text again.

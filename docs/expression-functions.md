# Expression functions

An expression file holds named SQL expressions that the generated code
evaluates itself, without a database. Each entry becomes a function in the
generated TypeScript and Go. It takes the expression's parameters as the
target's public values and returns the value PostgreSQL would compute, the error PostgreSQL
would raise, or an undecided outcome.

Expression files are listed apart from query files, and a file may not be
both. A query file holds statements the generated code sends to the server; an
expression file holds values that are never sent. Keeping the two inputs
separate means no annotation decides where an entry runs.

## Entries

An entry is named like a query and carries no command, because it is a value
rather than a statement. Its body is a single SELECT of one expression. A
clause that reads rows, such as FROM, WHERE or a set operation, is refused when
the file is read, since nothing the expression names may come from the
database. Parameters are written as in queries, by name or by position, and
take the types PostgreSQL resolves for them.

The generator refuses an entry it could never decide locally, with the reason:
a call to a routine that is not immutable, whose value depends on the database
or the session; a routine or operator the search path resolves outside the
built-in catalog; a construct the evaluator does not support; or a result type
whose cast to text runs a function of its own, as the cast catalog records,
since that text can differ from what the server sends. A boolean, whose cast
writes true where its output writes t, is rendered as its output writes it.
Nothing is generated for a file with a refused entry.

## Evaluation

A parameter reaches the evaluator as the text a query would send for it, and
the evaluator converts that text to the parameter's type as the server converts
a parameter sent as text: through the type's input function, with domain checks
applied. The evaluator renders the expression's value as the text the server
would send for it, and the generated code reads that text as its queries read
the server's. An expression function therefore takes and returns the same
public types as a query of the same expression, and the two agree on every
value both can compute.

TypeScript converts through the codecs its queries use. Go converts through
the driver's own type map in text format, the way the driver would send a
parameter and read a column. Without a connection that map lacks the types a
connection would load, so the generated code registers each user-defined type
the expression reaches from the catalog row the generator read: enums, domains
over their base types, arrays, composites by their fields, ranges and
multiranges. A built-in type the driver has no codec for is registered as
text, as the driver registers its own text-only types, and its value passes
through the Go type's own text reading and writing. A value its Go type cannot
hold, such as an array with a NULL element read into a slice of values, fails
with the driver's error, as reading the query's column would.

The server settings the project declares for CHECK evaluation apply here too.
A value that depends on a setting the project does not declare, such as the
text of a floating-point value without the declared digit setting, or on the
database itself, such as the collation's order of texts, is undecided. An
undecided result means only the database can compute the value; it is not an
error in the expression.

## Results

The function returns the three outcomes as a value: a result in TypeScript,
the value and an error in Go. A computed value may be
NULL where the expression can be; the nullability analysis of the expression
types it, as it types a query's column. A SQL error carries the SQLSTATE and
message the server would raise. An undecided result says whether the database
or an unimplemented behaviour stopped the evaluator.

# Expression functions

An expression file holds named SQL expressions that the generated code
evaluates itself, without a database. Each entry becomes a function in the
generated TypeScript, Go and Rust. It takes the expression's parameters as the
target's public values and returns the value PostgreSQL would compute or the error PostgreSQL
would raise. Where it can give neither, the call is unanswered: it throws or panics rather than
return a guess.

Expression files are listed apart from query files, and a file may not be
both. A query file holds statements the generated code sends to the server; an
expression file holds values that are never sent. Keeping the two inputs
separate means no annotation decides where an entry runs.

## Entries

An entry is named like a query and carries no command, because it is a value
rather than a statement. Its body is a single SELECT of one expression. A
clause that reads rows, such as FROM, WHERE or a set operation, is refused when
the file is read, since nothing the expression names may come from the
database. A subquery inside the expression is allowed where its rows are
written out in the text or yielded by an integer `generate_series` or an
`unnest`: a VALUES list, or a SELECT over no relation, over one VALUES list or
over one such call, filtered by WHERE, deduplicated by DISTINCT or DISTINCT ON,
sorted by ORDER BY, limited by LIMIT and OFFSET, and by nothing else, whose
outputs may aggregate its rows, or such subqueries combined by UNION, INTERSECT
or EXCEPT, with or without ALL. Rows that tie under ORDER BY come out in the
order they were read, one of the orders the server may return, and of rows that
DISTINCT, DISTINCT ON or a set operation make one, the first in that order is
kept. INTERSECT and EXCEPT take the plan that sorts both inputs, reading the
first as written first. Where the server's plan, chosen by cost or by its
estimate against a memory setting, decides which rows it computes, the function takes one of the
plans: for a DISTINCT whose outputs are each one value across the rows, the one
that keeps the first row and reads no further, and otherwise the one that reads
every row, such as an IN that hashes every row before it compares. Where a WHERE
equality may leave a sort no key, a failure in a row after the first leaves the
answer undecided, as does a failure in a row after the match of an IN whose
equality, like an array's, looks its hashing up on the compared type.
Parameters are written as
in queries, by name or by position, and take the types PostgreSQL resolves for
them. An array parameter or value has one dimension unless the entry declares
others beside its name, as a query entry does.

The generator refuses an entry it could never decide locally, with the reason:
a call to a routine that is not immutable, whose value depends on the database
or the session; a routine or operator the search path resolves outside the
built-in catalog; a construct the evaluator does not support; or a type the
target's exchange with the evaluator cannot carry. A target exchanging text
refuses a result type whose cast to text runs a function of its own, as the
cast catalog records, since that text can differ from what the server sends;
a boolean, whose cast writes true where its output writes t, is rendered as its
output writes it. A target exchanging bytes refuses a type whose binary input
or output function the evaluator does not implement, or which has none.
A refused entry is reported as an error.

## Evaluation

A parameter reaches the evaluator in the form the target's driver would send
it, and the evaluator reads it as the server reads a parameter in that form;
the value comes back in the form the server would send, and the generated code
reads it as its queries read the server's. An expression function therefore
takes and returns the same public types as a query of the same expression, and
the two agree on every value both can compute.

TypeScript and Go exchange text. A parameter is converted to the parameter's
type through the type's input function, with domain checks applied, and the
value is rendered as the text the server would send.

Rust exchanges bytes, because its driver sends parameters and reads values in
binary. A parameter's bytes are read by the receive function the catalog names
for its type, a port of the server's own, which fails as the server fails a
bind parameter: on bytes that run out, on bytes left unread, or on a value the
function rejects, such as text that is not valid in the server encoding. A
domain's receive function reads its base type's bytes and then checks the
domain, so a domain parameter is read as its base type and cast to the domain.
An array parameter is read as the server reads one: its header and each
element's bytes first, then each element through its type's receive function,
in order, the first failure in that order deciding the error. A record
parameter is read the same way, each column through its type's receive function
with the column's declared type modifier, so a column's length limit applies.
The value is written by its type's send function, and the generated code reads
those bytes through the Rust type's own conversion. Types whose Rust values the
driver sends as text are read through their input functions instead. The
types the conversions are given are built from the catalog rows the generator
read, as a connection's statement would describe them. An array's or a
record's bytes name its element or field types by OID, and those come from the
same rows, a domain named by its own OID as the server names it. A computed
NaN's bits depend on the server's floating-point hardware, so a floating-point
value that is such a NaN is undecided in bytes, though its text is not.

TypeScript converts through the codecs its queries use. Go converts through
the driver's own type map in text format, the way the driver would send a
parameter and read a column. Without a connection that map lacks the types a
connection would load, so the generated code registers each user-defined type
the expression reaches from the catalog row the generator read: enums, domains
over their base types, arrays, composites by their fields, ranges and
multiranges. A built-in type the driver has no codec for is registered as
text, as the driver registers its own text-only types, and its value passes
through the Go type's own text reading and writing. An array's elements and a
composite's fields lie in the null wrapper, so a NULL among them is read as
one. A value its Go type cannot hold fails with the driver's error, as reading
the query's column would.

The expression is computed as the server computes it under its generic plan,
the plan made without the parameters' values: the function holds for every
argument, so no parameter is a constant to the planner. The server reads every
parameter when it binds the statement, in order, so a parameter it cannot read,
such as a domain value its CHECK rejects, fails the function whatever the
expression reaches. Its planner then computes the parts it can already compute,
and an error there is the function's result, even from a branch the executor
would never reach; a part that such a computed constant drops is never
computed. What is left is computed the way the executor runs it: a CASE branch,
a COALESCE argument or a subquery row that is never reached raises nothing. A
subquery's own constant parts are computed as its rows are read.

An expression whose evaluation reads session or server settings takes them as
its function's first argument, and one that reads none takes none; the
function's documentation lists those it reads. They are the same object a
connection gives and a validator takes, passed as it is in TypeScript, by value in Go
and by reference in Rust, so one process may answer as several sessions would.
Every setting is optional, and an absent one is not known: a call whose answer
does not depend on it is answered all the same.

A value that depends on a setting the caller does not give, such as the text of
a floating-point value without the digit setting, or on the
database itself, such as the collation's order of texts, is undecided, and the
call unanswered. That means only the database can compute the value; it is not
an error in the expression. Dates, timestamps, intervals, network and MAC addresses
and bit strings are exchanged as the values they are, so one returned, or given
as a parameter, waits on no setting by itself. A parameter that holds a domain inside a container is read under the
settings, as the domain's own checks are.

## Results

Each generated function's return type lists only the outcomes the evaluator and
the target's conversions can actually produce for that expression, derived
statically from the evaluator's own syntax tree. An expression that cannot fail
returns its value directly in TypeScript, Go and Rust; a fallible expression
returns a result in TypeScript, the value and a sealed failure interface in Go,
and a result in Rust, naming only the failure arms it can reach. Where every
reachable SQL error code is proven, the SQL error is narrowed to those exact
five-character SQLSTATEs — literal string codes on `SqlError<Code>` in
TypeScript, per-code `SQLErrorXXXXX` types of the project's own package
embedding the runtime package's `*pgsid.SQLError` in Go, and a per-expression
`NameSqlCode` enum in Rust — so handling an
unreachable outcome or SQLSTATE fails to compile. A computed value may be
NULL where the expression can be; the nullability analysis of the expression
types it, as it types a query's column. A SQL error carries the SQLSTATE and
message the server would raise. The other failure is a value the target type cannot hold,
failing as reading the server's value into that type would: a NULL where the
value cannot be NULL, or a text its reader refuses, with the reader's own
error as the cause. In TypeScript a value where the analysis proves it always
NULL fails too. In Rust and Go a parameter its type cannot send fails as well,
as in TypeScript does one its type allows that no driver sends, such as a
fractional integer; and in Go so does an array, parameter or value, whose
number of dimensions its declaration does not allow.

An unanswered call is no result, since no caller can handle it as a value of
the expression: PostgreSQL has an answer, and this evaluator does not. It
throws in TypeScript and panics in Go and Rust, whether the database decides
the value or the evaluator does not implement a behaviour it needs, and an
expression that can fail in no other way returns its value directly. The
message names the expression, the reason, and the settings it waits on: those
the evaluator tells, or where it tells none, every absent one among those the
function reads. In Go an array parameter holding a NULL waits on `arrayNulls`
where that setting is off or absent and the expression itself reads it. A CHECK
of the same expression never throws for it: a validator has the server to leave
the row to, and reports both states.

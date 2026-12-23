# TypeScript values

Generated TypeScript code decides how every PostgreSQL value looks in
TypeScript and how it travels. Drivers otherwise apply their own parsers: one
turns a timestamp into a JavaScript date and drops its microseconds, another
turns a bigint column into a native bigint, and each formats parameters its own
way. Generated queries therefore ask the driver for the server's text unchanged
in both directions and convert it themselves. A query takes a connection, which
is made of a driver's client through an adapter and has learned the session's
settings, so passing a bare driver is a type error.

## One shape per type

Each PostgreSQL type has one public TypeScript shape, used alike by query
parameters, result rows, table types and CHECK inputs. A domain takes its base
type's shape and an enum its label. The shape follows the type the server
reports for a parameter or column, which is what arrives on the wire; domains,
enums and JSON Schemas refine the declared TypeScript type without changing the
value.

Shapes keep the server's value exactly. Integers that do not fit a JavaScript
number are bigints, numerics are exact decimal values, bytea is a byte array, and
a real is the single-precision value the server stored, not the nearest double
of its printed text. The four text types, text, varchar, bpchar and name, share
the string, and a double-precision float, a boolean and bytea are the plain
language values. A range is either `{ empty: true }` or has a lower and
an upper bound, each `{ value, inclusive }` or `null` when unbounded, so an
unbounded side has no inclusivity to state. An empty range is a value without
points, distinct from SQL NULL, and a null bound is unbounded, unlike an
infinite one. Bounds take the shape of the range's
subtype, and a multirange is the list of its ranges. A composite value, and a
relation's row, is an object of its fields, each in its own type's shape. A
timestamp and a timestamp with time zone are frozen values of a class each, holding
the server's count of microseconds, infinities included. A timestamp gives its
fields; an instant gives the microseconds since the Unix epoch, as a numeric, and
is made from them, from a JavaScript date, from ISO 8601 text with an offset, or
from any text by the settings the call is given. An interval is a frozen value too,
whose months, days and microseconds stay apart as the server keeps them. It is
made from its parts, from those counts, or from an ISO 8601 duration, the text it
prints. A month equals thirty days and a day 24 hours, so equal intervals can
differ: they share a key, and a separate test tells them apart.
Geometric values are objects of exact float coordinates. A JSON value is a
container of the server's JSON text, `PgsidJson<T>`: `text` is that text,
exactly, and `value()` parses it with `JSON.parse` on first use, so numbers
become JavaScript numbers. `value()` returns the parsed value, or the error when
the text does not parse or, for a column with a JSON Schema, when the value does
not match it, as a `QueryValidationError` naming the query and column. A JSON
null document is a container whose value is null, while SQL NULL is `null`.
Values to send are built with `json(value)`, which serializes, or
`jsonText(text)`, which sends the text as written, both exported from
`@pgsid/runtime/queryable`; a parameter's JSON Schema is checked before it is
sent. Money, bit strings, network addresses, XML and text search values are the server's canonical text,
as client libraries already return them; money's text depends on the server's
monetary locale, so it is not reinterpreted.

## Native numbers and typed values

Each integer type, the single-precision real and each identifier number is the
JavaScript number or bigint itself, carrying at compile time a brand named for
its SQL type. A branded value is usable wherever its primitive is, and
arithmetic on it gives a plain number, but no plain number, and no value of
another of these types, passes for it: a smallint is not an integer, an object
identifier is not a transaction identifier. A domain over one of these types is
its brand together with the domain's own, so it stays usable as its base type.
Values the server sends carry the brand with no check, since the server's
output is of its type already.

A value of a branded type is made by the type's own object, called with the
plain number. The call reads the number as the type's input reads its decimal
text and returns a result: the value, or the SQLSTATE and message the server
gives that text, so an integer outside its type's range fails as out of range
and a fraction, NaN or an infinity as invalid input. An identifier number refuses a
negative number, which the server's text input would turn into another
identifier. A real holds the single its number rounds to, and refuses only a
number that rounds to an infinity or, from a nonzero number, to zero. A form of
the same call throws instead, for values known to be valid. Nothing else checks
the range again: a value forced into the type by a cast is sent as it is, and
the server judges it.

What a call returns is a typed value: a frozen object holding the SQL type's
name and the plain value, with no other members and no public constructor, so
a typed value always holds a valid value. Every native type has such an
object; the double-precision float and the boolean tag their
value without checking it, and bytea, whose byte array already says its type,
has no call. Each type's object also holds that type's NULL, a typed value
holding null, the same object on every read. Each native type has a class of
its own, and the types are grouped into modules, so a program loads the code of
the groups it names: importing the integers loads none of the text types. The
package's root also exports them all as one namespace.

A query parameter of a native type takes either form, the plain value or the
typed value of its own type, and a nullable one also null or that type's NULL.
A text parameter takes a plain string. A typed value of another type does not
compile.

## Typed text

A row's text is a plain string, and what a function of text answers turns on
more than the string: on the server's encoding, and on the collation. A typed
value of text, varchar, bpchar or name therefore carries both, and its type's
object is called with the settings, the string and, where it is not the
database's default, the collation. The server's encoding must be among the
settings, and the call throws without it. A string is refused with the server's
SQLSTATE and message where the server would refuse to read it: one holding
U+0000, a lone surrogate, or a character the server's encoding has no byte for.
A value given no collation has the database's default, with those of its parts
the settings give; a part they lack stops only a function that reads it.

A row's string says nothing of its column's collation, so the generated schema
exports it: beside the types of each table and view is a constant of its name,
holding, for each text column, each column of a domain over text and each array
of either, the collation the catalog gives it, to be passed with the string.
The database's default is exported as the default itself, never as what it was
in the database the migrations ran in; a value given it takes its parts from
the settings, as a value given no collation does. C and POSIX are exported
whole, and any other collation by its name and whether it is deterministic,
without the parts not implemented here, with its schema in the name where that
is not the catalog's own. A composite column has no collation: each of its text
fields has the one its type declares, or the default. The constants are apart
from the evaluator, and a bundler drops those a program does not name.

A name's collation is C, and a string longer than the server's limit on an
identifier is cut as the server cuts it, counting bytes in the server's encoding
and ending at a character. The limit is needed only for a string that may pass
it. A SQL_ASCII server cuts within a character, which leaves bytes no string
holds, and the call throws there.

A typed text given as a parameter is sent as its string. The session it is sent
in decides how the server reads it, whatever encoding the value was made for.

## Numerics

A numeric is an opaque frozen object, exact and keeping its display scale, NaN
and the infinities, with no public constructor and no field to read. The
numeric type's object makes one from text, read as the server's numeric input
reads it, or from a bigint. Those and every operation the server can refuse
return a result, whose error has the server's SQLSTATE and message, and a
second form of the constructor throws instead. A JavaScript number is taken
only by a constructor named for doubles, which casts it as the server casts a
double, to fifteen significant digits, because a number may not hold the digits
its source wrote. The same object holds the numeric type's NULL.

A numeric prints its exact text, a trailing zero included, in a template string
and in JSON alike, and converts to the nearest double as the server's cast
does, or to a bigint, which a fraction, NaN and the infinities refuse rather
than round. Arithmetic, rounding and truncation are PostgreSQL's own, taken
from the CHECK evaluator, and so are equality and order: `1.5` and `1.50` are
equal, and NaN equals itself and sorts after every other value. A separate test
tells apart equal numerics of different scales, and a key is the same text for
equal numerics, for a map or a set. The operators `+`, `-`, `<` and `>` throw
rather than act on the text.

A numeric read from a row keeps the server's text and is read as a number when
something first needs the number, so a column that is only passed on is never
parsed; text that is no numeric throws at that point. A CHECK reads the number
the value holds with no text between.

A column's precision and scale are no part of a value. The server rounds what
is written to a column of scale 2, so `1.005` comes back as `1.01` and `1.5` as
the equal `1.50`, and refuses a value past the precision.

## UUIDs

A UUID is an opaque object holding the sixteen bytes the server stores, with no
public constructor and no field to read. The uuid type's object makes one from
text, read as the server's uuid input reads it, so it accepts every spelling the
server does and refuses the rest with the server's SQLSTATE and message, or
from sixteen bytes, which it copies. Both return a result, and a form of each
throws instead. The same object generates a random version 4 UUID and a
version 7 one, whose leading bits are the Unix time in milliseconds followed by
the fraction of the millisecond, kept increasing within one copy of the
runtime, and it holds the uuid type's NULL as the native types' objects do.

A UUID gives back its canonical text, which a string conversion, a template
string and JSON write; a fresh copy of its bytes; and its version, or null when
its variant is not the standard one. The other operators throw rather than act
on the text. A uuid parameter takes only such an object, so a string does not
compile. A CHECK reads the bytes as they are, with no text between, which only a
UUID made by the same copy of the runtime package offers; one made by another
copy is refused as a value of the wrong shape.

## Dates and times of day

A date, a time and a time with time zone are opaque frozen objects holding the
counts the server stores, with no public constructor. Each type's object makes
one from its fields, from ISO 8601 text, a date also from the day a JavaScript
date reads in UTC or in the process's zone, a time from a count of
microseconds, and a zoned time from a time and an offset. Every one returns a
result with the server's SQLSTATE and message for what the server refuses, and
a form of each throws instead; a field that is no 32-bit integer is refused
too. The text is the one form the value prints, since the others the server
reads depend on the session. The object also holds the type's NULL, and for
dates the two infinities.

Years are astronomical everywhere: 1 BC is year 0. A date prints four-digit
years plainly and others with a sign and six digits or more, a time always has
six fraction digits, 24:00:00 is a value of its own after every other, and an
offset is given in seconds east of UTC. The printed text is what JSON writes and
the key of a map or a set. Equality and order are the server's, so two zoned
times at different offsets are never equal, even when they name one moment; the
operators throw rather than act on the text. No session setting changes any of
this, and a CHECK reads the stored counts with no text between.

## Sending and reading

Parameters are written in forms the server reads identically under every
session setting, such as hexadecimal bytea, the shortest text that reproduces a
float, and quoted array elements. A parameter of the wrong shape throws a type
error naming it before the server is contacted; the declared types already
rule it out, so it signals a defect in the calling code rather than a failure
to handle. A parameter its type allows that no driver sends, such as a
fractional integer, text holding a lone surrogate, which UTF-8 has no form for,
is returned as a failure instead, and nothing is sent. A typed value is sent as the value it holds, and its NULL as NULL.

Results are the server's output text, decoded by the shape of the column's
type. Where the server offers more than one output format for a type, as for
bytea and intervals, the decoder reads each format it can read exactly. A
query takes a connection, which knows the session's settings. Dates and
timestamps are read in the ISO date style alone, and where the connection's date
style is another, or is not known, reading one fails with a conversion error
naming the setting instead of being misread; intervals do likewise for the
interval styles without a reader.

## Results

What a caller can expect to fail is returned, never thrown: a query returns
`{ ok: true, value }` or `{ ok: false, error }`. The error's `kind` says what
stopped it. `sql` carries the SQLSTATE and message, and the table or domain and
constraint where the server names them, whether the server raised it or the
generated code raised it first by evaluating a CHECK locally; `validation`
names the query and column whose value a JSON Schema rejected; `driver` holds
what the driver threw without a SQLSTATE, such as a lost connection;
`conversion` names a parameter no driver sends, and the CHECK input that read
it where a CHECK did. A query that leaves its statement unsent because the
server would fail reading a parameter, as its type's input or its encoding
conversion refuses the value, returns that `sql` error with the parameter
beside it as `parameter`, named as the query names it, or `$1` where it has no
name; only a query that can fail so declares that result. A constraint's
failure, a domain's check or NOT NULL included, names no parameter. An
expression function's error is `sql`, or `conversion`, when the
computed value is not one of the value's type, such as a NULL where the value
cannot be NULL, or a parameter is one no driver sends. What is thrown is a
defect, such as an argument of the wrong shape or server output a query's
decoder cannot read, or an expression function's unanswered call: PostgreSQL
has an answer that cannot be computed here. That error names the expression,
the reason, and the settings the answer waits on.

## CHECK validation

Each table's and domain's checks evaluate to one result per check, in the order
the server meets them: the readings of the values in column order, a domain
column's checked against its domain as it is read, then the NOT NULL
constraints, then the table's checks. Validating the same input gives what the
server would answer: success, or the first check that rejects it, as a
violation naming the check's owner and constraint when the check is false, or
as the server's SQL error when evaluating it raises one; a NOT NULL constraint
refusing a NULL fails with the server's 23502 error, naming its column. A
column a NOT NULL constraint holds that the input leaves out is the database's,
whose NULL-ness is undecided unless every value the database would give it is
not NULL, as an identity's or a validated constraint's is. True and NULL pass,
and checks only the database decides or the evaluator does not support are
skipped so any later definite failure is still reported. The validation result has the runtime's result shape, so it goes wherever the
runtime takes a result. A table's validation takes the columns given, leaving an omitted one to
the database, or a complete row, whose type requires every column as a value or
NULL, so a row missing one does not compile. Query prevalidation is that
validation over the row a statement writes, a violation failing with SQLSTATE 23514.

## CHECK inputs

Generated CHECK validators and query prevalidation take the same shapes and
read them as the server reads the parameter. A value sent as text, such as a
text search value, money or a JSON value's JSON text, goes through that type's
own input function in the evaluator, under the connection's settings or
those a validator is given. A value the server would reject as input, such as a timestamp outside
the input range or malformed text, fails each check that reads it with the
server's error, even a check whose CASE would not reach it: the server would
refuse the statement before any check ran. A supplied value whose reading
cannot be decided, such as an enum label the captured catalog does not list,
leaves each check that reads it undecided for the same reason. A column left
out stays undecided only where a check actually reaches it. A value of the
wrong shape is a type error, also where a check only tests the value for NULL.
A typed value is read as the value it holds, and a typed NULL as NULL.
A value its type allows that no driver sends, such as a fractional integer or
text holding a lone surrogate, leaves no statement for the server to check, so
evaluating and validating return a conversion failure naming the input instead
of any check's result.

The column's type modifier applies as it does on input: a varchar longer than
its length fails, trailing spaces past it are dropped, and a numeric rounds to
its scale before any check sees it. Elements of arrays, fields of records and
bounds of ranges convert the same way, each through its own type and modifier.
A part of a domain type is read through its base type under the modifier the
bottom domain of its chain declares, then meets the domain's constraints as
domain input applies them, NOT NULL first and base domains before derived ones,
failing with 23502 or 23514. The server reads a container's parts in order, so the first
part it rejects fails the whole value, an integer outside its type's range with
22003, and a part that cannot be decided, such as an enum label the captured
catalog does not list, leaves the checks reading the whole value to the server
rather than decided around that part, since the server may reject it.

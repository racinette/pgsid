# Go values

The PostgreSQL values a Go standard type cannot hold whole are types of the
runtime module, package `pgsid`, which generated Go imports. The module that
holds the generated code requires the runtime module at the generator's own
version: generation refuses a go.mod that does not require it, or requires
another version, and generated code compiles against no other version. What a
project declares itself is generated into a package of its own beside the
schema, or beside the query support package when no schema is generated: the
error type of each SQLSTATE an expression names, each expression's set of
failures, and, without a schema output, the enums and composites its files
name.

## Temporal values

A date, a timestamp with or without time zone, and an interval are each a
struct whose fields are unexported. A value is built only through a
constructor, from a Go time for the dates and timestamps and from months, days
and microseconds for an interval, or is one of the two infinities of its type.
It is read only through methods that report whether it is finite before
handing out its time or its parts. Infinity is therefore never a flag beside a
time that would then mean nothing; it is a value of its own. The zero value of
each type is the finite zero time or the empty interval.

A zoned timestamp keeps the instant it was given and reads back as the
instant the server stored. An unzoned timestamp keeps the wall clock of the time
it was built from and holds it in UTC, and a date keeps its calendar day the
same way, so neither carries a location the server never saw. An interval keeps
its months, days and microseconds apart, as the server does, since a month has
no fixed number of days and a day no fixed number of microseconds across a
time-zone change.

The types implement pgx's typed scanner and valuer interfaces for their
PostgreSQL types, so pgx moves them in its binary format without any
registration on the connection or pool, and in the text format of the simple
protocol. That text follows the session's interval style, and an interval is
read from the server's default style and from the ISO 8601 style; the other
styles are refused rather than misread. A NULL needs the null wrapper around
the value; scanning one into the value itself is an error. PostgreSQL stores an infinite interval as every field at its
extreme, so a finite interval holding exactly those fields is refused before it
is sent rather than read back as infinity.

Each type also writes and reads a text form, which JSON encoding uses: the
infinities as `infinity` and `-infinity`, timestamps and dates in RFC 3339
layouts, and intervals as PostgreSQL's `iso_8601` interval style writes them.

## Clocks

A time is a clock reading from midnight to 24:00:00, which the server allows,
and a time with time zone adds the offset east of UTC it was read at, within the
fifteen hours fifty-nine minutes and fifty-nine seconds the server keeps. Both
are built only through constructors that refuse anything outside those bounds,
and both write and read the server's text for them. pgx registers no codec for
time with time zone, so that value moves as its text.

## Geometric shapes

Points, lines, segments, boxes, paths, polygons and circles are structs of
float8 coordinates, which every pair of floats is, so their fields are their
values; the server refuses a shape its input does, such as a line whose A and B
are both zero, and keeps a box with its upper right corner first. pgx moves them
in binary, and over the simple protocol as the text pgx writes for them.

## Text values

Types whose public value is the server's text, such as network addresses, text
search queries, ACL items and log sequence numbers, are strings. A text search vector
is a string type of its own, since pgx reads that type in binary, which only
its own value takes: the text is rendered from it, and parsed back to be sent.

The catalog vectors, oidvector and int2vector, are slice types of their own,
of OIDs and of smallints. pgx has no codec for them, so it sends and reads
them as their text, the numbers separated by spaces, which the types' input
and output functions read and write. A nil vector is the empty one, never
NULL: a nullable column holds one in the null wrapper.

## Text for functions

What a function of text answers turns on more than the string, so text, varchar,
bpchar and name each have a type for a function's arguments, holding the string
with the server's encoding and a collation; rows and parameters keep the plain
string. Its constructors take the settings, which must have the server's
encoding or they panic, and the string, refused with the server's SQLSTATE and
message where the server would refuse to read it: bytes that are no UTF-8, a
NUL, or a character the server's encoding has no byte for. Without a collation
of its own a value has the database's default, with those of its parts the
settings give. A name's is C, and a name past the server's limit on an
identifier is cut as the server cuts it, at the end of a character; it panics
where that limit is not known and matters, and where a SQL_ASCII server cuts
within a character. `==` does not compile on these types.

## Native values and identifiers

The integer types, the two floats, booleans, the four text types and bytea are
Go's own integers, floats, booleans, strings and byte slices. Object,
transaction and command identifiers and the full transaction identifier with
its epoch are each a struct of their own around the unsigned number, in an
unexported field: one cannot be passed for another though they share a width,
`<` does not compile on them, and `==` compares the numbers. Each is made from
any number of its width and gives the number back, prints the decimal digits
the server prints, writes a JSON number, and moves through pgx's unsigned
integer codec of its width, refusing to scan a NULL, which goes through the
null wrapper.

A CHECK reads a string the server cannot store as the server refuses it: a NUL
or bytes that are no UTF-8 fail with the server's error naming the bytes, under
no setting.

## UUIDs

A UUID is a struct around its sixteen bytes, in an unexported field, so `==`
compares the bytes. It is parsed from text as the server's uuid input reads it,
returning the server's SQLSTATE and message for text the server refuses, or
made from a slice of exactly sixteen bytes, which it copies; a form of each
panics instead. It gives back its bytes, its canonical text and its version,
which a variant other than the standard one leaves absent, and generates
random version 4 UUIDs and version 7 ones, whose leading bits are the Unix time
in milliseconds followed by the fraction of the millisecond, kept increasing
within one process. pgx moves it through its uuid codec, refusing to scan a
NULL, which goes through the null wrapper; JSON writes and reads its canonical
text as a string. A CHECK reads the bytes with no text between. Conversion to
and from Google's uuid package lives in a module of its own, so the value
package does not depend on it.

## Numerics

A numeric is an opaque value that keeps the server's exact text: every digit,
its scale, NaN and the two infinities. It is made from text, which is read as
numeric input reads it, so it accepts and refuses what the server does and
keeps the scale written, or from an integer, and it reads back as numeric
output writes it. Its arithmetic, rounding, truncation, sign and order are
PostgreSQL's own, taken from the CHECK evaluator, which the runtime module
holds: a division keeps the scale the server chooses,
NaN equals itself and sorts after every other value, and an operation the
server refuses, such as a division by zero, returns the server's error with
its SQLSTATE. Conversion to a Go float is available but loses precision. JSON
writes the exact text as a string and reads a string or a number, and pgx
moves the value as its numeric type, or as its text over the simple protocol.

## Ranges

A range is generic over the Go type of its subtype's values and holds either
the empty range or two bounds. A bound is built as including its value,
excluding it, or as no bound at all, so an unbounded end never carries a value
or an inclusivity that would mean nothing. A multirange is a slice of ranges;
with no ranges it is the empty multirange, and NULL needs the null wrapper, as
for every value of the package.

What is written is sent as written; the server canonicalizes it, so a discrete
range reads back in its canonical bounds and a multirange as its merged,
ordered ranges. An infinite value inside a bound is a value, distinct from an
unbounded end.

pgx moves ranges and multiranges in its binary format for the built-in range
types and for the user-defined ones its type registration loads. Over the
simple protocol a range or multirange writes PostgreSQL's range text, quoting
a bound the way range input reads it.

A domain over one of these values, directly or through other domains, is an
alias of the value's type rather than a type of its own, since a defined type
would drop the methods pgx moves the value with.

## JSON documents

A json or jsonb value is a container of the document's text, generic over the
Go type the document decodes into: the type generated from the JSON Schema the
column or expression is bound to, or any value when none is. The text is the
document as written or as the server sent it, so a json column reads back its
exact spelling, and it is decoded only when its value is asked for. A
document's value carries the column's schema check when runtime validation is
on, and reading the value runs the check and the decoding together, reporting
either failure with the query and column it came from. A document sent as a
parameter is checked before the statement runs.

The JSON null document is the container's zero value and a value of its own;
SQL NULL needs the null wrapper, and generated queries read a nullable document
through a scan target of their own, which keeps the two apart. A document in an
array or a composite is sent as written too. Building a document from a Go
value encodes it without escaping HTML characters, and building one from text
accepts only a single JSON document.

## Arrays

An array has the number of dimensions its column declares, one unless a
mapping declares another, and is never read for it from the value. One
declared count is a nested slice of that depth, whose elements lie in the null
wrapper, since any element may be NULL. Several counts are a sealed
interface over the element type, which the array of each declared count, a
nested slice of that depth, implements; an array of any other count, or of
other elements, is not a value of the interface, so the compiler refuses it.
The interface is shared by every column and parameter that declares the same
counts, so a value read from one query can be written by another.

A value the server returns with a count its declaration does not allow fails
the read, and the error names the setting that declares the counts. A
parameter is refused before the statement runs when it is not rectangular,
and an empty array of any count is sent as the empty array rather than as
NULL. The empty array reads back as the array of the lowest declared count.
The lower bounds PostgreSQL keeps for each dimension are not part of the value.

## Expression failures

An expression function returns its value and a failure, which is nil, and
compares equal to nil, when the value is computed. A failure is one of two
kinds, each a type of its own that a type assertion or unwrapping tells apart,
and no type outside the package can be one: the SQL error the server raises,
with its SQLSTATE and message, or a conversion failure, wrapping the error that
refused the value. A value that cannot be computed here panics, naming the
expression, the reason and the settings it waits on. A conversion fails as pgx would: a NULL where the analysis
proves the value present, a text pgx cannot read into the value's type, an
array whose number of dimensions its declaration does not allow, a ragged
array parameter, or a parameter pgx cannot send. Both kinds are the runtime
package's. An expression that can fail in only some of these ways returns an
interface of the project's own package that only those failures satisfy: an
error of one SQLSTATE is a type of that package, and a kind of the runtime
package is held there in a type of the same name that embeds it and unwraps to
it, since Go lets a package seal an interface over its own types only. A failure's fields are unexported and set only by
its constructor, which panics on a value that would mean nothing, such as a
SQLSTATE that is not five digits or capital letters.

## CHECK results

The types a CHECK validator takes and returns live in the runtime package, so a
schema package declares only its own objects' types and validators, and a
table may take any name. A CHECK input holds one value per column or domain
value, each a value, SQL NULL, or omitted; it is made only as a value or as
NULL, and its zero value is omitted. It takes the column's Go type, not the
nullable form a row holds it in, so each state has one spelling: a nil slice,
map, pointer or interface given as a value is NULL, as pgx sends it, and a
nullable value converts from its null wrapper, or from a pointer. Each check's result names the table or domain that owns it and its
constraint, and is either its value, true, false or NULL in the null wrapper,
with a failure that is nil and compares equal to nil, or no value and one
failure of three kinds: the SQL error the server raises, a check only the database decides, saying why and naming the
settings it waits on, or one the evaluator does not support, saying
what. A supplied value its Go type holds but no server input reads, such as a
polygon without points, fails the whole evaluation instead: the evaluation
returns no results and a conversion failure whose cause names the input.

## CHECK validation

Validating a table's or a domain's input returns nil or one failure of three
kinds: a violation naming the false check's owner and constraint, with
SQLSTATE 23514; an evaluation failure naming them and wrapping the SQL error
evaluating the check raised, which it unwraps to; or the evaluation's
conversion failure, for a supplied value its Go type holds but the server
cannot read. Success is a nil interface, which also compares equal to nil once
held as an error. A failure's fields are unexported and set only by its
constructor, which panics on an empty owner, constraint or message or a missing
error. A table's validation takes the columns given, leaving an omitted one to
the database, or, where the schema package declares the table's struct, a
complete row of it.

A violation carries its message. A check on a value read as a domain, whether
the domain's own validation, a table's domain column or a query's domain
parameter, reports the server's message naming that domain, schema-qualified;
a table's own check reports the row violating the constraint. The owner stays
the table or domain declaring the check, so one failure type catches a
rejection wherever it comes from, and query prevalidation returns the failure
as the validation gives it.

Query prevalidation that finds the server would fail reading a parameter, as
its type's input or its encoding conversion refuses the value, returns an error
naming the parameter as the query names it, or `$1` where it has no name. It
carries the SQL error's message and SQLSTATE and unwraps to it, so unwrapping
finds either; its fields are unexported, and its constructor panics on a
missing error. A constraint's failure, a domain's check or NOT NULL included,
names no parameter.

The checks a query output's statements read their parameters and rows through
are not part of the generated API: they live in an internal package beneath the
output's root, which Go lets only that output's packages import.

A domain column gives its value to the domain's checks in the domain's Go type,
which its input takes as the column's does. A column mapped to another Go type
than its domain's meets only the table's checks, and its parameter only the
row's.

## Null wrappers

A column, parameter, attribute or array element that may be NULL is its type in
the null wrapper, `pgsid.Null[T]`: a value and whether it is one. Its zero
value is NULL, and it is the only nullable form: there is no setting that
chooses a pointer, and a configuration that still names one is refused with a
message saying the setting is gone. A wrapper gives a pointer, nil for NULL and
otherwise to a copy of its value, and is made from one the same way, so code
that holds pointers converts at the call. In JSON a NULL is `null` and a value
is the value's own encoding. A JSON Schema type states a property that may be
absent, or absent or null, with the wrappers for those, which are omitted from
an object when unset.

The null wrappers that JSON Schema types and rows share live in a package of
their own beneath the runtime package, which names the same types. JSON Schema
types import only that package, so they can be used without the driver.

## CHECK inputs

Generated CHECK validators take the values queries take and read each one as
the server reads the parameter; the evaluator's own representation of a value
is not part of the generated API. A value sent as text, such as a text search
value, money, an OID alias, a log sequence number or a JSON document, goes
through its type's own input in the evaluator under the connection's settings,
or those given, and text whose reading depends on the database, such as a
role or relation name or a nonzero amount of money read through the session's
monetary locale, is left to the server. Shapes are read as the server stores
them: a box with its corners ordered, a polygon with the bounding box of its
points, and a circle with a negative radius or a line whose A and B are both
zero refused. A nil pointer, slice or interface is SQL NULL, and a JSON null
document is a value.

The column's type modifier applies as it does on input: a varchar longer than
its length fails, and trailing spaces past it are dropped. Ranges, multiranges,
arrays and records are built through the evaluator's copies of the server's
constructors, so bounds are ordered and canonicalized, empty ranges dropped
from a multirange, and an array whose sub-arrays differ in length refused.
Each bound, element and field converts through its own type and modifier, one
of a domain type through its base type under the modifier the bottom domain of
its chain declares, and then meets the domain's constraints, NOT NULL first and
base domains before derived ones. The server reads a container's parts in
order, so the first part it rejects fails the whole value, and a part that
cannot be decided, such as an enum label the captured catalog does not list,
leaves the whole value undecided rather than decided around that part.

The server reads a supplied value before any check runs, so a value its input
rejects fails every check that reads it, even one whose CASE would not reach
it, and a value whose reading cannot be decided leaves each of those checks
undecided. An input left unset stays undecided only where a check reaches it.

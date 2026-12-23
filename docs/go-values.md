# Go values

The PostgreSQL values a Go standard type cannot hold whole are types of the
runtime module, package `pgsid`, which generated Go imports. The module that
holds the generated code requires the runtime module at the generator's own
version: generation refuses a go.mod that does not require it, or requires
another version, and generated code compiles against no other version. What a
project declares itself is generated into a package of its own beside the
schema, or beside the query support package when no schema is generated: the
error type of each SQLSTATE an expression names, each expression's set of
failures, and, without a schema output, the enums and composites its files name.

## Dates and times of day

A date is a struct around the server's own count of days, so it holds every date
the server does, the two infinities among them, and its zero value is
2000-01-01, the day the count starts from. A time is a count of microseconds
from midnight to 24:00:00, and a time with time zone adds the offset east of UTC
it was read at. The fields are unexported: each value is made from its parts, a
time also from its count and a zoned one from a time and an offset, from what a
Go time reads in its own location, or from ISO 8601 text, the one form the value
prints. What the server refuses is returned as an error with its SQLSTATE and
message, and a form of each panics instead. Years are astronomical, so 1 BC is
year 0.

`==` compares the counts and gives the server's equality, so two zoned times at
different offsets are never equal, even when they name one moment; a method
gives the server's order. JSON holds the text as a string, and a key gives it,
the same in every target. A Go time is given back except where none is the same:
for an infinity and for 24:00:00. pgx moves dates and times in its binary format
and a time with time zone as its text; pgx has no codec for that type, so a
connection the generated queries prepared or registered is given one, which its
arrays and composites holding one need. Scanning a NULL goes through the null
wrapper, and a CHECK reads the counts with no text between.

## Timestamps

A timestamp is a wall-clock reading and a timestamp with time zone an instant,
two types of their own. Each holds the server's count of microseconds in an
unexported field, so it holds every value the server does, the two infinities
among them, and its zero value is the midnight that begins 2000-01-01. A
timestamp is made from its seven fields, which it gives back, or from what a Go
time reads in its own location. An instant has no fields, since they would need
a time zone it does not hold; it is made from a Go time, whatever its location,
or from the microseconds since the Unix epoch, which it gives back as a numeric,
since the range does not fit 64 bits. A Go time is given back in UTC, and none
for an infinity. What the server refuses is returned as its error, a Go time far
outside the range among it, never wrapped.

Both are parsed from the ISO 8601 text they print, an instant's with an offset.
Any other text the server takes for an instant is read by a function that takes
the settings, and panics where the text turns on one that is absent or on the
server's clock. Equality, order, key and JSON are as a date's. pgx moves both in
its binary format; the text of the simple protocol is read whole on a connection
the generated queries prepared or registered, where pgx alone stops at the year
9999 and at some years BC.

## Intervals

An interval is a struct around the server's three counts, unexported: months,
days and microseconds, which stay apart since a month has no fixed number of days
and a day no fixed number of microseconds across a time-zone change. Its zero
value is the empty interval. The two infinities are the counts at their extremes,
as the server keeps them, and give no counts back. An interval is made from its
parts, years to microseconds, which fold into the counts; from the counts, which
nothing refuses; from a Go duration; or from an ISO 8601 duration, the text it
prints. What the server refuses is returned as an error with its SQLSTATE and
message, and a form of each panics instead.

`==` does not compile on intervals, nor on what holds one, since equal intervals
can hold different counts: the server reckons a month as thirty days and a day as
24 hours. Equality and order are methods and give the server's answer, a key is
the same string for equal intervals and serves a map, and a separate test tells
apart equal intervals of different counts.

It implements pgx's typed scanner and valuer interfaces, so pgx moves it in its
binary format without any registration, and in the text format of the simple
protocol. That text follows the session's interval style, and is read from the
server's default style and from the ISO 8601 style, the one its own text form
and JSON use; the other styles are refused rather than misread. A NULL needs the
null wrapper around a value of any of these types; scanning one into the value
itself is an error.

## Network addresses and bit strings

An inet, a cidr, the two MAC addresses, a bit and a varbit are structs with
unexported fields. The zero inet and cidr are 0.0.0.0/0, the zero MAC address
is all zeros and the zero bit string is empty. Each is parsed from text as the
server's input reads it, or made from its parts: bytes, a standard library
address or prefix, booleans. What the server refuses is returned as an error
with its SQLSTATE and message, and an address with a zone, which an inet does
not hold, as an error of its own; a form of each panics instead. An inet
converts to the network a cidr holds, losing the bits right of its prefix, and
a cidr to an inet. A bit string carries no column length, which the server
applies when it is written.

`==` gives the server's equality for the addresses and does not compile on bit
strings, which have a method for it. A method gives the server's order:
addresses by family, then the bits both prefixes cover, prefix length and
address; bit strings by their bits, then length. The canonical text is the JSON
and the key, where a cidr takes an inet's. pgx moves them all in binary without
registration, and as text over the simple protocol.

## Geometric shapes

Points, lines, segments, boxes, paths, polygons and circles are structs of
float8 coordinates, which every pair of floats is, so their fields are their
values; the server refuses a shape its input does, such as a line whose A and B
are both zero, and keeps a box with its upper right corner first. pgx moves them
in binary, and over the simple protocol as the text pgx writes for them.

## Text values

Types whose public value is the server's text, such as text search queries, ACL
items and log sequence numbers, are strings. A text search vector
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
where that limit matters and is not known, and where a SQL_ASCII server cuts
within a character. `==` does not compile on these types.

A row's string says nothing of its column's collation, so a schema's package has
a function for each text column of a table or view, each column of a domain over
text and each array of either, giving the collation the catalog gives it, to be
passed with the string. The database's default is given as the default itself,
never as what it was in the database the migrations ran in. C and POSIX are
given whole, and any other collation by its name and whether it is
deterministic, without the parts not implemented here, with its schema in the
name where that is not the catalog's own. A composite column has none: each of
its text fields has the collation its type declares, or the default.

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

## UUIDs

A UUID is a struct around its sixteen bytes, in an unexported field, so `==`
compares the bytes. It is parsed from text as the server's uuid input reads it,
returning the server's SQLSTATE and message for text the server refuses, or made
from a slice of exactly sixteen bytes, which it copies; a form of each panics
instead. It gives back its bytes, its canonical text and its version, which a
variant other than the standard one leaves absent, and generates random version
4 UUIDs and version 7 ones, whose leading bits are the Unix time in milliseconds
followed by the fraction of the millisecond, kept increasing within one process.
pgx moves it through its uuid codec, refusing to scan a NULL, which goes through
the null wrapper; JSON writes and reads its canonical text as a string. A CHECK
reads the bytes with no text between. Conversion to and from Google's uuid
package lives in a module of its own.

## Numerics

A numeric is an opaque value holding the number as the server stores it: every
digit, its display scale, NaN and the two infinities; its zero value is `0`. It
is made from text, which is read as numeric input reads it, keeping the scale
written, from an integer of any size, or from a float as the server casts one,
to fifteen significant digits. It reads back as numeric output writes it, and
converts to the nearest float, or to a big integer, which a fraction, NaN and
the infinities refuse rather than round. Its arithmetic, rounding, truncation
and sign are PostgreSQL's own, taken from the CHECK evaluator, which the runtime
module holds. An operation the server refuses, such as a division by zero,
returns the server's error with its SQLSTATE.

`==` does not compile on numerics, since `1.5` and `1.50` are equal. Equality
and order are methods that follow the server's, in which NaN equals itself and
sorts after every other value; another tells apart equal numerics of different
scales, and a key is the same text for equal numerics, for a map.

JSON writes the exact text as a string and reads a string or a number. A
connection the generated queries prepared or registered moves a numeric in
pgx's binary format with no text between, and a CHECK reads the number it
holds. Any other connection moves it as text, through pgx's own reading of a
column, which gives a zero without its scale, `0.00` as `0`; the runtime module
registers its codecs on such a connection's type map.

A column's precision and scale are no part of a value. The server rounds what
is written to a column of scale 2, so `1.5` comes back as the equal `1.50`, and
refuses a value past the precision.

## Ranges

A range is generic over the Go type of its subtype's values and holds either
the empty range or two bounds. A bound is built as including its value,
excluding it, or as no bound at all, so an unbounded end never carries a value
or an inclusivity that would mean nothing. A multirange is a slice of ranges;
with no ranges it is the empty multirange, and NULL needs the null wrapper, as
for every value of the package.

What is written is sent as written; the server canonicalizes it, so a discrete
range reads back in its canonical bounds and a multirange as its merged, ordered
ranges. An infinite value inside a bound is a value, not an unbounded end.

pgx moves ranges and multiranges in its binary format for the built-in range
types and for the user-defined ones its type registration loads. Over the
simple protocol a range or multirange writes PostgreSQL's range text, quoting
a bound the way range input reads it.

A domain over one of these values, directly or through other domains, is an
alias of the value's type rather than a type of its own, since a defined type
would drop the methods pgx moves the value with.

## JSON documents

A json or jsonb value is a container of the document's text, generic over the Go
type the document decodes into: the type generated from the JSON Schema the
column or expression is bound to, or any value when none is. The text is the
document as written or as the server sent it, so a json column reads back its
exact spelling, and it is decoded only when its value is asked for. When runtime
validation is on, reading the value runs the column's schema check and the
decoding together, reporting either failure with the query and column it came
from. A document sent as a parameter is checked before the statement runs.

The JSON null document is the container's zero value and a value of its own; SQL
NULL needs the null wrapper, and generated queries read a nullable document
through a scan target of their own, which keeps the two apart. Building a
document from a Go value encodes it without escaping HTML characters, and
building one from text accepts only a single JSON document.

## Arrays

An array has the number of dimensions its column declares, one unless a mapping
declares another, and is never read for it from the value. One declared count is
a nested slice of that depth, whose elements lie in the null wrapper, since any
element may be NULL. Several counts are a sealed interface over the element
type, which the array of each declared count, a nested slice of that depth,
implements; an array of any other count, or of other elements, is not a value of
the interface, so the compiler refuses it. Every column and parameter that
declares the same counts shares the interface.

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
expression, the reason and the settings it waits on. A conversion fails as pgx
would: a NULL where the analysis proves the value present, a text pgx cannot
read into the value's type, an array whose number of dimensions its declaration
does not allow, a ragged array parameter, or a parameter pgx cannot send. Both
kinds are the runtime package's. An expression that can fail in only some of
these ways returns an interface of the project's own package that only those
failures satisfy: an error of one SQLSTATE is a type of that package, and a kind
of the runtime package is held there in a type of the same name that embeds it
and unwraps to it, since Go lets a package seal an interface over its own types
only. A failure's fields are unexported and set only by its constructor, which
panics on a value that would mean nothing, such as a SQLSTATE that is not five
digits or capital letters.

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

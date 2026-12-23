# TypeScript values

Generated TypeScript code decides how every PostgreSQL value looks in TypeScript
and how it travels. Drivers otherwise apply their own parsers, one of which
turns a timestamp into a JavaScript date and drops its microseconds, and each
formats parameters its own way. Generated queries therefore exchange the
server's text with the driver unchanged and convert it themselves. A query takes
a connection, which is made of a driver's client through an adapter and has
learned the session's settings, so passing a bare driver is a type error.

## One shape per type

Each PostgreSQL type has one public TypeScript shape, used alike by query
parameters, result rows, table types and CHECK inputs. A domain takes its base
type's shape and an enum its label. The shape follows the type the server
reports for a parameter or column, which is what arrives on the wire; domains,
enums and JSON Schemas refine the declared TypeScript type without changing the
value.

Shapes keep the server's value exactly. Integers that do not fit a JavaScript
number are bigints, numerics are exact decimal values, bytea is a byte array,
and a real is the single-precision value the server stored, not the nearest
double of its printed text. The four text types, text, varchar, bpchar and name,
share the string, and a double-precision float, a boolean and bytea are the
plain language values. A range is either `{ empty: true }` or has a lower and an
upper bound, each `{ value, inclusive }` or `null` when unbounded, so an
unbounded side has no inclusivity to state. An empty range is a value without
points, distinct from SQL NULL, and a null bound is unbounded, unlike an
infinite one. A multirange is the list of its ranges. A composite value, and a
relation's row, is an object of its fields. A timestamp and a timestamp with
time zone are frozen values of a class each, holding the server's count of
microseconds, infinities included. A timestamp gives its fields; an instant
gives the microseconds since the Unix epoch, as a numeric, and is made from
them, from a JavaScript date, from ISO 8601 text with an offset, or from any
text by the settings the call is given. An interval is a frozen value too, whose
months, days and microseconds stay apart as the server keeps them. It is made
from its parts, from those counts, or from an ISO 8601 duration, the text it
prints. A month equals thirty days and a day 24 hours, so equal intervals can
differ: they share a key, and a separate test tells them apart. A JSON value is
a container of the server's JSON text, `PgsidJson<T>`: `text` is that text,
exactly, and `value()` parses it with `JSON.parse` on first use.
`value()` returns the parsed value, or the error when the text does not parse
or, for a column with a JSON Schema, when the value does not match it, as a
`QueryValidationError` naming the query and column. A JSON null document is a
container whose value is null, while SQL NULL is `null`. Values to send are
built with `json(value)`, which serializes, or `jsonText(text)`, which sends the
text as written, both exported from `@pgsid/runtime/queryable`; a parameter's
JSON Schema is checked before it is sent.

## Native numbers and typed values

Each integer type, the single-precision real and each identifier number is the
JavaScript number or bigint itself, carrying at compile time a brand named for
its SQL type. A branded value is usable wherever its primitive is, and
arithmetic on it gives a plain number, but no plain number, and no value of
another of these types, passes for it: a smallint is not an integer, an object
identifier is not a transaction identifier. A domain over one of these types has
its brand and the domain's own. Values the server sends carry the brand with no
check.

A value of a branded type is made by the type's constructor, a function called
with the plain number. The call reads the number as the type's input reads its
decimal text and returns a result: the value, or the SQLSTATE and message the
server gives that text, so an integer outside its type's range fails as out of
range and a fraction, NaN or an infinity as invalid input. An identifier number
refuses a negative number, which the server's text input would turn into another
identifier. A real holds the single its number rounds to, and refuses only a
number that rounds to an infinity or, from a nonzero number, to zero. A value
forced into the type by a cast is sent as it is.

What a call returns is a typed value: a frozen object holding the SQL type's
name and the plain value, with no public constructor, so it always holds a valid
value. Every native type but bytea, whose byte array already says its type, has
a constructor; those of the double-precision float and the boolean tag their
value without checking it. Each type also has its NULL, a typed value holding
null and of a class of its own.

The constructors of all the types, native and opaque, are exported from one
module, apart from the package's root. Each is a plain function, and every other
way to make a value, each NULL and each infinity is an export of its own, so a
bundler keeps the code of those a program names and drops the rest. For an input
known to be good, one function, shared by every type and the settings, gives the
value of a result or throws its error.

A query parameter of a native type takes either form, the plain value or the
typed value of its own type, and a nullable one also null or that type's NULL.
A text parameter takes a plain string. A typed value of another type does not
compile.

## Typed text

A row's text is a plain string, and what a function of text answers turns on
more than the string: on the server's encoding, and on the collation. A typed
value of text, varchar, bpchar or name therefore carries both, and its type's
constructor is called with the settings, the string and, where it is not the
database's default, the collation. The server's encoding must be among the
settings, and the call throws without it. A string is refused with the server's
SQLSTATE and message where the server would refuse to read it: one holding
U+0000, a lone surrogate, or a character the server's encoding has no byte for.
A value given no collation has the database's default, with those of its parts
the settings give; a part they lack stops only a function that reads it.

A row's string says nothing of its column's collation, so the generated schema
exports it: beside the types of each table and view is a constant of its name,
holding, for each text column, each column of a domain over text and each array
of either, the collation the catalog gives it, to be passed with the string. The
database's default is exported as the default itself, never as what it was in
the database the migrations ran in. C and POSIX are exported whole, and any
other collation by its name and whether it is deterministic, without the parts
not implemented here, with its schema in the name where that is not the
catalog's own. A composite column has no collation: each of its text fields has
the one its type declares, or the default. The constants are apart from the
evaluator, and a bundler drops those a program does not name.

A name's collation is C, and a string longer than the server's limit on an
identifier is cut as the server cuts it, counting bytes in the server's encoding
and ending at a character. The limit is needed only for a string that may pass
it. A SQL_ASCII server cuts within a character, which leaves bytes no string
holds, and the call throws there.

A typed text given as a parameter is sent as its string. The session it is sent
in decides how the server reads it, whatever encoding the value was made for.

## Numerics

A numeric is an opaque frozen object, exact and keeping its display scale, NaN
and the infinities, with no public constructor and no field to read. One is made
from text, read as the server's numeric input reads it, or from a bigint. Those
and every operation the server can refuse return a result, whose error has the
server's SQLSTATE and message. A JavaScript number is taken only by a
constructor named for doubles, which casts it as the server casts a double, to
fifteen significant digits.

A numeric prints its exact text, a trailing zero included, and converts to the
nearest double as the server's cast does, or to a bigint, which a fraction, NaN
and the infinities refuse. Arithmetic, rounding, equality and order are
PostgreSQL's own: `1.5` and `1.50` are equal, and NaN equals itself and sorts
after every other value. A separate test tells apart equal numerics of different
scales, and a key is the same text for equal ones. The operators throw.

A numeric read from a row keeps the server's text and is read as a number when
something first needs the number; text that is no numeric throws at that point.

A column's precision and scale are no part of a value. The server rounds what
is written to a column of scale 2, so `1.005` comes back as `1.01` and `1.5` as
the equal `1.50`, and refuses a value past the precision.

## UUIDs

A UUID is an opaque object holding the sixteen bytes the server stores. One is
made from text, read as the server's uuid input reads it, or from sixteen bytes,
which it copies. Both return a result. Two more functions generate a random
version 4 UUID and a version 7 one, increasing within one copy.

A UUID gives back its canonical text, a fresh copy of its bytes, and its
version, or null when its variant is not the standard one. The operators throw.
A UUID made by another copy of the runtime package is refused.

## Dates and times of day

A date, a time and a time with time zone are opaque frozen objects holding the
counts the server stores. One is made from its fields, from ISO 8601 text, a
date also from the day a JavaScript date reads in UTC or in the process's zone,
a time from a count of microseconds, and a zoned time from a time and an offset.
Every one returns a result and prints ISO text. The infinite dates are
constants.

Years are astronomical everywhere: 1 BC is year 0. The time 24:00:00 is after
every other, and an offset is in seconds east of UTC. The text is the value's
JSON and its key. Equality and order are the server's, so two zoned times at
different offsets are never equal; the operators throw.

## Network addresses and bit strings

An inet, a cidr, the two MAC addresses, a bit and a varbit are opaque frozen
objects, made with a result from text the server's input reads, or from parts:
an address's bytes and prefix length, a MAC address's bytes, a bit string's
booleans. An inet converts to the network a cidr holds, losing the bits right of
its prefix, and a cidr to an inet. A bit string carries no column length.

Each gives back its parts and its canonical text, which is its JSON and its key,
where a cidr takes an inet's. Equality and order are the server's: addresses by
family, then the bits both prefixes cover, prefix length and address; bit
strings by their bits, then length. The operators throw.

## Geometric shapes

Points, lines, segments, boxes, paths, polygons and circles are opaque frozen
objects made from coordinates or from text as the server reads it. A line, path,
polygon and circle return a result. A box keeps its upper right corner first.
Each gives back its parts and its text, which is its JSON. They have no
equality, order or key, since the server's `=` compares areas or allows a
tolerance, but an identity test.

## Money

A money amount is an opaque frozen count of the currency's smallest unit, made
from a bigint. It has equality, order and a key, and prints the count's digits.
The wire is the server's text, which depends on the locale, so a query exchanges
money only where the connection's `moneyLocale` is `C`; elsewhere it fails with
an error naming the setting, sending nothing. Generation notes each such query;
a cast to numeric avoids it.

## Text search values

A text search vector and a text search query are opaque frozen objects, each made
with a result from text the server's input reads, called with the settings: the
server's encoding decides how the text is stored, and the call throws without
it. A vector gives its lexemes in the server's order, each with its positions and
their weights, and its number of lexemes; a query gives its tree of operators
and lexemes, or null where it is empty. Each prints the server's text, which is
its JSON.

A vector's equality and order are the server's, and it has a key. A query has a
test of identity alone, which compares the trees: the server's equality takes
queries of different weights or prefix marks as equal, and two different trees
can print alike. The operators throw.

A value read from a row keeps the server's text, which is sent back as it came,
and is parsed once, when an operation first needs its parts; text no server
sends throws there, naming the type. It carries the encoding of the connection
it was read through. Where the connection has none, or one whose text beyond
ASCII is not evaluated here, an operation that turns on it throws, and the value
is still printed and sent. So does a comparison of vectors of two different
encodings.

A query made here is sent with the parentheses its tree needs, which the
server's text leaves out: `a & (b & c)` prints as `(a & b) & c` does.

## XML

An XML value is an opaque frozen object, made with a result from text parsed as
a document or as content, by a constructor for each, called with the settings,
which must have the server's encoding. The refusal is the server's, without the
parser's detail. A function apart from the object tells whether it is a
document, as the server's `IS DOCUMENT` does. A program that only reads XML and
sends it back bundles none of the parser.

It holds the text as it was given, which is what is sent. Printing it drops the
parts of an XML declaration the server drops as it prints one, so a value read
back can differ from the one written; that text is its JSON. The server has no
equality for XML, so neither has the value, nor an order or a key: a test of
identity compares the text held. The operators throw.

A session whose `xmloption` is `document` refuses content that is no document
when it reads a parameter. A generated query sends it all the same, and the
server's error comes back as any other does. A check of a table the query writes
that reads the parameter follows the option the settings have: `document`
refuses the content as the server does, before anything is sent, `content` takes
it, and where the option is not known the check is left to the server.

A server's XML library may refuse a document for a byte order mark, or for any
encoding its declaration names but `UTF-8`, `UTF-16`, `ISO-8859-1`, `US-ASCII`
and `ASCII`: it may lack `LATIN1`. Parsing such a document or asking whether a
value is one throws as unanswered, and a check is left to the server. Content
without a DOCTYPE may have either.

## Sending and reading

Parameters are written in forms the server reads identically under every session
setting, such as hexadecimal bytea, the shortest text that reproduces a float,
and quoted array elements. A parameter of the wrong shape, which the declared
types rule out, throws a type error naming it before the server is contacted. A
parameter its type allows that no driver sends, such as a fractional integer,
text holding a lone surrogate, which UTF-8 has no form for, is returned as a
failure instead, and nothing is sent. A typed value is sent as the value it
holds, and its NULL as NULL.

Results are the server's output text, decoded by the shape of the column's
type. Where the server offers more than one output format for a type, as for
bytea and intervals, the decoder reads each format it can read exactly. A
query takes a connection, which knows the session's settings. Dates and
timestamps are read in the ISO date style alone, and where the connection's date
style is another, or is not known, reading one fails with a conversion error
naming the setting instead of being misread; intervals do likewise for the
interval styles without a reader.

## Results

What a caller can expect to fail is returned, never thrown: a query returns `{
ok: true, value }` or `{ ok: false, error }`. The error's `kind` says what
stopped it. `sql` carries the SQLSTATE and message, and the table or domain and
constraint where the server names them, whether the server raised it or the
generated code raised it first by evaluating a CHECK locally; `validation` names
the query and column whose value a JSON Schema rejected; `driver` holds what the
driver threw without a SQLSTATE, such as a lost connection; `conversion` names a
parameter no driver sends, and the CHECK input that read it where a CHECK did. A
query that leaves its statement unsent because the server would fail reading a
parameter, as its type's input or its encoding conversion refuses the value,
returns that `sql` error with the parameter beside it as `parameter`, named as
the query names it, or `$1` where it has no name; only a query that can fail so
declares that result. A constraint's failure, a domain's check or NOT NULL
included, names no parameter. An expression function's error is `sql`, or
`conversion`, when the computed value is not one of the value's type, such as a
NULL where the value cannot be NULL, or a parameter is one no driver sends. What
is thrown is a defect, such as an argument of the wrong shape or server output a
query's decoder cannot read, or an unanswered call of an expression function or
a constructor: PostgreSQL has an answer that cannot be computed here, such as a
MAC address's or interval's text that C libraries read differently. That error
names the function, the reason and the settings.

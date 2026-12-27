# Rust values

Generated Rust is a module tree that a crate mounts wherever it likes: a module
for each schema, holding that schema's enums, composite types, domains and
table rows, and a module beside them giving the values of the PostgreSQL types
no Rust standard type holds whole. Those values are the runtime crate's, which
the crate mounting the tree depends on at the generator's own version;
generation refuses a crate that does not, and the tree compiles against no
other version. Every reference between the generated modules is relative, so
the tree works under any path. Values move through tokio-postgres in the
binary format, which the driver always reads results in. A type generation knows
nothing of, such as an extension's, has a type of its own in its schema's module,
never a string.

## Nullability

A value that can be NULL is an option around its type, and one that cannot is
the type itself. Array elements can always be NULL, so an array gives its
elements as options.

## Dates and times of day

A date is the server's own count of days, so it holds every date the server
does, the two infinities among them as constants. A time is a count of
microseconds from midnight to 24:00:00, and a time with time zone adds its
offset east of UTC, within the bounds the server keeps. The counts are private:
each value is made from its fields, a time also from its count and a zoned one
from a time and an offset, or parsed from ISO 8601 text, the one form the value
displays, and what the server refuses is refused with its SQLSTATE and message.
Years are astronomical, so 1 BC is year 0.

Equality, order and hash are the server's: infinities sort at the ends,
24:00:00 is not midnight, and two zoned times at different offsets are never
equal, even when they name one moment. A key gives the text, the same in every
target. JSON holds the text as a string. Queries move the counts in the binary
format and a CHECK reads them with no text between. The runtime crate's
`chrono` feature, off by default, converts dates, times and timestamps to and
from chrono's types, which have no infinities, fewer years and no 24:00:00, so
those give none.

## Timestamps

A timestamp is a wall-clock reading and a timestamp with time zone an instant,
two types of their own, neither accepted where the other is meant. Each is the
server's own count of microseconds, private, so it holds every value the server
does, the two infinities among them as constants. A timestamp is made from its
seven fields, which it gives back. An instant has no fields, since they would
need a time zone it does not hold; it is made from the microseconds since the
Unix epoch and gives them back, as a numeric, because the last three decades of
the range do not fit 64 bits. Both are parsed from the ISO 8601 text they
display, an instant's with an offset, and what the server refuses is refused
with its SQLSTATE and message. Any other text the server takes for an instant is
read by a separate function that takes the settings, and panics where the text
turns on one that is absent or on the server's clock.

Equality, order, hash, key and JSON are as a date's: the server's order, and the
text.

## Intervals

An interval holds the server's three counts, private: months, days and
microseconds, which stay apart since a month has no fixed number of days and a
day no fixed number of microseconds across a time-zone change. The two
infinities are constants, which the server keeps as the counts at their
extremes, and give no count. An interval is made from its parts, years to
microseconds, which fold into the counts and are refused where the server
refuses them; from the counts, which nothing refuses; or from an ISO 8601
duration, the text it displays, whose fields can each have a sign. No other text
is read, since how the server reads one can depend on the session. It gives back
the counts, and the fields the server prints it by.

Equality, order and hash are the server's, which reckon a month as thirty days
and a day as 24 hours, so intervals that differ can be equal, and an ordered or
hashed set holds one of them. A separate test compares the counts. The key is no
text of the interval, as other types' keys are, but the reckoned time, the same
in every target. JSON holds the text as a string. An interval of microseconds
alone converts to and from chrono's duration under the `chrono` feature; one of
months or days gives none.

## Numerics

A numeric is an opaque value holding the number as the server stores it: every
digit, its display scale, NaN and the two infinities. It is parsed as numeric
input reads text, so it accepts and refuses what the server does and keeps the
scale written, or is made from an integer, or from a double as the server casts
one, to fifteen significant digits. It displays as numeric output writes it,
and converts to the nearest double, or to a 64-bit integer, which a fraction,
NaN and the infinities refuse rather than round. Its arithmetic, rounding,
truncation and sign are PostgreSQL's own, taken from the CHECK evaluator, which
the runtime crate holds. An operation the server refuses, such as a division by
zero, returns the server's error with its SQLSTATE.

Its equality, order and hash follow the server's order too: values equal as
numbers are equal whatever their scales, and NaN equals itself and sorts after
every other value. A separate test tells apart equal numerics of different
scales. Queries move it in the binary format, and a CHECK reads the number it
holds, with no text between. JSON writes the exact text as a string and reads a
string exactly or a number as the double it denotes.

A column's precision and scale are no part of a value. The server rounds what
is written to a column of scale 2, so `1.5` comes back as the equal `1.50`, and
refuses a value past the precision.

## Ranges

A range is an immutable value whose type names its range type, so ranges of two
types over one subtype do not mix. Each range type has an alias, the project's
own in the module of its schema. A range is made from two bounds of the standard
library, or read from its text, in the form the server stores: a range of
integers or dates with its lower bound in it and its upper one not, and one that
no value is in as the empty range. Bounds in the wrong order are refused with
the server's SQLSTATE and message. A multirange holds its ranges sorted and
joined. Equality, order, hash and key are the server's, and a range type whose
order only the server has offers none of them.

tokio-postgres knows a multirange type a schema declares only by its name,
without its subtype, so a value of one moves through the client, which looks the
subtype up the first time its types lack it, wherever such a value is read or
written.

## Composites

A value of a composite type, or of a relation's row type, is immutable. Its
constructor takes every field by name and holds what the server stores of them, or gives
the server's refusal: a value too long for its field, or a NULL a field's domain
does not take. An accessor gives each field. A composite whose fields have the
server's equality has it too, with a hash and a key, and its order likewise.

## Geometric shapes

Points, lines, segments, boxes, paths, polygons and circles are types of their
own with private fields. Each is made from its parts or parsed from text as the
server's input reads it, and displays the server's text, which is its JSON. What
the server's input refuses, such as a line whose A and B are both zero, a path
or polygon without points or a circle of negative radius, is refused with its
SQLSTATE and message, and a box keeps its upper right corner first. The server's
own functions can compute a circle of negative radius; it is read, and refused
when sent, as the server refuses it. Parsing panics on hexadecimal coordinates
and on a NaN with a sign or a payload, which C libraries read differently.

The server's `=` on them compares areas or lengths, or allows a tolerance, so
they have no equality, order, hash or key, and neither has a struct that holds
one. A test of identity compares the coordinates bit for bit, taking every NaN
as one. The box is named as the server names it; generated code names the
standard library's box by its path.

## Identifiers and positions

A UUID is a type of its own around its sixteen bytes, kept in a private field.
It is parsed from text as the server's uuid input reads it, refusing what the
server refuses with the server's SQLSTATE and message, or made from sixteen
bytes, and it gives back its bytes, its canonical text and its version, which a
variant other than the standard one leaves absent. It generates random version
4 UUIDs and version 7 ones, whose leading bits are the Unix time in
milliseconds followed by the fraction of the millisecond, kept increasing
within one process. It is sent and read in the binary format as its sixteen
bytes, a CHECK reads those bytes with no text between, and an optional feature
converts it to and from the uuid crate's type. The integer types, the two floats, booleans, the
four text types and bytea are Rust's own integers, floats, booleans, strings and
byte vectors. Object, transaction and command identifiers and the full
transaction identifier with its epoch are each a type of their own around its
unsigned number, kept in a private field, so one cannot be passed for another
though they share a width. Each is made from any number of its width and gives
the number back, prints the decimal digits the server prints, and is sent and
read in the binary format as its unsigned bytes. A row's physical position, a
write-ahead log position, a visibility snapshot, the single-byte char, a
cursor's name, the catalogs' vectors, a jsonpath and an ACL item are each a type
of their own. A value of an OID alias type, such as a table reference, holds the
object identifier or a name, and one read holds the identifier, since the binary
format carries no name.

## Money

A money amount is a type around the 64-bit count of the currency's smallest unit
the server stores, in a private field. Any count makes one. It gives the count
back and displays its digits, which are also its key and its JSON string, never
the server's text: that depends on the session's monetary locale, and so does
the number of fraction digits, so an amount is no decimal without a cast to
numeric in the query. Equality, order and hash are the count's, as the server's
are. The binary format moves the count under any locale.

## Network addresses and bit strings

An inet, a cidr, the two MAC addresses, a bit and a varbit are types of their own
with private fields. Each is parsed from text as the server's input reads it, or
made from its parts: an address's bytes and its prefix length, a MAC address's
bytes, a bit string's booleans; an inet also from a standard library address.
What the server refuses is refused with its SQLSTATE and message, a cidr with
bits right of its prefix among it. An inet converts to the network a cidr holds,
losing the bits right of its prefix, and a cidr to an inet. A bit string carries
no column length, which the server applies when it is written. Parsing a MAC
address or an interval panics on the rare text that C libraries read differently,
since only the server can answer it.

Each displays the server's canonical text, which is its JSON and its key, where
a cidr takes an inet's. Equality, order and hash are the server's: addresses by
family, then the bits both prefixes cover, prefix length and address; bit
strings by their bits, then length. All move in the binary format, and a CHECK
reads them with no text between.

## Text for functions

A row's text is a plain string, and so is a parameter's. What a function of text
answers turns on more than the string, so text, varchar, bpchar and name each
have a type for a function's arguments, holding the string with the server's
encoding and a collation in private fields. Its constructors take the settings
and the string, one of them a collation too. The server's encoding must be among
the settings, and a constructor panics without it. A string is refused with the
server's SQLSTATE and message where the server would refuse to read it: one
holding U+0000, or a character the server's encoding has no byte for. A value
given no collation has the database's default, with those of its parts the
settings give; a part they lack stops only a function that reads it. The types
have no equality or order of their own, which are the collation's.

A row's string says nothing of its column's collation, so a table's struct has
an associated function for each text column, each column of a domain over text
and each array of either, giving the collation the catalog gives it, to be
passed with the string. The database's default is given as the default itself,
never as what it was in the database the migrations ran in; a value made with
it takes its parts from the settings, as one given no collation does. C and
POSIX are given whole, and any other collation by its name and whether it is
deterministic, and by its order where that is the C library's or the builtin
provider's, with its schema in the name where that is not the catalog's own. A composite column has none: each of
its text fields has the collation its type declares, or the default.

A name's collation is C, and a string longer than the server's limit on an
identifier is cut as the server cuts it, counting bytes in the server's encoding
and ending at a character. The limit is needed only for a string that may pass
it. A SQL_ASCII server cuts within a character, which leaves bytes no string
holds, and the constructor panics there.

## Text search values

A text search vector and a text search query are types of their own with private
fields. Each is parsed from text as the server's input reads it, under settings
that must have the server's encoding, or the call panics; what the server
refuses is refused with its SQLSTATE and message. A vector gives its lexemes in
the server's order, each with its positions and their weights, and its number of
lexemes; a query gives its tree of operators and lexemes, none where it is
empty. Each displays the server's text, which is its JSON.

A vector's equality, order and hash are the server's, and it has a key. A query
has a test of identity alone, which compares the trees: the server's equality
takes queries of different weights or prefix marks as equal, and two different
trees can print alike. A struct that holds a query has no equality.

A value read keeps the bytes the server sent, which are sent back as they came,
and is parsed once, when an operation first needs its parts; bytes no server
sends panic there, naming the type. A value a generated query or a table's row
reads carries the encoding of its server; one read from a bare row has none
until the client gives it. Where the encoding is not known, or its text beyond
ASCII is not evaluated here, an operation that turns on it panics, and the value
is still sent. So does a comparison of vectors of two different encodings.

## XML

An XML value is a type of its own with private fields, parsed from text as a
document or as content by a constructor for each, under settings that must have
the server's encoding. The refusal is the server's, without the parser's detail.
It tells whether it is a document, as the server's `IS DOCUMENT` does.

It holds the text as it was given, which is what is sent. Displaying it drops
the parts of an XML declaration the server drops as it prints one, so a value
read back can differ from the one written; that text is its JSON. The server has
no equality for XML, so the type has no equality, order, hash or key, and
neither has a struct that holds one: a test of identity compares the text held.

The library's client sends a parameter that is an XML value, or a domain over
XML, as text, whose declaration may name any encoding. An array, a composite, a
binary copy or a call to the driver's own client sends the binary format, which
the server reads in the encoding the declaration names, UTF-8 where it names
none. The value is written in that encoding: UTF-8 and LATIN1 under any name the
server has for them, and any other encoding the server converts from, for ASCII
text alone. Everything else is an error that names the encoding, among it LATIN1
beyond ASCII where the encoding the value carries is not known or is SQL_ASCII.
A text parameter cast to XML, or to an array of it, takes those too.

A session whose `xmloption` is `document` refuses content that is no document
when it reads a parameter. A generated query sends it all the same, and the
server's error comes back as any other does. A check of a table the query writes
that reads the parameter follows the option the settings have: `document`
refuses the content as the server does, before anything is sent, `content` takes
it, and where the option is not known the check is left to the server.

A server's XML library may refuse a document for a byte order mark, or for any
encoding its declaration names but `UTF-8`, `UTF-16`, `ISO-8859-1`, `US-ASCII`
and `ASCII`: it may lack `LATIN1`. Parsing such a document or asking whether a
value is one panics as unanswered, and a check is left to the server. Content
without a DOCTYPE may have either.

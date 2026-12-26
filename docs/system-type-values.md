# Values of the server's own types

Some types describe the server itself: a position in the write-ahead log, the
place of a row, a visibility snapshot, the single-byte char, a cursor's name,
the catalogs' vectors, a JSON path, an access privilege and the aliases of an
object identifier. Each target has a type of its own for each, whose fields
nothing outside its package reaches, so a value of one is never taken for text
or for a value of another. All print the text the server prints, which is also
their JSON, but a vector's JSON is a list of its numbers.
Go and Rust read that JSON back, but for a path and an access privilege, whose
reading turns on the server's encoding.

## Making a value

A constructor reads a text as the type's input does and refuses what the server
refuses, with its SQLSTATE and message. A log position is made from its 64-bit
number too, a row's place from a block and an offset, a single-byte char from
its byte, a vector from its numbers and a cursor's name from any text.

Some texts read differently from server to server, so their constructors take
the server's settings and answer as unanswered where a setting they need is not
known. A row's place needs the width of the C library's long, which decides what
a block number past its range becomes. A part of one without a digit is never
answered, since C libraries differ. An object identifier in a vector is read as
one alone is. A single-byte char beyond ASCII is the first byte of the server's
encoding. A path needs that encoding for the length of its text and the case of
its letters. One is never answered where its regular expression has a character
beyond ASCII that the character type gives a meaning: any in expanded syntax,
and one after an opening brace.

## Comparing

Log positions, row places, single-byte chars and both vectors compare as the
server compares them and have a key, which is their text. A vector of smallints
is ordered by its elements and then its length, and a vector of object
identifiers by its length first. The server has no equality for the others, so
the targets have none: they have a test of identity, which compares what two
values hold.

## What only the server knows

An alias, such as a table or a type reference, holds an object identifier or a
name, never both. The server alone knows which object a name is of, by its
catalog and the session's search path. So a name is sent as it was given, and a
CHECK that needs the object is left to the server, except that a name no object
can have fails it with the server's error. An alias that holds an object
identifier decides its checks.

The server sends an alias as a name in text and as an object identifier in
binary. TypeScript and Go read text, so what they read holds a name, or an
object identifier where no object has it. Rust reads binary and always holds an
object identifier.

An access privilege names roles, which the catalog holds, so its constructor
keeps any text and never refuses one. A CHECK reads a privilege granted to
everyone by the default grantor and leaves one that names a role to the server.

## Reading lazily

A path, a snapshot and an access privilege are kept as they were read, and are
parsed when an operation first needs their parts. A program that reads such a
value and sends it on holds no parser of it. A kept path that is no path fails
there, naming its type, and is still printed and sent.

## On the wire

TypeScript exchanges text. Go sends and reads text wherever a format may be
chosen, and Rust sends and reads binary. A few values have no binary form. The
server's binary input refuses an empty vector and has no input at all for an
access privilege, and an alias that holds a name can be sent only as text. Alone
in a parameter, or as the value of a domain there, each of them is sent as text by
every target.

Inside an array, a record or a range the whole value takes one format:

- TypeScript and Go send the container as text, which carries every value.
- Rust sends it in binary. An empty vector or an alias by name inside fails
  before anything is sent, and the error names the type. A query with a
  parameter that holds a container of access privileges is refused when it is
  generated.
- Go's COPY is binary. A row with an access privilege, an alias by name or an
  empty vector fails with an error that names the type.

The server cannot write an access privilege in binary either, so a Rust query
with a column of one is refused when it is generated; selecting its text is
allowed.

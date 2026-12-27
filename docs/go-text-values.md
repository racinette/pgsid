# Go text values

Some PostgreSQL values are text, or are read from a text whose meaning turns on
the server's encoding. The plain ones are Go strings; the others are types of
the runtime package, which carry that encoding.

## Text values

The server's own types, such as log positions, row places, ACL items and the
catalogs' vectors, are structs with unexported fields. The zero value of each is
the zero position or place, the empty vector or name, or the object identifier
0; that of a snapshot is no value, and sending one gives the error the server's
input raises. `==` compiles on a log position, a row's place and a single-byte
char alone.

## Text search values

A text search vector and a text search query are structs with unexported fields,
whose zero values are the empty ones. Each is parsed from text as the server's
input reads it, under settings that must have the server's encoding, or the call
panics; what the server refuses is returned as an error with its SQLSTATE and
message, and a form of each panics instead. A vector gives its lexemes in the
server's order, each with its positions and their weights, and its number of
lexemes; a query gives its tree of operators and lexemes, none where it is empty.
Each prints the server's text, which is its JSON.

`==` does not compile on them. A vector's equality and order are methods and
give the server's answer, and it has a key. A query has a test of identity
alone, which compares the trees: the server's equality takes queries of
different weights or prefix marks as equal, and two different trees can print
alike.

A value read keeps the bytes the server sent, which are sent back as they came,
and is parsed once, when an operation first needs its parts; bytes no server
sends panic there, naming the type. A vector moves in binary and a query as
text. Each carries the encoding of the connection it was read through. Where
that is not known, or its text beyond ASCII is not evaluated here, an operation
that turns on it panics, and the value is still printed and sent. So does a
comparison of vectors of two different encodings. A connection made with its
settings gives its codecs the encoding, and a generated query gives it to what
it reads through a pool.

A query made here is sent with the parentheses its tree needs, which the
server's text leaves out: `a & (b & c)` prints as `(a & b) & c` does.

## XML

An XML value is a struct with unexported fields, parsed from text as a document
or as content by a function for each, under settings that must have the server's
encoding. The refusal is the server's, without the parser's detail. It tells
whether it is a document, as the server's `IS DOCUMENT` does. The zero value is
the empty content.

It holds the text as it was given, which is what is sent. Printing it drops the
parts of an XML declaration the server drops as it prints one, so a value read
back can differ from the one written; that text is its JSON. The server has no
equality for XML, so `==` does not compile and there is no equality, order or
key: a test of identity compares the text held.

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

A value is sent as text, alone and in any container, and its declaration may
name any encoding. The driver's copy sends the binary format instead, which the
server reads in the encoding the declaration names, UTF-8 where it names none.
The value is written in that encoding: UTF-8 and LATIN1 under any name the server
has for them, and any other encoding the server converts from, for ASCII text
alone. Everything else is an error that names the encoding, among it LATIN1
beyond ASCII to a server of SQL_ASCII or of an encoding that is not known. A
string or bytes copied to an XML column are written the same way.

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
deterministic, and by its order where that is the C library's or the builtin
provider's, with its schema in the name where that is not the catalog's own. A composite column has none: each of
its text fields has the collation its type declares, or the default.

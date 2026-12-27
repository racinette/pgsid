# Rust containers and schema types

Generated Rust gives a type to each array, JSON document, enum, composite type,
domain and table of a database, built from the values of the types they hold.

## Arrays

An array has the number of dimensions its column declares, one unless the
column's dimensions mapping declares another, and is never read for it from
the value. Every count is one type, generic over its elements and that number.
Several declared counts are an enum with a variant for the array of each count,
shared by every column that declares the same counts. An array the server
returns with another count fails to read, naming the dimensions mapping. The
empty array reads as the variant of the lowest declared count.

Each enum, domain, composite type and table has what an array needs of its
elements, so an array of them prints itself and tells its values apart.

## JSON documents

A json and a jsonb value are types of their own, `Json<T>` and `Jsonb<T>`, whose
parameter is the Rust type the document decodes into with serde, any JSON value
by default. A value is made of one serde writes, or parsed from text as the
server's input reads it, both under settings that must have the server's
encoding, or the call panics. What the server refuses is refused with its
SQLSTATE and message, without the parser's detail. A value with no document,
such as a number that is not finite or a map whose key is no string, is refused
with `22023`. SQL NULL is the absent option around the value; the JSON null
document is a value.

A document only the server can decide panics: one nested deeper than 500 levels,
whose reading its stack decides; under another encoding than `UTF8`, jsonb text
with an escape beyond ASCII; and under `LATIN1`, a jsonb object with a key
beyond ASCII beside another.

The text of a json value is the document exactly as written, and that of jsonb
the one form the server prints; displaying a value gives it, and serde writes a
value as its document. A value read keeps the text it came as, which is sent
back unread, and a decoding error belongs to the code that asks for the value.
Text the server sent that is no document panics where an operation or a check
needs the document.

A jsonb's equality is the server's, which compares a number by its value and
keys in any order; its hash agrees, and its key is a string equal values share.
A json has none of these, as the server has none for it, and neither has a
struct that holds one: a test of identity compares the texts of either type.
There is no order, which reads the database's default collation. A value a
generated query or a table's row reads carries the encoding of its server, and a
jsonb the database's default collation; comparing values of two encodings
panics.

## Enums, composite types and domains

A PostgreSQL enum is a Rust enum with one variant for each label, matched to the
server's type by its schema and name, whatever labels the type has there. A
composite type is a struct made by its constructor and read by accessors. A
domain is a struct around a value of its base type, made by a constructor that
checks what the server would and usable as the base wherever a reference to one
is taken. The server describes a parameter as the domain but a result column as
its base type, so it is read and sent as either; a domain declared over another
holds a value of that one.

## Literal sets

A text or integer column whose stored rows' CHECKs admit only some literals is
an enum of them, named after its table and column, and a domain whose CHECKs
admit only some literals is an enum instead. Each variant holds one
admitted value, which it reads and writes as the base type, and a value outside
the set fails to read rather than become a variant no CHECK allows. Two columns
with one list have two types. A text from outside is parsed, or read by serde;
one outside the set is refused with the SQLSTATE of a CHECK, naming the column.

## Table rows

Each table is a struct with one field for each column, optional where the
column can hold NULL, and reads itself from a result row by column name.

Such a struct is comparable where every type it holds has an equality; one that
holds a type without one, such as a query or XML, is compared field by field.

# JSON values in TypeScript

A json value and a jsonb value are opaque frozen objects of a class each,
`pg.Json<T>` and `pg.Jsonb<T>`, so neither passes for the other. The type
parameter is what the document decodes into: the type of the column's JSON
Schema, or any JSON value.

## Making one

`pg.json` and `pg.jsonb` take a JavaScript value, which `JSON.stringify` writes;
`pg.parseJson` and `pg.parseJsonb` take text, read as the server's input reads
it. Each is called with the settings and gives a result. Without the server's
encoding in the settings the call throws.

What the server refuses is refused with its SQLSTATE and message, without the
parser's detail: text that is no document, a character the server's encoding
lacks, and for jsonb the character U+0000 and half of a surrogate pair. A
JavaScript value with no document is refused with `22023`: `undefined`, a
function, a bigint, a cycle, and what `JSON.stringify` would write as null
without a word, a number that is not finite or an array element that is
undefined. An object's property that is undefined is left out.

Some documents throw as unanswered, since only the server can tell what it makes
of them. Its stack decides whether it reads a document nested deeper than 500
levels. Under another encoding than `UTF8`, `pg.parseJsonb` does not decide an
escape beyond ASCII, and under `LATIN1` the keys of a jsonb object lie in an
order of their own once one of them is beyond ASCII.

## Reading one

A value read from a row keeps the server's text, and one made here the text it
is sent as. A json value's text is exactly what was written: its spaces, the
order of its keys, a key given twice. That of jsonb is the one form the server
prints, so it is the same before the value is sent and after it is read back,
and keeps every digit of a number. Printing a value gives the text.

`value()` decodes the text with `JSON.parse` on first use and gives a result:
the document, or the error where the text does not parse or, for a column with a
JSON Schema, where the document breaks it. The error then is a
`QueryValidationError` naming the query and column. In JSON a value is its
document.

Reading a value and sending it to another query parses nothing. A text the
server sent that is no document is kept, printed and sent as it came; `value()`
gives its error, and a comparison, a key or a check throws, naming the type. A
program that only reads values, decodes them and sends them back bundles none of
the parser that makes them.

## Comparing

`pg.jsonbEquals` is the server's equality: a number is compared by its value, so
`1.0` equals `1.00`, and keys in any order. `pg.jsonbKey` gives a string two
values share exactly when they are equal, for a Map or a Set. Both are functions
apart from the class, since they bring the parser. `isIdentical` compares the
texts of two values, and is the only comparison json has, since the server has
none for it. There is no order, which reads the database's default collation,
and the operators throw.

A value carries the encoding of the connection it was read through or of the
settings it was made with, and a jsonb the database's default collation.
Comparing values of two different encodings throws.

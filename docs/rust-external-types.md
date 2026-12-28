# Rust values of other types

A database has base types that generation knows nothing of beside their names:
those of extensions, those a project makes with CREATE TYPE, and a few the
server keeps for itself, such as its stored expressions. An extension that is
declared by a stub has its types here like any other. Each has a type of its
own, in the module of its schema or, for the server's own, in the runtime crate,
so a value of one is no string and no value of another.

## What a value is

A value holds the bytes the server sent for it, in private fields. The server
alone makes one: there is no constructor, since only the type's input function
tells which texts it takes and what it makes of them. A value is sent back as the
bytes it was read as, and gives them to a program that knows the type's binary
form.

It has no text here, since the driver reads the binary format, so it is neither
displayed nor serialized: its debug form gives the bytes. A query that casts the
column to text gives the text.

The type's operators are the server's, so there is no equality, order or hash,
and a struct that holds one has none either. A test of identity tells whether the
server sent the same bytes for two values. It is not the type's equality, which
can hold of values of other bytes, as a case-insensitive text's does.

## Making a value in a query

A text becomes a value where a query casts it:

```sql
INSERT INTO places (path) VALUES ($1::text::public.ltree);
```

The parameter is then a text, and the server answers for it. A list of texts is
cast to an array of the type, and a row takes the cast in its field. Generation
reports each such type a schema or a query uses, once, with its cast. The
server's own few refuse every text, so theirs come from a query's result alone.

## Types without a binary form

Some types have no output in the binary format, which the driver reads every
column in. A query that reads one, itself or in an array, a composite, a range or
a domain, is refused at generation, naming the column, the type and the cast to
text that reads it. So is a query with a parameter of one, whose text is sent and
cast instead. The type is still declared, for the tables and the types that name
it.

## What holds one

An array, a composite, a range and a domain hold such a value like any other,
and one is made of values the server sent. A container that holds one is neither
read from text nor displayed nor serialized, and has identity alone. A range over
the type is checked by the server alone. A domain over it has a constructor, which
takes a value of the type, only where the domain adds neither a check nor a type
modifier; any other is left to the server, as is each check of a table that reads
such a column.

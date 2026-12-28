# Go values of other types

A database has base types that generation knows nothing of beside their names:
those of extensions, those a project makes with CREATE TYPE, and a few the
server keeps for itself, such as its stored expressions. An extension that is
declared by a stub has its types here like any other. Each has a type of its
own, in the package of its schema or, for the server's own, in the runtime
package, so a value of one is no string and no value of another.

A mapping of the SQL type or of a column in the configuration comes first, and
the type mapped to is then the project's to make and to compare.

## What a value is

A value is a struct holding the text the server gave for it, unexported. The
server alone makes one: there is no constructor, since only the type's input
function tells which texts it takes and what it makes of them. A value is sent
back as the text it was read as. The zero value is none, and is refused wherever
one is sent or held.

It gives its text, which is what it prints and its JSON string. The text may
turn on the session's settings, as the type's output function has it. Nothing
reads a value back from JSON.

The type's operators are the server's, so `==` does not compile. A test of
identity tells whether the server gave the same text for two values. It is not
the type's equality, which can hold of two texts, as a case-insensitive text's
does.

## Making a value in a query

A text becomes a value where a query casts it:

```sql
INSERT INTO places (path) VALUES ($1::text::public.ltree);
```

The parameter is then a text, and the server answers for it. A list of texts is
cast to an array of the type, and a row takes the cast in its field. Generation
reports each such type a schema or a query uses, once, with its cast. The
server's own few refuse every text, so theirs come from a query's result alone.

## What holds one

An array, a composite, a range and a domain hold such a value like any other,
and one is made of values the server sent. Text is not read as a container that
holds one, and a container that does has identity alone. A range over the type
is checked by the server alone. A domain over it has a constructor, which takes a
value of the type, only where the domain adds neither a check nor a type
modifier; any other is left to the server, as is each check of a table that reads
such a column.

The driver knows none of these types, so the generated registration gives it
each as one that travels as text.

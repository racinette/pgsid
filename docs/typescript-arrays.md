# TypeScript arrays

An array in generated TypeScript is a frozen value of one class, typed by its
elements and by its number of dimensions, `PgArray<Int4, 1>` for a plain
`integer[]`. PostgreSQL's declaration of an array fixes no number of dimensions,
so generated types take one unless the column or an entry declares another; where
several are declared, the type is the union of the class at each count, which
the value's own count tells apart. An empty array has no dimensions, whatever is
declared.

## Reading an array

A value gives its elements as a new list, nested as deep as it has dimensions,
in which `null` is a NULL element. Bytes are copied going in and coming out, so
changing them changes no array. Its dimensions are each a lower bound and a
length: a server array may start at any subscript, and the bound it starts at is
kept from reading to sending. An element is read at PostgreSQL's own subscripts,
counted from the lower bounds, and a subscript outside the array gives `null`,
as the server's NULL. Lists count from zero.

The text of an array is PostgreSQL's array syntax over the canonical text of
each element, so it turns on no setting of a session, and JSON holds an array as
that text.

A query reads no more of an array than its number of dimensions. The elements
are read when one is first asked for, and an array passed on untouched is sent
as the text it arrived in. An array of a type whose text a setting of the
session changes, such as a date or an amount of money, is read at once instead,
so a style that is not read here is still the query's own error, and it is
written anew. Text no server sends fails where it is first read.

## Making an array

An array is made of the constant of its element type and a list, nested as deep
as the array is to have dimensions. Every built-in type has a constant, and each
schema's generated module has one for each of the project's enums, domains,
composites and ranges. A type generation knows nothing of, such as an extension's,
has one too, whose elements are values the server sent, and such an array is not
read from text.

The element type checks each element as the type's own constructor does: a
number out of range is refused with the SQLSTATE and message the server gives,
returned as a result. The elements of a domain are values its constructor made,
and only a NULL is held against its constraints here. An
array of a native type takes plain numbers, not typed values. Lists of one depth
whose lengths differ are refused as the server refuses them, and so is an array
past the server's limits on dimensions and size.

A second constructor takes the dimensions, each with its lower bound, and a flat
list, whose last dimension varies fastest. A third reads PostgreSQL's array
syntax under the settings, each element by its type's own reader. It needs to
know whether the session reads an unquoted NULL as a NULL element only where the
text has one.

The settings come first where an element type reads one. An array of text needs
them: it holds the server's encoding and one collation for all its elements, the
database's default unless another is given.

## Comparing arrays

Equality, order and a key for a map are functions that take the element type,
which must have PostgreSQL's operators: comparing arrays of points does not
compile. Equality compares dimensions and lower bounds as well as elements, and
two NULL elements are equal. Order goes element by element, a NULL one last,
then by the number of elements and the dimensions. Two arrays share a key
exactly where they are equal. Identity is a method of every array instead, and
tells apart elements that are equal but not the same, such as 1.0 and 1.00.

An array read from a text column carries that column's collation. One computed
by a query carries none, since the catalog does not tell it, and comparing it
throws. So do arrays of two encodings, a collation that is not deterministic,
and an order under a collation whose order is not implemented; arrays of two
collations other than the default fail with the server's own error.

These functions load the evaluator, and a program that only reads, sends and
lists arrays bundles none of it.

## Sending and checking

An array a query sends must have a declared number of dimensions or none.
Anything else, a list included, is an argument of the wrong shape. An array
holding a NULL is refused before anything is sent where the session does not
read NULL as a NULL element, or is not known to: the server would read the text
NULL.

A CHECK reads the array's own dimensions and elements. The evaluator's form of
an array is made once and kept with the value for the settings it was read
under, so checking a value again converts nothing, unless its elements hold a
domain's, whose constraints are evaluated each time.

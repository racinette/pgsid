# Go arrays

An array in generated Go is an immutable value of one of six types, one for each
number of dimensions, generic over its elements: a plain `integer[]` is
`pgsid.Array1[int32]`. PostgreSQL's declaration of an array fixes no number of
dimensions, so generated types take one unless a mapping or an entry declares
another. Where several are declared, the type is a sealed interface the array of
each count implements, so an array of any other count, or of other elements,
does not compile. The zero value is the empty array, which has no dimensions
whatever is declared, and which reads as the array of the lowest count.

## Reading an array

A value gives its elements as a new list, nested as deep as it has dimensions,
each in the null wrapper. Its dimensions are each a lower bound and a length: a
server array may start at any subscript, and the bound it starts at is kept from
reading to sending. An element is read at PostgreSQL's own subscripts, counted
from the lower bounds, and a subscript outside the array gives NULL, as the
server does. The list counts from zero. A byte slice among the elements is a
copy, so changing one changes no array.

The text of an array is PostgreSQL's array syntax over the canonical text of
each element, so it turns on no setting of a session. JSON holds an array as
that text.

A query reads no more of an array than its number of dimensions. The elements
are read when one is first asked for, by one goroutine where several ask, and an
array passed on untouched is sent as the bytes it arrived in where the format is
the same. An array of a type whose text a setting of the session changes, such
as an interval that arrives as text, is read at once instead, and so is one
whose elements may be labels an enum was given later. Bytes no server sends
panic where they are first read.

## Making an array

An array is made of a slice of wrapped elements, nested as deep as the array is
to have dimensions, and one of a single dimension also of a plain slice of
values. Another constructor takes the dimensions, each with its lower bound, and
a flat slice, whose last dimension varies fastest. What the server refuses is
returned as an error with its SQLSTATE and message, and a form of each panics
instead: slices of one depth whose lengths differ, an array past the server's
limits on dimensions and size, and a NULL of a domain that holds none. The zero
value of an enum, which is no label, is returned as an error too, without a
SQLSTATE since the server never sees it. A constraint of a domain is checked on a value by the CHECK of
a query rather than here. A domain that is an alias of its value's type cannot
be told from that type, so nothing of the domain is checked in an array.

A third constructor reads PostgreSQL's array syntax under the settings, each
element by its type's own reader, the constraints of its domain included. It
panics on a NULL without quotes where the settings do not say whether the
session reads one as a NULL element.

An array of text needs the settings: it holds the server's encoding and one
collation for all its elements, the database's default unless another is given,
and refuses a string the server's encoding cannot hold. Go has one string type,
so the arrays of `varchar`, `bpchar` and `name` have constructors of their own.
A domain over text brings its own text type and collation. A column's type
modifier is not applied: the server applies it, and so does a CHECK. That of a
domain is applied to an element read from text, before the domain's constraints,
and is not to one given as a value.

## Comparing arrays

Equality, order and a key for a map are methods, and `==` does not compile. Each
returns an error as well, the one the server gives an array whose elements have
no such operator, such as points. Equality compares dimensions and lower bounds
as well as elements, and two NULL elements are equal. Order goes element by
element, a NULL one last, then by the number of elements and the dimensions. Two
arrays share a key exactly where they are equal, and the key is the same in
every target. A test of identity is there for every array, and tells apart
elements that are equal but not the same, such as 1.0 and 1.00.

An array read from a text column carries that column's collation. One computed
by a query carries none, since the catalog does not tell it, and comparing it
panics. So does comparing arrays of two encodings or of two collations other
than the default, under a collation that is not deterministic, or in order under
a collation whose order is not implemented. Ranges whose order is not
implemented are not compared in an array, nor are composites that hold a value
of a mapped type, and doing so panics too; arrays of them have only identity.

## Sending and checking

An array moves in the binary format, through a codec that generated queries
register on a connection. One whose elements have no binary form, such as
`aclitem`, is sent as text, as every array is over the simple protocol. The
server reads NULL in that text as an element only under a setting, so an array
holding a NULL is refused, with an error naming `arrayNulls`, where the setting
is off or not known. Copying rows into a table takes the binary format alone,
and fails with an error naming a type that has none.

A CHECK reads the array's own dimensions and elements. The evaluator's form of
an array is made once and kept with the value for the settings it was read
under, so checking a value again converts nothing, unless its elements hold a
domain's, whose constraints are evaluated each time.

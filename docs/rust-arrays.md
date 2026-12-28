# Rust arrays

An array in generated Rust is an immutable value of one type, generic over its
elements and its number of dimensions: a plain `integer[]` is `PgArray<i32, 1>`.
PostgreSQL's declaration of an array fixes no number of dimensions, so generated
types take one unless the column or an entry declares another. Where several are
declared, the type is an enum with a variant for the array of each count. An
empty array has no dimensions, whatever is declared, and reads as the variant of
the lowest count.

## Reading an array

A value gives its elements as a new list, nested as deep as it has dimensions,
in which `None` is a NULL element. Its dimensions are each a lower bound and a
length: a server array may start at any subscript, and the bound it starts at is
kept from reading to sending. An element is read at PostgreSQL's own subscripts,
counted from the lower bounds, and a subscript outside the array gives `None`,
as the server's NULL. The list counts from zero.

The text of an array is PostgreSQL's array syntax over the canonical text of
each element, so it turns on no setting of a session. JSON holds an array as
that text, and it is what the debug form shows.

A query reads no more of an array than its number of dimensions, except where the
server may hold an element its type cannot, such as an enum's later label: such
an array is read whole. The elements are otherwise read when one is first asked
for, and an array passed on untouched is sent
as the bytes it arrived in. Bytes no server sends panic where they are first
read.

## Making an array

An array is made of a vector of options, nested as deep as the array is to have
dimensions, and one of a single dimension also of a plain vector of values.
Every element is already a value of its type, so nothing of it is checked but a
NULL, which a domain that holds none refuses with the server's SQLSTATE and
message. Vectors of one depth whose lengths differ are refused as the server
refuses them, and so is an array past the server's limits on dimensions and
size.

A second constructor takes the dimensions, each with its lower bound, and a flat
vector, whose last dimension varies fastest. A third reads PostgreSQL's array
syntax under the settings, each element by its type's own reader. It panics on a
NULL without quotes where the settings do not say whether the session reads one
as a NULL element.

An array of text is made by constructors of its own, one for each text type,
which take the settings. It holds the server's encoding and one collation for
all its elements, the database's default unless another is given, and refuses a
string the server's encoding cannot hold. A domain over text brings its own text
type and collation. A column's type modifier is not applied: the server applies
it, and so does a CHECK.

## Comparing arrays

Equality, order, hash and a key are there where the element type has the
server's own: comparing arrays of points does not compile. Equality compares
dimensions and lower bounds as well as elements, and two NULL elements are
equal. Order goes element by element, a NULL one last, then by the number of
elements and the dimensions. Two arrays share a key exactly where they are
equal, and the key is the same in every target. A test of identity is there for
every array, and tells apart elements that are equal but not the same, such as
1.0 and 1.00.

An array read from a text column carries that column's collation. One computed
by a query carries none, since the catalog does not tell it, and comparing it
panics. So does comparing arrays of two encodings or of two collations other
than the default, under a collation that is not deterministic, or in order under
a collation whose order is not implemented. Ranges whose order only the server
has have no equality in an array, so arrays of them have only identity.

## Sending and checking

An array moves in the binary format. A type that has no binary form, such as
`aclitem`, is an error that names it, inside an array of any depth. An array of
one element type is sent only to a parameter of that type.

A CHECK reads the array's own dimensions and elements. The evaluator's form of
an array is made once and kept with the value for the settings it was read
under, so checking a value again converts nothing. A value of a domain within it
is one its constructor or the server made, and its constraints are not evaluated
again.

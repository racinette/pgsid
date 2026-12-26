# Go composites

A value of a composite type is a struct whose fields are unexported. Its type's
constructor makes it, an accessor for each field gives the value in the null
wrapper, and nothing changes it: a byte slice an accessor gives is a copy. Two
composite types of the same fields are two types, and a struct literal of one
that names a field does not compile. A value of a domain over a composite type
gives the composite, which gives its fields.

Every table, view and materialized view has a row type too, which is a composite
type like any other, in the package of its schema. It is named after the
relation, with an ending of its own, since the relation's name is that of the
struct of its rows. A query gives a value of it where it uses a whole row as one
value. The two structs are not the same: the server applies the columns' type
modifiers to a row type and none of the relation's constraints, so every field
of it may be NULL.

## Making a composite

The constructor takes the fields by name, in a struct of its own that is named
after the type with `Fields` behind. Each is in the null wrapper, and one that is
left out is NULL, since Go gives it the wrapper's zero value: a column added to a
relation later is NULL in what older code makes, and nothing says so. A type
without fields has a constructor without them.

The constructor brings each field to the form the server stores: text wider than
its field's limit and a number past its precision are refused, a fraction is
rounded to the field's scale, text of a fixed width is padded, and so are the
elements of an array. A NULL for a field of a domain is checked against the
domain's constraints. The refusal is returned as an error with the SQLSTATE and
message the server gives, and the fields are read in the order the type has them.
A form of the constructor panics with the error instead.

A value of a domain is one its constructor or the server made, and is not checked
again. Without a schema output a domain has no type of its own, and a field of
one is checked against every constraint of the domain, since a value of the base
type tells nothing of it.

Where no field can be refused, the constructor returns the value alone. That is
so of fields without a modifier, a domain, an enum or text, whatever arrays and
ranges they hold, since those were checked when they were made. A domain that
takes NULL and an enum are among those for their zero values, which are none of
theirs.

A method gives the fields back in the same struct, each as the value holds it.
Changing one and making the value anew is how a composite is changed.

A second function reads PostgreSQL's text of a composite, each field by its own
type's reader. A wrong number of fields and an unclosed quote are refused as the
server refuses them.

The settings come first where a field reads one. A composite with a field of
text needs them: it holds the server's encoding, and the database's default
collation as far as they tell it, once for all its fields. A field with a
collation of its own has it from the type, and so do the elements of an array.
What cannot be decided under the settings given panics as unanswered.

## The zero value

The zero value of a composite is the one whose fields are all NULL, which is not
NULL itself. Go lets anyone write it, so it may be one its constructor refuses:
where a field is of a domain that takes no NULL, it is refused where it becomes
an element of an array, a bound of a range or a field of another composite, a
CHECK is given its NULL fields, and the server refuses it when it is sent. It
holds no text and so needs no encoding.

## The names of fields

A field may have any name a column may, and its accessor has the name in Go's
spelling, whatever else the value has. What is done with a composite is done by
functions beside its type, whose names begin or end with the type's, so that no
field can take the place of one. The method that gives all the fields ends in an
underscore where a field has its name. The value has the text and JSON methods of the
standard library as well, and a field of either name hides it: such a composite
is not printed or written to JSON as its text, for which its function remains.

A function, a row type or the struct of a constructor's fields whose name another
type of the package has, or another function made before it, ends in an underscore. Two fields that become one name
in Go are refused when the code is generated.

## Reading and sending

A composite moves in the binary format, through a codec that generated queries
register on a connection. One with a field that has no binary form, such as an
`aclitem`, is sent as text, as every composite is over the simple protocol. It
is read field by field when its row arrives, and its constructor's rules are not
applied again. The type of a relation is left unregistered where it has a column
of a type the driver does not know, and a value of it is then neither read nor
sent.

The fields the server has must be those the code was generated with, by name, in
the same order. Any others fail with an error that lists both, when a value is
read and when one is sent; a value is never padded or cut. A connection knows a
type's fields as they were when it registered them. Afterwards the number of
fields and their types are compared, which no change of a name alters. A field
added to the type and generated anew is NULL in the rows stored before it, as
the server gives them.

The printed text is PostgreSQL's record syntax over the canonical text of each
field, so it turns on no setting of a session. JSON holds a composite as that
text. The text the server sends has its dates and intervals in the session's
styles, and one in a style that is not read is an error rather than misread.

## Comparing composites

Equality and a key for a map are there where every field has the server's
equality, and order where every field has its order: comparing two values that
hold a point does not compile, and neither does `==` on any composite, on a
struct or a null wrapper that holds one, or a map by one. The functions follow
the server's rules for two values of one type. Two NULL fields are equal and a
NULL one is after any other. That is not the rule of two rows written out in a
query, whose comparison is NULL there. Two composites share a key exactly where
they are equal, and the key is the same in every target. A test of identity is
there for every type, and tells apart fields that are equal but not the same,
such as 1.0 and 1.00.

Text fields compare under their own collations. Order panics where that is a
default the settings did not tell, or one whose order is not implemented.
Equality and the key need to know only that it is deterministic, and two
composites of different encodings are not compared.

A composite is an element of an array and a bound of a range like any other
value. A range over one with a field that has no order here is checked by the
server alone.

A field whose type a mapping gives another Go type is held as it is given, and
its type modifier is left to the server. Nothing is known of such a value, so a
composite that holds one has only identity.

## Checking a composite

A CHECK reads the fields the value holds, already under their type modifiers.
The evaluator's form is made of them once and kept with the value for the
settings it was read under, so checking a value again converts nothing, unless a
field is of a domain, whose constraints are evaluated each time.

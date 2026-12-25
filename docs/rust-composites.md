# Rust composites

A value of a composite type is a struct whose fields are private. Its type's
constructor makes it, an accessor for each field gives a reference to the value
or `None` for NULL, and nothing changes it. Two composite types of the same
fields are two types, and a struct literal of one does not compile outside the
module it is generated in.

Every table, view and materialized view has a row type too, which is a composite
type like any other, in a module of its own beside the schema's other types. A
query gives a value of it where it uses a whole row as one value. It is not the
struct of a table's rows: the server applies the columns' type modifiers to it
and none of the relation's constraints, so every field of it may be `None`.

## Making a composite

The constructor takes the fields by name, in a struct of its own that is named
after the type with `Fields` behind. All of them are given, each an option, and
one left out does not compile. A type without fields has a constructor without
them. The constructor brings each to the form the server stores: text wider than
its field's limit and a number past its precision are refused, a fraction is
rounded to the field's scale, text of a fixed width is padded, and so are the
elements of an array. A NULL for a field of a domain is checked against the
domain's constraints. The refusal is the SQLSTATE and message the server gives,
returned as an error, and the fields are read in order.

A value of a domain is one its constructor or the server made, and is not checked
again.

The way back takes a value apart into the same struct, each field as the value
holds it. Changing one and making the value anew is how a composite is changed.

Where no field can be refused, the constructor returns the value itself. That is
so of fields without a modifier, a constrained domain or text, whatever arrays,
ranges and composites they hold, since those were checked when they were made.

A second function reads PostgreSQL's text of a composite, each field by its own
type's reader. A wrong number of fields and an unclosed quote are refused as the
server refuses them. A type whose reader needs no setting also has the standard
library's parsing.

The settings come first where a field reads one. A composite with a field of
text needs them: it holds the server's encoding, and the database's default
collation as far as they tell it, once for all its fields. A field with a
collation of its own has it from the type, and so do the elements of an array.
What cannot be decided under the settings given panics as unanswered.

## The names of fields

A field may have any name a column may, and its accessor has the same name in
Rust's spelling. The one exception is a name that a function of the type itself
has, which are the constructor, the reader and the way back to the fields: such
an accessor ends in `_value`. A keyword is written as a raw identifier, and one that cannot be, such
as `self`, ends in `_value` too. The struct of the fields does not have the
first exception. Where its own name is that of another type of the schema, it
ends in an underscore.

A field named as an operation of every value, such as `clone` or `to_string`,
keeps its name, and a call on the value gives the field. The operation is
reached through its trait: `Clone::clone(&value)`. The operations composites
have of their own are of two traits for that reason.

## Reading and sending

A composite moves in the binary format. It is read field by field when its row
arrives, and its constructor's rules are not applied again. Text read by a
generated query, or through the client, carries the server's encoding; that of a
bare row carries none until the client gives it.

The fields the server has must be those the code was generated with, by name, in
the same order. Any others fail with an error that lists both, when a value is
read and when one is sent; a value is never padded or cut. A connection that
used the type before it changed knows its earlier fields still. There the number
of fields and their types are compared, which no change of a name alters. An
array or a range that arrived over such a connection panics when it is first
read. A field added to the type and generated anew is NULL in the rows stored
before it, as the server gives them.

A field of a type without a binary form is an error that names the type, and
generation refuses a query that would send or read one.

The printed text is PostgreSQL's record syntax over the canonical text of each
field, so it turns on no setting of a session. JSON holds a composite as that
text.

## Comparing composites

Equality, hash and a key are there where every field has the server's equality,
and order where every field has its order: comparing two values that hold a point
does not compile. They follow the server's rules for two values of one type. Two
NULL fields are equal and a NULL one is after any other. That is not the rule of
two rows written out in a query, whose comparison is NULL there. Two composites
share a key exactly where they are equal, and the key is the same in every
target. A test of identity is there for every type, and tells apart fields that
are equal but not the same, such as 1.0 and 1.00.

Text fields compare under their own collations. Order panics where that is a
default the settings did not tell, or one whose order is not implemented.
Equality and the key need to know only that it is deterministic, and two
composites of different encodings are not compared.

A composite is an element of an array and a bound of a range like any other
value. A range over one with a field that has no order here is checked by the
server alone.

## Checking a composite

A CHECK reads the fields the value holds, already under their type modifiers.
The evaluator's form is made of them once and kept with the value for the
settings it was read under, so checking a value again converts nothing.

# TypeScript composites

A value of a composite type is a frozen object of its fields, in the type's
order, and of nothing else. Each field holds a value of its own type or `null`.
The object is typed by its fields and by the name of its type, so two types of
the same fields are two types, and an object literal is a value of neither. The
name is a mark of the compiler's alone: JSON, spreading and enumeration see the
fields and no more. A field may have any name a column may, also one that every
object has a method under. Bytes in a field are copied when they are given and
each time they are read.

Every table, view and materialized view has a row type too, which is a composite
type like any other. A query gives a value of it where it uses a whole row as
one value. It is not the type of the rows a query of that relation returns: the
server applies the columns' type modifiers to it and none of the relation's
constraints, so every field of it may be `null`. The row types of a schema are
exported beside its other types, under one name that holds them all.

## Making a composite

The constructor of a composite type takes an object of its fields, all of them
given. It brings each to the form the server stores: text wider than its field's
limit and a number past its precision are refused, a fraction is rounded to the
field's scale, and text of a fixed width is padded. A field of a domain takes a
value of it, which the domain's constructor made, and of a NULL there the
domain's NOT NULL and the checks that see one decide. The refusal is the SQLSTATE and message the server gives, returned as
a result, and the fields are read in order, each fully before the next.

Where no field can be refused, the constructor returns the value itself. That is
so of fields without a modifier, a constrained domain or text, whatever arrays,
ranges and composites they hold, since those were checked when they were made. A
value that is not of its field's type is an error thrown.

A second function reads PostgreSQL's text of a composite, each field by its own
type's reader. A wrong number of fields and an unclosed quote are refused as the
server refuses them. It always returns a result.

The settings come first where a field reads one. A composite with a field of
text needs them: it holds the server's encoding, and the database's default
collation as far as they tell it. A field with a collation of its own needs none
from the settings. What cannot be decided under the settings given, such as a
domain's constraint that turns on one of them, throws as unanswered.

## Reading and sending

A composite is read field by field when its row arrives, under the session's
settings, and its constructor's rules are not applied again. Text with another
number of fields than the type had when the code was generated fails. It is
never padded or cut. A field added to the type later is NULL in the rows stored
before it, as the server gives them.

A query takes a value of the parameter's own type and nothing else. Its text is
written anew from the fields. An array among them that holds a NULL is refused
where the session does not read NULL as a NULL element.

The printed text is PostgreSQL's record syntax over the canonical text of each
field, so it turns on no setting of a session.

## Comparing composites

Equality, order and a key for a map are functions of each type, exported where
every one of its fields has PostgreSQL's operators: a type with a point has none
of them, and one with a jsonb has no order here. They follow the server's rules
for two values of one type. Two NULL fields are equal and a NULL one is after
any other. That is not the rule of two rows written out in a query, whose
comparison is NULL there. Two composites share a key exactly where they are
equal. Identity exists for every type, and tells apart fields that are equal but
not the same, such as 1.0 and 1.00.

Text fields compare under their own collations. Order throws where that is a
default the settings did not tell, or one whose order is not implemented.
Equality and the key need to know only that it is deterministic, and two
composites of different encodings are not compared.

A composite type is also an element type, so arrays and ranges over it have
constructors, readers and operators as those of any other type do. A range over
one with a field that has no order here is checked by the server alone.

These functions and the constructors load the evaluator, and a program that only
reads and sends composites bundles none of it.

## Checking a composite

A CHECK reads the fields the value holds, already under their type modifiers.
The evaluator's form is made of them once and kept with the value for the
settings it was read under, so checking a value again converts nothing, unless a
field is of a domain, whose constraints are evaluated each time. An object that
no constructor made is an argument of the wrong shape.

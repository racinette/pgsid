# Rust domains

A domain is a struct around one value of the type beneath it. The field is
private, so its constructor and the server are where values come from, and
nothing changes one. A domain over another holds a value of that domain. A base
value does not pass for one of the domain, nor does a value of another domain,
whatever they are over.

A domain whose CHECKs admit only some texts, integers or labels of an enum is an
enum of them instead, whose variants are its values.

## A domain of a list of values

The variants are named as those of an enum type are, a number's with an `N`
before its digits and `NMinus` before those of a negative one. Where two values
come to one name, the order that numbers them is the one the CHECKs write them
in. A value is copied, matched exhaustively, and gives the value beneath it; a
`match` on it needs no other arm. A value that the server may refuse is a
variant too, so that a row holding it is read, and has a field only the server's
values fill.

It has a parser in place of a constructor, which reads a text as the server
reads one for a parameter of the domain and then does all that a constructor
does. It takes the settings first only where a CHECK or a length asks more of a
text than which value it is, and serde and the standard parsing trait read a
value only where it does not. A domain with a check left to the server has no
parser.

Where there is a parser, a domain of integers is also converted from an integer of
the type beneath by the standard fallible conversion, with the refusals the number's
text has. Where the parser takes the settings, the conversion is from a pair of them
and the integer. An integer literal takes a suffix where the type is not `i32`.

Equality and order are those of the type beneath, not of the list's order. A
value the CHECKs have come to admit since the code was generated is none of the
variants: reading it is an error naming the domain, the value and the need to
generate again.

## Making a value

The constructor of any other domain takes a value of the type beneath every domain it is over: text
for a domain over a domain over text. It does what the server does when it reads
a parameter of the domain. It applies the type modifier first, so a numeric is
rounded to its scale and a text past its length is refused, and the checks see
the value as the modifier leaves it. The checks of the domain at the bottom come
first and each domain's own are in the order of their names. The first that is
false or raises refuses the value, with the SQLSTATE and message the server
gives, which name the domain being made.

What a constructor returns and takes follows from the domain:

- One whose domain has a check or a modifier that can refuse, or is over names,
  which the server cuts, returns a result. Any other returns the value itself,
  also where the domain is NOT NULL, since what it takes is present.
- One whose modifier or checks read a setting takes the settings first.
  Where a setting it needs is not among them, or the evaluator does not answer
  for the value given, it panics, naming the check and what it waits on. A
  message written without settings has the domain's name unquoted. Of several
  checks the one the server meets first decides: a refusal before what is not
  decided is returned, and one after it is not reached.

NULL is no value of a domain. A nullable place holds an option of one.

## Using a value

A value dereferences to the one beneath it, so the methods of the base are called
on it, and a second dereference reaches the base of a domain over a domain. A
function turns it into the value beneath. Its own functions come before those of
the base with the same names, which are reached by dereferencing first.

Copying, equality, order, hash, printing and serializing are there where the
base has them. It compares with its own kind only; comparing the
dereferenced value compares with the base. Equality follows the base's Rust
type, so two values of a domain over text are equal where their texts are, and
an ordered map of them is looked up by a string slice. The server's order of
text, and its equality under a collation of the domain's own, are those of a
text made of the string, the settings and that collation. A domain is not deserialized, since that
would pass over its constructor.

## Leaving a value to the server

A value of a domain has passed its checks, here or on the server. Where a check
is not decided here, the query has the server decide it by a cast from the type
beneath the domain:

```sql
INSERT INTO contacts (email) VALUES ($1::text::app.email);
```

The parameter is then a text, which nothing here checks against the domain. An
array of the domain is made of an array of the type beneath, and a row takes a
cast in its field. The cast is an explicit one, so the server cuts a text too
long for the domain's length where a parameter of the domain refuses it.

A check that generation has no translation of, such as one that calls a
function written in PL/pgSQL, is reported as code is generated, with the reason
and the cast. Its domain has no constructor, and its values come from the server
alone.

## Queries

A parameter of a domain takes a value of it and does not check it again: the
constructor did, or the server sent it. The same holds for a value within an
array, a range or a composite, and for a row a statement writes. A NULL is
checked before the statement is sent, by the domain's NOT NULL and by the checks
that see one.

A result's column has the domain's type where the server's own typing gives its
expression that type. So it does for a column of a table or a view, also one
read through a subquery or an outer join, whose NULL is a NULL of the nullable
place; for a cast to the domain; for an element or a field of the domain; and
for the result of a function declared to return it, or of one that returns the
type of its argument. An operation on the type beneath gives that type.
COALESCE, CASE, GREATEST, LEAST, VALUES, a set operation and a column that a
join merges keep the domain only where each input is of that same domain. A
literal without a cast, a bare NULL and the ELSE that a CASE leaves out are
inputs of no domain, and make the result one of the type beneath.

Where generation does not know the type of an expression, the column has the
type the server describes, which is the one beneath, and a cast to the domain in
the query makes it one of the domain. Declared array dimensions come before the
domain. Reading a column evaluates no check.

An expression evaluated here checks its parameter of a domain before it answers,
as the server does when it reads one. The domain's checks can also be asked of a
value there is, and a table's row lists those of its domain columns.

## Containers

A value is an element of an array, a bound of a range and a field of a composite
like any other. An array of a domain over text is made under the settings, and
brings the domain's text type and collation. Text read as an array of the domain
passes every element through the modifier and the checks, and so does text read
as a range or a composite holding one.

## Names

A domain has its own name in Rust's spelling, in the module of its schema.
Generation stops where two types of a schema have one name there, and names both.

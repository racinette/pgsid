# TypeScript domains

A value of a domain is a value of the type beneath it, marked at compile time
with the domain's name. At run time nothing stands for the mark. The value is
usable wherever one of its base is, and no base value, and no value of a domain
beside it, passes for one of the domain. A domain over another has the marks of
both, so its values are values of the domain beneath too, and not the other way.
Two domains of one name in two schemas are two types.

## A domain of a list of values

A domain whose CHECKs admit only some texts, or some labels of an enum, is an
enum of them: its type is declared as one, no bare text is a value of it, and a
`switch` over its constants is known to be exhaustive. A domain that admits only
some numbers keeps the marked type, over the union of the numbers, since an enum
of numbers would take any. A `switch` over such numbers is exhaustive by the
numbers themselves and not by their constants.

Either has an object of constants in place of a constructor, one under each
value's text, and a parser. The parser reads a text as the server reads one for a
parameter of the domain, a number's text too, then does all that a constructor
does, and returns a result. It takes the settings first only where a CHECK or a
length asks more of a text than which value it is. A domain with a check left to
the server has the type and no parser.

The parser of a list of numbers takes a number too, a bigint where the type is
int8, and does with it what it does with its text. So one that is no integer, or is
out of the type's range, is refused as the server refuses it and never rounded.

Where the CHECKs do no more than compare a text or a number with constants for
equality, or are over an enum, the constraint that refuses each value outside
the list is known when the code is generated. The parser then looks the value up
and evaluates no CHECK, and a bundle that has it carries none of them.

The type of a domain over another list is not one of the other's. The text of a
value finds the other's constant, or is read by its parser. One of numbers is
usable as the other, being marked with both.

A value read from the server is not compared with the list, as no check of a
domain is evaluated on reading, so one that a CHECK has come to admit since the
code was generated is there under a type that does not name it.

## Making a value

Any other domain has a constructor, exported by its schema's generated module under
the domain's name. It takes what an array of the type beneath every domain it is
over takes for an element: a plain number or bigint for a domain over a number
type, a string for one over text, the value of any other type, such as a frozen
array or a label. A value of a domain in between is accepted as one of that
type, and its checks run again.

The constructor does what the server does when it reads a parameter of the
domain. It reads the value as the type beneath first, so a number out of range is
refused as the server refuses its text. Then it applies the type modifier, so a numeric is rounded to its scale
and a text past its length is refused, and the checks see the value as the
modifier leaves it. The checks of the domain at the bottom come first and each
domain's own are in the order of their names. The first that is false or raises
refuses the value, with the SQLSTATE and message the server gives, which name
the domain being made. The value returned is the one that was checked.

What a constructor returns and takes follows from the domain:

- One whose domain is over a number that not every plain number is, or has a
  type modifier that can refuse or a check evaluated here, returns a result. Any
  other returns the value itself, also where the domain is NOT NULL, since what it takes is present.
- One whose modifier or checks read a setting takes the settings first. Where
  a setting it needs is not among them, or the evaluator does not answer for the
  value given, it throws, naming the check and what it waits on. A message
  written without settings has the domain's name unquoted. Of several checks the
  one the server meets first decides: a refusal before what is not decided is
  returned, and one after it is not reached.

NULL is no value of a domain, and no constructor takes it.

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

A query's parameter of a domain takes a value of it, and does not check it
again: the constructor did, or the server sent it. The same holds for a value
within an array, a range or a composite. A NULL is checked as the statement is
sent, by the domain's NOT NULL and by the checks that see one.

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
the query makes it one of the domain. A declared mapping, a JSON Schema and
declared array dimensions come before the domain. Reading a column evaluates no
check.

A parameter whose type is not the domain's is checked with the row it is written
to, or by the server alone. A statement casting the parameter to text and
writing it to a column of the domain takes a string, and the server answers for
it. A document a JSON Schema types, and a parameter the column's own checks
narrow to plain literals, meet the domain's constraints before they are sent.

Where the project generates no schema module there are no constructors. Each
query's module then writes the domain's type out, and checks a value given for
it against the domain.

An expression evaluated here checks its parameter of a domain before it answers,
as the server does when it reads one, and gives no value where a check fails or
is not decided.

## Containers and comparing

The domain's element type is exported beside its constructor and is what the
functions that make an array of the domain take. Text read as an array of the
domain passes every element through the modifier and the checks.

Values are compared, ordered and keyed as the type beneath the domain does it,
under the collation the domain declares where it has one.

## Names

A constructor whose name another of the schema's exports has, or that is a word
of the language, gets a trailing underscore.

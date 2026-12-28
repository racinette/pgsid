# Go domains

A value of a domain is a struct of the domain's own type, declared in the
package of its schema, around one value of the type beneath it. The field is
unexported, so its constructor and the server are where values come from, and
nothing changes one. A domain over another holds a value of that domain. A base
value is not converted to one of the domain, nor is a value of another domain,
whatever they are over.

## A domain of a list of values

A domain whose CHECKs admit only some texts, integers or labels of an enum has a
package variable for each value, named as an enum's labels are, a number's with
an `N` before its digits and `NMinus` before those of a negative one. Where two
values come to one name, the order that numbers them is the one the CHECKs write
them in. A value that the server may refuse has no variable.

It has a parser in place of a constructor, and a form of it that panics instead
of returning the error. The parser reads a text as the server reads one for a
parameter of the domain and then does all that a constructor does. It takes the
settings first only where a CHECK or a length asks more of a text than which
value it is, and a value is read back from JSON only where it does not. A domain
with a check left to the server has no parser. Where there is one, a domain of
integers has a function beside it that takes an integer of the type beneath, and its
own form that panics, with the refusals the number's text has.

`==`, a `switch` and a map key tell the values apart. Order, where there is one,
is that of the type beneath and not of the list. A value the CHECKs have come to
admit since the code was generated is not read: the error names the domain, the
value and the need to generate again.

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
  which the server cuts, returns an error too, and has a form that panics with
  the error instead. So has one over an enum or a composite, whose zero value
  may be refused. Any other returns the value alone, also where the domain is
  NOT NULL, since what it takes is present.
- One whose modifier or checks read a setting takes the settings first.
  Where a setting it needs is not among them, or the evaluator does not answer
  for the value given, it panics as unanswered, naming the check and what it
  waits on. A message written without settings has the domain's name unquoted.
  Of several checks the one the server meets first decides: a refusal before
  what is not decided is returned, and one after it is not reached.

NULL is no value of a domain, and neither is a nil slice or interface. A
nullable place holds the null wrapper of one.

## The zero value

Go lets anyone write the zero value of a struct, and that of a domain has passed
no check. It is no value of the domain, whatever the base's zero value is. It is
refused with an error wherever a value is needed: sent to the server, written as
JSON, put in an array, a bound of a range or a field of a composite. A CHECK
that reads it is left to the server.

## Using a value

A method gives the value beneath, one domain at a time. A value prints, and is
written to JSON, as the one beneath, and has the equality, order and key of the
base where the base has them. A domain that declares a collation compares under
it. `==` compiles, and a value is a map key, where the base's type allows both,
and then tells values apart as it does those of the base.

A value made by a constructor is not read back from JSON, since that would pass over its constructor:
the base is read, and the constructor makes the value.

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
the query makes it one of the domain. A declared mapping, a JSON Schema and
declared array dimensions come before the domain. Reading a column evaluates no
check.

Without a schema output no type is generated for a domain, nor for a column of a
list of values. Its values are then
of the type beneath, and are checked against the domain before they are sent.

Values of a domain over a type the driver does not know, such as one of an
extension, travel as text, as those of the type itself do. Such a domain has a
constructor only where it adds neither a check nor a type modifier.

An expression evaluated here checks its parameter of a domain before it answers,
as the server does when it reads one. The domain's checks can also be asked of a
value there is, and a table's evaluation lists those of its domain columns.

## Containers

A value is an element of an array, a bound of a range and a field of a composite
like any other. An array of a domain over text is made under the settings, and
brings the domain's text type and collation. Text read as an array of the domain
passes every element through the modifier and the checks, and so does text read
as a range or a composite holding one.

## Names

A domain has its own name in Go's spelling. Its constructor's name begins with
`New`, and that of the form that panics with `MustNew`; a parser's begin with
`Parse` and `MustParse`. The function that takes an integer ends in `From`, and
begins with `Must` where it panics. One whose name another type or function of the
package has ends in an underscore.

# Go CHECK evaluation

Generated Go evaluates a schema's CHECK constraints the way the server would on
a row it is sent, through the evaluator the runtime module holds. Each table
with CHECKs, or with columns of a domain that has them, and each domain with
CHECKs has a function giving every check's result and one validating the input,
which reports the first rejection. Both take the settings to evaluate under
first, as a connection learned them or as the caller knows them; a setting left
out leaves undecided what turns on it.

## Inputs

Generated CHECK validators take the values queries take and read each one as the
server reads the parameter; the evaluator's own representation of a value is not
part of the generated API. A value the evaluator holds in parts is handed
over in them. An OID alias or an ACL item holds text, which its type's own input
reads in the evaluator under the connection's settings, or those given, and a
name only the database resolves, such as a role's or a relation's, is left to
the server. A JSON
document is not parsed again; one nested deeper than 500 levels is left to the
server, whose stack decides whether it reads it. A shape is refused as the
server's binary input refuses it: a circle with a negative radius, and the zero
values of a line, a path and a polygon. A nil pointer, slice or interface is SQL
NULL, and a JSON null document is a value.

The column's type modifier applies as it does on input: a varchar longer than
its length fails, and trailing spaces past it are dropped. Ranges, multiranges,
arrays and records are built through the evaluator's copies of the server's
constructors, so bounds are ordered and canonicalized and empty ranges dropped
from a multirange.
Each bound, element and field converts through its own type and a bound or
element through its modifier, which a composite's fields are under already. A
part that is a value of a domain's own type has met the domain's modifier and
constraints, and is read as the type beneath; a NULL is asked of the domain. A
part given as the type beneath, where domains have no types of their own,
converts under the modifier the bottom domain of its chain declares, and then
meets the domain's constraints, NOT NULL first and base domains before derived
ones. The server reads a container's parts in order, so the first part it
rejects fails the whole value, and a part that cannot be decided, such as the
zero value of an enum or of a domain, which is no value of the type, leaves the
whole value undecided rather than decided around that part.

The server reads a supplied value before any check runs, so a value its input
rejects fails every check that reads it, even one whose CASE would not reach
it, and a value whose reading cannot be decided leaves each of those checks
undecided. An input left unset stays undecided only where a check reaches it.

A CHECK reads a string the server cannot store as the server refuses it: a NUL
or bytes that are no UTF-8 fail with the server's error naming the bytes, under
no setting.

## Results

The types a CHECK validator takes and returns live in the runtime package, so a
schema package declares only its own objects' types and validators, and a table
may take any name. A CHECK input holds one value per column or domain value,
each a value, SQL NULL, or omitted; it is made only as a value or as NULL, and
its zero value is omitted. It takes the column's Go type, not the nullable form
a row holds it in, so each state has one spelling: a nil slice, map, pointer or
interface given as a value is NULL, as pgx sends it, and a nullable value
converts from its null wrapper, or from a pointer. Each check's result names
the table or domain that owns it and its constraint, and is either its value,
true, false or NULL in the null wrapper, with a failure that is nil and
compares equal to nil, or no value and one failure of three kinds: the SQL
error the server raises, a check only the database decides, saying why and
naming the settings it waits on, or one the evaluator does not support, saying
what. A supplied value its Go type holds but no driver sends fails the whole evaluation instead: the evaluation
returns no results and a conversion failure whose cause names the input.

A table's evaluation lists the checks of its domain columns first, in column
order, those of a base domain before those of the domain derived from it, and
then the checks the table itself declares: the order the server meets them in,
whichever of them reject. Where reading a column's value fails or is undecided,
each check reading it has that result, listed at the column's place. A
conversion failure names the column whose value no server input reads.

## Validation

Validating a table's or a domain's input returns nil or one failure of three
kinds: a violation naming the false check's owner and constraint, with
SQLSTATE 23514; an evaluation failure naming them and wrapping the SQL error
evaluating the check raised, which it unwraps to; or the evaluation's
conversion failure, for a supplied value its Go type holds but the server
cannot read. Success is a nil interface, which also compares equal to nil once
held as an error. A failure's fields are unexported and set only by its
constructor, which panics on an empty owner, constraint or message or a missing
error. A table's validation takes the columns given, leaving an omitted one to
the database, or, where the schema package declares the table's struct, a
complete row of it.

A violation carries its message. A check on a value read as a domain, whether
the domain's own validation, a table's domain column or a query's domain
parameter, reports the server's message naming that domain, schema-qualified;
a table's own check reports the row violating the constraint. The owner stays
the table or domain declaring the check, so one failure type catches a
rejection wherever it comes from, and query prevalidation returns the failure
as the validation gives it.

Query prevalidation that finds the server would fail reading a parameter, as
its type's input or its encoding conversion refuses the value, returns an error
naming the parameter as the query names it, or `$1` where it has no name. It
carries the SQL error's message and SQLSTATE and unwraps to it, so unwrapping
finds either; its fields are unexported, and its constructor panics on a
missing error. A constraint's failure, a domain's check or NOT NULL included,
names no parameter.

The checks a query output's statements read their parameters and rows through
are not part of the generated API: they live in an internal package beneath the
output's root, which Go lets only that output's packages import.

A domain column gives its value to the domain's checks in the domain's Go type,
which its input takes as the column's does. A column mapped to another Go type
than its domain's meets only the table's checks, and its parameter only the
row's.

# Rust CHECK evaluation

Generated Rust evaluates a schema's CHECK constraints the way the server would
on a row it is sent, through the same evaluator the other targets translate,
carried here as Rust source. Each table with CHECKs, or with columns of a
domain that has them, gets a struct of the columns those checks read, and each
domain with CHECKs gets functions on its type. The struct converts from the
table's row, so a row can be checked before it is written.

## Values given to an evaluation

An evaluation takes the settings to evaluate under, as a client learned them from
its server or as the caller knows them; a setting left out leaves undecided what
turns on it.

Every input is omitted, SQL NULL or a value, and omitted until given. An
omitted input leaves undecided each check that reaches it and nothing else: a
check that is decided without the input, such as one whose other operand
settles it, is still decided. A value is converted to the evaluator's value of
its column's type as the server reads a parameter of that type, through the
column's type modifier too, so text longer than its declared length, or a
numeric beyond its precision, raises the error the server raises, and a numeric
past its scale is rounded first. A domain column's value reaches the
evaluator as its base value, and an enum of literals as the literal it holds.

A value the server's input would refuse fails every check that reads it with
that error, before any check runs, because the server refuses the row while
reading it. A value whose reading depends on what the evaluation cannot know,
such as text holding a NUL byte or text beyond ASCII under a server encoding
not known to be UTF8, leaves those checks undecided.

## Containers

Arrays, ranges, multiranges and composite values are read part by part, as the
server's input reads them: every element, bound or field goes through its own
type's input, a part of a domain type through the domain's NOT NULL and CHECK
constraints too, base domains first, and the evaluator's own constructors then
build the value, so a range is ordered and made canonical and a multirange
sorted and merged as the server would. The parts are read in order: the first
part the server would refuse fails the whole value with its error, a part a
domain's NOT NULL or CHECK refuses failing as that domain's constraint, as the
server reports it, and a part whose reading is undecided leaves the whole value
undecided, since it may be the part refused. An array has the dimension counts
its column declares, and is read with its own lower bounds. A column's type
modifier applies to each element through the coercion an assignment uses, which
refuses a value too long where an explicit cast would cut it. A composite holds
its fields under their modifiers already. A part of a domain type is read
through its base type under the modifier the bottom domain of its chain
declares, before the domain's constraints.

## Results

A check's result is its value, true, false or NULL, or a failure: the error the
server raises evaluating it, with its SQLSTATE and message; the domain
constraint that refuses a part of a value it reads, which carries the server's
error too; undecided because only the database decides it, saying why; or
undecided because the evaluator does not support what the check reaches, saying
what. A check the database decides names the settings it waits on: those the
evaluation found it needs, whether the server would compute that part for the
row or while it plans, or where it tells none, every setting not given among
those the check's evaluation reads. One that waits on an omitted input or on a
value whose reading the session decides, or whose evaluation finds that no
setting decides it, names none. Its reason names the omitted inputs the check
reads, or the input whose reading the session decides, or what the evaluation
reached where the evaluation says.

Each check's result is strict: undecided is a failure, so a caller reading one
check learns that it is not known. Validating the row is not: it reports the
first check that is false, or that fails with an error, as the error the server
would raise, and nothing past an undecided one, which only the server decides
and where it may fail first. A caller that wants exactly the rejections the
server would make validates the row rather than treating every failed check as
one. The row passes a check that
is true or NULL, as the server's does. A table's evaluation lists the readings of its
values in column order, a domain column's with its domain's checks, then its
NOT NULL constraints, then its own checks, which is the order the server meets
them; a NULL a NOT NULL constraint refuses fails with the server's error, naming
the column. A domain's checks run on a NULL value too, since a
domain CHECK can refuse NULL.

A check whose expression the evaluator cannot evaluate, or that reads a value
of a type the Rust inputs do not convert, is unsupported, saying so; so is a
container holding such a type.

## The evaluator

The evaluator is the runtime crate's, whole. A project's own checks, and the
conversions their inputs are read through, are generated into a module beside
the values, pruned to what the generated code calls: an item is kept when a
kept item names it, and a name an item only binds locally refers to nothing
outside it.

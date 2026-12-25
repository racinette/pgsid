# Rust ranges

A range in generated Rust is an immutable value of one type, generic over its
bounds and over a marker of its range type. Two range types over one subtype are
two types, and a value of one does not compile where the other belongs. Each
built-in range type has an alias, such as `Int4Range`, and each of the project's
own has one in the module of its schema. A multirange has a type of its own,
with the same two parameters and an alias in the same way.

## Reading a range

A range says whether it is empty and gives its two bounds as the standard
library's bounds, by reference. Both are unbounded where the range is empty. An
infinite date or timestamp is a bound like any other, so a range from it is not
unbounded. A multirange gives its ranges as a slice.

The text of a range is PostgreSQL's range syntax over the canonical text of each
bound, so it turns on no setting of a session. JSON holds a range as that text,
and it is what the debug form shows.

A range read from a row is kept as the bytes it arrived in, and its bounds are
read when they are first asked for, or with the row where they may be labels an
enum was given later. One passed on untouched is sent as those bytes. Bytes no
server sends panic where they are first read.

## Making a range

A range is made of two bounds and comes back in a result, in the form the server
stores. The integer and date ranges are rewritten to include the lower bound and
exclude the upper one, other types keep the bounds as given, and a range that no
value is in is the empty range, which each type also has as a constant. A lower
bound above the upper one, and a rewrite past the subtype's last value, are
refused with the SQLSTATE and message the server gives. Nothing else of a bound
is checked, since it is already a value of its type: a domain's constraints are
left to a CHECK and to the server.

A multirange is made of a vector of ranges, which it holds sorted and without
the empty ones, joined where two overlap or touch. That cannot fail, so the
constructor returns the value. Both kinds are also read from PostgreSQL's
syntax, each bound by its type's own reader.

A range of text is made under the settings, by constructors that take them
first. It holds the server's encoding, and the collation of its range type once
for both its bounds, and refuses a string the encoding cannot hold. Where the
collation is the database's default, the bounds are ordered only where the
settings say which collation that is. The constructor panics as unanswered
otherwise, and the range has to be made by the server, in the query. The bounds
of a range of arrays of text are ordered under the range type's collation,
whatever the arrays' own is.

Reading a range from text takes the settings wherever its subtype's reader does.
A range type whose reader needs none also has the standard library's parsing.

## Range types that only the server orders

A project's range type is unchecked where its bounds have no order here, or its
canonical function is not one of PostgreSQL's own. That is so of a collation
other than the default, `C` and `POSIX`, of an operator class other than the
subtype's default, and of a canonical function the project wrote. Generation
reports each such type with the reason.

An unchecked range is of a type of its own. It holds its bounds as they are
given, in whatever order, and the server checks and rewrites it when it is sent:
one made here with two equal exclusive bounds does not say it is empty, although
the server stores the empty range for it. Its constructor therefore returns the
value itself, while reading one from text still returns a result. A multirange
of such ranges holds them in the order given.

## Comparing ranges

Equality, order, hash and a key are the server's. The empty range comes first,
then ranges by their lower bounds, then by their upper ones. Two ranges share a
key exactly where they are equal, and the key is the same in every target.
Comparing unchecked ranges does not compile, and neither does comparing a struct
that holds one. A range over a composite type compares as the composites do. A
test of identity is there for every range, unchecked ones included, and tells
apart bounds that are equal but not the same, such as 1.0 and 1.00.

A range of text panics where it is compared with one of another encoding, and
where it is ordered under a collation whose order is not implemented. Equality
does not need that order. A range taken from a tokio-postgres
row directly carries no encoding, while generated queries and the client give it
theirs.

A range is an element of an array like any other value, with its equality, its
order and its reading from text.

## Sending and checking

A range moves in the binary format, and only to a parameter of its range type or
of a domain over it. A bound that has no binary form is an error that names its
type. A multirange type a schema declares is known to tokio-postgres by its name
alone, so one is sent and read through the generated client.

A CHECK reads the range's own bounds. The evaluator's form is made of them once
and kept with the value for the settings it was read under, so checking a value
again converts nothing, unless its subtype is a domain, whose constraints are
evaluated each time. A range type whose order is not implemented leaves such a
CHECK to the database.

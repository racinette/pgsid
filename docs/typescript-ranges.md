# TypeScript ranges

A range in generated TypeScript is a frozen value of one class, typed by its
bounds and by the name of its range type, `Range<Int4, 'int4range'>`. Two range
types over one subtype are two types, and a value of one does not compile where
the other belongs. Each built-in range type has an alias, `Int4Range` for that
one, and each of the project's own has an alias in its schema's generated
module. A multirange is a value of a class of its own, with the same two
parameters.

## Reading a range

A range says whether it is empty and gives its two bounds and whether each is in
the range. A bound is `null` where the range is unbounded on that side or empty,
and is then never inclusive. An infinite date or timestamp is a bound like any
other, so a range from it is not unbounded. A multirange gives its ranges as a
frozen list.

The text of a range is PostgreSQL's range syntax over the canonical text of each
bound, so it turns on no setting of a session, and JSON holds a range as that
text. A range is sent as the text it arrived in, unless a setting of the session
changes how its bounds are written, as with dates and timestamps: those are
written anew.

## Making a range

The constructor of a range type takes the two bounds, `null` for an unbounded
one, and which of them are in the range, `[)` unless said. It returns a result,
holding the range in the form the server stores. The integer and date ranges are
rewritten to include the lower bound and exclude the upper one, other types keep
the bounds as given, and a range that no value is in is the empty range, which
each type also has as a constant. A lower bound above the upper one, and a
rewrite past the subtype's last value, are refused with the SQLSTATE and message
the server gives. A bound is checked as the subtype's own constructor checks it,
and a bound of a native type is a plain number.

A multirange is made of a list of ranges, which it holds sorted and without the
empty ones, joined where two overlap or touch. That cannot fail, so the call
returns the value. Both kinds are also read from PostgreSQL's syntax by a
function of their own, each bound by its type's own reader.

The settings come first where the subtype reads one. A range of text needs them:
it holds the server's encoding, and the collation of its range type once for
both its bounds. Where that is the database's default, its bounds are ordered
only where the settings say which collation that is. The call throws as
unanswered otherwise, and the range has to be made by the server, in the query.

## Range types that only the server orders

A project's range type is unchecked where its bounds have no order here, or its
canonical function is not one of PostgreSQL's own. That is so of a collation
other than the default, `C` and `POSIX`, of an operator class other than the
subtype's default, and of a canonical function the project wrote. Generation
reports each such type with the reason.

An unchecked range is a value of another class. It holds its bounds as they are
given, in whatever order, and the server checks and rewrites it when it is sent:
one made here with two equal exclusive bounds does not say it is empty, although
the server stores the empty range for it. Its constructor therefore returns the
value itself, while reading one from text still returns a result. A multirange
of such ranges holds them in the order given.

## Comparing ranges

Equality, order and a key for a map are functions that take the range type's
constant. Order is the server's: the empty range first, then by the lower
bounds, then by the upper ones. Two ranges share a key exactly where they are
equal. Comparing unchecked ranges does not compile. Identity is a method of
every range instead, unchecked ones included, and tells apart bounds that are
equal but not the same, such as 1.0 and 1.00.

A range of text throws where it is compared with one of another encoding, and
where it is ordered under a collation whose order is not implemented. Equality
does not need that order.

These functions and the constructors load the evaluator, and a program that only
reads and sends ranges bundles none of it.

## Checking a range

A CHECK reads the parts of the range. The evaluator's form is made of them once
and kept with the value for the settings it was read under, so checking a value
again converts nothing. A value that is no range, a plain object of bounds
included, is an argument of the wrong shape.

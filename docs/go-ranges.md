# Go ranges

A range in generated Go is an immutable value of one type, generic over its
bounds and over a marker of its range type. Two range types over one subtype are
two types, and a value of one does not compile where the other belongs. Each
built-in range type has an alias, such as `pgsid.Int4Range`, and each of the
project's own has one in a package of its schemas. A multirange has a type of
its own, with the same two parameters and an alias in the same way. The zero
value is the empty range, and that of a multirange is the one of no ranges.

A range type and its multirange type are declared in the package of their
bounds' type where that is the project's own, such as a domain or an enum, and
otherwise in that of the range type's schema. PostgreSQL lets a range, its
bounds' type and its multirange lie in three schemas, each using the others,
which packages importing each other could not. A type declared outside its own
schema's package has its schema's name before its own.

## Reading a range

A range says whether it is empty and gives its two bounds, each of which gives
its value and whether it has one, and says whether it includes it. Both are
unbounded where the range is empty. An infinite date or timestamp is a bound
like any other, so a range from it is not unbounded. A multirange gives its
ranges as a new slice, and a byte slice in a bound is a copy.

The text of a range is PostgreSQL's range syntax over the canonical text of each
bound, so it turns on no setting of a session. JSON holds a range as that text.

A range read from a row is kept as the bytes it arrived in, and its bounds are
read when they are first asked for, by one goroutine where several ask, or with
the row where they may be labels an enum was given later. One
passed on untouched is sent as those bytes where the format is the same. Bytes
no server sends panic where they are first read, and at each later use.

## Making a range

A bound is made as including its value, excluding it, or as no bound at all. A
range is made of two, and comes back with an error, in the form the server
stores; a form of each constructor panics instead. The integer and date ranges
are rewritten to include the lower bound and exclude the upper one, other types
keep the bounds as given, and a range that no value is in is the empty range. A
lower bound above the upper one, and a rewrite past the subtype's last value,
are refused with the SQLSTATE and message the server gives. The zero value of an
enum, which is no label, is refused as a bound. A domain's constraints are not checked on a bound given as a value:
they are left to a CHECK and to the server.

A multirange is made of a slice of ranges, which it holds sorted and without the
empty ones, joined where two overlap or touch. That cannot fail, so the
constructor returns the value alone. Both kinds are also read from PostgreSQL's
syntax, each bound by its type's own reader, the constraints of its domain
included.

A range of text is made under the settings, which its constructors take first.
It holds the server's encoding, and the collation of its range type once for
both its bounds, and refuses a string the encoding cannot hold. Where the
collation is the database's default, the bounds are ordered only where the
settings say which collation that is. The constructor panics as unanswered
otherwise, and the range has to be made by the server, in the query. The bounds
of a range of arrays of text are ordered under the range type's collation,
whatever the arrays' own is. Reading a range from text takes the settings
wherever its subtype's reader does.

A mapping of a PostgreSQL type to a Go type does not reach a range's bounds,
which are of pgsid's own type for it, and of the base type of a domain over a
mapped type. The range type itself may be mapped.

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
value alone, while reading one from text still returns an error. A multirange of
such ranges holds them in the order given.

## Comparing ranges

Equality, order and a key for a map are methods and give the server's answers.
`==` does not compile, on a range of any kind or on a struct or null wrapper
that holds one. The empty range comes first, then ranges by their lower bounds,
then by their upper ones. Two ranges share a key exactly where they are equal,
and the key is the same in every target. Unchecked ranges have none of these
methods. A test of identity is there for every range, unchecked ones included,
and tells apart bounds that are equal but not the same, such as 1.0 and 1.00.

A range of text panics where it is compared with one of another encoding, and
where it is ordered under a collation whose order is not implemented. Equality
does not need that order.

A range is an element of an array like any other value, with its equality, its
order and its reading from text. A range over a composite type compares as the
composites do.

## Sending and checking

A range moves in the binary format, through a codec that generated queries
register on a connection, and only to a parameter of its range type or of a
domain over it. One whose bounds have no binary form is sent as text, as every
range is over the simple protocol. Copying rows into a table takes the binary
format alone, and fails with an error naming a type that has none.

A CHECK reads the range's own bounds. The evaluator's form is made of them once
and kept with the value for the settings it was read under, so checking a value
again converts nothing, unless its subtype is a domain, whose constraints are
evaluated each time. A range type whose order is not implemented leaves such a
CHECK to the database, and so does one over a domain whose base type is mapped.

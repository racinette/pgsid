# Rust enums

An enum type is a Rust enum with one variant for each label, copied freely and
matched exhaustively, so a program that misses a label does not compile. The
module of its schema declares it, and two enums are two types, also where they
have the same labels, or the same name in two schemas.

## Labels and variants

A variant is named after the words of its label, each capitalized. A label that
begins with a digit has an `N` before it, one with no letter or digit is
`Unnamed`, and `self` is `Self_`. Where two labels come to one name, each after
the first is numbered, past any number another label's name has. The label
itself is what the value displays, writes with serde as a string, and gives as
its key; the debug form is the variant's name.

A label from outside is parsed, or read by serde from a string. Either takes the
type's labels as they are written and refuses any other text with the SQLSTATE
and message the server gives. No setting changes what is taken.

## Comparing labels

Equality, order and hash are the type's own. The variants stand in the order the
type declares its labels, which is that of the server and not that of the
labels' text, and arrays, ranges and composites order the labels in them the
same way.

## Labels added later

The labels are those the type had when the code was generated. A label the type
was given since cannot be read: reading the row that holds one is an error,
naming the type, the label and the need to generate again, wherever in the row
it is, in an array, a range, a composite or a domain too. For that the labels in
an array or a range are read with the row, and not when they are first asked
for. Rows without it are read as before, and the known labels are sent as
before.

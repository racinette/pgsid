# Go enums

A value of an enum type is a struct of the type's own, declared in the package
of its schema, that holds one of the type's labels. Two enums are two types,
also where they have the same labels, or the same name in two schemas, and no
string is converted to either.

A column or a domain whose CHECKs admit only some values is such a type too, over
those values in the order of the type beneath it.

## Obtaining a label

Each label is a package variable named after the type and the label's words, a
label with no letter or digit being `Unnamed`. Go has no constant of a struct,
so the variables could be assigned; a program that does changes what its own
code writes by that name and nothing pgsid reads or sends. A variable or function
whose name another type of the package has ends in an underscore.

Two labels may come to one name, such as two that differ in the case of the
first letter. The labels are named in the order the type declares them, and one
whose name a label before it has takes the least number from 2 that leaves it a
name of its own. A label added after the others therefore renames none; one
added before others may.

A label from outside is parsed. The parser takes the type's labels as they are
written and refuses any other text with the SQLSTATE and message the server
gives, returned as an error; a form of it panics instead. No setting changes
what it takes. A value prints as its label, and JSON holds the label as a
string, read back by the same rules.

## The zero value

The zero value is none of the labels, whatever they are, an empty one included.
It says that it is not valid, prints as nothing, and is refused with an error
wherever a label is needed: sent to the server, written as JSON, put in an
array, a bound of a range or a field of a composite. A CHECK that reads it is
left to the server. A column that may be NULL is wrapped as any other is, and
NULL is not the zero value.

## Comparing labels

`==`, a `switch` and a map key tell labels apart, and a key gives the label as a
string. A method gives the order, which is that of the type's declaration and
not that of the labels' text; `<` does not compile. The zero value comes before
every label. Arrays, ranges and composites order the labels in them as the type
does.

## Labels added later

The labels are those the type had when the code was generated. A label the type
was given since cannot be read: reading the row that holds one is an error,
naming the type, the label and the need to generate again, wherever in the row
it is, in an array, a range, a composite or a domain too. For that the labels in
an array or a range are read with the row, and not when they are first asked
for. Rows without it are read as before, and the known labels are sent as
before.

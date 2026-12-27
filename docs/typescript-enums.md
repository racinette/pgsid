# TypeScript enums

A value of an enum type is the label itself, a string, typed as a member of a
TypeScript enum that is declared for the compiler alone, so no code stands for
the type. It is usable wherever a string is and serialises as one. A bare string
is not a value of an enum, even with a label's text, and a label of one enum is
none of another, also where the two have the same labels, or the same name in
two schemas. A domain whose CHECKs admit only some texts or labels is such a type
too, while a column whose CHECKs do is a union of the plain texts.

The type is a type alone: naming a member of it as a value is a compile error,
and the constants below give the value. The type of one label is a member of the
enum's type, or is taken from it by the label's text where that is no
identifier or spells a number. An enum without labels is `never`.

## Obtaining a label

Each enum has an object of its constants, one for each label and named exactly
as the label is, so a label that is no identifier is reached with brackets and
two that differ in case are two. The object holds nothing else and has no
prototype, so no label is hidden by a property every object has.

A label from outside, such as a request's, is read by a function of the type. It
takes the type's labels as they are written and refuses any other text with the
SQLSTATE and message the server gives, returned as a result. No setting changes
what it takes.

The two and the element type that arrays take are exported by the schema's
generated module, with a trailing underscore where another of the schema's types
has the name.

## Comparing labels

Two labels are equal exactly when they are the same string, so `===` compares
them and a label is its own key in a map, and indexes a record over the type. A
text compares with a label too, and one that is no label of the type is a type
error there.

A test of a label, by its constant or its text, narrows the value, and a row
whose other columns a CHECK ties to it. A `switch` over the constants is known
to be exhaustive. One over the texts narrows in each case, but the compiler does
not see that the texts are all of the labels.

The order of an enum is that of its declaration and not its labels' text. A
function of the type gives it, for sorting too; `<` compiles on labels, being
strings, and is alphabetical. Arrays, ranges and composites order the labels in
them as the type does.

## Without a schema module

Where no schema module is generated, each query's or expression's module
declares the enums it names. They are one type to the compiler in every module,
so a label read by one query is given to another. There are no constants then,
and a label comes from a row or from a constructor of the runtime package given
the type and its labels.

## Labels added later

The labels are those the type had when the code was generated. A label the type
was given since cannot be read: a query whose row holds one fails, naming the
type, the label and the need to generate again, wherever in the row it is, in an
array, a range, a composite or a domain too. Rows without it are read as before,
and the labels known keep their order, which an added label does not change. A
string that is no label, forced past the compiler, is refused where it is sent,
compared or checked.

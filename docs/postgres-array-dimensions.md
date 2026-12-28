# Array dimensions

PostgreSQL array types do not say how many dimensions an array has. Generated
types assume one unless the schema or the query says otherwise. For a column a CHECK
constraint over `array_ndims` says it, which the server holds the values to, or a
note beside the column, which changes nothing in the database:

```sql
CREATE TABLE measurements (
  matrix integer[] CHECK (array_ndims(matrix) = 2),
  readings integer[] -- @check array_ndims(readings) IN (1, 2)
);
```

A domain over an array has a CHECK or a note of its own, over `VALUE`. It holds for
every column, element and field of the domain, and a column's own note must agree:

```sql
-- @check array_ndims(VALUE) = 2
CREATE DOMAIN matrix AS integer[];
```

For its own parameters and results, a query or an expression says it. An entry
declares depths under its name line, before its statement, naming a
parameter as the statement writes it and a result column by its name:

```sql
-- name: Reshaped :one
-- dimensions: @cells 2
-- dimensions: grid [1, 2]
SELECT @cells::integer[] AS grid;
```

An entry's declaration holds for every target, and overrides what its
parameters and columns would take from the columns they are written to or read
from. It must name an array the entry has.

Element types are those of PostgreSQL, including domain types.

In TypeScript an array is a value of one class, typed by its elements and by its
number of dimensions, and several allowed depths make a union of the class at
each. Its elements may themselves be arrays, as those of a domain over an array,
which are no further dimension. Generated queries read any lower bounds and send
them back. A depth the column does not declare fails to read, with an error
naming the note or the CHECK, and an array of such a depth is refused as a
parameter and by a CHECK's validator.

In Rust an array is a value of one type, generic over its elements and its
number of dimensions, and several allowed depths make an enum with a variant for
each. The elements of a domain over an array are arrays, which are no further
dimension. Lower bounds are kept from reading to sending. A depth the column does
not declare fails to read, with an error naming the note or the CHECK; one it
does not declare cannot be written, since the depth is part of the type.

In Go an array is a value of the type for its number of dimensions, generic over
its elements, and several allowed depths make a sealed interface the type of
each implements. The elements of a domain over an array are arrays, which are no
further dimension. Lower bounds are kept from reading to sending. A depth the
column does not declare fails to read, with an error naming the note or the CHECK;
one it does not declare cannot be written, since the depth is part of the type.

Direct writes inherit what the destination column says. CTEs and views keep
what the source says, and slices keep the source depth. Scalar subscripts yield
the PostgreSQL scalar type; insufficient indices can produce SQL NULL.
Unknown transformations fall back to the described PostgreSQL type with the
default depth.

SQL NULL remains distinct from an empty array. An empty array has no
dimensions, whatever its column declares. Element nullability applies to scalar
members rather than intermediate lists.

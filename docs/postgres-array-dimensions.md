PostgreSQL array declarations do not enforce nesting depth. Generated types
assume one dimension unless a declaration says otherwise: a target's column
mapping for a column's values, or a line beside a query or expression entry for
that entry's parameters and result columns. A declaration describes the
expected depth; it does not alter the database.

```yaml
sql:
  codegen:
    typescript:
      mappings:
        column:
          public.measurements.matrix: { dimensions: 2 }
          public.measurements.values: { dimensions: [1, 2] }
    go:
      mappings:
        column:
          public.measurements.matrix: { dimensions: 2 }
          public.measurements.values: { dimensions: [1, 2] }
```

An entry declares depths under its name line, before its statement, naming a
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

Element types remain inferred from PostgreSQL, including domain types. A
dimension annotation cannot accompany a JSON Schema mapping. Go also accepts
type overrides: an element type mapping keeps the annotation, while a column
type override or a complete array type override conflicts with it.

In TypeScript an array is a value of one class, typed by its elements and by its
number of dimensions, and several allowed depths make a union of the class at
each. Its elements may themselves be arrays, as those of a domain over an array,
which are no further dimension. Generated queries read any lower bounds and send
them back. A depth the column does not declare fails to read, with an error
naming the setting to change, and an array of such a depth is refused as a
parameter and by a CHECK's validator.

In Rust an array is a value of one type, generic over its elements and its
number of dimensions, and several allowed depths make an enum with a variant for
each. The elements of a domain over an array are arrays, which are no further
dimension. Lower bounds are kept from reading to sending. A depth the column does
not declare fails to read, with an error naming the setting to change; one it
does not declare cannot be written, since the depth is part of the type.

In Go a fixed depth produces nested slices. A depth is never inferred from how a
value nests: below its declared levels a slice is one element.

Go represents an explicit list of depths with flat elements and dimension
metadata, retaining custom lower bounds. Generated Go executors check those
depths on input and output. Fixed-depth Go outputs are checked and reshaped by
the executor as well. Fixed-depth Go inputs are assumptions without additional
dimension validation.

Direct writes inherit the destination annotation. CTEs and views preserve
source annotations, and slices keep the source depth. Scalar subscripts yield
the PostgreSQL scalar type; insufficient indices can produce SQL NULL.
Unknown transformations fall back to the described PostgreSQL type with the
default depth.

SQL NULL remains distinct from an empty array. An empty array has no
dimensions, in TypeScript and Rust whatever its column declares. Go accepts empty
arrays with zero dimensions for every allowed depth. Element nullability applies to
scalar members rather than intermediate slices.

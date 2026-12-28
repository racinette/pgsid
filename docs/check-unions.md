# CHECK-derived types

A table's CHECK constraints often say more than its column types: that a text
column holds one of a few words, or that one column is set exactly when another
holds a given value. Generated types carry both facts, as TypeScript shows here.

```sql
CREATE TABLE payments (
  status text NOT NULL CHECK (status IN ('open', 'closed')),
  kind pay_kind NOT NULL,
  paid_at date,
  CHECK ((kind = 'paid') = (paid_at IS NOT NULL))
);
```

```ts
type Row = { status: 'closed' | 'open'; kind: PayKind; paid_at: Date | null } & (
  | { kind: PayKind.paid; paid_at: Date }
  | { kind: PayKind.pending | PayKind.refunded; paid_at: null }
)
```

A column whose CHECKs admit only some literals takes their union, a type the
texts and numbers themselves are of. CHECKs that tie columns together add one
union per group of columns, intersected with the flat row type the way
outer-join presence groups are, so testing `kind` narrows `paid_at` and leaves
other groups alone. An enum's labels are members of its type, which a test of a
label's text or of its constant tells apart.

In TypeScript two columns with one list are interchangeable. In Rust and Go each
such column has a type of its own, named after its table and column, with the
constants, the parser, the texts and the refusal of anything else that an enum
has there. In every language a text from outside is read as a column's value by
a parser of the column, whose refusal has the SQLSTATE of the server's and names
the column, since several CHECKs may have made the list. A column of integers
reads a number of its own type the same way, as a domain of them does.

## Where the types apply

- **Rows read**, in query results, views and table select types: columns that
  pass a base table's column through unchanged, from one row of it. A row
  reached through an outer join may be absent, which adds the all-NULL member.
  A column of a set operation takes the union of its branches' literals when
  every branch passes such a column through, and no cases. Expressions and
  casts are not narrowed, and neither is a column by the query's WHERE clause.
  In Rust and Go a result has the type of the column it passes through; one of
  a set operation has that of the first branch whose list is the whole union,
  and where no branch's is, a type of the query's own. Stored rows meet the
  table's validated CHECKs, including its inheritance tree's, so a `NOT VALID`
  CHECK narrows nothing here: older rows may break it. A foreign table's CHECKs
  do narrow, although no server enforces them: PostgreSQL has them as the user's
  promise about the remote rows, and its planner relies on it.
- **Values written**: query parameters written straight to a column, and
  table insert and update types, meet the enforced CHECKs, `NOT VALID` ones
  included. A parameter takes its column's literals, and parameters written to
  one row take that row's cases over the columns they supply; columns left to
  defaults or to the stored row may hold anything. An insert may leave out a
  column only in cases where its default or NULL fits. An update type takes
  literals only, since the rest of the row is the stored one. In Rust and Go a
  parameter has a column's type where the statement writes it to that column
  alone; one written to two such columns, or only compared, has the type
  beneath.
- **Domains**: a domain whose CHECKs, with its base domains', admit only some
  literals is an enum of them in every language, and a type of its own, so
  every column, parameter and row of the domain is. A `NOT VALID` domain
  constraint narrows nothing, since stored values may predate it.

## The values of a domain's list

The list holds what the server takes, whatever the CHECK writes: a number out of
the type's range, a text longer than the type's length, a value that another of
the domain's CHECKs refuses and one that makes a CHECK fail are none of it. So a
domain over another has those of the other's values that its own CHECKs admit,
and one over an enum the labels they admit. A list may have one value, the empty
text, or none. One that writes NULL is no list, since `VALUE IN ('a', NULL)` is
never false, and one that admits every label of an enum is the enum's.

A value has a constant where the server is certain to take it. One that a
`NOT VALID` constraint refuses may be stored, and one whose CHECK is left to the
server, or turns on its encoding, may be refused, so such a value is of the
type, read from the server, and has no constant.

A CHECK that calls a function of an extension, or of a stub that stands for one, is
left to the server like any whose function has no translation: what a stub's body
gives is not what the function does.

## Members

A group's members follow its discriminant: a column whose value fixes the other
columns' shapes, preferring an enum, then a boolean, then a literal set, then
fewer members. A domain that is a list of texts counts as an enum. Each value
the CHECKs mention is a member, values they never mention behave alike and
share one, NULL is one more, and a value no row can hold is none:

```ts
| { state: 'paid'; since: Date }
| { state: 'pending'; since: null }
| { state: 'refunded'; since: Date | null }   // matched by no CASE branch
```

TypeScript tells the members apart by a text, a label, a boolean or a NULL. It
does not by a number that carries a mark, as integers do, so a test of one
leaves the other columns as they are, while the members still refuse a row they
do not have.

Without such a column, which columns are NULL tells the members apart, as for
`num_nonnulls(a, b, c) = 1`. Without either, a member is a set of combinations
that one shape describes, and the members may overlap. A query that selects some
of a group's columns gets the members of what it selected.

## Few members, nothing lost

A union says all that the CHECKs say of its columns, and says it in few members:

- Columns that are NULL together are one shape, however many they are:
  `num_nulls(p1, …, p10) IN (0, 10)` has two members.
- Columns that say nothing of each other are separate unions, never their
  product, also where one CHECK ties two groups by `AND`.
- A union that excludes no combination is not there, as with
  `num_nulls(p1, …, p10) >= 0`.
- Where many combinations are left, a member leaves columns open that may be
  either way, and the members together admit the combinations and no other. At
  least one of ten columns is ten members, not a thousand:

```ts
| { p1: string; p2: string | null; p3: string | null }
| { p1: null; p2: string; p3: string | null }
| { p1: null; p2: null; p3: string }
```

These members are disjoint, so that a test of a column for NULL narrows a row
read and one member is the row in Rust and Go. For values written in TypeScript
they overlap, `p1` being open in the second and the third: a value whose other
columns may or may not be NULL is then assignable by the one column it sets.

What a union takes has technical limits: the combinations the analysis holds, and
for TypeScript the product of the unions of one row, which its compiler expands.
Past one, the columns have the types they have by themselves, which is sound,
and generation reports a warning that names the table or the type and the
columns.

## What is read

Each CHECK is evaluated over a small set of abstract states per column: NULL,
each literal the CHECKs compare it with, and any other value (an enum's labels,
a boolean's two values and a domain's list instead of "other"). A row value's
states are NULL, all its fields NULL, some of them and none, since null tests ask
about the fields; its type says no more than whether it is NULL. Equality, `IN`,
`= ANY` and `<> ALL` over literal lists, `IS [NOT] DISTINCT FROM`, null tests,
boolean connectives, `CASE`, boolean columns and comparisons of truth values are
read, and the counts of `num_nulls` and `num_nonnulls`, compared by any operator,
`IN`, `ANY`, `ALL` or `BETWEEN` with whole numbers or with another count. Anything else may be TRUE, FALSE or
NULL, so it never excludes a case. A combination survives when every CHECK may
be TRUE or NULL for it, as PostgreSQL accepts a row whose CHECK is NULL; the
types describe at least every row PostgreSQL accepts.

Literals become types only where unequal literals are unequal values and the
literal is the value the column holds: text and varchar under a deterministic
collation, enums, integers and booleans. `char(n)` compares without trailing
blanks and is not narrowed; neither is numeric, whose `1.0` and `1` are equal.
A domain that compares under a nondeterministic collation is no list either.

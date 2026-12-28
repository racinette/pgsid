# Notes in SQL

A fact about one table, column, view or function that its declaration does not
say is written beside it, as a note: a comment that pgsid reads. Notes stand in
migrations, in extension stubs and in the files of `stubs.schema`. The server sees
a comment, and generated DDL has none of it.

```sql
CREATE TABLE measurements (
  id bigint PRIMARY KEY,
  cells integer[], -- @check array_ndims(cells) = 2
  payload jsonb NOT NULL -- @json Payload
);

-- @check (value IS NULL) = (unit IS NULL)
-- @notnull taken_at
CREATE FUNCTION latest(sensor text, OUT value numeric, OUT unit text, OUT taken_at timestamptz)
  LANGUAGE plpgsql AS $$ … $$;
```

## What is read as one

A note is a line of a comment that begins with `@` and the word of a note, with a
space or nothing after the word: `-- @json Payload`, or the same within `/* */`.
An `@` further on in a line is prose, and so is a word that is no note's, as in
`-- @param id the user`. A word that is nearly a note's, such as `@notnul`, is
prose too, with a warning that names the note.

A note stands in one of two places:

- directly above the statement that creates what it is of, among other comments but
  with no empty line between. It may go on over the comment's next lines, to an
  empty one or the next note. A line that a migration tool reads ends it too;
- at the end of the line that defines a column, in `CREATE TABLE`, or that adds or
  alters one, in `ALTER TABLE`.

Text in a string or in the body of a function is no comment, and holds no notes.

## `@check`

`-- @check <condition>` above a function, an aggregate, a view or a materialized
view says what holds of every row it gives. It is a CHECK constraint over the
columns of the result: PostgreSQL reads it by the rules of one, and one that comes
out NULL is held. A result of one value without a name is `VALUE`. A function's
condition may name its arguments, those without a name as `$1`:

```sql
-- @check VALUE IS NOT NULL OR fallback IS NULL
CREATE FUNCTION setting(name text, fallback text) RETURNS text …
```

A query that calls it takes from the condition which columns are never NULL, also
where that depends on the arguments, and which are NULL together. A note is of what
a function returns whenever it runs: a `STRICT` one does not on a NULL argument, and
its result is NULL there without the note saying so.

Beside a column `@check` tells how many dimensions an array has, which its type does
not: `array_ndims(cells) = 2`, `IN (1, 2)`, a comparison or `BETWEEN`. A CHECK
constraint that says the same tells it as well, and needs no note. Any other
condition on a column is a CHECK constraint of its table, and is refused as a note.

Above a domain over an array it says the same of every value of the domain, as a
CHECK of the domain does. A column of the domain needs no note, and one it has must
agree:

```sql
-- @check array_ndims(VALUE) = 2
CREATE DOMAIN matrix AS integer[];
```

## `@notnull`

`-- @notnull a, b` is short for a `@check` that each column is not NULL. With no
columns it is of all of them.

## `@json`

`-- @json Payload` beside a column of `json` or `jsonb`, or of a domain over one,
gives its documents the type of the JSON Schema in the file `Payload.json`.

## `@unchecked`

Above a function, a procedure or a `DO` block in PL/pgSQL, it leaves out the check
of the body. What follows the word is the reason, for the reader alone. It is for
a report that is wrong; a table that the application's session creates is better
declared, since the body is then checked against it.

## `@definition` and `@conservative`

Above one materialized view, each chooses how the nullability of its rows is
inferred: through the view's definition, or not at all, for a snapshot that may be
older than what the definition promises now. It goes before the project's default,
and together with `@check` and `@notnull`, which hold either way.

```sql
-- @conservative
-- @notnull day
CREATE MATERIALIZED VIEW daily_totals AS SELECT …
```

## What a note is of

A note is of one object. It stays with the function, view or column as migrations
rename it or move it to another schema, and goes when they drop it. Of overloaded
functions each has its own. A migration that replaces a function or a view with
another body replaces its notes: it says them again, or there are none. A column
keeps its note until its type changes or a later line says another.

What is noted of a view holds of the rows read through it. A row that a statement
writes through the view need not be one the view shows, as with the view's own
`WHERE`: a note says nothing of what is written and returned.

## Of a migration that cannot be edited

A migration that has been applied often cannot be edited, since its tool keeps a
checksum. A file of `stubs.schema` may then declare the object again, with the
notes. The declaration is not applied. It gives its notes to the object as the
migrations leave it, and has to agree with it:

```sql
-- @notnull day
CREATE VIEW report AS SELECT;

-- @conservative
CREATE MATERIALIZED VIEW daily_totals AS SELECT;

CREATE TABLE measurements (
  cells integer[] -- @check array_ndims(cells) = 2
);

-- @notnull taken_at
CREATE FUNCTION latest(sensor text, OUT value numeric, OUT unit text, OUT taken_at timestamptz)
  LANGUAGE sql AS '';
```

- A view is declared by its name: `AS SELECT` without columns is a whole query.
  Columns that are written must be the view's, by name and type.
- A table is declared with the columns that have notes, by name and type.
- A function is declared by its signature and result. One with other arguments is
  another function, declared beside it, with a warning that the notes are not of
  the one the migrations make.

Conditions add to those of the migration, and all hold. A second note of any other
kind, such as `@json`, is an error that names both.

## A note claims, a body proves

pgsid reads the bodies of SQL and PL/pgSQL functions and the queries of views. A
note that says what they prove changes nothing. One that a body proves false is an
error that names the row:

```text
@check error IS NOT NULL of function public.place(id bigint, OUT error text) is
false: it returns a row where error is NULL
```

What a body does not prove either way is taken from the note, as it is said. No
server enforces it, so a wrong note makes a wrong type.

For a materialized view a note says what holds of the rows it stores, whichever way
its nullability is inferred otherwise.

## Errors

Each is reported at its place, in the note where it can be:

- a note above nothing, beside no column or beside several;
- one on a kind of statement it is not for, such as `@notnull` above a table;
- a condition PostgreSQL refuses as a CHECK, one that says nothing of the result,
  or one that names a column or an argument that is not there;
- numbers of dimensions that a CHECK constraint of the column rules out;
- `@json` of a schema there is none of, or on a column of another type;
- a note of a column that its domain does not agree with;
- `@definition` and `@conservative` of one view;
- a second `@json` or `@unchecked` of one object;
- a declaration that does not agree with what the migrations make, with both places.

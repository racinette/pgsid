# What a PL/pgSQL body returns

A function written in PL/pgSQL is declared with types, and a type says little
about NULL. The body says more. It is read without being run, and what holds of
every row it can return is concluded from it.

The rule is that nothing is claimed that a call could contradict. What is not
followed is unknown, and what is unknown can be NULL.

## What is concluded

Each way to return a row is an outcome: a `RETURN`, a `RETURN NEXT`, a
`RETURN QUERY`, or the end of a body with output columns. An outcome says of
each result column that it is never NULL, always NULL, NULL only where one of
certain arguments is, or unknown, and which literals it can hold where those are
known. It also says which arguments are NULL or not on that way. A `STRICT`
function that returns no set has one more outcome for each argument: the NULL it
gives without running.

Conditions are drawn from the outcomes, in the form of a CHECK constraint. For

```sql
CREATE FUNCTION place(id bigint, OUT status text, OUT error text) …
  IF NOT FOUND THEN
    status := 'failed';
    error := 'no such order';
    RETURN;
  END IF;
  status := 'ok';
```

they are

```sql
status IS NOT NULL
status IN ('failed', 'ok')
error = 'no such order'
(status = 'failed') = (error IS NOT NULL)
```

A condition names the result's columns, or `VALUE` where the function returns
one value without a name, and the arguments by name. An argument without a name,
or with that of a result column, is `$1`, `$2` and so on. As with a CHECK, a
condition that comes out NULL is not broken: `error = 'no such order'` allows an
`error` that is NULL.

## What queries take from it

A result column that no outcome leaves NULL is NOT NULL in a query that calls the
function, in `FROM`, among the expressions or expanded with `.*`. A column that
depends on arguments is NOT NULL where the call's arguments are. Columns that are
NULL together are a presence group where the function is the only one of its
`FROM` item. The other conditions are concluded and not yet used by queries.

A call of an overloaded function that may be any of several is NOT NULL where the
body of each is. A set-returning call among the expressions has what its rows
have, and a subquery or an expression of a body without a row is NULL. A
composite result used as one value is NOT NULL where one of its fields is.

Where a body does not prove what its author knows, a note above the function says it,
in the same form of a condition, and queries take it as a conclusion. A note that
an outcome contradicts is an error that names the outcome.

## How a body is read

The variables are followed through the statements in order. A variable starts as
its default or NULL. A test narrows what is known on each side of it: after
`IF v IS NULL THEN RETURN 0; END IF`, `v` is not NULL. A test that comes out NULL
goes the way of false. Where ways meet, a limited number of them is kept apart,
and past the limit they are merged into one that allows whatever any of them
does. A loop is read until another round adds nothing, and the way past a loop
that never runs is kept.

An exception handler starts with the variables as any statement of its block may
have left them, because the values assigned before the error stay.

Expressions and queries inside the body are read by the same analysis as a query
of the application, with the variables as known columns. A query into variables
that finds no row sets them to NULL, unless it is `STRICT`, always has a row, or
`FOUND` was tested. An `INSERT … RETURNING` has its row unless a conflict clause,
a trigger or a rule can take it away.

A call of another PL/pgSQL function is NULL where that function's body says. A
function that calls itself is read again with its own conclusions until they stay
the same.

## What is not followed

Nothing is concluded of these functions:

- trigger functions and procedures;
- functions that return `record` without output columns, whose columns the call
  declares;
- functions with a polymorphic result, whose type each call decides;
- bodies that mention `search_path`, since the names in them can change meaning.
  A `search_path` set on the function itself is followed;
- bodies that take more work than is allowed for one function. Generation reports
  a warning that names each, once a query asks about any function.

These values are unknown:

- what `EXECUTE` and `FETCH` put into variables, and what `CALL` returns through
  its arguments. An `EXECUTE` leaves all other variables as they were;
- the rows of `RETURN QUERY EXECUTE`;
- what comes from a table whose name some body also creates as a temporary table,
  because the temporary one is found first. This holds for every function, since
  the temporary table outlives the call. A temporary table that the application
  itself creates under the name of a permanent one is not seen;
- a name that is both a variable and a column where no directive decides, which
  PostgreSQL refuses;
- a call of an overloaded function whose candidates cannot be told apart, unless
  the body of each gives a value that is not NULL.

`ASSERT` proves nothing, because the server can be set to skip it. That two
unknown values are equal is not remembered.

A NOT NULL domain by itself proves nothing, in a variable, a result, a cast or a
stored column. PostgreSQL checks it where a value of another type is converted to
it, by an assignment, a cast or a `RETURN`, and the value is not NULL after that.
A value that is of the domain already passes unchecked, and an outer join or a
query without a row makes it NULL. A `NOT NULL` of the variable or the table
column does count.

## Temporary tables in the check of a body

A body that creates a temporary table and then reads it is valid, and the table
is not in the schema when the body is checked. The table is therefore created
before the check, from the body's own statement, inside the transaction that
validates the schema and after temporary objects are discarded. It is removed
when that body has been checked. A wrong column of it is still an error, and so
is a relation that nobody creates.

This covers temporary tables, views and sequences, with a column list or
`AS SELECT`, columns added by `ALTER TABLE`, and an `EXECUTE` whose text is one
literal. A query after `AS` is planned and not run, with the body's variables
declared around it. `DO` blocks are treated alike.

The relations of a function that the body calls are there too, directly or
through further calls, because they remain when it returns. The other direction
does not hold: a function that reads what its caller created is checked by itself
and reported. The table it reads can be declared for it, in a file of what the
migrations do not hold, and is then there for every body and every query.

A relation is left out where its statement fails outside the body, such as an
`AS SELECT` that reads a field of a record or the variable of an integer loop. The
check then reports it as missing.

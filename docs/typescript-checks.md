# TypeScript CHECK evaluation

Generated TypeScript evaluates a schema's CHECK constraints the way the server
would on a row it is sent, in the validators of its tables and domains and in
its queries, before they send a row.

## CHECK validation

Each table's and domain's checks evaluate to one result per check, in the order
the server meets them: the readings of the values in column order, a domain
column's checked against its domain as it is read, then the NOT NULL
constraints, then the table's checks. Validating the same input gives what the
server would answer: success, or the first check that rejects it, as a violation
naming the check's owner and constraint when the check is false, or as the
server's SQL error when evaluating it raises one; a NOT NULL constraint refusing
a NULL fails with the server's 23502 error, naming its column. A column a NOT
NULL constraint holds that the input leaves out is the database's, whose
NULL-ness is undecided unless every value the database would give it is not
NULL. True and NULL pass, and checks only the database decides or the evaluator
does not support are skipped so any later definite failure is still reported. A
table's validation takes the columns given, leaving an omitted one to the
database, or a complete row, whose type requires every column as a value or
NULL, so a row missing one does not compile. Query prevalidation is that
validation over the row a statement writes, a violation failing with SQLSTATE 23514.

## CHECK inputs

Generated CHECK validators and query prevalidation take the same shapes and read
them as the server reads the parameter. A value sent as text, such as an ACL
item, goes through that type's own input function in the evaluator, under the
connection's settings or those a validator is given. A JSON value is read by the
document it holds, whose text is not parsed again; one nested deeper than 500
levels is left to the server, whose stack decides whether it reads it. A value
the server would reject as input, such as a timestamp outside the input range or
malformed text, fails each check that reads it with the server's error, even a
check whose CASE would not reach it: the server would refuse the statement
before any check ran. A supplied value whose reading cannot be decided, such as
text of a type that turns on a setting not given, leaves each check that reads
it undecided for the same reason. A column left out stays undecided only where a
check actually reaches it. A value of the wrong shape is a type error, also
where a check only tests the value for NULL, and so is text that is no label of
its enum. A typed value is read as the value
it holds, and a typed NULL as NULL. A value its type allows that no driver
sends, such as a fractional integer or text holding a lone surrogate, leaves no
statement for the server to check, so evaluating and validating return a
conversion failure naming the input instead of any check's result.

The column's type modifier applies as it does on input: a varchar longer than
its length fails, trailing spaces past it are dropped, and a numeric rounds to
its scale before any check sees it. Elements of arrays, fields of records and
bounds of ranges convert the same way, each through its own type and modifier. A
part of a domain type is read through its base type under the modifier the
bottom domain of its chain declares, then meets the domain's constraints as
domain input applies them, NOT NULL first and base domains before derived ones,
failing with 23502 or 23514. The server reads a container's parts in order, so
the first part it rejects fails the whole value, an integer outside its type's
range with 22003, and a part that cannot be decided, such as one that turns on a
setting not given, leaves the checks reading the whole value to the server rather
than decided around that part.

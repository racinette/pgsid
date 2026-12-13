# Subquery evaluation

A subquery whose rows are written out in its text or yielded by a set-returning
call — a VALUES list, or a SELECT over no relation, over one VALUES list or
over one integer `generate_series` or `unnest`, filtered by WHERE — is evaluated
the way the executor scans a subplan. Rows are produced in the order written or
generated, and fetched one at a time: a call's arguments are computed once, on
the first fetch, and the scan fetches no row after the consumer stops, so a
series of any length costs only the rows it is read for. Each row's values are
computed before its filter reads them, and a row that passes yields its
outputs. One set-returning call among the outputs expands each row that passes
the filter into a row per value it returns, as the executor projects a set.
Aggregates among the outputs make the subquery one row instead: each row that
passes the filter advances every aggregate through the transition function its
catalog row names, a strict one skipping a NULL argument and taking the first
argument as a state that has none yet, and the outputs are computed once from
the final values. An aggregate whose state is internal to the server is not
evaluated. LIMIT and OFFSET, computed once on the first fetch, pass on the rows
after the offset until the count, and the scan fetches no more; a row before
the offset is still computed, as the executor computes it before discarding
it. UNION ALL appends its arms' rows in order, each column resolved to the type
PostgreSQL resolves a set operation's columns to. ORDER BY reads every row
before any reaches the limit or the consumer, then sorts them by each key in
turn with the btree comparison the key's type defaults to, ascending with NULLs
last unless written otherwise. A key that names an output, by its name or its
position, reads that output; any other key is computed for each row after its
outputs. A key that reads no column of the row is one value across the rows, and
the planner drops it; with every key dropped the rows are not sorted, and are
read only as far as the consumer reads, each key still computed per row. A
set-returning output no key names is expanded once the rows are sorted, only for
the rows the consumer reaches. DISTINCT, and UNION without ALL, keep one row of
each group that is equal on every output by the equality the outputs' types
default to: every row is read and sorted by the keys ORDER BY writes and then
by each output, and a row equal to the one before it is dropped before the
limit counts it. DISTINCT ON sorts by the longer of its expressions and the
ORDER BY they lead, and keeps the first row of each group equal on them.
INTERSECT and EXCEPT, with or without ALL, read every row of the first input
and, where it has one, of the second; each input is sorted by every column, and
the two merge group by group, NULLs equal, each group of the first input
yielding its first row as many times as the operation counts it. The consumer
stops where the executor stops: EXISTS at the first row, IN and ANY at the
first true comparison, ALL at the first false one, and a scalar subquery raises
on a second row. A NULL comparison decides ANY or
ALL only when no row decides it. With no rows, ANY is false, ALL true, a scalar
subquery NULL and ARRAY empty. EXISTS reads no outputs, because whether a row
exists is its whole value; PostgreSQL drops them and the ORDER BY before running
it, unless they hold a set-returning call, whose rows decide whether any exists,
or the body aggregates.

Rows that tie under ORDER BY keep the order they were read in. The server's sort
need not keep them so, so where rows that tie differ and the consumer reads
their order — ARRAY, IN, ANY and ALL, or a limit — the subtree has no one value
and stays open. Of rows that DISTINCT or UNION make one, the first in that order
is kept, where the server's plan may keep another, so where those rows differ,
as numerics of different scales do, a consumer that reads a value of the row
kept — any but EXISTS — stays open too. The rows they leave come out sorted only
by the keys ORDER BY writes, and in the order the plan picks among rows that
share those keys, or among all of them when it writes none, so ARRAY, IN, ANY
and ALL, or a limit under any consumer but EXISTS, over two such rows stays
open; DISTINCT ON leaves open only which of the rows tying on every key it
keeps. INTERSECT and EXCEPT may hash instead, yielding the groups in an order
of their own and keeping a group's first row as read, and INTERSECT reads first
the input the planner estimates has fewer groups, so a group keeps that input's
row and a failure in the other is reached only where the first has a row; where
either choice changes the value, the subtree stays open. A generated expression
function returns one answer, and takes the evaluator's order and plan.

Cost also picks which rows some plans compute: a DISTINCT whose outputs are each
one value across the rows, reading no column of the row or equated with a
constant by WHERE, keeps its first row or hashes every row, an arm of a UNION
with such outputs is merged lazily or read whole, and IN or ANY over one strict
operator that hashes stops at the match or, when the planner's estimate of the
rows' size fits a memory setting, hashes every row. A failing row past where a
plan stops leaves the subtree open. A generated expression function takes the
plan that stops for a DISTINCT of constants, which the planner always offers,
and the plan that reads every row otherwise. A WHERE equality may also leave an
ORDER BY no key, and the server then reads lazily, and an equality such as an
array's looks its hashing up on the compared type; neither is modelled, so a
failure in a row past the first, or past the match, stays open there in every
context, unless an ARRAY reads every row.

A subquery is planned before its rows are evaluated, as the server plans it.
The planner computes the constant parts it keeps — a VALUES list's rows, the
outputs, the filter — so one that fails makes planning fail even where the scan
would never reach its row or a filter rejects it. A subquery whose planning
fails has no value: no row the statement returns ever computes it.

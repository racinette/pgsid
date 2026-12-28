# Versions of a row

One statement can meet several versions of the same row, and a fact that holds
of one need not hold of another. A write has the row it found and the row it
leaves; a lock has the row of the snapshot and the row as it is after the wait.
Every claim about NULL says which of them it is about.

## The row read and the row written

A CHECK holds of both. The WHERE of the statement tested the old row, and holds
of the new one only through columns the write leaves alone. What was written,
and the branch conditions of RETURNING, describe the new row.

A view's own WHERE says which rows are READ through it: those of a query, and
the OLD row of a write. It says nothing of the row a write leaves behind, which
may be one the view no longer shows, unless a check option of the view, or a
cascaded one above it, refuses such a row. What the write leaves alone is still
what was read.

## What relates two rows holds within one snapshot

A key promises that the referenced row is there when both rows are seen as of
one moment. A row the statement locks or changes is not: at READ COMMITTED PostgreSQL waits for a
concurrent change of it, reads the new version, and keeps every other row as it
was. A row the statement writes was never in the snapshot, and nor is what the
same statement wrote elsewhere. So a key entails nothing from such a row, and
nor does another FROM item computed from it, which may be kept from the version
before. What is asked of the version itself stays: PostgreSQL tests the WHERE
and the join conditions again and drops a row that fails, and the constraints on
one row hold of each version. A lock on a subquery or a view is one on the
tables it reads; it does not reach into a common table expression.

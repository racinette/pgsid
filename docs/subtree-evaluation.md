# Subtree evaluation

## The idea

Parts of a statement have a value that nothing about the query can change. In
`CASE WHEN 1 > 2 THEN NULL ELSE x END`, the guard is false for every row, every
parameter binding and every session — so the arm is dead and the expression is
just `x`.

Reading that syntactically means a constant evaluator for PostgreSQL
expressions, which has to match PostgreSQL exactly or produce unsound claims. A
home-grown one is banned here, and rightly. The evaluator used instead is the
one that already checks constraints in generated code: every function and
operator in it is a port of PostgreSQL's own algorithm, held against PostgreSQL
in every target language, and every value it cannot decide without the
database is reported as unknown rather than guessed. Subtree evaluation runs
that evaluator inside the generator, over the subtrees whose value nothing can
move, and the walk consumes the answers as data.

So there is one analysis. Whether a subtree may be answered and what its value
is are the same question, asked of the same code that answers it in the
application.

## What makes a subtree closed

A subtree is a candidate when it names nothing: no column, no parameter, no
relation, no query beyond rows its own text writes out. Every node kind the
evaluator has never met keeps its subtree open. **That is what makes the
evaluator scope-blind: it never resolves a name in the query's scope, it only
detects one.** The one scope it resolves names in is a subquery's own, over the
rows the subquery writes out; a name found nowhere in it reaches the query's
scope and keeps the subtree open. Joins, aliases, correlation and lateral
references are therefore somebody else's problem by construction rather than
by care.

A candidate yields an answer only when all of these hold:

- it binds — the evaluator lowers every node in it;
- every call it makes is a plain function marked immutable, whose value is a
  fact of its arguments rather than of the moment, the session or a set of
  rows;
- every name it spells reaches the object the evaluator would compute;
- the evaluator decides its value with no setting declared.

The last condition is the evaluator's own, and it is finer than a gate on
types could be. A year-first date literal parses the same under every date
order, so its value is known even though its text depends on the date style; a
day-first one is not known at all. A date rendered as text is known never to be
NULL, and nothing more. The answer carries exactly that much.

## Names reach what PostgreSQL would reach

The evaluator's own vocabulary is pg_catalog's, so the question for every name
is whether PostgreSQL, under the search path the caller declares, picks the
same object.

**A routine or operator is selected the way PostgreSQL selects it.** The user
routines visible on the path join pg_catalog's in one candidate pool, pg_catalog
searched first unless the path places it, and an identical signature earlier on
the path hides a later one. Selection then runs PostgreSQL's own steps: the
exact match, the operator rule that an untyped literal beside a typed operand
takes its type, the implicit-coercion filter, and the preference for exact
matches, preferred types and string category for untyped literals. Each call
site is selected with the operand types PostgreSQL selects by — an untyped
literal stays untyped. A call is answered only when the selection lands on the
same pg_catalog routine with and without the user candidates; a user routine
winning, or a selection the port cannot finish, leaves it open.

**A type name is looked up along the path**, never resolved by argument. A user
type that comes first is what the name means, and the evaluator binds that type
when the catalog describes it — enums, domains and ranges — or leaves the
subtree open when it does not.

**A user routine is never computed**, whatever its volatility. Its body is the
user's, and the evaluator carries only pg_catalog's.

## The protocol

Each round collects the maximal answerable subtrees — the topmost ones,
disjoint by construction — and evaluates them together, so the cost of
translating the evaluator's entry points is paid once per round. Each answer
says whether the value is NULL, the value where one is known, and the type it
resolved to.

A closed subtree can raise on its own — dividing by a literal zero is perfectly
closed — so a raising subtree contributes nothing and its neighbours still
answer. An evaluator that fails outright leaves the round with no answers, and
a sink the caller may pass records the failure. With no evaluator supplied, no
evaluation claims are made and everything else is identical.

## Three consumers

**The statement map** keys answers by node identity over the statement's own
tree. The walk consults it before descending: a hit answers a whole subtree, a
guard hit prunes an arm.

_It is a map, not a rewrite,_ and that distinction is load-bearing. A pruned
arm is dead only for EXECUTION — a parameter inside a false-guarded arm is
still typed when the statement is prepared. The output analysis prunes the
arm's nullability while the parameter analysis keeps its typing sites, and a
rewritten tree could not serve both.

_The null answer is read in both directions._ A non-null answer claims the
subtree never null. A NULL answer claims it ALWAYS null — the same argument run
the other way, since closure means nothing can move the value. A wrong
always-null claim is falsified by ANY non-null value, so every returned row
tests it.

**The constraint grounder** substitutes a statement's written values into
enforced constraint bodies, each cast to the target column's declared type,
evaluates the closed parts and reduces what remains. Grounded bodies are
synthesized trees rather than parts of the statement, so they never enter the
statement map — same core, second feeder. Its claims are execution-time and
must never license output narrowing.

**Closed truths** is the narrowest consumer, and its subject is a fact about
PostgreSQL rather than about the engine: parse analysis COERCES an untyped
literal, but nothing FOLDS on the way into a stored constraint. So a constraint
containing a trivially true computation arrives at the engine still spelled as
a computation. A token matcher can read a literal `true`; it cannot read a
cast, a comparison, a containment test or a closed conditional, and each of
those is a dead disjunct that a harvest would have dropped had it been able to
read it at all.

## The kernel's atom oracle

Some constraint-derived facts reach none of the three consumers, because
nothing in them is closed. They are derivations rather than evaluations, and
they run in the entailment kernel over three-valued judgments.

The founding shape: a validated constraint holding `a > 5` means `a <= 5` is
never true, so a conditional arm guarded on `a <= 5` never fires. No value is
consulted anywhere in that argument.

Everything built on it holds to the same standard — **propositional or
catalog-structural, never evaluative.**

**Trichotomy over identical operands.** Refuting one comparison from another
on the same tokens, through operator negation and exclusivity.

**Interval exclusivity over ordered anchors.** Generalizing that to different
anchors: a constraint holding `a > 5` refutes `a <= 3` because the two sets
share nothing. "Share nothing" decomposes entirely into facts PostgreSQL
publishes — the catalog records each comparison operator's index strategy,
which IS the shape of its set: open and closed rays either side, and the point.
Inequality has no strategy, because inequality is not indexable, so its shape
comes from the operator's declared negation instead. Both are captures, not
tables somebody maintains.

**List membership exclusion.** A constraint restricting a column to a list
refutes a guard naming something outside it — when EVERY disjunct refutes,
each answered by the machinery above. This pays twice, because a list
partition's bound has exactly the same shape.

**Containment, the exclusivity table's dual.** If exclusivity concludes two
sets share nothing, containment concludes one sits inside another — so a
filter selecting a narrower range SELECTS the constraint arm that covers it,
rather than merely refuting the others. Containment is domain-free in the same
way emptiness is: one anchor exceeds another and the order is transitive,
never because of what lies between them. The cells where a closed bound sits
inside its strict twin at the same anchor refuse.

**Predicate-aware generated columns.** A generated column's expression is
already walked in the reading scope, so it composes with filter promotion.
What lets the filter reach the expression's ARMS is that a guard can be proven
TRUE rather than only refuted, which is what lets a conditional with a null
fallback conclude anything at all, and the always-null side reads arm
reachability so that everything after a proven guard — the fallback included —
is known never to run.

**Partition bounds.** A partition's bound is a constraint-grade fact that
lives outside the constraint catalog entirely, rendered as an expression by
its own function. Every stored row of a non-default partition satisfies it,
enforced by routing and by attach-time validation, so a DIRECT scan of a
partition may feed the bound to the kernel exactly as it feeds a validated
constraint. Range bounds are interval facts, so exclusivity applies with no
new machinery.

## Collation gates every ordered conclusion

The anchor comparisons the oracle asks are synthesized without the column's
collation, so they are evaluated under the database's default collation — and
that collation is the database's own, which the analysis does not know. Its
ORDER is therefore unknown, and no ordered conclusion over a default-collated
column is drawn.

A per-column trichotomy decides what transfers. A non-collatable column
transfers every canonical operator. A column with a deterministic collation
transfers EQUALITY, because deterministic means equality is byte equality
whatever the locale. Order over a collatable column is never transferred.

## Session settings are not an input

The evaluator runs with no setting declared, so a value a setting decides is
unknown. A settings contract — pinning date and time-zone settings by promise
— is CLOSED, not deferred: nothing would signal a claim a changed setting broke.

The general rule, stated once: **a session setting enters the engine only as
an explicit caller-declared input, and only where analysis is impossible
without it.** The search path and resolved parameter types pass that bar —
nothing resolves without them, and the hazard when they are wrong is loud and
structural. The datetime settings fail it, because they are avoidable and
their mismatch corrupts values quietly.

What IS answered is the settings-INDEPENDENT middle: a literal whose spelling
means the same thing under every possible setting needs no assumption at all,
and the evaluator decides that from the spelling, the way PostgreSQL's input
routine does.

## Subqueries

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
the rows the consumer reaches. DISTINCT, and UNION without ALL, keep one row of each group that is
equal on every output by the equality the outputs' types default to: every row
is read and sorted by the keys ORDER BY writes and then by each output, and a
row equal to the one before it is dropped before the limit counts it. The consumer stops where the executor stops: EXISTS at the first row, IN and ANY at the first true comparison, ALL at the first false one,
and a scalar subquery raises on a second row. A NULL comparison decides ANY or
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
open. A generated expression function returns one answer, and takes the
evaluator's order.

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

The rows are evaluated as written: that the planner may compute a subquery's
constant parts first, and so raise an error from a row the scan never reaches or
from outputs a filter rejects, is a plan's behaviour and is not reproduced.

## Not evaluated

**Subqueries over other rows.** A subquery that reads a relation, another
set-returning call or another statement's name, or that groups its rows or
combines them by a set operation other than UNION, has a row set's value the
evaluator does not compute, and keeps its subtree open.

**Row counts of set-returning calls.** How many rows a closed set-returning
call emits is a row set's property too. The walk counts the shapes it can
count symbolically and treats every other one as unbounded.

**Query context, ever.** A filter proving something about a column does not
make an expression over that column evaluable. A consumer that can argue a
substitution is sound makes that argument itself, and hands the evaluator
another closed tree.

**Structural facts over open trees.** The length of an array constructed from
two copies of a column is always two, but the tree holds names. That is
symbolic business, not evaluation.

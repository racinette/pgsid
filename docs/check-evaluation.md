# CHECK evaluation

Generated row validators evaluate a CHECK against the values available before a
write. They return one result per constraint, in the order PostgreSQL reaches
them, and the public validator reports the first that fails by its owner and
constraint name. PostgreSQL reads every value of a row before the row meets any
of its relation's constraints, a value of a domain through the domain's input,
which plans the domain's CHECKs, reads the value, refuses NULL where the domain
is NOT NULL and then checks it. The row's relation then refuses NULL in each
column a NOT NULL constraint holds, in column order, then plans every CHECK, in
the order of their names, before it reaches any verdict, so a constraint that
fails while it is planned comes before every verdict. So does one the evaluator
leaves undecided where its stored expression holds a part the planner computes
that may fail: a computation over constants, or a cast of a constant to the
type the node above it takes, not told to succeed. An undecided constraint
without such a part keeps its place; the verdicts follow in the order of their
names. A
domain's come with its base domains' first. A domain plans its own CHECKs
before each base domain's, each domain's in the order the database stores
them, which no validator has: where two of one domain fail while planned with
errors that differ, the value is undecided. A value whose reading fails or is
undecided stands in its place among the readings, ahead of every constraint of
the row.

An evaluated predicate has three SQL answers: true, false, and null. False
rejects the row. True and null pass, as they do in PostgreSQL. A constraint
without an answer fails in one of three ways. An evaluation error carries the
SQLSTATE and message the server raises and stops validation. Undecided for the
database means only the server can answer: a required column was omitted, or
the answer depends on its catalog, session, settings or platform. It says why,
and names the declarable settings it waits on, where declaring them would
decide it; every target gives the same reason and settings for the same
cause. Unsupported means the evaluator does not
support what the constraint reaches, saying what: a gap in the generator, not a
property of PostgreSQL. Both undecided kinds let the write reach PostgreSQL,
which remains authoritative.

An evaluation error is distinct from an undecided result and SQL null. Boolean
expressions preserve SQL evaluation order, so a deciding left operand can avoid
evaluating a right operand that would error. A known false value decides an
AND; a known true value decides an OR. Otherwise uncertainty propagates until a
later operand can decide the expression.

A searched conditional evaluates its conditions in order. False and SQL null
skip an arm; a true condition evaluates only its selected result. If a
condition is locally unknown, the result remains unknown because the selected
arm cannot be determined. Errors in an unselected result do not occur, except
in a part the server's planner computes: it computes the parts it can compute
before it reads any row, unless a constant it computed decides that they are
never reached, so a failure there is the constraint's result for every row. A
part it leaves, such as a domain cast of a constant, is computed when reached.
An immutable SQL function of the deployment called with constants is one of
those parts: the planner runs its body, which planning computes through the
body's own expression. Its query is planned with the arguments as constants or
as parameters, as the session's plan cache chooses; where the two plans would
disagree, such as one failing while it is planned, the value is unknown. A
function of another language, or a body other than one expression, is not
computed. A body written as text resolves its names through the session's
search path when it is planned, so planning through it is unknown unless it
names only what that path cannot change.
A constant the parser makes of a literal, such as a string cast to a number, is
computed before anything is planned, so its failure is the constraint's result
for every row even in an arm that is never selected. A body written as text has
its literals made the same way when the call is planned, before the planner
decides whether to expand it.

Preparing a constraint also checks that the session's current user may execute
each function it calls, before any verdict, and fails every row with the
server's permission error where it may not. A function revoked from PUBLIC
leaves every constraint that may call it undecided, ahead of every verdict,
until the project declares the role its writes run as. The catalog's roles
then decide it, memberships whose privileges are inherited included: a role
holding every such privilege leaves the constraints as they are, and a role
refused one fails where planning keeps the stored expression as it is, so that
the calls are checked in its order. A call planning may rewrite, expand or
drop, a body a function runs as its owner, and a role the catalog lacks or that
may own the database stay undecided. A domain's constraint fails this way only
where no other constraint of the domain may fail while it is planned.

## Generated evaluators

Supported constraints are lowered to a small Rust program. Maintained Rust
operations implement PostgreSQL callables; generated Rust composes them in
expression order. The same program is compiled as Rust and transpiled to the
target language. Go and TypeScript modules contain that transpiled program,
while row adapters convert public input values and results at the boundary.
The generated entry names are internal to the adapters.

The maintained operations are translated when the package is built, so a
generation parses and translates only the project's own checks. The package
ships the whole evaluator for each target as declarations that each list the
others they name, with the facts about them that translating checks needs.
Generation keeps the declarations that the checks and the code around them
reach by those lists, so what it keeps does not depend on how much of the
evaluator was translated.

Generated TypeScript queries and expressions share their evaluator: the files
written to one runtime output root have their checks lowered and translated
together, and one evaluator in the root's support directory holds what any of
them calls, so a check two files write appears once. An expression's entries
are named by its file as well as its name, since two files may each have an
expression of the same name.

Generated Go packages share theirs too. It sits beneath the value package that
every package of an output already imports, and a package with checks holds
only its own. Outputs that cannot import each other, because they are in
different modules, nothing shows that they are in one, or an internal directory
hides one from the other, each have an evaluator of their own.

The generator lowers each constraint separately. A constraint outside the
supported expression or value subset is unsupported, saying why, and keeps its
place in the result order. So is one nested deeper than the generator's
recursive walks can follow, which is measured on its parse tree before it is
bound. An operation that waits only
on an undeclared database setting, such as JSONB ordering without the declared
collation, is unknown by itself, so the rest of its constraint can still
decide.

Target adapters distinguish a missing input from explicit null. An input is
read as the server reads the value its driver sends. A driver that sends an
integer as decimal text sends one outside its PostgreSQL width as well, and
the server's integer input rejects it with SQLSTATE 22003; a driver that
refuses to encode such an integer sends nothing, so the input is malformed.
The server converts text from the session's client encoding before any input
function reads it and rejects a NUL byte with SQLSTATE 22021. Characters beyond
ASCII convert to the server encoding, which may lack one of them and reject it
instead, and under another client encoding the bytes a driver sends are other
characters. So text beyond ASCII is unknown unless both encodings are declared
UTF8, and text holding a NUL is unknown unless the client encoding is declared
UTF8 and only ASCII precedes the NUL or the server encoding is declared UTF8
too; the unknown result names the encodings left undeclared. The target
representation of a SQL error carries its SQLSTATE back through the existing
validation API.

Collation-dependent text operations require a matching declared execution
contract. Localized calendar template names also require the declared time
locale; ordinary English names and numeric fields do not. Instant calendar
fields use the session timezone, while fractional seconds can remain known
without it. Input templates follow PostgreSQL field and separator rules; an
explicit numeric offset supplies instant interpretation independently of the
session timezone. Missing context leaves the affected result unknown.
Supported `int4` addition and subtraction return PostgreSQL SQLSTATE `22003`
when the result is outside the `int4` range. The generated validator reports
that error through the same SQL error path as other supported operations.

## Scope of local validation

The validator sees the supplied row fragment, not a server-side row after
defaults, generated columns, or triggers. A missing value therefore never
becomes SQL null by assumption. PostgreSQL evaluates the final row and may
make a different decision after those server-side changes.

Local validation is an early check for known failures. The database CHECK
remains the final constraint. Reading an already stored row can ignore a local
unknown result because the database has already accepted that row.

# CHECK validation across writes

A CHECK expression describes a candidate database row. Query parameters are
not that row: an assignment can apply a cast or expression, an omitted column
can receive a default, and a generated column can depend on other columns.
The write path must produce a partial candidate row before calling the CHECK
evaluator. A known SQL null, a known value, and an unknown value remain
distinct. When a value cannot be reproduced in the target language, the
evaluator leaves the affected result uncertain and PostgreSQL decides.

The row validator evaluates constraints against the row it receives. The
query adapter interprets assignments and builds one candidate row for every
row a statement can write: each VALUES row, the proposed and conflict-update
rows of an upsert, an update's assignments, and each MERGE action. A column
an update leaves alone keeps its previous value, which the adapter does not
know, and a default that depends on database state stays unknown.

A candidate row is validated even when the statement might not write it: an
update can match no rows, an upsert may never conflict, and a MERGE action
may never fire. PostgreSQL accepts such a statement without checking the
row. Generated queries reject it when its own values certainly violate a
CHECK, because those values would fail on any row they reached.

Already-coerced temporal values preserve native cast and precision results even
when text input would reject them. Binary operations, comparisons and nullness
can remain available while a calendar conversion raises a native range error.
Input admission and each reached operation apply their own PostgreSQL rules.

## The first rejection

Validation reports success, or the first check that rejects the input — a false
check as a violation, or a check whose evaluation raises as that error — in the
order the server meets them. A check that is NULL passes. One that only the
database decides, or that the evaluator does not support, is skipped so any
later definite failure is still reported, even when the server might raise an
earlier undecided constraint first. The server reads every value of a row
before the row meets its relation, and checks a value against its domain as it
reads it, so a table's validation meets each value's reading and each domain
column's checks first, in column order, and of each domain its base domains'
first. The relation then refuses NULL in each column a NOT NULL constraint
holds, in column order, with the server's 23502 error, and plans every check
before any verdict, so a check whose planning fails comes first. A value a
statement leaves to the database is NULL or not as the database gives it: a
default never NULL and a stored value a validated constraint holds are not, and
an identity never is.

A row written through a partitioned table whose given values leave its
partition undecided may land in any partition they allow. Its validation
reports what every such partition would answer where they all answer alike,
naming no relation, and decides nothing where they differ, since a partition's
own check may come first. Routing computes each partitioned table's expression
keys once the row's values are read and before any bound is compared, so an
error a key raises rejects the row with that error, before any NOT NULL
constraint or check. The values are read before the row is routed, whichever
partition takes it, so a value whose reading fails in a check or bound of any partition decides the
row before routing, whereas an undecided reading is skipped so a partition or
partition-key rejection is still reported.

Generated queries validate before sending the statement: each parameter assigned
to a column of a domain with CHECKs against that domain, in column order, then
each candidate row against the table's validation, in the order the statement
writes them. In TypeScript and Rust a parameter typed as the domain holds a
value the domain's constructor made or the server sent, and so do the parts of a
container. Such a value is not checked against the domain again, alone or with
its row, and a NULL is. The server reads every parameter through its type's
input first, so a parameter no check reads is read too, where the generated code
ports that input's reading of what the driver sends; where a reading or check is
undecided, it is skipped so any later definite failure still rejects the
statement before sending. The server reads such a parameter through the domain's
input when it binds it, so a false check there fails with SQLSTATE 23514 and a
message naming the column's own domain, however deep the domain declaring the
check lies. The message qualifies the name with its schema, where the server
prints it bare when the session's search path makes the domain visible. A check
whose evaluation raises fails with the error it raised, and a table check's
violation keeps the message each target gives it. A parameter carries no type
modifier: a column's own modifier applies to the value written to it with the
row, once every parameter is read, where a domain's applies as the domain's
input reads the parameter.

## Execution assumptions

The settings a check is evaluated under describe the PostgreSQL deployment, never
the machine running the generated code. A query takes them from its connection,
which asked the server; a validator called without one takes them from its
caller, in every target as its first argument. A TypeScript validator's type
names the settings it reads, and one that reads none takes none. A setting left
out is not known, and what turns on it is undecided.

A constraint whose PostgreSQL hash depends on native byte layout needs the
server's byte order. Both `little` and `big` select arithmetic that runs consistently in every target
language. Omitting this setting leaves an affected hash uncertain unless both
orders produce the same result. Non-ASCII text hashes also require the
server encoding to be UTF8.
Floating NaN hashes remain uncertain because byte order does not establish the
PostgreSQL build's canonical NaN bits.

Circle-to-polygon conversion and the float8 trigonometric functions (`sin`,
`cos`, `tan`, `cot`, their inverses, `atan2` and the degree variants) depend on
the PostgreSQL build's math library. `trigonometry: fdlibm` says that the
deployment uses the fdlibm kernels with binary64 arithmetic and rounding to
nearest. Float8 exponentials, logarithms, cube roots, powers, hyperbolic, error
and gamma functions (`exp`, `ln`, `log`, `log10`, `cbrt`, `power`, the `^` and
`||/` operators, `sinh`, `cosh`, `tanh` and their inverses, `erf`, `erfc`,
`gamma` and `lgamma`) come from newer routines that differ between libraries;
`mathLibrary: musl` says that PostgreSQL is built against musl, as PGlite is.
musl's trigonometry is fdlibm's, so `mathLibrary: musl` also covers the
trigonometric functions. Numeric `ln`, `log` and `power` truncate a
floating-point logarithm to choose their working precision; when that estimate
lies within a library's rounding of an integer, their result also depends on
`mathLibrary`, and otherwise it does not. Text search ranks normalised by
document length divide by a logarithm and need it too. Either setting selects
shared arithmetic in every generated language and describes PostgreSQL,
independently of the math library on the client machine. Without either,
reached results stay uncertain; NULL results, domain and range errors, NaN and
infinity cases, and skipped branches remain available.

Some comparison functions return the C library's byte comparison result
unchanged: those over byte strings, text and names under C ordering, bit
strings, network addresses, text search vectors and JSONB, and ranges over
them. Only the sign of that result is defined. The musl library setting gives
its magnitude, the difference of the first differing bytes; without it a result
the bytes decide stays uncertain, while equal inputs and ties the server breaks
itself, such as by length, stay definite. A fixed-length identifier comparison
may be expanded in place by the compiler, so no setting gives its magnitude and
only equal values compare definitely. Ordering operators, and comparisons of
arrays, rows and range bounds, read only the sign and need neither.

Number templates for `to_char` over int4, int8, numeric, float4 and float8 follow PostgreSQL 18.6's
template grammar, including fill mode, zero padding, signs, `PR`, Roman numerals,
ordinal suffixes, `V` and `EEEE`. Templates using `D` or `G` read LC_NUMERIC and
need `numericLocale: C`; templates using `S` or `L` read LC_MONETARY and need
`moneyLocale: C`. Other templates do not depend on the locale. Template syntax
errors stay definite without either setting. int4 values scaled by `V` beyond
the int32 range stay uncertain, because PostgreSQL 18.6 computes them with
undefined C overflow.

Interval output uses `intervalStyle: postgres`, `postgres_verbose`,
`sql_standard` or `iso_8601`. The shared formatter preserves independent signs
for month, day and time components across casts, containers and JSON. Without
the setting a finite scalar's known nullness remains while output bytes stay
uncertain. The same setting controls the leading-negative rule in runtime text
input, including container elements. Without it, parsing retains only values or
errors shared by both sign rules. Direct text-input precision and
input/output/input round trips compare their final values across the applicable
styles. Stored constants retain their captured components independently of
later session changes.

Date, time and timestamp text input follows PostgreSQL's own parser step by
step. Where the session decides a step, the text is read under each possibility
and only an answer they all give is definite: the field order of short numbers
(`dateStyle`), and what the session zone (`timeZone`) and the abbreviation
table (`timeZoneAbbreviations: Default`) make of a word and its offset. These
settings reach every input function that reads such text, including those of
array elements, range bounds and record fields. A caller that sees only whether
the text reads, through a soft error, takes failures with different SQLSTATEs
as one answer. The session zone's abbreviations and the table are consulted
before the built-in keywords, and a table can name any word, so without both
known every word of the text, month names, `infinity` and `BC` among them,
leaves the answer uncertain. A zone name the bundled data lack is looked up
among the deployment's zone files before it is read as a POSIX rule, so its
meaning stays uncertain; only a name no file can have (an empty path component,
or one led by a dot) is decided, by the leading-colon rule and the POSIX rule
grammar. A literal, and each element or bound of an array, range, multirange or
record constant, is the catalog's text of a value PostgreSQL already read, so
its words are not looked up again. The transaction time behind `now` and
`today` stays uncertain, and so does a year past `int`'s range in a run of six
or more digits, which the platform's `atoi` reads.

Calendar SQL output follows the session's `dateStyle`, such as `{ format: ISO,
order: MDY }`. SQL, Postgres and German formats use the same shared calendar
formatter. Direct date and timestamp conversion to JSON retains ISO rendering
independently of that setting.

Timestamptz SQL output uses both `dateStyle` and `timeZone`, such as
`America/New_York`. The timezone is read with the bundled IANA rules and
labels; the target deployment must use matching timezone data. Canonical
PostgreSQL TimeZone names and explicit POSIX rules retain historical and future
transitions across targets. Direct JSON values and keys use ISO timestamps with
numeric offsets independently of DateStyle. Without the settings a finite
scalar's known text nullness remains while bytes stay uncertain; NULLs and
infinities remain independent of the settings.

The same timezone controls conversions between local dates or timestamps and
absolute timestamps, plus local date and clock projections. Local timestamps
resolve DST gaps and overlaps using PostgreSQL's choice. Attaching a timezone
to a clock can require the transaction's local date when offsets vary; those
cases defer without that date. Globally fixed offsets do not need it. The
evaluator does not obtain transaction context from a target's wall clock.

Calendar interval arithmetic applies months and days in the session's timezone,
recalculating its offset after each step, then adds elapsed microseconds. This
preserves the difference between a calendar day and elapsed hours across DST.
Pure elapsed-time arithmetic, NULLs and infinities do not need the timezone.

Explicit calendar arithmetic, truncation and zone conversions consult the
session's timezone abbreviations before the registry and named timezone data.
`timeZoneAbbreviations: Default` is the bundled PostgreSQL Default definitions,
which the deployment's must match. Lookup also uses `maxIdentifierBytes` for
abbreviation truncation. Without them a reached lookup is deferred, including
calls with otherwise trivial arithmetic. Long custom abbreviation collisions
and empty labels can depend on native lookup history, which is unavailable to
local validators. Conversions force the offset of a selected dynamic
abbreviation at the supplied time; calendar operations use the referenced
zone's full rules. Conversion of infinities skips name lookup, while calendar
operations resolve names before handling special values. Matching timezone data
includes historical abbreviation definitions and their original transition
references.

Binary text output uses `byteaOutput: hex` or `escape` to match the target
session's `bytea_output`. The same formatter supplies scalar casts, array and
record fields, and JSON values and keys. Without the setting, output bytes stay
uncertain; bounded scalar values with known bytes retain known nullness. NULLs, child errors and
skipped branches remain available.

Identifier quoting uses `quoteAllIdentifiers: true` or `false` to match the
target session's `quote_all_identifiers` setting. Forced quoting escapes every
name; minimal quoting follows PostgreSQL's identifier syntax and keyword
categories. When the setting is omitted, names requiring quotes in both modes
still have definite output. Safe bare names retain known nullness while their
text stays uncertain.

## Row-rewriting triggers

PostgreSQL applies row-level BEFORE triggers before testing the resulting row
against table CHECK constraints. A trigger can change a value or skip the row.
Target-language evaluation sees the row before that trigger unless the
application supplies the row after it. A preflight failure can therefore
disagree with PostgreSQL, and a preflight pass cannot certify the final row.

Generated CHECK validation remains enabled by default when a BEFORE trigger
exists. Generation emits a warning identifying the affected table and write
operation so the user can review whether the trigger changes the checked
values. Trigger introspection identifies the presence and timing of a trigger;
it does not establish which columns its function modifies. The warning does
not change the generated checks or prevent database validation.

## Granular control

Configuration needs separate control over generated evaluators and their
automatic use in query wrappers. Keeping an evaluator available is useful
when a caller can provide a trustworthy row even if a query wrapper cannot.
Both controls should apply consistently to every generated target language.

An evaluator exclusion can name a table, domain, or individual constraint.
A column exclusion removes each constraint that reads that column; a
multi-column constraint cannot be split into independent constraints. An
automatic-use exclusion can name a table, constraint, column, or query while
leaving the corresponding evaluator available for explicit calls. A column
exclusion at this boundary likewise skips the whole dependent constraint.
Selectors should use catalog identities and report unmatched names so a
misspelling does not silently leave validation enabled.

The presence of a BEFORE trigger never infers a safe subset of columns.
Users can use the warning to inspect the trigger and choose the narrowest
exclusion that matches its behavior. The default remains enabled, with the
database as the final authority for every write.

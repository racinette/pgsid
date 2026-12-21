# CHECK measurements

Run from the repository root after installing dependencies and the CHECK build
toolchain:

```sh
pnpm check-rust:measure
```

This rebuilds CHECK assets, executes world INSERT parity, and writes type and
callable reports under ignored `artifacts/`. Generated results are observations;
keep the producers in Git. The world report fingerprints schema, data, and INSERT
sources. Surface measurement rejects outcomes from different world inputs.

Row rejection and diagnostic matching are separate measurements. A definite
failure in any CHECK rejects a row even when another CHECK's result is Unknown.
The world counter for native rejection matching follows PostgreSQL's reported
constraint or SQLSTATE; the surface report also counts rejected rows with any
definite local failure and exposes unresolved or incorrectly rejected rows.

The type audit separates reading a portable value from testing its nullness.
Nullness may be available for a type without a portable value representation.
Column probes retain catalog row-type metadata, including for arrays and ranges.
Column admission is probed in PostgreSQL rather than inferred from catalog kind.
Rejected types remain in the inventory with the rejection reason and column
probes marked inapplicable. Composite NULL tests require row semantics.
Basic equality and NULL probes describe expression preparation, not exhaustive
input or coercion support.

The builtin census separates missing concrete value families from catalog row
types, their arrays, and server storage. Catalog rows require captured field
descriptors; an unavailable predefined scalar binding does not classify each row
as a new scalar family. Ordinary arrays inherit their element boundary. Specialized
vectors retain their own input contracts. Pseudo-types describe concrete-type
resolution or server interfaces. Native text-input rejection remains visible for
server storage even when PostgreSQL permits a column of that type.

The surface census checks the live catalog against the generated overload, cast,
and type I/O inventories. Operator aliases retain their implementation identities.
I/O casts retain type output identities separately from explicit cast links;
enum output also requires concrete catalog label definitions.
Probes record whether the requested overload survives binding and whether Rust
preparation succeeds; neither proves executed behavior. Dedicated regex paths
may bind without retaining a catalog-named call.
Callable and type probes use C-collated columns; they do not measure other
collation providers. Polymorphic enum probes use a concrete enum definition.

Callable categories overlap. Immutable strict scalar calls on represented types
are candidates for pure evaluation, subject to context assessment. Immutability
alone does not prove independence from server settings. The identifier-quoting
setting has its own category. Stable, volatile, non-strict, internal, set-returning,
aggregate, window, and representation boundaries remain explicit.

Array reports retain unimplemented immutable candidates separately from portable
implementation gaps. A candidate whose tested value requirements need deployment
catalogs or dictionary resources remains a database-context dependency.

Expression probes compare raw SQL with PostgreSQL's stored CHECK definitions.
Corpus entries retain constraint identities, bound expressions, INSERT outcomes,
named Unknown cases, and required materialized generated-column inputs. A CHECK
reads a supplied generated value; its source columns do not supply that value.
Write-hook metadata identifies tables whose INSERT inputs may be rewritten before
PostgreSQL evaluates their CHECKs, including hooks on descendant partitions.
World outcomes distinguish definite values, SQL errors, Unknown results that wait
on a database fact, Unimplemented results that wait on the evaluator, and
constraints without INSERT cases. An unexercised constraint supplies no execution
evidence.

The coercion census probes explicit catalog casts between represented types and
their runtime text input/output paths, retaining actual type I/O identities.
It compares raw and stored CHECKs and records PostgreSQL admission separately
from local preparation. Binding a conversion does not establish all input
spellings, precision modifiers, assignment coercion, or raw parameter handling.
Named input-form cases are shared with their parity suites. Handled cases include
SQL errors; deferred cases require Unknown. These lists inventory tested
spellings and retain their executing owner without claiming complete grammar coverage.

The historical-expression inventory creates CHECKs with operands that disappear
from rendered SQL after a composite field is dropped. It compares capture and
source/stored preparation for nonempty values, typed NULLs, whole literal arrays,
and a maintained expression matrix. Missing literal samples remain explicit when
the represented type set grows. PostgreSQL rejection, missing implementation, and
declared session or callback requirements are separate outcomes. These probes do
not establish executed parity or exhaustive grammar coverage.

To rerun individual reports after refreshing world parity:

```sh
node --import tsx scripts/check-measurements/types.ts
node --import tsx scripts/check-measurements/surface.ts
node --import tsx scripts/check-measurements/coercions.ts
node --import tsx scripts/check-measurements/arrays.ts
node --import tsx scripts/check-measurements/historical.ts
node --import tsx scripts/check-measurements/non-strict.ts
```

The non-strict report inventories every builtin scalar signature, including
concrete-resolution polymorphic and captured-record roles. Missing bodies with
state requirements stay separate from pure arithmetic gaps. A state requirement
does not discharge missing deterministic errors or other recoverable branches,
and a source body does not establish public admission or executed parity.

Pass exact historical probe names to select a development subset. Selected
reports retain their selection instead of presenting it as the full inventory:

```sh
node --import tsx scripts/check-measurements/historical.ts 'pg_catalog.int4:array' boolean_test
```

The shape census is exploratory and stays out of the gate. It enumerates nested
domain, array, range and composite shapes over hand-written scalar edge values,
writes them as generated worlds, and measures stored constants, text input and
text output through the world INSERT runner. PostgreSQL decides each row; a
generated check must agree or defer. Unknown cells wait on a database fact and
Unimplemented cells on the evaluator; a mismatch is a defect to reproduce in a
maintained owner:

```sh
node --import tsx scripts/check-measurements/shapes.ts
PGSID_CHECK_WORLDS_DIRECTORY=artifacts/check-shapes/worlds vitest run tests/sql-semantics/check-worlds.test.ts
node --import tsx scripts/check-measurements/shapes.ts --summarize
```

The origin inventory is exploratory as well. With an origin report requested, the
Rust parity runtime records where each Unknown or Unimplemented result started:
the evaluator helper call, or the generated line, that first left a value
unresolved. Every unresolved result of every data-driven fixture is reported, so
the inventory finds both Unimplemented deferrals to implement and Unknown results
that name no database fact. The summary groups results by origin site:

```sh
PGSID_PARITY_ORIGINS=artifacts/check-origins.tsv vitest run tests/sql-semantics
node --import tsx scripts/check-measurements/origins.ts artifacts/check-origins.tsv --rows 80
```

The family census is exploratory and reads only the built evaluator. It takes
each type family's surface as roots: the evaluator items its value code names,
the implementations of its types' input, output and comparison, and the library
signatures the catalog gives it. It then measures what those roots reach in each
target with that target's own pruner, how much of it every family reaches, which
families call which, and what Node loads for one family alone. A closure holds
evaluator code only; it says nothing about code written around the evaluator.
Load times are of the machine that ran the command. With no path the report goes
under `artifacts/`:

```sh
pnpm check-rust:build-wasm
node --import tsx scripts/check-measurements/runtime-families.ts artifacts/runtime-families/report.md
```

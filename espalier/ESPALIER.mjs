export const description =
  'typed code from PostgreSQL migrations and queries, in TypeScript, Go and Rust'
export const guidance = `
pgsid reads a project's PostgreSQL migrations and queries and generates typed code, with validators
that evaluate CHECK constraints as PostgreSQL does. Find the part your task belongs to here, then read
the document of that directory, and of the one below it: what this document says once, they do not
repeat.

## The parts

| Part | What it is |
| --- | --- |
| \`src/\` | the compiler, in TypeScript: migrations, catalog, analysis, code generation |
| \`crates/check-evaluator/\`, \`crates/regex-engine/\` | what PostgreSQL's functions and operators compute, in a restricted Rust |
| \`tools/check-transpiler/\` | translates that Rust to Go and TypeScript, inside the compiler |
| \`crates/pgsid/\`, \`go/\`, \`packages/runtime/\` | the runtime packages generated code imports: the values of PostgreSQL types in Rust, Go and TypeScript |
| \`googleuuid/\` | an optional addition to the Go package |
| \`scripts/\`, \`tools/\` | what builds the assets, writes generated sources, and runs or measures the suites |
| \`tests/\` | suites and their data |
| \`docs/\` | the models behind the code; \`README.md\` is for users |
| \`vendor/\` | data the evaluator's tables are built from |

A query goes through \`src/\` from left to right: migrations are applied to an embedded PostgreSQL, its
catalog is read into a snapshot, each statement is described by PostgreSQL and analysed, and each
target renders the result. An expression that must be evaluated without the server, such as a CHECK,
is bound in \`src/sql-semantics/\` and written as Rust that calls \`crates/check-evaluator/\`. A Rust
project uses the crates as they are; for Go and TypeScript the transpiler translates the same source.
So behaviour is written once, in Rust, and each language has only its values and its rendering.

What may import what is stated in the document of \`src/\`. Beyond it: \`src/\` imports of the rest only
the TypeScript part of the transpiler, nothing imports \`tests/\` but tests and the tools that run them,
and a runtime package imports nothing of the compiler.

## Where a change begins

| Task | Begins in | Then |
| --- | --- | --- |
| the semantics of a builtin | \`crates/\` | \`crates/check-evaluator/\` and its \`families/\`, the suites in \`tests/sql-semantics/\` |
| a value type | \`crates/\` | \`crates/pgsid/\`, \`go/\`, \`packages/runtime/\`, the targets in \`src/codegen/\` |
| a diagnostic | \`src/\` | the stage that finds the fault |
| generated code | \`src/codegen/\` | its targets, then the goldens |
| what can be NULL, claimed wrongly or not at all | \`src/query/\` | a case under \`tests/unit/query/\` first |
| what a PL/pgSQL function returns | \`src/plpgsql/\` | \`tests/unit/plpgsql/\` |
| what a stub of an extension declares | \`src/extensions/\` | \`docs/extension-stubs.md\`, and its two suites |
| a source or a version of character types | \`docs/character-types.md\` | \`tools/character-types/\` |
| a note in a comment of SQL | \`src/notes/\` | \`docs/notes.md\`, \`tests/unit/notes/\` |
| a migration tool | \`src/\` | \`src/config/schema.ts\`, \`src/migration-discovery.ts\` |
| a config key | \`src/config/schema.ts\`, whose rules are in the document of \`src/\` | its page in \`docs/\` |

## Generated files

Never edit a file that a program writes: change its source or the program and run the command. A
check compares most of them with what the command writes now.

| Files | Command |
| --- | --- |
| \`AGENTS.md\`, everywhere, and \`espalier/AGENTS.MD\` | \`pnpm espalier:build\`, from \`espalier/\` |
| \`src/postgres/builtins/*.generated.ts\` | \`pnpm builtin-inventory:generate\` |
| \`src/codegen/go/pgx-types.generated.ts\` | \`pnpm go-pgx-types:generate\` |
| \`src/codegen/go/assets/go-ast.wasm\` | \`pnpm go-ast:build\` |
| \`ctype_tables.generated.rs\`, and the library names in \`connection.sql\` and the settings | \`node tools/character-types/generate.mjs\` |
| \`jsonpath_tables.generated.rs\` | \`node tools/check-jsonpath-grammar/generate.mjs\` |
| \`go/array_types.go\`, \`go/array_unions.go\`, \`go/range_types.go\`, both copies of \`connection.sql\`, \`typescript-runtime-helpers.json\` | \`pnpm runtime-packages:build\` |
| \`*-observations.generated.ts\` | \`pnpm numeric-observations:generate\`, \`pnpm scalar-observations:generate\` |
| the \`expected\` trees under \`tests/fixtures/codegen/\` | \`pnpm codegen-goldens:update\` |
| \`tests/fixtures/sql-semantics/projects/evaluators.rs\` | \`pnpm sql-semantics-goldens:update\` |

A new checkout also lacks what is generated and not tracked: the evaluator's assets in
\`src/codegen/go/assets/\` and its translations in \`go/\` and \`packages/runtime/\`.
\`pnpm check-rust:build-wasm\` writes them all. Run it before the first test, and again after a change of
Rust, or the suites judge the old source.

## Before handing back

\`pnpm typecheck\`, \`pnpm lint\`, \`pnpm format:check\` and the suites of what you changed. The document of
\`tests/\` says how to choose them; the whole run takes hours.

\`pnpm espalier:lint --base main\` also lists what a person has to approve: a new \`espalier-debt\` comment
or a changed rule that is locked. Say so when you hand the change back; do not approve it yourself.

## Working rules

Prose rules govern what goes into \`docs/\` and code comments. Formatting and
lint rules govern which files those checks judge. Prose is the only thing in
this repo that cannot fail, so it is the only thing that can be wrong
indefinitely.

The corpus has rules of its own, in the documents under \`tests/unit/query/\`.

### Principles

**1.** A number belongs in an assertion, or in prose immediately beside the
command that regenerates it. Never in prose alone.

**2.** An impossibility claim needs an executing owner that retires it when it
stops being true. Otherwise delete the claim.

**3.** Dates that name an event are content. Dates that certify freshness are
rot — git already knows when the line changed.

**4.** Describe, don't argue. An argument records a belief at a moment; a
description records the thing.

**5.** Assume every claim you write will be falsified by a fix landing, not by
a bug. Nothing will warn you.

**6.** No internal numbering. Waves, sweeps, phases and section numbers index
an episode, not a subject, and mean nothing to a reader who was not there.

### Docs

**7.** One doc, one subject. If the filename wants a sequence number or a
date, it's an episode — don't write it.

**8.** No doc references another doc. Split subjects so that two docs can
never state the same fact.

**9.** 300 lines is the cap. If it won't fit, the subject is two subjects.

**10.** A doc explains principles, concepts and mechanisms — the model a reader
needs before opening the code. That is its primary job.

**11.** Write at the altitude where changing the subject forces rewriting the
doc. Rewriting a mechanism does; rewriting a method almost never does.

**12.** Name no function, signature, file or type. Those are methods: they rot
silently, and the code carries them accurately already.

**13.** Where a number is involved, teach how to measure it and what the
result means. Never record the result.

**14.** Narrative of completed work belongs in the commit message. git is the
archive; the doc is not.

**15.** An orientation doc holds commands and pointers, not facts. Facts there
have the shortest shelf life in the repo.

### Comments

**16.** A comment may only claim what editing the code beneath it would
falsify.

**17.** No comment names another file, doc, mechanism, or issue. Needing to is
a sign the code is misplaced.

**18.** Explain why this line is what it is — never what the system around it
does.

**19.** A comment restating what a test already asserts is redundant. Delete
it and keep the test.

**20.** Comments are meta about the story. The code is the story. Don't
narrate it twice.

### Before writing either

**21.** Could this be an \`expect()\` instead? If yes, write that. Prose is what
is left when nothing can run.

**22.** If this sentence became false tomorrow, what goes red? If the answer
is nothing, don't write it.

**23.** If someone rewrote this mechanism, would the doc obviously need
rewriting too? If not, you documented a method.

### Formatting and lint

**24.** The formatter judges files a person maintains. Leave a generated file
in the bytes its producer wrote, and keep it out of the format check. A
hand-written file about generated columns is not a generated file.

**25.** Lint judges maintained code for defects the typechecker cannot see.
Generated code the program executes stays in that check. A snapshot stays
out: producer output kept for byte comparison, guidance a tool rewrites, and
a borrowed corpus kept in upstream form. Fix a snapshot in the producer, then
regenerate.

### Code generation

**26.** Generated code is built as syntax trees: \`ts.factory\` for TypeScript and the Go
AST helpers for Go. Values from the catalog or a type, such as names, literals
and type-specific arguments, enter the tree as nodes, never by interpolation
into source text. Fixed runtime source written by hand and parsed into
statements, such as the CHECK adapter runtime, is the one exception; code whose
shape depends on a type is generated beside it as nodes, not added to it as
text.

### Evaluation

**27.** Where PostgreSQL has one answer, the evaluator gives that answer, whether
it is run by a generated function or to fold an expression inside a query.
Establish that it is the only answer from PostgreSQL's source: a rule the
planner applies before it compares costs, such as dropping a constant sort key,
leaves one.

**28.** Where the answer depends on the plan PostgreSQL picks by cost, such as
the order of rows that tie in a sort, which of the rows DISTINCT makes one is
kept, or whether a plan that stops early ever computes a row that fails, the
two uses differ. A generated function declares the choice the evaluator makes
and returns one of the answers PostgreSQL can give, the same one every time.
Folding declares nothing and leaves the result unknown, and only when the
candidate plans would in fact disagree. Refusing the query shape is not the
answer to a plan choice.

**29.** Unknown means the value depends on the database: its catalog, session,
settings, platform, or plan. A value the evaluator merely does not compute is a
refusal or a defect, never an unknown.

What the server happens to have cached does not count as the session. A cache
saves time; it is not meant to change results. Where it does change one, give
the answer the server gives once everything its rules look at is loaded, be it a
value or an error.

For example, take a composite type whose default btree operator class has a
comparison function but no \`=\`:

\`\`\`sql
CREATE TYPE leaf AS (n int4);
CREATE OPERATOR CLASS leaf_order DEFAULT FOR TYPE leaf USING btree
  AS FUNCTION 1 leaf_compare(leaf, leaf);
\`\`\`

To compare two \`leaf[]\` values of the same dimensions, PostgreSQL needs an \`=\`
for \`leaf\`. The btree class has none. The hash class that every composite type
gets by default has one, but PostgreSQL uses it only if something earlier in the
connection loaded that class, such as hashing a \`leaf[]\`. Otherwise it raises
"could not identify an equality operator". With the hash class loaded the arrays
compare normally, so that result is the answer, not unknown.

A setting is different: \`'13/01/2020'::date\` is a date under one \`DateStyle\` and
an error under another. Someone chose the setting, so the result is unknown.

### Scope

**30.** Checking a write before it is sent to partitioned tables, through
inheritance parents, and to foreign tables goes beyond the expression language:
it models which constraints the server applies to a row (tuple routing, the
child holding an updated row, a wrapper that applies none). It is built and
tested, so keep it; but its use is narrow and it is not critical. If keeping it
working becomes a heavy cost for other changes, ask the human operator to
discuss removing it, so that such writes are sent undecided and the server
decides. Do not remove it without that discussion, and do not extend it further
without one.
`

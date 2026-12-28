export const description = 'value wrappers, runtime semantics and PostgreSQL operations for CHECKs'
export const guidance = `
Two kinds of document hold the rules for an operation. This one holds what is so for every operation. What
is so for one family of types, such as how a payload holds its value, what PostgreSQL does that is easy
to miss and which suites judge it, is in \`families/\`, a document for each:

\`\`\`sh
ls crates/check-evaluator/families
grep -rliw timestamptz crates/check-evaluator/families # those that speak of a type
\`\`\`

Read the one of your family before you change it. A family without one, such as arrays and ranges, has
only the rules here.

## CHECK operation source

The files under \`src/operations/<schema>/\` are maintained Rust implementations
of PostgreSQL callables. The crate mounts each schema as a Rust module. The
CHECK generator emits only control flow and calls to these functions. The
transpilation source graph preserves individual files, module ownership, and
module dependencies through parsing and target emission. Value wrappers and
expression semantics belong to the shared runtime module; schema implementations
import them. Keep schema-only helpers with their callables.

- Use the function name generated from the catalog's underlying \`pg_proc\`
  identity. Operators use their implementation function's identity. Do not add
  a hand-written signature map or an alias for an operator spelling.
- Keep each function within the syntax accepted by the CHECK transpiler. Each
  source file contains module items; imports and dependencies belong to the
  source graph. Do not add \`mod\`, \`use\`, macros, or conditional compilation to
  an operation file.
- Export callables and control flow helpers used across module boundaries with
  \`pub fn\`. Keep helpers used only inside a schema module private.
- Mark a helper that generated checks call, and that is not a callable, with
  \`#[doc(hidden)]\` on the line before \`pub fn\`. Mark the same way a struct
  they name, and a \`pub(crate)\` struct that a function they call takes or
  returns: code outside the crate cannot call a function whose parameters or
  result hold a type it cannot reach. Generated code lives in another crate, so \`pub(crate)\` does not reach it;
  the mark translates as \`pub(crate)\` does. Use \`pub(crate)\` for a helper only
  the crate's own modules share. The compiler reports an unused \`pub(crate)\`
  item but not an unused marked one: a test compares the marked items with the
  names the generator's sources can build, both ways. A name that only a
  template substituting a word matches is listed in that test, once read
  against the words the generator substitutes there.
- Keep operation behavior in Rust. Go and TypeScript adapters only convert row
  values and expose the stable validator interface.

## Values, unknown and errors

- Accept and return the concrete value wrappers in \`src/values.rs\`. Unknown
  input, SQL NULL, and SQL errors have distinct meanings. An operation must
  preserve them according to PostgreSQL behavior.
- Encode a five-character SQLSTATE as its base-36 integer in a named Rust
  constant. Target adapters decode that integer to five uppercase characters.
  Preserve an incoming error before considering unknown or NULL operands.
- Public constraint evaluators return SQL errors as values. Keep their condition
  descriptions in Rust; adapters decode SQLSTATE and attach constraint identity.
  Deferred evaluations carry a diagnostic message. Do not claim an exact cause
  when an Unknown value has already lost its provenance. Database write wrappers
  enforce rejection after reading the evaluator's result.
- Public text adapters accept well-formed UTF8 without NUL. Values outside that input
  contract defer local operations; preserve raw bytes for database conversion.

## Tests

- Add a PostgreSQL/PGlite comparison for migrated behavior and exercise the
  same cases in Rust, generated Go, and generated TypeScript. For an isolated
  operation or type extension, run its focused suites and regressions for the
  shared behavior it changes. Rebuild affected assets and verify relevant codegen
  goldens, static checks, corpus contracts and measurements. Record the selection
  and its dependency rationale. Run \`pnpm check-rust:check\` for broad shared
  semantic changes and integration milestones; adding an isolated type does not
  by itself require every unrelated family suite. Never report a partial run as
  a full-suite pass.
- Find the suites of a routine by \`git grep\` for a neighbour's name in \`tests/sql-semantics/\`. Many
  take the routines of a file from its source and expect how many there are, so a new one fails
  them until it has its inputs there.
- A world is a directory of \`tests/unit/query/worlds/\`; \`PGSID_CHECK_WORLDS=012_package_capacity\`
  before the command below runs that one alone.
- Extend world schema and \`check-seed.sql\` fixtures with accepted, rejected, and
  NULL inputs when adding CHECK behavior. Reuse a relevant existing world or add
  a focused world whose schema declares \`-- @world checks\`. Run
  \`pnpm exec vitest run tests/sql-semantics/check-worlds.test.ts\`; operation parity
  and world INSERT parity verify different boundaries and both must pass.

## What an operation cannot be written with yet

- If a callable needs a new value representation, primitive, SQL error, or
  Rust syntax rule, surface that as a separate foundation change before
  porting more functions that depend on it. The CHECK transpiler's own \`AGENTS.md\`
  requires a concrete CHECK expression, focused parser checks, and behavior
  tests in both targets before adding syntax.
`

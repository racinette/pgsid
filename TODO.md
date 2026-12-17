# TODO

Worked through top to bottom, one item at a time. Each item is committed on its own, verified by the
suites it touches; a full run happens only at the end of a section, and only with the owner's go-ahead.
Everything up to section 10 is in scope for the first release except section 2, a development tool.

## 1. Finish the outcome-reporting batch

- [x] Go row validators, and Go checking domain parameters before sending.
- [x] Remove the internal throw/catch (TypeScript) and panic/recover (Go) used for expected outcomes.
- [x] One full run over the batch (ask first).

## 2. Faster verification (not part of the release)

- [x] Measure where a CHECK suite's time goes. Suites share a handful of evaluator variants (four
      optional parts, plus about 44 suites that add a piece for their own test); a missed variant costs
      35–45 s once. Most of a suite's time is its own work: the server's answers, translating, compiling
      and running its checks.
- [x] ~~One shared evaluator for every suite~~: saves 6–11% of a full run at most (about 2% if the
      suites that add their own piece keep it). Not done.
- [x] ~~Compile many suites' checks together~~: saves about 6.6% at most. Not done.
- [ ] A tool that lists the suites a change actually affects, by regenerating every suite's code without
      running PostgreSQL and comparing it with the last run, so a fix never needs a full run.
  - [x] Record each CHECK suite's generation calls and what it read; replay them and select by changed
        output or by import graph outside the calls.
  - [x] Reach into the Rust evaluator from the transpiler's parser, per function, instead of patterns
        over source files.
  - [x] The suites outside the CHECK owners (unit and other tests), and the suites with their own
        harness, selected by the same records.
  - [x] Narrow where it over-selects: the small predicates other modules import from the emitter, the
        CHECK lowering, and the TypeScript schema renderer's function option.
  - [x] ~~Query folding, the probe binder and the project-build suites, selected by their imports~~: two
        past generator fixes select 161 and 135 of 1067 suites as it is. Not narrowed.
  - [x] Validate against past fixes on a full run's records: five past defects put back, each selecting
        the suites it concerned. It answers in 13 s when nothing the generator runs changed, and in
        42–105 min when code that nearly every call runs did. Pre-translating the evaluator (2a) did not
        shorten that.
  - [x] Just before the next full run: the recorder hides its own read of the evaluator's sources, as it
        hides its others. Until then any change to the evaluator selects 916 suites, which is safe but
        far too many. Changing the recorder makes every existing record stale, so not earlier.

## 2a. Generation speed and the size of the Go output (release)

Measured on a project with one migration, two query files and one simple CHECK before the work below:
three quarters of the generation time was parsing the evaluator and translating it to TypeScript and Go,
again on every run.

- [x] Parse and translate the evaluator when the package is built and ship the result, so generation
      translates only the project's own checks. The generated code stays byte-identical.
- [x] Go carries only the evaluator functions the project's checks use, in one copy its packages share,
      as TypeScript and Rust already do.
- [x] Large projects. The test worlds as one project (51 schemas, 727 tables, 3043 CHECKs) take 181 s and
      3.7 GB for TypeScript and Go together, 120 s for TypeScript alone, 111 s for Go alone. Known waste:
      each target binds every CHECK again (about 20 s each) and parses the checks' Rust again (about 17 s
      each); finding composite types scans every definition (8 s, growing with tables times types).
      (Now 128 s for both, 127 s TypeScript, 101 s Go, output byte-identical.)
- [x] Large projects, next: a build of both took 112 s (TypeScript's schema render 56 s), then 96 s
      (47 s): the Rust parser no longer copies each tree once per node above it, and emitting an
      evaluator reads a builtin by its signature instead of scanning them all. Medians of five runs
      of the built project, both targets / TypeScript alone / Go alone: 96.1 / 72.0 / 68.1 s at the
      start of this item, 79.8 / 60.6 / 62.2 s now. Done: splitting the checks' TypeScript reads the
      tree the translation made and resolves each name by scope, instead of parsing the printed text
      for the type checker and printing it again (10.3 s to 5.1 s, nearly all of it the one print);
      Go's translation of the checks decodes the tree by hand and resolves each name by scope, instead
      of decoding by reflection and formatting the package once to parse it (10.7 s to 6.2 s: decoding
      3.1 to 1.5 s, formatting 3.3 to 1.7 s, no parse); pruning reads the checks module as the split
      renders it, instead of parsing its text to describe it (2.9 s to 0.2 s, and about 0.6 s more
      in the split); a type's spelling is read for its scalar type once, and an array type compares
      the catalog's ranges with its spelling's key read once (binding and planning 9.4 s to 7.3 s);
      a check is emitted once for every preparation of a run that reads alike, keyed by a digest of
      its expression with its shared objects, its identity and the execution context (Go's
      preparation 3.0 s to 0.8 s, the key 0.6 s). Left, from a CPU profile of a build of both:
      parsing the checks' Rust 10 s for both targets (syn's parse about 3.4 s, building and writing
      the JSON tree about 2 s, validating the dialect about 1 s, reading the JSON in JavaScript 1.5
      s; an allocator that never reuses memory parsed the 74 largest inputs in 7.45 s against 7.56
      s, so allocation is not the cost); not parsing them needs the generator to hand the
      translations its own tree instead of printed Rust. Binding and planning 7.5 s, spread over
      the binder's work for each check and folding with the evaluator, no function in it taking
      above 0.5 s of its own. Translating to Go 6.2 s and splitting the TypeScript 5.8 s, each
      mostly the one print of the output now; Go's schema render prints its files through the Go
      AST bridge, 3.9 s. Accepted as done (2026-12-16): the checks' Rust stays printed and parsed
      again by the translator, its one way in, rather than handing the translations the generator's
      tree through a second entry that would have to agree with the first.
- [x] A generated PGlite adapter passes a map of 16383 entries with every query, which PGlite copies: 2.2 ms
      a query instead of 0.2 ms. Pass only the types PGlite converts. (0.47 ms now; a transaction reads
      the types once. The old map also missed user array types PGlite registers past 16383.)
- [x] Re-measure time and memory on an idle machine. Most of what is left is the embedded PostgreSQL:
      creating its database alone takes about three quarters of a Rust-only project's 0.9 GB.
      Measured on the codegen golden project (one migration, two query files, one CHECK), with the
      built command in a fresh copy, median of five: TypeScript 4.1 s, Go 4.2 s, Rust 3.6 s, all three
      4.8 s; peak 0.95 to 0.97 GB, reached at the end of the catalog read while 0.3 GB that initdb's
      instance left was still uncollected. Three costs were the same on every run: initdb (about 0.9 s
      of the 1.2 s creating the database), its garbage, and reading PostgreSQL's own functions,
      operators, casts and range types (0.65 s). Now the database starts from a fresh data directory
      made when the package is built, used only where the PGlite version, its options and the
      server's version string match (initdb otherwise); with no initdb there is no garbage (a full
      collection right after the start frees nothing); and the built-in read is taken from the build
      where a digest of everything it consults matches (live otherwise). Median (min-max) of five
      interleaved rounds, each started at a 1-minute load of 1.11 to 1.49: TypeScript 2.98 s
      (2.94-3.66), 0.78 GB (0.76-0.79); Go 2.95 s (2.92-3.56), 0.75 GB (0.74-0.76); Rust 2.45 s
      (2.42-3.18), 0.72 GB (0.68-0.74); all three 3.71 s (3.69-3.77), 0.81 GB (0.80-0.83). The peak
      now falls at the end of rendering. Of the 3.7 s: loading the command 0.35 s; starting the
      database 0.45 s; migrations 0.35 s and the catalog read 0.8 s (the digest 0.06 s, the project's
      objects and the other snapshot queries 0.25 s, rolled-back probes of its row and composite types'
      comparisons 0.4 s), both slower than before because initdb no longer warms PostgreSQL's wasm
      before V8 tiers it up (each statement 2 to 3.5 times slower at first, measured apart); describing
      and analysing the queries 0.6 s; rendering 1.1 s; syncing the written files 0.3 s. The test
      worlds as one project: 92 s and 93 s at a load of 1.1 (95 s before), 3.7 to 3.8 GB, output
      identical.

## 3. Possible wrong answer

- [x] Casting a constant `varbit[]` to `bit(n)[]` lost the length, as did every cast of a constant array
      whose own function takes none (text to varchar, int4 to numeric, time to interval and others), and
      int4 and int8 to a domain over `bit(n)`. Every supported pair is now compared with the server.
- [x] One CHECK's generated code differs depending on which other checks the same process handled before
      it: harmless there (equal trees), but a process kept running wrote validators from an old routine
      body or old CHECK settings. Both fixed.
- [x] TypeScript's zod refinement cannot tell an insert from an update, so applied to an UPDATE through
      an inheritance parent with children it rejects a row the server accepts (a NO INHERIT check of the
      parent, which the child storing the row does not have) and otherwise names the parent where the
      server names the child. The validators and queries leave that case to the server.
- [x] Check: a Rust expression function's parameter sent as text (xml, jsonpath, tsvector, tsquery,
      aclitem) reaches the evaluator's text input without the server's check of the text, so a NUL in
      it may not raise 22021 as the server does. (It did not: a value, 22P02, undecided or unsupported.)
- [x] TypeScript and Go expression functions pass a parameter's text to the evaluator without the
      server's conversion, so a NUL gives a value or another error where the server raises 22021 (text,
      jsonpath, aclitem, xml, tsvector, tsquery shown).
- [x] The table types and the zod select schema of an inheritance parent take the parent's own NOT
      NULL, so a SELECT from the parent can return a child's NULL the type rules out; the table types'
      update shape of such a parent also still takes its NO INHERIT literal sets and NOT NULL.
- [x] Check: the server does not apply a foreign table's CHECKs on writes, yet the validators and
      queries check them, directly and for a foreign child reached through an inheritance parent.
      (Confirmed; a foreign table's checks are now left to its wrapper.)
- [x] The server does not apply a foreign table's NOT NULL on writes either, yet the TypeScript and zod
      insert and update shapes of a foreign table (and the update shape of a parent with a foreign
      relation in its tree) treat such a column as non-nullable.
- [x] Check: a direct write to a foreign partition is not checked against its partition bound by the
      server; review the bound check the CHECK routing makes for that case. (Matched already; an UPDATE
      through the partitioned table, which may change a row the foreign partition stores in place, is
      now left to the server.)
- [x] Check: Go's query reads a domain parameter's base type before the domain's checks, as the server
      does (TypeScript did not since the commit that checks every domain parameter, and gave a CHECK
      input's error instead of the parameter's). (Go had the order; its error now names the parameter.)
- [x] A function body's type lookup reads only the deployment's own types, so a base type an extension
      puts in a schema earlier on the path is missed and a same-named type in a later schema is taken.
- [x] A domain parameter whose bytes the server refuses (invalid UTF-8 or a NUL, with the encodings
      declared) fails as the domain check, naming the check, where the server raises 22021 while
      reading the parameter; and a table CHECK reading a malformed parameter that is no domain reports
      the CHECK input, where the server fails the parameter itself.
- [x] In Go, a parameter that is an array or composite holding bytes the server refuses is not read
      before a later domain parameter's checks, so that domain's violation is reported instead of the
      server's 22021.
- [x] When reading an earlier parameter is undecided (a constrained domain element before refused bytes,
      a database-dependent read), TypeScript and Go still run the later checks before sending, so a later
      domain violation can be reported where the server raises reading that parameter. Send instead.
- [x] Without a type modifier failure, the literals of an expression are read in the bound tree's order,
      not transformExpr's: int4pl('1x', '99999999999'::int4) gives 22P02 where the server gives 22003.
- [x] Preparing a CHECK checks EXECUTE on each function it calls (ExecInitFunc, object_aclcheck): a role
      without it (pg_read_file, pg_current_logfile are revoked from PUBLIC; a deployment may revoke its
      own) fails every row with 42501 before any verdict. No target models this: name the privilege as a
      session fact for every function not executable by PUBLIC, or take a declared role.
- [x] A row routing rejects (no partition, or a key error) is checked only against the readings of its
      domain and key columns: a value only a partition's checks read, whose reading fails, is reported
      after the rejection, though the server reads every value first.
- [x] Go's Evaluate*Checks keeps an input's reading at its check's place, where TypeScript and Rust move
      readings first: in world 012 (encoded_counts_unicode_syntax) Go reports encoded_bulk_count where the
      others report encoded_small_count; and Go names an undecided encoding reading with the general
      reason, not which encoding is undeclared (encoded_labels_unicode). check-worlds fails on these.
- [x] circle_polygon for 67108862 <= n <= 134217725 points, and path_add past about 67 million points: the
      server fails allocating (XX000) where the evaluator builds the value. array_cat and the array
      transform do not apply ArrayGetNItems' MaxArraySize check. Two array rewrites raise a 42804 the
      server has no counterpart for.
- [x] A row's table checks: an undecided check ahead of a false one reports the false one, where the
      server may fail at the earlier one (the shared first-failure walk, every target).
- [x] A parameter no check reads is taken as read even where its type's input may refuse what the driver
      sends (TypeScript: an out-of-range integer, a malformed uuid, an enum label; Go: an enum label, a
      time past the timestamp range), so a later check can reject where the server fails that
      parameter. Decide per type or send.
- [x] Text beyond ASCII is taken as converting where the client or server encoding is not declared
      UTF8, though conversion may refuse a character the other encoding lacks (22P05); this affects the
      CHECK runtimes and the parameter text read.
- [x] A validator reports a decided table failure even when a later input's reading is undecided, though
      the server reads every value before any check and may fail that reading first; within a domain's
      stage, the order of input readings against the domain's checks (parameter order) is not modelled.
- [x] A check whose planning the evaluator leaves undecided sits among the verdicts by name, though the
      server plans every check before any verdict and may fail there first.
- [x] A NOT NULL column written as NULL gets 23502 from the server before any check, but a validator may
      report a check instead.
- [x] Check: UPDATE ONLY on a partitioned table updates no rows, yet its CHECKs are still checked
      before sending, which can reject a statement the server always accepts.

## 3a. Combinations, compared with the server

Most wrong answers found lately were two parts each right alone and wrong together, or one form of an
expression handled and another not; the suites mostly take one feature at a time.

- [x] The steps an expression is made of, all read from PostgreSQL: functions, operators and casts from its
      catalog (1771, 789 and 235 supported), and the constructs that have no catalog entry from its parser's
      expression nodes (CASE, COALESCE, NULLIF, GREATEST, IN, ANY, IS NULL, AND, ARRAY, ROW, field access,
      subscripts, COLLATE and the rest). A cast is taken each way it is applied: written out, implicit, on
      assignment, with a length or precision, through text, element by element for arrays, to a domain. An
      operator is written as one, not as a call of the function behind it.
- [x] Two levels, whole: every step over each one whose result fits it (about 419,000 pairs of functions,
      operators and casts by exact type; implicit casts, polymorphic arguments and the constructs add to
      it), over edge values (including lengths and precisions, NULL, empty and multidimensional arrays).
      Where an operand's type is generic or reached by an implicit cast, one inner step of each kind
      stands there; the report states how many same-type pairs that leaves out.
- [x] Three levels, by kind, in one run of about an hour: the code that rewrites expressions (planner
      port, binder, emitter) looks at several levels but mostly at what kind of step each is. One step of
      each kind; the kinds are read from what that code does with a function, not written by hand.
- [x] ~~Deeper, sampled: expressions of four levels and more drawn from a fixed seed~~: dropped. The
      forms sweep (13.5 hours) found nothing the pairs had not; more of the same finds nothing more.
- [x] Every failure is shrunk: each part is compared with the server too, so what is kept is the smallest
      expression that is still wrong.
- [x] Each expression in every form it can take: a constant, a column, a row field, an array element, a
      domain, and through an SQL function's body; as written and as the catalog stores it. All forms agree
      with the server and so with each other.
- [x] Evaluated directly, without compiling Go or Rust, so that it runs often; a smaller part of it
      compiled in every target.
- [x] Rebuilds in one process compared with fresh ones, over every kind of schema and settings change.
- [x] Built like the query generator that checks nullability, and simpler: constructed expressions, the
      server as the answer key, every case in exactly one bucket (agrees, left to the database,
      unsupported, wrong, refused by the server, a fault of the tool), and wrong ones grouped by cause, so
      one bug is one finding and not a thousand. What that generator taught holds here: new kinds of
      expression find bugs, more of the same do not.
- [x] Each finding becomes a fixture: one entry in one readable file with the expression, the form it was
      in, the server's answer and the cause. An open one is marked as known to be wrong, and the suite
      fails when a marked one starts to agree, so the mark goes with the fix and the entry stays for good.
      The file runs after every fix, directly in the evaluator. The wrong answers already fixed go in as
      well, collected from the commit history.
- [x] Its result as a number: how many combinations are decided, undecided for a reason the database
      decides, unsupported, and wrong. Wrong ones are grouped by cause and fixed here.
- [x] Undecided answers that name nothing the database decides are defects. The report traces each to
      the runtime call that first gives it. Over the samples traced (every 600th pair over columns and
      over constants in every form, every 150th single step and pair over constants in the routine-body
      forms), none is left: the last, the text of a range or multirange of float4 or float8, is
      decided under a declared extra_float_digits, as an array's or a row's is, and names the setting
      where it is not declared. The samples are what was traced; the pairs and steps past them are not.
- [x] Fix the three-level findings: BETWEEN and NOT BETWEEN folded by a constant operand past a
      comparison that fails while planning, and the generator fault on a simple CASE over COLLATION FOR
      (open fixtures). Find why one batch of the three-level run (the 12th taken, every 60th from the
      start) takes more than 3.6 GB in our lowering for a handful of expressions, and fix it.
- [x] A text value longer than a JavaScript string can hold (2^29 - 24 characters, e.g. bpchar padded to
      a computed length) throws in the TypeScript evaluator, where Rust and Go hold it; the server gives
      the value or runs out of memory, which is the platform's. Return Unknown naming that, not a throw
      (646 cases of one three-level batch).
- [x] A CHECK that calls the project's own SQL function over columns: the binder refuses it as written
      and leaves it undecided, naming nothing, as the catalog stores it. Take it as PostgreSQL does
      (inlined where the planner inlines it, evaluated as a call where not), and then ask the body forms
      over pairs as the other forms are.

## 4. Follow-ups from the batch (API shape, so before release)

- [x] Reading a table's CHECK constraints turns any thrown error into "undecided": when the SQL parser
      has not been loaded yet, every check comes out undecided, depending on what ran before. Load the
      parser before use, and let defects crash instead of being swallowed.
- [x] One column whose type is a table's row type fails the whole Rust schema output, with "no mapping for
      PostgreSQL type". Map it, as TypeScript and Go do, or leave out only what uses it and say so.
- [x] TypeScript returns a bad input value (one its type allows but PostgreSQL cannot hold, such as a
      ragged array or a lone surrogate in a string) as an error instead of throwing, as Go now does.
- [x] A TypeScript table's list of check results includes its columns' domain checks first, as Rust's
      does.
- [x] Domain values inside arrays and records order their checks as PostgreSQL does (a check that fails
      while being planned comes first).
- [x] The domain-violation message quotes a name part that needs quoting, as PostgreSQL does.
- [x] Expression functions report the settings their database-dependent results wait on.
- [x] TypeScript checks the elements inside a returned value, not only the top level. (No gap: every
      nested position PostgreSQL can make NULL is typed nullable, as in Rust; a test pins it.)
- [x] Go and Rust report a domain violation inside an array or record with a general text, where
      TypeScript gives the server's message; and Rust never prints the server's message for a domain
      violation (it prints the table form, with the owner unquoted).
- [x] Go checks a domain-column parameter before sending also when the column's Go type is mapped to
      another type, and when no schema output is generated (believed skipped there today; untested).
      Check whether TypeScript has the same gaps (it has none).
- [x] A domain column that no table CHECK reads, or any domain column of a table without CHECKs, gets
      no check of its parameter before sending, in TypeScript and Go: the plan holds only the columns
      the table's checks read. (Also a domain whose name needs quoting.)
- [x] TypeScript and Go check domain parameters before sending in the table's column order; the server
      reads parameters in their own order, so with two failing the first error may differ. Compare with
      the server and follow its order.
- [x] Catch-alls that turn any error into "undecided" remain outside reading CHECKs: query folding's
      binding and type lookups, the constant engine's nullability of non-built-in functions, the
      written-value guards, and the targets' CHECK generators (a value type that throws becomes no
      type). Keep a catch only for a named, expected error.
- [x] A malformed CHECK input given in the evaluator's own value form still throws in TypeScript.
      Decide whether a hand-made value of that form stays a defect or becomes an error value. (No
      input type admits that form, so it stays a type error; a test pins it.)
- [x] Remove TypeScript's unreachable readers of CHECK inputs in the evaluator's own value form.
- [x] Go's message for a table CHECK violation leaves out the relation and the quotes, and Rust's names
      the table unquoted, where the server prints both quoted. Give the server's message. (TypeScript's
      differed too; all three now give it.)
- [x] A table CHECK violation written through a partitioned table names that table, where the server
      names the partition the row is routed to; an UPDATE through an inheritance parent names the
      parent, where the server names the child holding the row (which depends on the data).
- [x] TypeScript's zod refinement and table evaluation give a false domain check the table's message,
      where the server prints the domain's.
- [x] Catches that turn any error into a diagnostic or a fallback remain: the schema generators of all
      three targets, a built-in lookup in the Rust expression generator, the query catalog adapter
      (parsing CHECK, partition-bound, view and function definitions), type delegation (deparsing, and
      server prepares where a refusal is expected but not named), and the nullability walk. Keep a
      catch only for a named, expected error.
- [x] Catch-alls remain in the query analysis (its nullability, lineage, describe and dependency
      steps turn any error into a diagnostic) and in two test resolvers. (The query and expression
      generators and target routing are done.)
- [x] Catch-alls remain around a pattern in the JSON Schema lineage (catch only the pattern's syntax
      error) and in the contract gate (any error from describing becomes "undescribed"; catch only the
      expected one, or take the missing description as a value).
- [x] The project's describe runs its own catalog queries after describing the statement; a server
      error there is reported as the statement's describe error instead of crashing.
- [x] Go target creation throws for conflicting query import paths and for a missing go.mod on a query
      route, where the other configuration errors are reported as diagnostics.
- [x] Go target creation still throws for a missing go.mod on the schema output (no import path
      configured), where the query and expression outputs report it as a diagnostic.
- [x] The query walk turns a defect in evaluating a closed subtree into a warning and a less precise
      result. Decided: a defect there crashes, like everywhere else; the tests expecting the warning
      change to expect the crash.
- [x] Replace the one Go test that reads private fields through `unsafe` with a cleaner check.
- [x] Mark Go's closed failure interfaces for the exhaustiveness linter (go-sumtype), so a type switch
      over them that misses a case is reported. (The linter itself is not installed here, so it was not
      run over a switch that misses a case.)

## 5. Precision gaps (correct today, but less decided than possible)

- [x] XPath numbers whose text form the evaluator cannot compute report "unsupported", not "depends on
      the database" (needs an evaluator change and a rebuild).
- [x] The two error rows in the custom-range-defaults suite: the server always raises division by zero
      there, because the other default cannot fail first; the evaluator should prove that too.
- [x] Error 22021 (invalid byte sequence) gives the server's exact message in Rust and Go, naming the
      bytes. (TypeScript already does; Rust expression functions give the general message for it too.)
- [x] XPath number text is ported from the libxml2 that PGlite ships; whether other libxml2 releases
      format numbers the same is not verified (if not, it is a platform fact to name).
- [x] The declared regex character profile is read by every regex function, not only `substring`.
- [x] A declarable server encoding, so text whose validity depends on it can be decided. (UTF8; the
      evaluator computes text only in UTF8.)
- [x] Reading an ACL entry's role names and receiving a name in binary form use the proven
      identifier length every server keeps whole when no limit is declared, as name input now does.
- [x] textcat's size check takes its operands' characters, so in TypeScript a text with more
      characters than the longest JavaScript array leaves it Unknown where the server's XX000 is
      decided (operands past 1 GB together).
- [x] Builders that append a character at a time (bit operations, translate, case mapping and others)
      exhaust the TypeScript heap on inputs of hundreds of millions of characters.
- [x] Over constants, folding a text past the JavaScript engine's length leaves every target Unknown,
      where Rust and Go could compute it: folding needs a "the target computes it" outcome.
- [x] A constant past the JavaScript engine's length reached only after another part not computed, or
      whose planning again for each value it can take needs more than 32 plans, still leaves the plan
      undecided in every target.
- [x] In TypeScript, a text's characters that are passed, cloned or assigned still go through an array;
      past about 134 million characters that is Unknown naming the engine's length, where Rust and Go
      hold them.
- [x] A bit or varbit type modifier past ten megabytes of bits (or below one) is refused by the
      binder, where the server raises 22023 while it parses: the binder has no node for an error
      raised before anything is computed. (Also varchar, bpchar, numeric, time and timestamp.)
- [x] More errors the server raises while it parses are refused by the binder instead of decided:
      interval type modifiers (22023), a modifier on a type that takes none (42601), a modifier that is
      no integer constant (22P02, 42601).
- [x] An error the server raises while parsing is left undecided where a literal stands outside the
      failing cast (the parser may read it first), or where failures with different messages stand in
      separate branches; deciding these needs the parser's order of reading literals. Query folding
      does not take such an error yet.
- [x] The targets give an error the server raises while parsing with the evaluator's general message, not
      the server's text: the crate's error value carries only the SQLSTATE.
- [x] An expression with more than one literal is left unbound where a node holding one is not put in the
      parser's order (subscripts, nested ARRAY, rows, IN of bare strings, subquery parts are now ordered).
- [x] Literal order is still not told inside WITH, VALUES, window and locking clauses, GROUPING SETS, a
      lateral FROM item, JOIN USING, a string output of a set operation's arm, and subscripts of
      containers other than arrays and jsonb; two literals alike in kind and text but of different types
      are refused rather than told apart.
- [x] Literal order inside a recursive WITH (queries read in dependency order) and of a RANGE frame offset
      (its type from the ORDER BY key's in_range functions) is not told.
- [x] IN is bound with one comparison type, where the server compares a string operand with string items
      as text and with column items as their own type: such an IN with more than one literal is refused.
      A row IN whose items' field types differ, and a row compared with a subquery's output, are not bound.
- [x] A row compared with a subquery's output through an operator ((a, b) = (SELECT ...)) is not bound: it
      needs a sublink whose first row is compared, a second row raising 21000, and an uncorrelated
      subquery's rows read first.
- [x] A decimal literal past numeric's range (1e2000000) is unimplemented: the evaluator does not read a
      decimal constant as numeric_in does.
- [x] Extracting from a date of unknown value is proven unable to fail through a cast to an integer
      only for the units that are a calendar position; year, epoch and the others are still taken as
      able to fail.
- [x] A call of the project's own SQL function that the planner keeps is Unknown, naming the plan
      cache, where its custom and generic plans may compute differently; the test of that is coarse
      (any part that does not fold before a later part that does), so some calls the two plans agree
      on are left. A generated function could declare the generic plan instead.
- [x] A partition key that is an expression is not routed yet, so a violation through its table names
      no partition.
- [x] An expression partition key whose evaluation raises an error leaves the row to the server, which
      fails it with that error before any check: give that error (a new failure kind in every target's
      routing).
- [x] The binder refuses a COLLATE inside a variadic "any" argument (num_nulls(x COLLATE "C")).
- [x] Check: a Go query writing a plain interval column with a table CHECK seemed to call no table
      validation (the check input's type differs from the parameter's Go type); the server then decides.
- [x] The domain violation message names the domain qualified, where the server qualifies it only when
      the session's search path does not show it: name the search path, or take a declared one.
- [x] Go reads a container parameter's domain element or field without that domain's checks (left
      undecided); read it through them, as the CHECK converters do.
- [x] TypeScript and Go queries skip a domain parameter's checks when its type prints unqualified and
      domains of that name exist in several schemas.
- [x] Go leaves the table checks of array, other temporal, geometric, json and range columns of queries to
      the server; review per type whether what the checks call malformed is what pgx refuses to send.
      (time, timetz, point, lseg and box enabled.)
- [x] Go still leaves date, timestamp, timestamptz, line, circle, path, polygon, json, jsonb, range,
      multirange and array query columns to the server: port what pgx sends (its int32 and int64 day and
      microsecond wrap onto the infinities, the 22P03 codes, an empty path or polygon, json as
      json.Marshal writes it), carry the server's message and a domain element's constraint, then enable.
- [x] TypeScript reads a container parameter holding a constrained domain value only through a table's
      checks, and otherwise sends; read it through the domain's checks, as Go does.
- [x] A SQL function with SET plan_cache_mode = force_custom_plan is refused where the custom plans may
      compute otherwise than the generic plan (their order of computing is not modelled); one that SETs
      client_encoding, a non-C lc_* locale, a timezone_abbreviations file other than Default, or an
      extra_float_digits value read as a float is still refused.
- [x] Under force_custom_plan, a strict call whose argument folds to NULL while the call keeps other
      arguments for the run is unimplemented; a simple CASE whose test value the run computes, and AND or
      OR with a folding argument after one the run computes, are still refused.
- [x] Under force_custom_plan, a simple CASE whose test value the plan computes while a result is the run's
      is refused.
- [x] In TypeScript, characters held by public or crate-visible structs and functions, or pushed to,
      still go through an array (multirange text, jsonb payloads); and repeat, concatenation and length
      over very long texts cost about half a microsecond a character.
- [x] Rust validators stop at an undecided or failing table check even where a later input's reading
      fails first (TypeScript and Go report it); evaluations need to mark which failures are readings.
- [x] UPDATE prevalidation stops at a check reading a column the UPDATE leaves alone, and at a domain
      column it leaves out (never read through its domain); checks reading only unchanged columns of a
      validated constraint could pass.
- [x] A database-dependent function given NULL (has_table_privilege(NULL, ...)) stays undecided even
      where strictness makes it NULL, and now stops every later check.
- [x] TypeScript leaves parameters no check reads undecided for numeric, date and time, json, geometric,
      network types and containers; Go likewise for timestamp, date, json and others.
- [x] Server encodings other than UTF8 (SQL_ASCII, LATIN1) cannot be declared.
- [x] A table holding a check the evaluator cannot bind (or a value whose reading is unsupported) is now
      undecided for every row, since such a check might fail while the server plans it: tell which checks
      cannot fail while planned (no constant part that can fail), so they keep their place among the
      verdicts.
- [x] Telling whether an undecided check's planning can fail takes implicit casts from PostgreSQL 18.6's
      built-in pg_cast and operators as built-ins: user-defined implicit casts and user operators backed
      by inlinable SQL functions are not read; a cast to a domain with CHECKs, a call of the deployment's
      routine, and node kinds outside the ported set are taken as able to fail.
- [x] Telling whether an undecided check's planning can fail does not examine the body of a SQL function
      planning may expand in place (or one with a planner support function); node kinds outside the ported
      set are taken as able to fail.
- [x] Planning failure: a planner support function, a function an operator, negator or coercion expands,
      and computations over a call that comes to a constant are taken as able to fail; so are node kinds
      outside the ported set (XmlExpr, XmlSerialize, the Json constructors and predicates, field
      selection).
- [x] A check whose planning-time constants are computed only at run time is evaluated at its verdict's
      place, though a failure there is the server's planning failure (needs the evaluator emitter and the
      generators to compute those parts at the planning position).
- [x] Validators read only values some evaluated check reads; inputs no check reads (and those only a
      partition the row cannot land in reads) are not read, so the server may fail those first. A
      default's own computation (an exhausted sequence) is not read; a default's NULL-ness is decided only
      for constants, the session clock, identity and never-NULL builtins.
- [x] A domain level's CHECKs are planned in stored order, which no validator has: two failing with
      different errors are undecided (constraint-order). Kept: the order is the heap order of the
      pg_constraint rows, which a rename changes, so it is database state; only a "fails, code
      undecided" outcome could say more, for a domain no write can pass, which is not worth a new arm
      in every target's result type.
- [x] EXECUTE on a CHECK's functions: functions in partition key expressions and bounds are not checked;
      calls that planning may rewrite stay undecided even when the declared role is refused.
- [x] A row compared with a subquery whose references to the row vanish in the subquery's own constant
      folding (WHERE false AND width > 0) is taken as correlated; build_subplan decides from what remains
      after folding.
- [x] Errors the server raises while parsing a WITH (mutual recursion 0A000, badly formed recursion
      42P19) or a window frame (no in_range 0A000, not one ORDER BY key 42P20, rejected window copies)
      leave the expression undecided; a typed RANGE offset is not checked against the in_range functions;
      a string offset is undecided for a key ordered with USING or duplicate keys the server merges.
- [x] A DEFAULT partition alone at its level has no partition constraint, so the snapshot captures no bound
      and routing through its table is left to the database.
- [x] Errors the evaluator raises while computing a value carry the general message of their SQLSTATE
      (22003 "numeric value out of range" where the server says "integer out of range"); carry the
      server's message per raising site.
- [x] Errors whose server message holds a value known only at run time (input text, a type modifier or
      index, a type the call decides, palloc's size) still give the SQLSTATE's general message: the
      error value holds no runtime text or number. Also the shared timestamp and date constructors, the
      collation conflict helpers and the jsonpath parse and temporal states (about 380 raising sites).
- [x] Generated messages quote names as the server does with quote_all_identifiers off; it is a
      session setting the generated code cannot declare yet.
- [x] A SQL function with SET clauses is refused, though one that sets only search_path names the
      schemas its body is parsed under; and a SECURITY DEFINER one is refused, though only what reads
      the current user differs.
- [x] A SQL function that SETs a setting the project can declare (DateStyle, TimeZone, IntervalStyle and
      the like) is refused: the evaluator needs to run part of a CHECK under other settings. SET
      plan_cache_mode would also settle a kept call's plan.
- [x] Session names (current_user and the like) read inside a larger expression or a function body give
      an Unknown that names nothing; under SECURITY DEFINER they are the owner's, and so is a $user
      entry in the function's search path.
- [x] current_schemas(bool) is refused as unsupported; it reads the session's search path. Inside a
      SECURITY DEFINER body with a known SET search_path, current_schema is still left to the session.
- [x] A body whose whole value the database decides is Unknown even for a STRICT call with a NULL
      argument, which the server answers NULL when it keeps the call.
- [x] An unqualified type of the deployment in a cast is resolved through the default search path; a
      type modifier spelled with a byte beyond ASCII is left undecided (isspace follows the server's
      locale); a $user schema is taken to exist and be usable, and a missing one placed before
      pg_catalog is refused instead of skipped. (The modifier byte stays a platform fact.)
- [x] A type name in a function body that also names another type in the database (a row type of the
      same name in another schema) is refused: the binder picks the deployment's types by name alone.
- [x] A function body parsed from text resolves type names through the session's temporary schema
      first, even under the function's own search path, and through schemas the current user needs
      USAGE on: name both as session state (or let them be declared), instead of assuming neither.
- [x] A kept call whose body fails while it is parsed with an error no part computes (a type modifier
      the parser refuses) is refused: it needs a node raising a given SQLSTATE where the call runs. A
      CHECK whose planning fails that way over constants plans to the error but is lowered as
      unsupported instead of the server's error.
- [x] A subquery whose planning fails (EXISTS (VALUES (1), (1 / 0)), SELECT 1 / 0 WHERE false) leaves
      the nullability walk claiming nothing. No returned row holds its value, since the statement fails
      before any row, so the walk could claim what it likes there (NOT NULL). It changes the walk's
      design; low value, as such a query always fails.
- [x] The CHECK converters of every target do not read an element of a domain whose chain applies a
      type modifier (`code[]` over a `varchar(3)` domain) and leave it undecided, where the server
      reads it through varcharin under the modifier, then the domain's constraints. Since validators
      read every supplied value before any check, a row giving such a column is left to the server
      whole, even where another check decides it.

## 6. Project rule violations in tests

- [x] check-worlds: under an undeclared client encoding, Go's in-package rows read payload types (json and
      others) lazily where TypeScript reads them eagerly (no world runs undeclared any more); its public
      TypeScript results and evaluator entries list constraints in different orders where entries
      substitute catalog-dependent columns (041, 043); a whole run exceeds 10 GB at go test.
- [x] check-worlds, scoped: a run without 042 declared no regex character profile, so 013 and 049 were
      built otherwise than in the whole run, and the scoped count did not exclude build-dependent checks
      (016).
- [x] The module split suite fails: its small program leaves the language module empty, but every checks
      module now imports the engine's length counter from it.
- [x] The catalog features list says no code reads a foreign table and that the test server cannot make
      one; both are false now. Mark it handled and add a foreign table to the fixture schema.
- [x] The world test finds unsupported columns by pattern-matching generated code; read the generator's
      own data instead.
- [x] The int8 and predicates suites check generated code structurally, not by matching its text.
- [x] The catalog checks suite matches generated code text with patterns; replace with structural
      checks.
- [x] The scalar range values suite skips the name profile, and the scalar range input suite's text
      forms leave name out; both were written before name input was decided. Bring name back.
- [x] One of the evaluator crate's own Rust tests (the numeric ownership one) no longer compiles: the
      numeric types it compares lost their equality and debug output. Bring it back and keep it built.
      (The crate's tests now run in every vitest run; a second rotten one was found and fixed.)
- [x] The query census still finds catalog facts nothing reads by matching text in the query sources;
      read them structurally.

## 7. Subquery planning step

- [x] Port PostgreSQL's planner rules for queries with subqueries: constant sort keys, values pinned by
      WHERE, postponed outputs, the order of WHERE conditions, pulling up a one-row VALUES, and subqueries
      whose planning fails. This replaces three guesswork rules in the binder.

## 8. Narrow return types

- [x] Error codes fixed where they are raised: list every SQL error in the evaluator whose code is not
      written where the error is made (a parser that stores a pending code in a number, with 0 for
      none; a function that maps one error to another code), and refactor each into a small set of
      failures, each turned into its fixed code where the error is raised. Afterwards every code is
      found the same way: follow the calls, read the fixed codes. In the same change, an espalier
      rule over the transpiler's syntax tree rejects any SQL error made with a code that is not a
      fixed, named one, so the property holds for code written later.
- [x] Pilot on integers and booleans: each generated function's return type lists only the outcomes it
      can produce, derived from the evaluator's own code. Measure how many functions lose an arm, and
      record each function's list of error codes: how many lists are closed (every code proven).
      (Pilot over 35 bound integer/boolean expressions: 35/35 lost >= 1 arm, 35/35 closed SQLSTATE
      lists; 12/35 infallible in Go/Rust with direct value returns.)
- [x] Per-code error types in all three targets, if the pilot shows most lists closed: a type per
      code inside the common SQL error in Go (named by the code, as PostgreSQL's condition names are
      not unique), a code enum in Rust, literal codes in TypeScript. Handling a code a function cannot
      raise then fails to compile.
- [x] Widen to the remaining types.

## 9. Features and clean-ups

- [x] NOT NULL in the validators. (Done in 6dd79ca4: column NOT NULL with 23502 in column order, after
      the readings and before the checks, in all three targets.)
- [x] INTERSECT and EXCEPT (and the remaining order-dependent set operations, DISTINCT and ORDER BY)
      in folding. (INTERSECT and EXCEPT [ALL] by the sorted strategy, nested and mixed with UNION,
      with ORDER BY and LIMIT over them; DISTINCT ON. Unknown by design where the plan decides: the
      hashed strategy's group order, which of equal-comparing rows a group or DISTINCT ON keeps, and
      INTERSECT's input order by estimated groups when an input fails or is empty. A coerced input
      that is itself a set operation, sort or limit stays with the server.)
- [x] Split the Rust output into items. (The Rust parser outlines the evaluator and the hand-written
      Rust carried beside it when the package is built; generated items are read from their trees;
      tests read the evaluator's items and callables instead of matching its text.)
- [x] Rust matches a composite value with its type by the type's name alone, not its schema, so two
      schemas' types (or tables' row types) of one name could be mixed up.
- [x] For a domain whose checks read no input, the Rust output leaves its value parameter unused,
      which the compiler warns about.
- [x] The config's engine pool size is read by nothing: use it or remove it.
- [x] Clean-ups: leftover shared state in the binder, two in-progress markers, a dead array-input path,
      the suspected defects list, old type errors. (The binder's state is held by one binding's run;
      the emitter's local inputs travel in its scope; of the suspected defects, a requirement code
      assigned as a bare integer broke the evaluator dialect and is fixed, the rest were gone; the
      tools' type errors are fixed and the tools are type-checked with the rest.)
- [x] The check translator crashed on deeply nested CHECKs, and the error shown was that of its clean-up,
      which hid the first. Its Go part had a stack of 64 KiB and its Rust parser one of 1 MiB; both now
      have 8 MiB, and a trap is reported as it happened. AND and OR chains bind as balanced trees, and a
      CHECK nested deeper than the generator's recursive walks follow is unsupported, saying why.
- [x] A COALESCE of many arguments generated code quadratic in their count: one of 300 made tens of
      megabytes of Rust, and the CHECK parser ran out of memory. Where an argument's guard was unknown,
      it probed whether every later argument could fail, and so did each later guard. Each guard now
      probes its own argument, as each pair of a row comparison does; a CASE records the WHEN that
      stops it undecided and probes the parts it leaves once, after the CASE.

## 9a. Found while writing the user docs (not yet triaged)

- [x] Migrations run in plain path order, so `10_x.sql` runs before `2_x.sql`.
- [x] Go checks CHECKs before sending only for `:exec`/`:execrows`; `:one`/`:many` (INSERT … RETURNING)
      send unchecked, where TypeScript checks every command. Rust query functions never check.
      Deliberate per a code comment; decide whether it stays for the release.
- [x] `check` writes files despite its name and never removes outputs of renamed or deleted query files;
      in `watch`, a query file with an error has its generated module deleted until it is fixed.
- [x] A typo in a name line (`:manyy`) or an unsupported sqlc command makes the line a comment, and the
      error shown is "must contain exactly one statement".
- [x] Config keys read by nothing: `typescript.driver`, `typescript.convention`, `go.driver` (one allowed
      value each); `go.schema.zod` is accepted and ignored. `go.package` is not applied to expression
      packages.
- [x] Silently ignored config: an `sql.paths` glob matching nothing (a `schema` glob must match), column
      mapping keys and `go.schema.names` keys naming nothing, `typescript.queries.zod` on a route without
      `runtime`, `runtime.validate: true` without `jsonSchemas.runtime` unless a route has a runtime.
- [x] Outputs outside the configured `outDir`: TypeScript's default `jsonSchemas.types` beside
      `schema.outDir`; Go's `schema.outDir` writes sibling `pgsid/` and `jsonschemas/`. Output paths
      accept `""` (the project directory as an output root; `watch` then never fires — read, not run).
- [x] Error messages: a Go output with no enclosing go.mod reports `<helpers>: error invalid-type-mapping`;
      a missing config names only `pgsid.yaml` (`pgsid.yml` works too); `rust:` with an empty value is
      rejected as null.
- [x] Rust `schema.names` values `self`/`super`/`crate`, or a schema named `pgsid`, may collide with
      generated names (read, not run).
- [x] Decided 2026-12-13: drop the `.pgsid/<config>.outputs.json` record. Every generated file starts
      with a pgsid header (Go's `// Code generated by pgsid. DO NOT EDIT.` form; Rust `@generated`);
      `generate` removes a file under an output directory only when it carries that header and this
      run did not generate it. Files without the header (hand-written files beside generated ones, as
      a Go package needs for its own methods) are never touched. A build with an error writes and
      removes nothing.
- [x] Decided 2026-12-13: Rust reads every query parameter by its type before the row checks, as Go
      and TypeScript do, not only through the columns it is written to. Today Rust sends
      `UPDATE t SET price = $1 WHERE name = $2` with a bad price, since the text `$2` is undecided.
- [x] Decided 2026-12-13: Go and TypeScript name the parameter whose reading fails, as Rust's
      `QueryError::Parameter { parameter, error }` does. Go: an error naming the parameter that
      unwraps to the SqlError; TypeScript: the failed result carries `parameter`.
- [x] Go's `RegisterTypes` hands pgx a schema's types sorted by name in one `LoadTypes` call, and pgx
      registers a type only from those already registered, ordering them by its own depth, which
      leaves out a range's subtype and a multirange's range: any schema with a range over a domain,
      or a multirange sorting before its range, fails at startup. TypeScript's adapters and
      tokio-postgres resolve types by OID and need no order.

## 10. Release

- [x] Decide the license; add LICENSE and the package's license field.
- [x] Decide which targets ship as stable: all three (TypeScript, Go and Rust).
- [x] User-facing docs: a README and documentation of every config key (today's docs are for
      maintainers).
- [x] Package metadata: supported Node versions, description.
- [x] The built wasm files hold absolute paths of the machine they were built on, which publishes the
      builder's directories and makes the same source build differently in another directory. Build them
      with the paths remapped; do it just before a full run, since it makes the grammar parser's
      dependants stale.
- [x] Re-measure generation speed and memory (35 s and 2.2 GB for a 3-file project when last measured).
      That project, the codegen golden project, now takes 3.7 s and 0.81 GB for all three targets, and
      2.5 to 3.0 s and 0.72 to 0.78 GB for each target alone (medians of five; breakdown in 2a).
- [x] A fresh release-readiness assessment once the above are done. (Completed 2026-12-17:
      `gate-full-8` + `check-worlds` green across all 1,165 suites / 55,550+ tests; `pnpm build` /
      `npm pack` verified at 13.0 MB packed / 34.57 MB unpacked with 0 sourcemaps and 0 leaked host
      paths; offline CLI quickstart smoke verified across TypeScript, Go, and Rust.)
- [x] Found by the assessment (2026-12-14), following the README quickstart with the packed build:
      generated TypeScript compiled under `strict` only. It now compiles under every stricter option at
      once (`@tsconfig/strictest`'s, Node's type stripping, `verbatimModuleSyntax`), resolved as
      `nodenext` and as `bundler`: a query reads its rows as tuples of its columns, checked as they
      arrive; the error classes declare their fields, `cause` as an override; modules assembled from
      shared parts keep only the declarations and imports they use; the evaluator's translation names
      unread bindings and parameters as unused and drops private items nothing reaches; a schema's zod
      module declares the JSON container type it names. The codegen goldens, now with zod schemas and
      expressions, the TypeScript project tests and a compile of the whole evaluator use these options.
- [x] Found by the assessment: the generated Rust raised rustc warnings in a binary crate and
      `cargo fmt --check` failed on every generated file, since stable rustfmt formats `@generated`
      files. The evaluator's casts drop their redundant parentheses, query and expression modules
      allow dead code, and every generated file opens with `#![cfg_attr(rustfmt, rustfmt::skip)]`
      after its header. The codegen golden's Rust build, under edition 2021 and 2024, fails on any
      warning in a generated file, on a file without the attribute, and on `cargo fmt --check`.
- [x] Found by the assessment: a query's zod schema picked an enum's labels by the type's name alone,
      so in the codegen golden `GetEvent`'s `state` (`public.event_state`) got `billing.event_state`'s
      labels. A query's zod schema now takes an enum's labels from the column's or parameter's type
      OID; the golden's TypeScript usage asserts that each enum field's schema output is the field's
      own enum type.
- [x] Found by the assessment: clippy reported 16 findings in the quickstart's generated Rust
      (`redundant_static_lifetimes`, `clone_on_copy`, `needless_borrow`, `nonstandard_macro_braces`,
      `extra_unused_type_parameters`, `type_complexity`, `unnecessary_cast`, and `redundant_closure`
      once those were fixed). Generated Rust is clippy-clean under the default lints with no lint
      allowed: the golden's Rust build runs `cargo clippy` under edition 2021 and 2024 and fails on
      any finding in a generated file, and so does a project of writing queries over column kinds the
      golden leaves out.
- [x] Found by the assessment: TypeScript query output copied its helpers (`pgsid/queryable.ts`, the
      CHECK evaluator) into every query module's directory. Each runtime output root now holds one
      `pgsid/` support directory, shared by every query and expression file routed to it: the support
      module, the numeric module and one evaluator with every file's checks, pruned to what they
      call. A root's files each record what they use and the target writes the directory once from
      all of them; an expression's evaluator entries are named by its file too, so same-named
      expressions of two files do not collide. Tested with two roots, query and expression files
      sharing a root, files without checks, and the removal of what the root no longer uses.
- [x] Found by the assessment: about 13 check suites that compile generated TypeScript still used
      plain `strict` (`check-validators`, `check-timestamptz`, `check-foreign-writes` and others). The
      twenty suites that type-check a project's generated TypeScript and their usage of it now use
      the stricter option set, as ES modules. It found two generator defects, now fixed: a table's
      CHECK input with no NOT NULL column the row may leave out declared an unread `filled`
      parameter, and the evaluator stored into requirement codes no diagnostic reads, which the
      translation kept as unread locals; an entry now drops the locals it only stores into. Three
      suites that compile the evaluator's whole, unpruned translation (`check-json-syntax`,
      `check-owned-value`, `check-owned-value-batches`) keep plain `strict`: no project receives it
      unpruned, and the unused parts fail `noUnusedLocals`.
- [x] Found by the assessment: CLI diagnostics printed byte offsets (`m/1.sql:18-22`). They print
      `file:line:column`, 1-based, the column counting code points (a tab and a character outside the
      BMP count one, as rustc counts), from the bytes the build read; the language server locates
      diagnostics through the same code and keeps LSP ranges. A query's analysis or codegen diagnostic
      prints the line and column of the query's statement and names the query; a migration that fails
      to apply ends with the summary line every other report ends with; a config error about the whole
      document says `at the top level` rather than `at :`.
- [x] Found by the assessment: `watch` rebuilt, and printed the result, on a change to any file under
      the project directory except `.git`, `node_modules` and output roots, so `cargo build` writing
      `target/` or an edit to a notes file started rebuilds. Each build records what it read: the
      config, the migrations and query and expression files it read, the JSON Schema files the config
      names, and the `go.mod` or `Cargo.toml` paths the Go and Rust targets look for above each output
      root. A change to one of those rebuilds wherever it lies, in a directory that exists; a file
      added or removed elsewhere reruns the build's own discovery and rebuilds only where the files
      the globs name changed. The runtime suite pins that unrelated writes cause no rebuild and that
      a new query file, a removed one, a JSON Schema file, the config, and a `go.mod` appearing above
      the project each cause one.
- [x] Found by the assessment: 13 MB of the package's 54 MB unpacked (2 MB of its 20 MB packed) was
      source maps, which Node reads only under `--enable-source-maps`. The build writes none unless
      run as `tsup --sourcemap`, and the built-command test fails on a map in the bundle.
- [x] Found by the assessment: the package shipped two fresh data directories, `plain` and
      `plpgsql-check`, 4.5 MB each. They differed only in what each initdb run writes anew (the control
      file, the relation cache init files, WAL bytes, the postmaster pid), since loading plpgsql_check
      writes nothing to the data directory; the extension is created after start. One data directory,
      made without the extension, now starts both kinds with their own options, and its origin records
      only the PGlite and PostgreSQL versions. The prebuilt-database suite checks each kind started
      from it against initdb with that kind's options.
- [x] Found by the assessment: the CHECK evaluator crate's own `cargo check` reported about 2300
      warnings (mostly `non_snake_case` names and dead code). It builds clean, as does the regex
      engine beneath it, and `check-evaluator-crate` fails on any warning. Where the crate mounts its
      modules, each allowance says why: callables keep their `pg_proc` names; visibility steers the
      transpilers' copies, so helpers may name crate types; the transpiler's subset needs one-variant
      `if let` and initialized locals. Items only generated checks or the suites' probes call are
      named, each, in two lists there; what nothing reached is deleted.
- [x] Found while fixing the above: a query's `describe-error` pointed at the start of the
      statement, since the position PostgreSQL reports inside the statement was dropped. It points
      at the token PostgreSQL reports: its position, counted in characters of the statement as
      sent, becomes the byte range of the token there, and maps back to the file through the one
      rewrite the text undergoes, `@name` to `$n` (comments and layout are sent as written). The
      CLI prints that token's line and column and the language server underlines it; a refusal
      without a position keeps the statement's. An analysis cached for a statement whose tree is
      the same but whose text differs is not reused when its diagnostic has a position. Tested with
      a query that is not first in its file, after a rewritten parameter and characters of two and
      four UTF-8 bytes. The engine's own diagnostics carry no PostgreSQL position.
- [x] Found while fixing the above: `watch` descended into every directory under the project, so a
      large `target/` spent the OS's file-watch slots though its events were ignored; and a new file
      matching a glob outside the project directory (`../shared/*.sql`) was not noticed. It watches
      the directory each schema, query and expression glob starts from, as fast-glob splits the
      pattern, to the depth the rest of the pattern reaches (every depth under `**`), and from the
      nearest existing directory along the path to one that does not exist yet; plus, through
      their directories, the other files a build read. A build sets what is watched after loading
      the config and again once it is done, so a config that changes the globs changes it. The
      runtime suite pins, from the directories chokidar reports, that a `target/` of many
      directories is not watched and that the watched set follows the config, and that a new file
      in `../shared/` rebuilds; the watcher suite, a tree created after the watch starts.
- [x] Found while fixing the above: the search for the `go.mod` or `Cargo.toml` enclosing an output
      root existed twice, in the targets and in the runtime that watches it, and the runtime's
      watched every directory up to the filesystem root, for outputs whose import path is set too.
      A target reports the manifests it looked for, from each output it searches for one up to the
      nearest it found, and the runtime watches those; its own search is gone. Tested for Go and
      Rust, with an output whose import path is set looking for none.
- [x] Found while fixing the above: the evaluator crate's two lists of items only generated checks or
      the suites' probes call were kept by hand, so an item nothing calls any more stayed listed.
      `check-evaluator-crate` checks them: built with the crate feature that leaves the lists out,
      the compiler must report every listed item unused; the generator's string literals must name
      every generated-check item (a template that puts a number into a name, as a width does,
      counts), the suites' every probed one, and the generator none of the probed ones. The other
      way, an item the generator names that no list keeps and the crate does not call fails the
      build without a warning. `multirange_binary_initial64` was in both lists; it is in the
      generated-check one only.
- [x] Found while fixing the above: `catalog-checks`, `check-timestamp` and `check-timestamptz` wrote
      the generated project's `package.json` twice. `catalog-checks` writes it once in its directory;
      the two timestamp suites write it once, where they make the directory every test writes
      beneath, rather than in two tests.
- [x] Found while fixing the above: sharing one TypeScript support directory per runtime output root
      stopped the build of a project holding a query or expression file without entries (empty, or
      only comments) under a route with a runtime directory ("A TypeScript query route with runtime
      output has no runtime output root"): a render looked its root up in the config again, by the
      path of its file's first entry. A route's runtime output now carries its output root and the
      render reads it there; an output that names none is its own root. Tested with an empty query
      file and an empty expression file beside a query of the same root.
- [x] Found while fixing the above: a migration's diagnostic took PostgreSQL's error position for a
      byte offset, so after a character of two or more UTF-8 bytes it pointed short of the token
      (`DEFAULT 'naïve 🙂', kind nope_type` was reported inside the literal). PostgreSQL counts the
      position in characters: the parser's and scanners' error positions and the one it moves a
      function body's error to all use `pg_mbstrlen_with_len`; libpg-query's cursor position and
      plpgsql_check's position in its query count the same. A statement the server refuses, a
      migration that does not parse, an error in a SQL function's body (counted in the definition
      the server prints, past its header) and a plpgsql_check error found in its query now take the
      token that many characters in, through the conversion a query's `describe-error` uses; so does
      a query that does not parse, which counted UTF-16 units and marked one byte. Text that does not
      scan, such as an unterminated string, marks the character there. Tested in the CLI and the
      language server after characters of two and four bytes, and for each conversion alone.
- [x] Found while fixing the above: the config was read from disk even while the language server
      held unsaved edits to it, though a query's or migration's unsaved text was built from. The
      runtime reads the config through its file overlays, as it reads migrations and query files,
      and the language server overlays the config's open document as it does SQL ones, so an unsaved
      config edit changes the build until the document closes. Tested through the runtime's overlay
      and the language server.
- [x] Found while fixing the above: a query or expression file held for an error kept its last
      output, but the files its target builds from every file's output were rebuilt without it:
      TypeScript's evaluator of a runtime root, Go's evaluator beside expression packages and Rust's
      parameter reads in the schema tree lost what the held modules call, and the project stopped
      compiling until the file was fixed. No file is held any more: a build with an error writes
      nothing, so every file on disk comes from one build.
- [x] Found while fixing the above: a query or expression file PostgreSQL's scanner cannot finish
      was reported at its first character with what JSON.parse says of the scanner's message
      (`Unexpected token 'u', "unterminat"... is not valid JSON`), which the scanner package hands
      it. The scanner is called as that package calls it, and its message is reported where
      PostgreSQL reports it: where the construct left open starts (an unterminated quoted string,
      quoted identifier, dollar-quoted string or block comment), or at the token it cannot read,
      also after a syntax error PostgreSQL's parser would meet first. Tested in the CLI at line and column for each
      construct, in a query file and in a migration (which already reported them so), and for an
      expression file.
- [x] Found while fixing the above: the JSON Schema files the config names were read from disk, and
      the language server did not overlay them, so an unsaved edit to one changed nothing. The
      runtime reads them through its file overlays, and the language server overlays an open
      document the build reads, including one a build reads for the first time while it is open,
      such as a schema the config's unsaved text names. Tested through the runtime's overlay and the
      language server.
- [x] Found while fixing the above: a plpgsql_check diagnostic in a statement whose query PL/pgSQL's
      grammar stores rewritten pointed at its whole line, since the query was not found in the
      body: PERFORM's, stored with SELECT over the keyword; a SELECT's with an INTO target, stored
      with a space for each of the target's bytes; a simple CASE's WHEN expression, stored as
      `"__Case__Variable_N__" IN (expression)`. The body text each was read from is found with the
      rewrite undone, the first on or after the statement's line, and the diagnostic points at the
      token there, in a function and in a DO block. Tested in the CLI at line and column for each,
      after a comment holding the same text and with an INTO target of multibyte characters.
- [x] Found while fixing the above: the CLI printed a migration that stops the build to standard
      error and every other diagnostic to standard output. Diagnostics, those of a migration that
      stops the build too, go to standard output, in `watch` as well; a failure that comes with no
      diagnostic, such as a config that does not load or an unknown argument, goes to standard
      error. The README says so. Tested in the CLI for each.
- [x] Found by the assessment: `pgsid generate` stopped with "Go date values require an import
      path context" for a project with Go query output and no Go schema output whose write meets
      a CHECK on a date column (jsonb the same): the CHECK inputs the query helpers declare were
      given no type context there, so a type of the value package could not be named. Those
      inputs now take the value package beside the helpers and, without a schema package, the
      types the queries there declare (a domain its base type, an enum or composite no type of
      its own, which the helpers named though nothing declared them); expressions write a domain
      as its base type the same way, which named an undeclared type; and an array column's
      declared dimensions are read from the catalog, which a write without schema output
      reported as `requires a PostgreSQL array, received unknown`. Tested by building the
      generated Go, with and without schema output and with either null style, for every type the
      Go type mapping names through the value package and an enum, a composite and a range the
      catalog declares, through columns, arrays and domains, CHECKs, writes, rows, query
      parameters and results and expressions; the same project builds in Rust, whose queries and
      expressions without a schema output are reported in diagnostics.
- [x] Found while fixing the above: generated TypeScript failed the compiler's checks. A declaration
      file exports every declaration it holds unless it says `export {}`, so the JSON and numeric
      helpers declared in each schema, query and expression declaration file were exported, and a
      schema's index, which re-exports its tables and domains, exported `PgsidJson`, `PgsidNumeric`
      and the others twice (an error unless `skipLibCheck` is on); an expression whose value read
      none of its parameters left its `params` unused. The declaration files that get the helpers
      say `export {}`, and such a parameter is `_params`. Tested by type-checking, under every
      strict option and both module settings, the same project's TypeScript with and without schema
      output and query runtime.
- [x] Found by the assessment: reading a query or expression file turned any error it threw into
      a `parse-error` diagnostic at the file's first character, so a defect looked like a mistake
      in the file. Reading one returns its first problem as a value, and only those become
      diagnostics; anything thrown is a defect and stops the build. The catch had hidden one: an
      empty file was reported as `Query cannot be empty`, the message of the scanner package,
      which refuses an empty text; PostgreSQL's scanner finds no tokens in it, and the file now
      has no entries. Tested in the CLI with an empty query file and an empty expression file.
- [x] Found by the assessment: a scanner error whose message names no text, such as "invalid
      Unicode escape" or "invalid Unicode surrogate pair at end of input", in a query or
      expression file after a syntax error the parser meets first was reported at the file's
      first character. With the text through each token a syntax error names blanked, characters
      kept in place, the parser reads on to the scanner's error and reports its position, the
      escape it refuses or the end of the input. Tested in the CLI at line and column for both.
- [x] Found by the assessment: a plpgsql_check diagnostic in an OPEN of a cursor with arguments by
      name pointed at its whole line: PL/pgSQL stores the arguments in the cursor's order, each
      followed by " AS <name>", joined by ", ", and so it stores arguments by position whose
      body text is not joined by exactly ", ". The query is split into its arguments at the
      commas outside parentheses and brackets, the " AS <name>" dropped, and the argument the
      position falls in is found in the body, the first on or after the statement's line. Tested
      in the CLI at line and column for arguments by name, one holding a comma, by position
      without the space, and in a DO block.
- [x] Decided: the generated output is one unit. A build with any error diagnostic (under
      `--strict`, a query-analysis warning too) writes and removes nothing, in `generate`, every
      `watch` build and the language server, so the files on disk are always those of the last build
      without one; warnings and info do not stop a write. This replaces keeping an erroring file's
      last output beside the others' new output, and with it the build state's held sources, the
      record of what their output took from the shared files and Rust's schema tree, and the rule
      that froze those files in a build that started with a file held. A build with an error keeps
      in its state the files the last written build generated, so the next build without one writes
      everything that differs from them, also from files edited meanwhile; a write that fails part
      way leaves the state knowing no files, so the next build compares each with the disk. Every
      changed file is written to a temporary file beside it, and all are renamed into place only
      once all are written, before any stale file is removed; only a crash among the renames leaves
      some files new and others old, which the next build without errors repairs. `generate` and
      `watch` print `pgsid: no files were written` after the summary. Tested with an error in a
      query file, an expression file and a migration of a project with every target (bytes and
      modification times unchanged, nothing created or removed), a watched build through an error
      and an edit to another file ending in the tree a new `generate` writes, the language server
      the same, a warning-only build writing, a failed write changing nothing, and the CLI's output.
- [x] Found while fixing the above: in Go and TypeScript, an expression over an array of an enum or
      of a domain (`SELECT @v::mood[]`, `@v::positive[]`, and anything computed from one, such as
      `cardinality(@v::mood[])`) never read its parameter and always returned Unsupported. The
      expression's value was bound over its parameters as columns named by the array type's own name
      (`public._mood`), which the binder does not read; it reads such an array by its element's name
      followed by `[]`, as format_type names it. Parameters are named so, and these expressions are
      evaluated: every array of a domain over a built-in, enum, composite or range type, and an
      array of an enum, now plan in both forms; Rust refuses an array of a domain at a later step,
      with its reason, as it did. A function the evaluator cannot plan for any argument, which could
      only return Unsupported, is refused at generation with `expression-unsupported` in every
      target. Tested against PostgreSQL in TypeScript and Go with enum and domain arrays, an empty
      array, a label the enum lacks, an element its domain's CHECK rejects and, in TypeScript, a
      NULL element.
- [x] Found while making the output one unit: a process that died after staging its files, or
      among the renames, left its `.<name>.<pid>.<uuid>.tmp` files for good, and a build that
      reported success could lose its renames in a crash, since no directory was synced. The sweep
      now removes a temporary file whose name is exactly the one the writer gives, that opens with
      pgsid's header for its target's kind, and whose process no longer runs (never the current
      process's, nor a running one's; not reported as removed). After the renames, each directory
      a file was renamed into and the parent of each directory made are fsynced (skipped on
      Windows). A crash among the renames still leaves some files new and others old until the
      next build that is written. Tested with a dead child process's temporary files of each
      kind, and kept: the current process's, one without the header or with another kind's, names
      the writer never gives, and a symbolic link.
- [x] Found while fixing the full run's stale tests: the TypeScript evaluator pgsid ships held
      the copy helper of no record its own functions do not copy, nor the comparison helper of one
      they do not compare, since the translation dropped a private declaration nothing exported
      reaches and wrote every copy and comparison helper private. Twelve copy helpers
      (ArraySortPayload, ArrayOutputPlan, ArrayComparisonPlan, SetOpPayload and others) and two
      comparison helpers were missing, so a project's check that cloned such a record, as a check
      does with a plan it reads again after handing it over, named a function no file declared and
      only the project's compiler found it. A record's helpers are now exported where the record
      is, so the evaluator holds them and pruning keeps the ones a project's checks reach; the
      translation fails on a call to a helper no translation keeps, and a reference to an immutable
      record is shared rather than copied, as the value itself is. Tested with a check reading a
      sort plan twice, pruned and compiled under the strictest settings, and the shipped evaluator
      holding the copy and comparison helpers of every public and crate record.
- [x] Found while checking the above in Go: the Go evaluator held every copy helper a check may
      reach, and pruning kept the one a check reached (a sort plan read twice builds), but a public
      check function borrowing an immutable record (`&BoxPayload`) was translated to a call of
      `CheckedBorrowed` with `CopyBoxPayload`, which no translation declares, since an immutable
      record is shared rather than copied; it was not among the checks' references, so pruning did
      not refuse it and only `go build` did. A borrowed immutable record is now shared as an owned
      one is, after the same nil check as an opaque one, and every copy-helper call goes through one
      place that fails the translation when the record's declaration carries none. Tested with
      both checks through the product path, built and vetted, and the shipped evaluator holding the
      copy helper of every public and crate record that is copied.
- [x] Found while evaluating expressions over an array of an enum: without a Go schema output, a
      Go expression function whose parameter or value is an enum, an array of one or a domain over
      one took or returned `*any` (`[]any` for an array), since no package declared the enum's
      type, so any Go value, a number included, was a parameter. The expressions' package now
      declares the enums its parameters and values reach, as a schema package does: a string type
      with a constant for each label, named as the enum is. A string that is no label reaches the
      enum's input function and fails with 22P02, as the server's does. An enum's or a label's name
      that another declaration of the package generates too is reported as
      `generated-name-collision`. TypeScript writes such an enum as the union of its labels, and
      Rust expressions need a schema output and refuse an enum's parameter or value at
      generation. Tested by building and vetting the package, pointers and
      null structs, with an enum, an array of one with and without declared dimensions, a domain
      over one and one outside the search path, and calling it: a label, a string that is no label
      (22P02), and a label the domain's CHECK rejects (23514).
- [x] Found while checking the above: the refusal at generation of an expression function that
      could only return Unsupported was tested on its planning step alone. A project of a record
      parameter's expression (`@r::record IS NULL AND @n::integer > 0`, which the value binds over
      as no record type) and another file's expression, run through `pgsid generate` in TypeScript,
      Go and Rust each, now reports `expression-unsupported` with the reason and writes nothing,
      and writes once that file is removed.
- [x] Found while fixing the above: without a Go schema output, a Go query's enum or composite
      parameter or column, and a table's CHECK input for such a column, was `any`, and a Go
      expression's composite too. An output's value package, which its queries, the CHECK inputs
      beside their helpers and its expressions all import, now declares the catalog's enums and
      composites the output names, as a schema package declares them (an enum a string type with
      a constant for each label, a composite a struct of its attributes, built by the same
      functions), with the types those name; the expressions' package no longer declares its own
      enums. So the three take one type for each, and a query's row gives its values to the CHECK
      input and the expressions as they are. Each output root has its own value package, as for
      the other value types. An unqualified type name without a schema output is found through
      the search path, as with one, so `mood` beside `other.mood` is the visible one rather than
      neither. A type's or label's name that another declaration of the package generates is
      reported as `generated-name-collision`. Tested by building, vetting and running a project
      of a query, a table's CHECKs and expressions over an enum, an array of one and a composite,
      and one with nested composites, null structs and two output roots.
- [x] Found while fixing the above: the collision check of a Go expressions' package took the
      names the array dimension checks declare from a list kept by hand, which a change to those
      checks could leave stale. The names are now read from the declarations of the files the
      package is given, the checks' and its support file's, and the value package's names are
      read the same way from the files written into it. Tested with an expression named as one
      of the checks' declarations.
- [x] Found while fixing the above: an expression function that compares an enum inside a boolean
      operator, such as `@m::mood = 'a' AND true`, `NOT (@m::mood = 'a')` or
      `@m::mood = 'a' OR false`, was refused at generation ("the value is not found inside its
      rendering") in TypeScript and Go, and so were the values below without an enum in Rust. Any
      boolean value the planner changes was refused where it held a literal the parser computes,
      whatever its type (an enum label, a date, an array, a domain's base value, as in
      `@d::date = '2024-02-29' OR false`): the order the parser reads the literals in stands on the
      root of the value bound alone, and the value was looked for inside its rendering with it,
      where the rendering holds it on its own root. A searched CASE of booleans the planner changes
      was refused too, with literals or none
      (`CASE WHEN @n::integer > 0 THEN @m::integer = 1 + 1 END`): at a root it binds as a boolean
      CASE, and as the rendering's operand as a value CASE of the same arms. The value is now looked
      for without its literals' order, and a value CASE of booleans is read as its arms, as a root
      binds them. Found with them: `@b::boolean = 'true'` was refused as undecided, since the
      planner did not read the boolean the parser computes from 'true' as the constant side of the
      equality, as simplify_boolean_equality does; it now reads it. Tested by comparing with
      PostgreSQL in TypeScript and Go AND, OR, NOT, IS NOT FALSE, nested operators and a searched
      CASE over an enum, the CASE without literals, a date, an array and a domain under OR or AND,
      and `= 'true'`, and in Rust those without an enum; and `c = 'true'` and `'f' <> c` against
      PostgreSQL's plan.
- [x] Prepare the package for a public 0.1.0: the manifest is no longer private and says 0.1.0, and
      `pgsid -v` / `--version` prints `pgsid <version>`, read at run time from the package's own
      manifest one directory above the module, as source and as the bundle. Like `--help`, it
      prints instead of running any command given beside it, `--help` wins over it, and an unknown
      argument beside it is still a usage error. The README installs from npm and keeps building
      from a clone. The CLI suite compares the printed version with the manifest's; the packed
      tarball, installed into a fresh project, prints `pgsid 0.1.0` through `npx pgsid --version`.
- [x] Found while checking the above: `npm pack` and `npm publish` from the repo packed whatever
      `dist/` held, which was older than the source. `prepack` now runs the build (wasm assets,
      then tsup), so a tarball always carries the current source.
- [x] Rust expression functions take and return every parameter and value type the TypeScript and Go
      expression targets do. Rust reads a parameter's bytes through its type's receive function and
      writes the value through its send function; a census of every built-in type, an enum, two
      ranges, a multirange and a composite, each as a parameter, a value, a cast result, an array, a
      domain, an array of a domain and a composite's column, found Rust refusing 334 of the 527
      shapes TypeScript and Go accept, and now refusing 6. Done: enums, read by enum_recv as the
      label's text among the labels in their order and written as their label's text; the geometric
      types, checked and ordered as geo_ops.c does; money, pg_lsn, bit and varbit (checked against a
      record column's modifier), tid, xid, cid, xid8, macaddr, macaddr8, inet, cidr, the eleven OID
      aliases, pg_snapshot and txid_snapshot; ranges, multiranges, arrays and records of any type
      the evaluator reads, nested in any order, read as range_recv, multirange_recv, array_recv and
      record_recv read them, each part through its own type's receive function, a domain's part
      through its base type's and then the domain's checks, in domain_recv's order, and each
      parameter read in turn; a refcursor value, sent by textsend; xml and jsonpath inside arrays,
      records and domains, read by xml_recv and jsonpath_recv; and tsvector and tsquery, whose
      generated Rust values now write what tsvectorsend and tsquerysend write, alone and inside
      arrays, records and domains, read by ports of tsvectorrecv and tsqueryrecv. Left refused, by
      both Rust expressions and Rust queries, at generation and with nothing written: aclitem as a
      result or inside an array, a record or a domain, which has no binary output or input, so the
      server fails every such exchange with 42883; an aclitem parameter is sent as its text, which
      works.
- [x] A Rust query reading or writing a multirange type a schema declares kept the subtype it looked
      up in a process-wide registry. Every generated Rust query now takes `&pgsid::Client<C>`, which
      wraps a tokio-postgres client or transaction (or a reference or box holding one) with a
      `pgsid::TypeCache`: a handle its clones share, so one made beside a pool serves each
      connection, and which a transaction or savepoint begun from the client shares. Each entry is
      held by OID and checked against the type's schema and name, a mismatch looked up again. The
      client looks a type up wherever one is read or written and its types lack it, through pg_range,
      and keeps a type tokio-postgres knows only by name that is no multirange as such. A parameter
      is sent, and a column read, as the type the cache resolves, a declared multirange rebuilt as a
      multirange of its subtype. `from_row` of a query or table row holding one is async and takes
      the client, so it looks the row's types up on a cold cache; every other `from_row` is
      unchanged. The client's own `prepare`, `query`, `query_one`, `query_opt` and `execute` take
      SQL or a prepared statement (a sealed `pgsid::ToStatement`, since tokio-postgres's is sealed
      and hides whether it was given a statement), look its types up and send each parameter with
      them, so SQL run directly needs no other call; generated queries call them too.
      `Client::read_column` reads such a column; `Client::look_up_statement` and
      `Client::parameter` stay as the low-level helpers. `QueryError::Column` is left only for a
      value that fails to read as the type the client rebuilt. No global state remains.
- [x] Found by the release walk-through of the packed build: misspelling the top-level `schema` as
      `schemas` reported `at schema: Invalid input` beside the unrecognized key, since a key taking a
      string or a list is a union and zod words a missing one as no form matching. A missing
      required key, also one of several forms, says `Required, but missing`. Tested in the config
      suite with the misspelling and with a missing nested key.
- [x] Found by the release walk-through: the README said a build removes, and reports, a stale
      generated file with the directories that leaves empty, but only the files were reported. The
      CLI now prints each emptied directory after the files, ending with a slash, each after the
      directories in it (`pgsid: removed gen/old/`); a directory that held only a dead process's
      temporary files is removed unreported, as those files are. Tested in the output writer, the
      runtime and the CLI.
- [x] Found by the release walk-through: the package shipped the Go runtime files the generator
      copies into outputs (`array.go`, `numeric.go`, `validation.go` and the rest) as `dist/*.go`.
      The go tool does not skip `node_modules`, so in the README's layout, `go.mod` beside
      `package.json`, `go vet ./...` failed on them (two packages in one directory, an import of a
      placeholder module). They ship in `dist/_go/`, a directory the go tool skips, and the Go
      generator reads them there from the bundle (from `src/codegen/go/assets` in a checkout). The
      built-command test fails on a `.go` file of the bundle outside `_go/`; with the packed
      tarball installed in a module, `go vet ./...` passes and generation writes the same Go. The
      Rust value files stay in `dist/values/`: cargo builds only what a crate's manifest names, so
      it never reads `node_modules`.
- [x] Found by the release walk-through, in the README: it did not say the generated TypeScript is
      ES modules only (a package without `"type": "module"` gets TS1295 under `nodenext` with
      `verbatimModuleSyntax`, and the example's top-level `await` needs ESM); its quickstart listed
      `go.mod` and `Cargo.toml` without saying generation fails without them, nor how to make them
      and `src/main.rs`; it installed with `npx pgsid` but ran a bare `pgsid`, which a local
      devDependency does not put on PATH; it said a NUL byte in text is caught before sending in
      every target, which holds in Rust, whose client sets UTF8, but in TypeScript and Go only with
      `clientEncoding: UTF8` declared (otherwise the statement is sent and the server's error comes
      back naming no parameter); the TypeScript example's `process.env.DATABASE_URL` fails
      `noPropertyAccessFromIndexSignature`; the Go example did not say where `pgsid.CheckViolation`
      comes from nor mention the `<queries out>/pgsid/pgx` helper package and its `RegisterTypes`;
      and its links into `docs/`, `AGENTS.md` and `TODO.md`, none of them packed, were relative.
      Each is fixed, the links pointing at the repository's `main` branch; it also gives the
      `go get` and `cargo add` commands for the generated code's dependencies and says emptied
      directories are reported with a trailing slash.
- [x] Found by the release walk-through: a Go type mapping of a type the value package owns broke
      the CHECK validators, though `pgsid generate` reported success. With
      `pg_catalog.numeric: string` the package left out `numeric.go`, which the validators' converter
      `checkPublicNumeric(pgsid.Numeric)` named, and the converter did not take the mapped type
      either. The same held for every such type (`date`, `timestamp`, `timestamptz`, `interval`,
      `time`, `timetz`, the geometric types) and for `xid`, `cid`, `xid8`, `oid` and `"char"`
      mapped to a type their generic converter does not take. A converter is now chosen by the Go
      type beneath the column's or domain's type: pgsid's own takes the fixed converter; a Go
      `string`, which pgx sends as text, goes through the type's input where that input reads no
      session setting (`numeric` and the geometric types); any other type, and a mapped part of an
      array, range or record, is a value the evaluator does not read, so its CHECKs are
      unsupported. The value package types a converter's source names count toward what the
      package declares. A project mapping every such column builds, vets and checks values in Go;
      TypeScript's and Rust's mappings (`jsonSchema`, `dimensions`) change no value type a CHECK
      reads.
- [x] Found by the release walk-through: a generated name could collide with another while
      `pgsid generate` reported success, and the output failed to compile. A table named
      `check_evaluation` redeclared Go's `CheckEvaluation`; with `check_failure` too, TypeScript's
      checks module imported the tables' `CheckEvaluation` and `CheckFailure` beside its own; tables
      `foo` and `foo_check_input` both made Rust's `FooCheckInput`. Generated modules now bring in
      the modules they use whole and name through them what they use there: TypeScript's checks
      module imports a schema's tables and domains as namespaces, and its tables module the helpers;
      a schema's index exports a table's, enum's or domain's type over a CHECK runtime type of the
      same name, which stays the checks module's. Go and Rust already named the value package's and
      values module's types through them. Every target reports, naming both sources, two names
      made from different objects that come out the same in one module or package (a table's
      type and another's CHECK input, two schemas' tables whose CHECK inputs coincide in the query
      helpers, which crashed Go generation), a name made from an object that a type in its module
      refers to unqualified (TypeScript's `Uint8Array` and the JSON helper types; Rust's prelude
      types and variants), and in Go a name the CHECK runtime declares in a schema package
      (`CheckEvaluation`, `CheckOptional`, `KnownCheckValue` and the rest, read from the generated
      file); the build then writes nothing. Tested by compiling tables named as those helpers and
      runtime types in each target and by the diagnostics of each kind of collision.
- [x] User decision (2026-12-17): pgsid assumes the role writing a row may execute every function the
      row's CHECKs, partition keys and partition bounds call. The server checks EXECUTE as it prepares
      a CHECK (ExecInitFunc) and fails every row with 42501 where the role lacks it, but no write is
      meant to run as a role that cannot execute its table's own CHECKs. `sql.codegen.checks.role` is
      gone, and a config naming it gets the unrecognized-key error; so are the snapshot's EXECUTE
      requirements per CHECK, partition key and bound (pg_roles against has_function_privilege), the
      `execute-privilege` session-state wait and the 42501 plans made from them. CHECK planning
      expands, inlines and computes a function revoked from PUBLIC as any other; queries keep their
      own `execute-privilege` reason. `current_user` and the other session names a CHECK reads stay
      undecided. Tested against the server as a role holding EXECUTE: tables and a domain calling
      builtins and a SQL function revoked from PUBLIC, decided alike in TypeScript, Go and Rust; and
      inlined, folded and negated calls, expression partition keys and a sub-partitioned table's
      bound in TypeScript.
- [x] Found by the release walk-through: a table named after a built-in type took over that type's
      name in generated types while `pgsid generate` reported success. With tables `"date"` and
      `"bigint"`, TypeScript typed a `date` column as the `date` table's row and a `bigint` one as
      the `bigint` table's; Go typed a column of the `date` table's row type as `pgsid.Date`. Every
      reading of a type name now follows PostgreSQL: a keyword type is pg_catalog's (gram.y), any
      other unqualified name the type of the first schema on the search path that holds one,
      pg_catalog first unless the path names it (TypenameGetTypid, finalNamespacePath). The
      snapshot prints names under an empty path, so an unqualified printed name is pg_catalog's;
      the generators read every name so, and the names the server describes a query's results and
      parameters with, printed under the project's search path, are printed again as the snapshot
      prints them. The CHECK binder, the composite and range profiles, the query binder's type
      lookup and the nullability catalog's domain, enum and composite lookups take an unqualified
      name of a built-in type as the built-in type. Tested against the server: name lookup and
      reprinting under six search paths, CHECKs and domains over the shadowed types lowering as
      without the tables, and the TypeScript, Go and Rust types of columns, composites, domains,
      arrays and query results, also under a path that puts public before pg_catalog.
- [x] Left open by the type-lookup fix: under a search path that names a schema before pg_catalog,
      the nullability walk read a name the server printed (a view definition, a default, a CHECK, a
      rendered SQL function body) under the project's path. With a NOT NULL domain `public."text"`
      and `searchPath: [public, pg_catalog]`, a view column `NULL::pg_catalog.text`, stored as
      `NULL::text`, was claimed NOT NULL while the server returns NULL. The walk now reads every
      type name as the snapshot prints it, an unqualified one pg_catalog's: the catalog qualifies
      the names the server printed by pg_catalog, a statement's own names and a SQL function's
      body as written are qualified by the schema the path finds (the function's own
      `SET search_path` where it has one), and the described parameter and delegated result types are
      reprinted so. `$user` in a search path names the connecting role's schema, the session's: it
      adds nothing to a type lookup, and a project whose type names it would change (a schema that
      could be a role's, so not `public`, `none` or `pg_*`, holding a type the path would then
      find) fails to build saying so; a function body under such a `SET search_path` is not
      read. The session's temporary schema holds no type of the deployment and adds nothing.
      Tested against the server under `public, pg_catalog` with a `public."date"` table.
- [x] Left open by the walk's type-name fix, and found with it: the CHECK readers compared casts by
      their last name, and the walk looked relations and routines up along the path with `$user`
      as a schema name. With a domain `public."text"` over bpchar under `public, pg_catalog`,
      `WHERE k = 'a '::text` was taken for a text comparison and a CHECK
      `k <> 'a ' OR x IS NOT NULL` claimed `x` NOT NULL, where the server returns NULL; a domain
      `public."text"` over an enum closed a `pg_catalog.text` column's CHECK cases to the enum's
      labels under any path, so `t <> 'x'` read as `t = 'y'`; with a schema literally named
      `"$user"`, `t` and `f()` were that schema's where the server takes public's, and a
      `public.pg_stats` was read for the system view. The CHECK readers take a qualified name of
      the deployment as no built-in type, operator or function (and a column of a built-in type
      as no domain), and the grounder's substituted column types say pg_catalog. A relation is
      looked up as RelnameGetRelid does, pg_catalog first; `$user` and the temporary schema add
      nothing to any lookup, and a project whose relations, functions or operators `$user` could
      change fails to build naming them, as its types already did. Tested against the server.
- [x] Found after the name-collision check landed: it reported a table named `t` in TypeScript as
      colliding with the type a module refers to, since it took the type parameter `T` of the JSON
      helper `PgsidJson<T>` for a reference to the table's type, and `generated-type-paths` failed.
      A bare type reference now counts only where no type parameter of that name is in scope: one
      a declaration, signature or mapped type declares, or one a conditional type infers. Go's
      check reads package-scope declarations only (no type parameters, fields or methods) and
      Rust's a module's own items and the prelude, so neither had the false hit. Tables named
      `t`, `k`, `p`, `r`, `s` and as the runtime's fields and methods (`value`, `owner`,
      `constraint`, `relation`, `set`, `text`, `valid`, `certain`, `input`) generate with no
      collision and compile in all three targets.
- [x] User decision (2026-12-17), extending the CHECK one: pgsid keeps the role a query or a write
      runs as out of its picture and assumes it holds every privilege the statement needs. Query
      analysis no longer leaves a function revoked from PUBLIC to the role: the `execute-privilege`
      unknown reason is gone, and with it the snapshot's `proacl` (FunctionInfo.acl, the builtin
      inventory's `acl`) and `executableByEveryone`. Schema USAGE is gone the same way: the
      `schema-privilege` reason and session-state wait, and the snapshot's per-schema `everyone`
      and SECURITY DEFINER owner `roles` (has_schema_privilege), so a schema a body's search path or
      text names is searched wherever it exists. No table, column or sequence privilege was
      modelled. `current_user` and the other role names, `$user` in a caller's search path, and
      `has_*_privilege` calls stay undecided; a SECURITY DEFINER body still runs as its catalog
      owner. Tested against PGlite run as a role holding the privileges: a revoked SQL function
      inlined and computed over constants in a query as an open one is, matched with the planner's
      output, with the same nullability; the planner-oracle corpus's `fi_revoked` now claimed;
      SECURITY DEFINER and caller bodies searching schemas granted to their roles; and CHECKs
      calling `has_function_privilege`, `has_schema_privilege` and `has_table_privilege` left to
      the database.
- [x] Generated TypeScript and Rust name the globals and prelude items they use so that no object's
      name can shadow them, and the generator no longer reports a table, enum or domain named
      after one. Rust names `Option`, `Result`, `String`, `Vec`, `Box`, `From`, `Default`, `Send`,
      `Sync` and `Error` by their global paths (`::core::option::Option` and the rest), and
      `Some`, `None`, `Ok` and `Err` so in expressions and patterns, which a domain's newtype
      constructor would otherwise take; schema modules write `to_sql_checked` and an enum's
      `ToSql` themselves, since postgres-types' `to_sql_checked!` (used by its derive) names `Box`
      unqualified. TypeScript names the globals its type references use as `globalThis.X`
      (`Uint8Array`, `Error`, `Record`, `NonNullable`, `Promise`, `Exclude`, `Map`, `Set`), and the
      JSON and numeric helpers a module declares for itself are `_PgsidJson`, `_PgsidJsonValue`,
      `_PgsidNumeric`, `_PgsidNumericResult` and `_PgsidNumericError`, which no table, enum or
      domain type name can be; the exported `PgsidJson` and `PgsidNumeric` keep their names. A
      query or expression whose function would be `globalThis` is reported as a collision. Tested
      by compiling, under TypeScript's strictest settings and with cargo, tables named `error`,
      `record`, `extract`, `exclude`, `readonly`, `readonly_array`, `non_nullable`, `promise`,
      `date`, `map`, `set`, `array`, `object`, `symbol`, `pgsid_json_value`,
      `pgsid_numeric_result`, `pgsid_numeric_error`, `result`, `option`, `string`, `vec`, `box`,
      `sync` and `default`, enums `send` and `from`, and domains `some`, `none`, `ok`, `err`,
      `uint8_array`, `pgsid_json` and `pgsid_numeric` used by a table's columns.
- [x] Found by the release walk-through: each Go schema package declared the CHECK runtime beside the
      tables' types (`CheckEvaluation`, `CheckOptional`, `KnownCheckValue`, `NullCheckValue`,
      `CheckInputError`, `EvalValue`, `SqlText`, the parameter readings and the rest), so a table
      could not take those names, and the query plumbing was exported from the user's package. The
      CHECK API is now the value package's: `pgsid.CheckValue[T]` with `KnownCheckValue`,
      `NullCheckValue`, `CheckValueOf` and `CheckValueOfNull`, `pgsid.CheckEvaluation` (made only
      by its constructors), `pgsid.CheckInputError`, `pgsid.ParameterError` and
      `pgsid.ParameterReadingError`. A schema package declares only its objects' types and
      validators, and its evaluator internals unexported. The checks a query output's statements
      read through live in `<queries out>/internal/pgsidcheck`, which Go lets only that output's
      packages import; a query or expression path landing on it, or on `pgsid/`, is reported as
      `reserved-output-path` and nothing is written. A CHECK input takes the column's Go type, not
      its nullable form, so it is left out, NULL or a value, each one way, as Rust's `CheckValue`
      is; a nil slice, map, pointer or interface is NULL, as pgx sends it. The Go collision check
      keeps only clashes between names made from user objects. Tables named as every former
      runtime name generate, vet and validate; every Go suite moved to the new API. Still open:
      a CHECK on an `oidvector` or `int2vector` column exposes the evaluator's
      `checkruntime.ArrayValue` in the exported input.
- [x] Found while moving the Go CHECK runtime: an `oidvector` or `int2vector` column was `*any` in
      Go, so its table had no row validator, and a CHECK reading it exposed the evaluator's
      `checkruntime.ArrayValue` in the exported input. They are now `pgsid.Oidvector` (`[]uint32`)
      and `pgsid.Int2vector` (`[]int16`), which pgx, having no codec for the types, sends and
      reads as their text; a CHECK reads that text through the types' input, as the server reads
      the parameter, and a query's parameter of them is read so too. An input of any type the
      evaluator has no conversion from is now one it does not read, leaving its checks
      unsupported, as for a mapped type, never the evaluator's own type. The evaluator and each
      package's translated checks moved under `internal/` beneath each output root, so no
      evaluator type is reachable from the generated API; an output root of its own gets its own
      evaluator, and a schema, query or expression path landing on one is reported. TypeScript
      (a string) and Rust (`Vec<u32>`, `Vec<i16>`) exposed no evaluator type. Tested by validating
      rows against PGlite's verdicts and round-tripping them through pgx.
- [x] Found in the README quickstart's output: every TypeScript query module writing a table held
      its own copy of the table's CHECK validator and of the CHECK result types, and exported them
      (`evaluatePublicUsersConstraints`, `validatePublicUsersChecks`, `CheckFailure` and the rest),
      so `CreateUser.ts` and `SetAge.ts` were about 28 KB each and the output grew with queries
      times tables. Each runtime output root now holds `pgsid/checks.ts` beside `queryable.ts`: the
      checks of every table and domain its queries write, with the CHECK result types, declared
      once and pruned to what some query calls, as Go's query helpers already were. Query modules
      import it as a namespace (`_pgsidChecks`), export none of it, and need no schema output; the
      schema output keeps its own validators. Two tables or domains whose checks come out under one
      name in that module are reported. The quickstart's queries output went from 131 KB to 111 KB,
      with `CreateUser.ts` at 8.5 KB and `SetAge.ts` at 7.4 KB beside a 20 KB `checks.ts`.
- [x] Left by the shared CHECK module: every TypeScript query and expression module still held its
      own copy of the codecs it called (`encodeInt`, `decodeText`, the parameter readers such as
      `encodedBytesRefusal`, the container parameter walk, zod's `pgsidAccepts`, an expression's
      conversions through the evaluator), and every schema's zod module its own codecs and zod
      helpers. Each runtime output root now holds `pgsid/runtime.ts`, and the schema output
      `pgsid/runtime.ts` beside its schemas, with each of them once, pruned to what some module
      calls; the modules import it as a namespace (`_pgsidRuntime`) and declare and export none of
      it. A query or expression may now take a helper's name (`DecodeText`, `CheckFirstFailure`),
      which made two declarations of one name before. The schema output's per-schema CHECK
      evaluators (`<schema>/checks-rust/`) and per-schema CHECK helpers are still one copy per
      schema. The quickstart's queries output went from 110,729 to 108,039 bytes, with
      `CreateUser.ts` at 5,519 bytes, `SetAge.ts` at 4,478 and a 3,842-byte `runtime.ts`.
- [x] Left by the shared runtime helpers: the TypeScript schema output wrote one CHECK evaluator per
      schema (`<schema>/checks-rust/`, its runtime alone about 320 KB) beside a third for the
      numeric module. Every schema's checks and the numeric module now call one evaluator in the
      support directory, `<outDir>/pgsid/check-rust/`, pruned by reach to what all of them call, as
      a queries output's root already did. A schema named `pgsid` shares that directory with its
      own modules; two generated files on one path, or JSON Schema types placed in the support
      directory, are reported. A two-schema project's schema output went from 956,483 to 567,121
      bytes.
- [x] Left by the shared schema evaluator: each schema's `checks.ts` declared its own CHECK result
      types (`CheckFailure`, `CheckEvaluations`, `CheckValidationResult` and the rest), so a
      multi-schema project had one distinct `CheckFailure` per schema. The schema output now
      declares them once, in `<outDir>/pgsid/check-results.ts`; each schema's `checks.ts` imports
      them and re-exports those it exported before, so every schema's import path names the one
      type. The queries output's `pgsid/checks.ts` declares them from the same source, and a result
      passes between the two in both directions. A schema's validators, input types and the
      helpers its checks call stay its own.
- [x] Found while sharing the TypeScript helpers: a declaration build (`declaration: true`) of the
      generated TypeScript failed with TS4023 wherever a zod schema's inferred type named the JSON
      or numeric helper types (`_PgsidJson`, `_PgsidJsonValue`, `_PgsidNumeric`), which each
      declaration file declared without exporting: ten errors in the codegen golden, nine in a
      two-schema project. A query's or expression's declaration file now exports them; a schema's
      `tables.d.ts` and `domains.d.ts`, which its index re-exports wholesale, import them from the
      schema output's `helpers.d.ts`, which exports each once. The strictest-settings compile of
      generated code, used by the codegen goldens and the TypeScript project suites, now emits
      declarations too, and reports none.
- [x] Left by the shared result types: each schema's `checks.ts` still declared its own copy of the
      helpers its checks call (`checkFirstFailure`, `checkRustRead`, `CheckReadFault`, the input
      readers), and its value readers were numbered in the order the module made them
      (`checkRustComposite0`), so one reader took different names, and one name different bodies,
      in different schemas. Readers are now named by a digest of what they read
      (`checkRustCompositeH…`), and every helper that each schema declares alike, exports nowhere
      and that names nothing of its schema's own moves into the shared module beside the result
      types, renamed `<outDir>/pgsid/check-runtime.ts`, pruned by reach; each schema's checks call
      them through its namespace. A reader reaching a domain's checks stays its schema's: those
      checks are the schema's own exported API, typed by its own input type for the domain. The
      codegen golden's two checks modules went from 58,199 to 12,374 bytes beside a 31,537-byte
      shared module (2,382 before), and a two-schema project's schema output from 564,871 to
      548,881 bytes.
- [x] Move the shared Go CHECK evaluator from `<root>/internal/checkrust` to
      `<value package>/evaluator` (matching Rust's `pgsid/evaluator`) and rename per-package
      translated checks from `checkrust` to `evaluator` (`<pkg>/internal/evaluator` and
      `internal/pgsidcheck/evaluator`). Sibling schema, query and expression outputs in one Go
      module now share one evaluator copy instead of duplicating it per root; a Go AST test in
      `go-shared-evaluator` verifies that no exported generated declaration references evaluator
      types.
- [x] Rename the generated TypeScript CHECK evaluator directory from `pgsid/check-rust/` to
      `pgsid/evaluator/` (matching Go and Rust) and share one `pgsid/evaluator/` and
      `pgsid/numeric.ts` under the schema output across schema, query and expression outputs when
      a schema output is configured (falling back to each runtime root's `pgsid/` when there is no
      schema output).
- [x] Decided 2026-12-17: CHECK validation skips undecided checks and readings instead of stopping at
      them across TypeScript, Go and Rust (direct `validate*` functions, TypeScript zod refinements,
      and generated query pre-send validation). Omitting an unrelated NOT NULL column or having a
      session-dependent check sort earlier no longer hides definite failures on later checks,
      parameters or rows; when no check definitely fails, undecided checks still pass locally and
      queries are sent to PostgreSQL.
- [x] Found by the full test gate: TypeScript's domain element converter hashed the catalog's volatile
      `domain.oid` into its helper name (`checkRustDomainH…`), so shifting OIDs between catalogs
      changed generated TypeScript output. Keyed it on `domain.schema` and `domain.name` instead, and
      updated the stale `typescript-json-schema` (`globalThis.Record<string, never>`) and
      `catalog-checks` partial-input assertions.

- [x] Found by the fresh release-readiness assessment (2026-12-17): a Rust writing query supplying
      every column of a checked table emitted `..::core::default::Default::default()` on its
      `*CheckInput` struct literal, failing `cargo clippy -- -D warnings` with
      `clippy::needless_update`. Omit the struct update base when all fields are specified; pinned
      in `tests/unit/rust-clippy.test.ts`.

## After the release (not planned)

- The next target languages: Python, Java and Kotlin. Others only if someone needs one.
- A direct write to a leaf partition (`INSERT INTO p_hash_1 …`) never has the partition's bound
  checked by the client: the server refuses a row outside it, the client says it passes. A precision
  gap in the routing scope, which is kept but not extended (AGENTS.md rule 30), so not planned.

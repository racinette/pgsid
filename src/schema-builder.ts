import type { PGlite } from '@electric-sql/pglite'
import type { Node } from 'libpg-query'
import {
  parseSql,
  parseMigrationFile,
  mapStrippedToOriginal,
  getFunctionName,
  formatFunctionRef,
  getFunctionLanguage,
  getDoBlockBody,
  getBodyOffsetFromAst,
  type MigrationFile,
  type ParsedStatement,
} from './ast.js'
import type { StubObjects } from './catalog/snapshot.js'
import { NoteBook, type SettledNotes } from './notes/note-book.js'
import type { StatementNotes } from './notes/read-notes.js'
import { Declarations } from './stub-declarations.js'
import { createTemporaryRelations } from './plpgsql/temporary-relations.js'
import {
  type SqlDiagnostic,
  type PlpgsqlCheckRow,
  extractParseDiagnostic,
  extractExecDiagnostic,
  extractPlpgsqlCheckDiagnostic,
  normalizeSeverity,
} from './errors.js'
import { stubFailure, type ExtensionStub } from './extensions/stub-file.js'
import { takeStubOptions } from './extensions/stub-options.js'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Provenance for a function that survives in pg_proc.
 *
 * References the statement that last defined the body by `(migrationIndex, statementHash)`
 * — NOT by byte offsets. Byte offsets are resolved on demand at validation time
 * via `MigrationFile.statements` (which are re-parsed when the file is edited).
 *
 * Body fields (`statementHash`, `bodyText`) are updated only when `prosrc`
 * changes (body change). Metadata fields (`signature`, `language`) are updated
 * on any change (xmin/ctid). The invariant `prov.bodyText === current prosrc`
 * holds at all times.
 */
interface FunctionProvenance {
  /** pg_proc OID of the function. */
  oid: number
  /** Which migration file (index into `migrations` map). */
  migrationIndex: number
  /** Canonicalized AST hash of the statement that last defined the body. */
  statementHash: string
  /** The function body text (= pg_proc.prosrc). Always matches current prosrc. */
  bodyText: string
  /** Language name: "plpgsql" or "sql". */
  language: string
  /** Regprocedure signature, e.g. `"public"."my_func"(int4)`. Updated on any change. */
  signature: string
}

/**
 * Provenance for a trigger that survives in pg_trigger.
 *
 * Used at validation time to emit `relatedLocations` diagnostics pointing at
 * the `CREATE TRIGGER` statement when the trigger function has an error.
 */
interface TriggerProvenance {
  /** pg_trigger OID. */
  oid: number
  /** Which migration file. */
  migrationIndex: number
  /** Canonicalized AST hash of the statement that created this trigger. */
  statementHash: string
  /** The relation (table/view) the trigger is on. */
  relation: string
  /** NEW TABLE transition table name, or null. */
  newTable: string | null
  /** OLD TABLE transition table name, or null. */
  oldTable: string | null
}

/**
 * Context passed to every hook. Carries everything the hooks need.
 * The `migration` is a `MigrationFile` (mutable — re-parsed on edit).
 * Byte offsets (`stmtStart`, `stmtEnd`, `stmtBytes`) are the current
 * statement's offsets in stripped space — used for execution and diff,
 * NOT stored in provenance.
 */
interface StmtContext {
  pg: PGlite
  migration: MigrationFile
  stmt: Node
  kind: string
  statementHash: string
  stmtStart: number
  stmtEnd: number
  stmtText: string
  stmtBytes: Buffer
  notes: StatementNotes | undefined
}

/**
 * Lightweight pg_proc row state — no `prosrc` (fetched on-demand when a
 * change is detected). We diff `xmin` and `ctid` to detect whether a
 * function was touched by a statement.
 */
interface PgProcRowState {
  xmin: string
  ctid: string
}

/**
 * A snapshot of a pg_trigger row.
 */
interface PgTriggerRowState {
  relation: string
  tgfoid: number
  tgnewtable: string | null
  tgoldtable: string | null
  xmin: string
  ctid: string
}

/**
 * Before-state returned by `onBeforeStatementApplied`.
 */
interface BeforeState {
  pg_proc?: Map<number, PgProcRowState>
  pg_trigger?: Map<number, PgTriggerRowState>
}

/**
 * Thrown by hooks to halt the current migration file with diagnostics.
 * The executor catches this, rolls back the transaction, and returns the
 * diagnostics as the migration's result.
 */
class StmtDiagnosticsError extends Error {
  constructor(public diagnostics: SqlDiagnostic[]) {
    super(diagnostics.map((d) => d.message).join('; '))
    this.name = 'StmtDiagnosticsError'
  }
}

// ---------------------------------------------------------------------------
// SchemaBuilder
// ---------------------------------------------------------------------------

/**
 * What `read` answers, with what it did to the database undone. PostgreSQL takes no command after
 * an error until the transaction, or a savepoint in it, is rolled back.
 */
async function undone<T>(pg: PGlite, read: () => Promise<T>): Promise<T> {
  await pg.query('SAVEPOINT pgsid_check')
  try {
    return await read()
  } finally {
    await pg.query('ROLLBACK TO SAVEPOINT pgsid_check')
    await pg.query('RELEASE SAVEPOINT pgsid_check')
  }
}

/**
 * The table function that checks a PL/pgSQL body, whose extension is made for the transaction where
 * the database has none: among the migrations' objects, `DROP SCHEMA public CASCADE` would take it
 * along and `DROP EXTENSION plpgsql` would fail.
 */
async function plpgsqlChecker(pg: PGlite): Promise<string> {
  await pg.exec('CREATE EXTENSION IF NOT EXISTS plpgsql_check SCHEMA pg_catalog')
  const { rows } = await pg.query<{ schema: string }>(
    `SELECT pg_catalog.quote_ident(n.nspname) AS schema FROM pg_catalog.pg_extension e
     JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'plpgsql_check'`,
  )
  return `${rows[0]!.schema}.plpgsql_check_function_tb`
}

/**
 * Manages schema state across multiple migration files and validates
 * surviving functions after all migrations are applied.
 *
 * Two phases:
 * 1. **Apply** — call `applyMigration(pg, source, migrationIndex)` for each
 *    file in order. Statements are executed inside a transaction; the class
 *    observes each statement's effect on `pg_proc` via a before/after diff
 *    and records provenance for created/replaced functions.
 * 2. **Validate** — call `validate(pg)` after all migrations. The class
 *    queries `pg_proc` for surviving user functions, runs `plpgsql_check` or
 *    re-CREATE validation per function, and returns all diagnostics.
 *
 * The class is **unaware of CONCURRENTLY stripping**. Provenance offsets are
 * in stripped space; remapping to original file coordinates happens in
 * `validate()` via the stored `removals` per migration.
 */
export class SchemaBuilder {
  // Per-migration files (mutable — re-parsed on edit). Keyed by migration index.
  private migrations = new Map<number, MigrationFile>()

  private readonly checkPlpgsql: boolean
  private readonly stubs: readonly ExtensionStub[]
  private readonly notes: NoteBook
  private readonly declarations: Declarations
  private settled: SettledNotes | undefined

  constructor(
    options: {
      /** False for a database without plpgsql_check. */
      checkPlpgsql?: boolean
      stubs?: readonly ExtensionStub[]
      /** The path of the file with an index, for a message about two files. */
      pathOf?: (index: number) => string
    } = {},
  ) {
    this.checkPlpgsql = options.checkPlpgsql ?? true
    this.stubs = options.stubs ?? []
    this.notes = new NoteBook(this.stubs, options.pathOf)
    this.declarations = new Declarations(this.migrations, options.pathOf)
  }

  /** What the notes of the files say, once the schema is validated. */
  get noted(): SettledNotes | undefined {
    return this.settled
  }

  // The options taken out of the migrations' statements, reported where each stands.
  private takenOptions: SqlDiagnostic[] = []

  // The functions and views the scripts of stubs made, which ALTER EXTENSION can take out of one.
  private stubMembers = { functions: new Set<number>(), relations: new Set<number>() }

  /** What of the catalog comes of a stub, so that nothing but its declaration is read. */
  get stubObjects(): StubObjects {
    return this.stubMembers
  }

  // oid → function provenance. Updated during apply; read during validate.
  private provenance = new Map<number, FunctionProvenance>()

  // oid → trigger provenance. Updated during apply; read during validate.
  private triggerProvenance = new Map<number, TriggerProvenance>()

  // OIDs of functions that existed before any migration was applied.
  // Populated by `snapshotBeforeMigrations()`. At validate() time,
  // functions in this set are "pre-existing" — skipped (not our responsibility).
  // Functions NOT in this set and NOT in provenance → engine error.
  private preExistingOids = new Set<number>()

  // Counter for temp functions created during DO block pre-checks.
  private doBlockCounter = 0

  /**
   * @internal — for testing only. Returns a snapshot of the provenance map
   * with plain data (no internal references).
   */
  getProvenanceForTesting(): Map<
    number,
    {
      migrationIndex: number
      statementHash: string
      bodyText: string
      language: string
      signature: string
    }
  > {
    return new Map(
      [...this.provenance.entries()].map(([oid, prov]) => [
        oid,
        {
          migrationIndex: prov.migrationIndex,
          statementHash: prov.statementHash,
          bodyText: prov.bodyText,
          language: prov.language,
          signature: prov.signature,
        },
      ]),
    )
  }

  /**
   * Snapshot all existing user functions BEFORE any migration is applied.
   * Call this once, before the first `applyMigration`.
   *
   * Functions in this snapshot are "pre-existing" — they were there before
   * our migrations started. At validate() time, they're skipped (not our
   * responsibility). Functions NOT in this set and NOT in provenance →
   * engine error (the diff should have caught them).
   */
  async snapshotBeforeMigrations(pg: PGlite): Promise<void> {
    const snapshot = await this.snapshotPgProc(pg)
    this.preExistingOids = new Set(snapshot.keys())
  }

  // -------------------------------------------------------------------------
  // Phase 1: Apply
  // -------------------------------------------------------------------------

  /**
   * Apply a single migration file. Parses, preprocesses (strip CONCURRENTLY),
   * and executes each statement inside a transaction. Hooks fire before/after
   * each statement to track pg_proc changes and validate DO blocks.
   *
   * On failure: rolls back, returns `{ success: false, diagnostics }`.
   * On success: commits, returns `{ success: true, diagnostics: [] }`.
   */
  async applyMigration(
    pg: PGlite,
    source: Buffer,
    migrationIndex: number,
  ): Promise<{ success: boolean; diagnostics: SqlDiagnostic[] }> {
    return this.applyFile(pg, source, migrationIndex, false)
  }

  /**
   * Applies a file that declares what a database has and the migrations do not make, after the last
   * of them. A temporary table it declares is there in every session, so those the migrations made,
   * which end with theirs, go first. What a body here says is no fact.
   */
  async applyDeclarations(
    pg: PGlite,
    source: Buffer,
    index: number,
  ): Promise<{ success: boolean; diagnostics: SqlDiagnostic[] }> {
    this.cascaded ??= await this.discardTemporaryObjects(pg)
    const result = await this.applyFile(pg, source, index, true)
    if (result.success)
      for (const [kind, oids] of Object.entries(await this.declarations.made(pg)))
        for (const oid of oids) this.stubMembers[kind as keyof typeof this.stubMembers].add(oid)
    return result
  }

  private cascaded: SqlDiagnostic[] | undefined

  private async applyFile(
    pg: PGlite,
    source: Buffer,
    migrationIndex: number,
    declaring: boolean,
  ): Promise<{ success: boolean; diagnostics: SqlDiagnostic[] }> {
    // 1. Parse the migration file into a statement chain with hashes.
    let migration: MigrationFile
    try {
      migration = await parseMigrationFile(source, migrationIndex)
    } catch (err) {
      // Parse error — could be in the original source or the stripped content.
      const diag = await extractParseDiagnostic(err, 0, source.toString('utf8'))
      return { success: false, diagnostics: [diag] }
    }

    // 2. Store the migration file (mutable — re-parsed on edit).
    this.migrations.set(migrationIndex, migration)
    const notes = await this.notes.read(
      source,
      migration.statements.map((stmt) => ({
        stmt: stmt.stmt,
        start: mapStrippedToOriginal(migration.removals, stmt.stmtStart),
        end: mapStrippedToOriginal(migration.removals, stmt.stmtEnd),
      })),
      { migrationIndex },
    )

    // 3. Begin transaction. Disable function body validation for the whole txn.
    await pg.query('BEGIN')
    await pg.query('SET LOCAL check_function_bodies TO off')

    try {
      if (declaring) await this.declarations.begin(pg)
      for (const [index, stmt] of migration.statements.entries()) {
        const ctx: StmtContext = {
          pg,
          migration,
          stmt: stmt.stmt,
          kind: stmt.kind,
          statementHash: stmt.hash,
          stmtStart: stmt.stmtStart,
          stmtEnd: stmt.stmtEnd,
          stmtText: stmt.text,
          stmtBytes: stmt.bytes,
          notes: notes.get(index),
        }

        // --- Before: pre-checks, snapshots ---
        let before: BeforeState
        try {
          if (declaring && ctx.notes) {
            const again = await this.declarations.again(pg, ctx)
            if (again !== null && typeof again !== 'number') {
              if (again.severity === 'error') throw new StmtDiagnosticsError([again])
              this.notes.add(again)
            }
            if (typeof again === 'number') {
              await this.notes.noteAgain(pg, again, ctx.stmt, ctx.notes, { migrationIndex })
              continue
            }
          }
          const refused = declaring ? await this.declarations.refusal(pg, ctx) : null
          if (refused) throw new StmtDiagnosticsError([refused])
          before = await this.onBeforeStatementApplied(ctx)
        } catch (err) {
          if (err instanceof StmtDiagnosticsError) {
            await pg.query('ROLLBACK')
            return { success: false, diagnostics: err.diagnostics }
          }
          throw err
        }

        // --- Execute ---
        try {
          const text = await this.withoutStubOptions(ctx)
          await this.notes.beforeStatement(pg, ctx.stmt, ctx.notes)
          if (text !== null) await pg.exec(text)
        } catch (err) {
          // Exec failed — wrap into StmtDiagnosticsError (always throws).
          try {
            const code = (err as { code?: string }).code
            const clash = declaring ? this.declarations.duplicate(ctx, code) : null
            if (clash) throw new StmtDiagnosticsError([clash])
            await this.onStatementApplicationFailed(ctx, err)
          } catch (e) {
            if (e instanceof StmtDiagnosticsError) {
              await pg.query('ROLLBACK')
              return { success: false, diagnostics: e.diagnostics }
            }
            throw e
          }
        }

        const replaced = declaring ? await this.declarations.replaced(pg, ctx) : null
        if (replaced) throw new StmtDiagnosticsError([replaced])

        // --- After: diff pg_proc, record provenance ---
        await this.onAfterStatementApplied(ctx, before)
        if (this.stubs.length > 0) await this.recordStubMembers(pg)
        await this.notes.afterStatement(pg, ctx.stmt, ctx.notes, { migrationIndex })
      }

      await pg.query('COMMIT')
      return { success: true, diagnostics: [] }
    } catch (err) {
      try {
        await pg.query('ROLLBACK')
      } catch {
        /* ignore */
      }
      if (err instanceof StmtDiagnosticsError) {
        return { success: false, diagnostics: err.diagnostics }
      }
      // Unexpected error — wrap as a single diagnostic.
      const diag: SqlDiagnostic = {
        message: err instanceof Error ? err.message : String(err),
        code: undefined,
        severity: 'error',
        hint: undefined,
        detail: undefined,
        range: null,
        original: { source: 'pglite', error: err as any },
      }
      return { success: false, diagnostics: [diag] }
    }
  }

  // -------------------------------------------------------------------------
  // Hooks
  // -------------------------------------------------------------------------

  /**
   * Pre-checks and snapshots before a statement is executed.
   *
   * Responsibilities:
   * - **DO blocks**: validate the body via a temp function + plpgsql_check.
   *   If dirty, throw `StmtDiagnosticsError` to halt this file. If clean,
   *   let the executor run the DO block.
   * - **All statements**: snapshot `pg_proc` and `pg_trigger` before and
   *   after. Any statement can indirectly create/modify/drop functions or
   *   triggers — e.g. `SELECT setup()` where `setup()` does
   *   `EXECUTE 'CREATE FUNCTION ...'`, or `INSERT INTO t` firing a trigger
   *   that creates functions, or `ALTER TABLE ... DROP COLUMN ... CASCADE`
   *   dropping functions using `%TYPE`. Snapshotting around every statement
   *   ensures 100% coverage without maintaining a fragile allowlist.
   *
   * For `CreateFunctionStmt`/`DropFunctionStmt`, the `pg_proc` snapshot is
   * filtered by `proname` (targeted, cheaper). For all other statements,
   * the snapshot is broad (all user functions).
   */
  async onBeforeStatementApplied(ctx: StmtContext): Promise<BeforeState> {
    const unchecked = ctx.notes?.above.some((note) => note.word === 'unchecked') ?? false
    if (ctx.kind === 'DoStmt' && this.checkPlpgsql && !unchecked) {
      await this.validateDoBlock(ctx)
    }

    // Snapshot pg_proc around every statement. For CreateFunctionStmt/
    // DropFunctionStmt, filter by proname (targeted). For everything else,
    // snapshot broadly — any statement could indirectly touch pg_proc.
    const proname =
      ctx.kind === 'CreateFunctionStmt' || ctx.kind === 'DropFunctionStmt'
        ? getFunctionName(ctx.stmt)?.name
        : undefined

    return {
      pg_proc: await this.snapshotPgProc(ctx.pg, proname),
      pg_trigger: await this.snapshotPgTrigger(ctx.pg),
    }
  }

  /**
   * Diffs the snapshots and records/updates provenance.
   *
   * Checks which fields are present in `before` and diffs accordingly.
   * For `pg_proc`:
   * - New OID → CREATE. Record provenance.
   * - Same OID, xmin or ctid changed → REPLACE. Update provenance.
   *   This detects same-body CREATE OR REPLACE (PG still UPDATEs the row,
   *   bumping xmin/ctid even when prosrc is identical) and disambiguates
   *   in the multi-schema case (only the replaced function's row changes).
   * - Unchanged → skip.
   * - OID in before but not after → DROP. Remove provenance.
   */
  async onAfterStatementApplied(ctx: StmtContext, before: BeforeState): Promise<void> {
    if (before.pg_proc) {
      // Re-query with the same filter as the before snapshot.
      const proname =
        ctx.kind === 'CreateFunctionStmt' || ctx.kind === 'DropFunctionStmt'
          ? getFunctionName(ctx.stmt)?.name
          : undefined
      const after = await this.snapshotPgProc(ctx.pg, proname)

      // Diff: new + changed.
      for (const [oid, afterState] of after) {
        const beforeState = before.pg_proc.get(oid)
        if (beforeState === undefined) {
          // New function — fetch prosrc, record body provenance.
          const prosrc = await this.fetchProsrc(ctx.pg, oid)
          await this.recordProvenance(ctx, oid, prosrc, true)
        } else if (beforeState.xmin !== afterState.xmin || beforeState.ctid !== afterState.ctid) {
          // Row touched — fetch prosrc, compare with stored bodyText.
          const prosrc = await this.fetchProsrc(ctx.pg, oid)
          const existing = this.provenance.get(oid)
          const isBodyChange = !existing || existing.bodyText !== prosrc
          await this.recordProvenance(ctx, oid, prosrc, isBodyChange)
        }
      }

      // Diff: dropped.
      for (const oid of before.pg_proc.keys()) {
        if (!after.has(oid)) {
          this.provenance.delete(oid)
        }
      }
    }

    if (before.pg_trigger) {
      const after = await this.snapshotPgTrigger(ctx.pg)

      // Diff: new + changed.
      for (const [oid, afterState] of after) {
        const beforeState = before.pg_trigger.get(oid)
        if (beforeState === undefined) {
          this.recordTriggerProvenance(ctx, oid, afterState)
        } else if (beforeState.xmin !== afterState.xmin || beforeState.ctid !== afterState.ctid) {
          this.recordTriggerProvenance(ctx, oid, afterState)
        }
      }

      // Diff: dropped.
      for (const oid of before.pg_trigger.keys()) {
        if (!after.has(oid)) {
          this.triggerProvenance.delete(oid)
        }
      }
    }
  }

  /**
   * Wraps an exec error into `StmtDiagnosticsError` and throws (always).
   * Extracts a diagnostic from the PG error, maps the position to original
   * file space, and fills the statement range as fallback.
   */
  async onStatementApplicationFailed(ctx: StmtContext, err: unknown): Promise<never> {
    const { removals } = ctx.migration
    const failure = await stubFailure(err, this.stubs)
    const diag = await extractExecDiagnostic(err, 0, {
      stmtStrippedOffset: ctx.stmtStart,
      removals,
      mapStrippedToOriginal,
      sql: ctx.stmtText,
    })
    if (failure) {
      diag.range = failure.range
      diag.stub = failure.stub
      throw new StmtDiagnosticsError([diag])
    }
    diag.message += this.stubAdvice(diag, err)
    // Fill statement range if the diagnostic has no precise range.
    if (diag.range === null) {
      diag.range = {
        start: mapStrippedToOriginal(removals, ctx.stmtStart),
        end: mapStrippedToOriginal(removals, ctx.stmtEnd),
      }
    }
    throw new StmtDiagnosticsError([diag])
  }

  // What a server's refusal may have to do with a stub, for the refusals a stub can lead to.
  private stubAdvice(diagnostic: SqlDiagnostic, error: unknown): string {
    if (this.stubs.length === 0) return ''
    if (diagnostic.code === '23502')
      return '; a function of a stub gives NULL unless its body in the stub gives something else'
    if (diagnostic.code !== '22023' || !diagnostic.message.startsWith('unrecognized parameter '))
      return ''
    const { where } = error as { where?: string }
    if (/^SQL (?:statement|function) /mu.test(where ?? ''))
      return '; an option that a stub declares is left out only of a statement the migration holds itself, not of one that a DO block or a function runs'
    return diagnostic.message.startsWith('unrecognized parameter namespace ')
      ? "; if an extension with a stub adds it, the stub says so by SET LOCAL pgsid.option_prefixes = 'prefix'"
      : ''
  }

  // The statement's text without the options only a stub's extension knows, or null where that
  // leaves nothing to run.
  private async withoutStubOptions(ctx: StmtContext): Promise<string | null> {
    if (this.stubs.length === 0) return ctx.stmtText
    const found = await takeStubOptions(ctx.pg, this.stubs, {
      stmt: ctx.stmt,
      start: ctx.stmtStart,
      bytes: ctx.stmtBytes,
    })
    if (found === null) return ctx.stmtText
    const place = (offset: number): number =>
      mapStrippedToOriginal(ctx.migration.removals, ctx.stmtStart + offset)
    for (const option of found.taken)
      this.takenOptions.push({
        migrationIndex: ctx.migration.index,
        message: option.message,
        code: 'stub-option',
        severity: 'info',
        hint: undefined,
        detail: undefined,
        range: { start: place(option.start), end: place(option.end - 1) + 1 },
        original: { source: 'internal', error: new Error(option.message) },
      })
    return found.text
  }

  private async recordStubMembers(pg: PGlite): Promise<void> {
    const { rows } = await pg.query<{ relation: boolean; oid: number }>(
      `SELECT d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AS relation, d.objid AS oid
       FROM pg_catalog.pg_depend d
       JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid
       WHERE d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass AND d.deptype = 'e'
         AND d.classid IN ('pg_catalog.pg_class'::pg_catalog.regclass, 'pg_catalog.pg_proc'::pg_catalog.regclass)
         AND e.extname = ANY($1::text[])`,
      [this.stubs.map((stub) => stub.name)],
    )
    for (const { relation, oid } of rows)
      this.stubMembers[relation ? 'relations' : 'functions'].add(oid)
  }

  // -------------------------------------------------------------------------
  // Phase 2: Validate
  // -------------------------------------------------------------------------

  /**
   * Validate all surviving user functions after migrations are applied.
   *
   * Queries `pg_proc` for surviving user functions, intersects with tracked
   * provenance, and validates each:
   * - **PL/pgSQL**: `plpgsql_check_function_tb(signature)` → extract diagnostics.
   * - **SQL**: re-CREATE via `pg_get_functiondef` with `check_function_bodies=on`
   *   → extract diagnostics from the exec error.
   *
   * Ends the session's TEMPORARY objects first — see
   * `discardTemporaryObjects`. That is a deliberate side effect on the
   * connection, and it is what makes "surviving" mean what the word says.
   *
   * Returns all diagnostics (collect-all, no halt).
   */
  async validate(pg: PGlite): Promise<SqlDiagnostic[]> {
    const cascaded = this.cascaded ?? (await this.discardTemporaryObjects(pg))
    // Wrap in a transaction: validateSqlFunction uses SAVEPOINT for
    // isolation, which requires a transaction block.
    // Don't override search_path — a migration may have done
    // `SET search_path TO s1` (non-LOCAL) which persists into the session.
    // The function bodies may reference unqualified tables that need that
    // search_path to resolve.
    await pg.query('BEGIN')
    try {
      // Query surviving user functions (exclude aggregates — no body to validate).
      const surviving = await pg.query<{
        oid: number
        proname: string
        nspname: string
        lanname: string
        prosrc: string
        def: string
        is_trigger: boolean
      }>(`
        SELECT p.oid, p.proname, n.nspname, l.lanname AS lanname, p.prosrc,
               pg_get_functiondef(p.oid) AS def,
               (p.prorettype = (SELECT oid FROM pg_type WHERE typname = 'trigger')) AS is_trigger
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        JOIN pg_language l  ON l.oid  = p.prolang
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND n.nspname NOT LIKE 'pg_temp_%'
          AND l.lanname IN ('plpgsql', 'sql')
          AND p.prokind != 'a'
          AND NOT EXISTS (
            SELECT 1 FROM pg_depend d
            WHERE d.objid = p.oid AND d.deptype = 'e'
          );
      `)

      const allDiagnostics: SqlDiagnostic[] = [...this.takenOptions, ...cascaded]
      const checker =
        this.checkPlpgsql && surviving.rows.some((row) => row.lanname === 'plpgsql')
          ? await plpgsqlChecker(pg)
          : null

      for (const row of surviving.rows) {
        if (this.stubMembers.functions.has(row.oid) || this.notes.unchecked(row.oid)) continue
        const prov = this.provenance.get(row.oid)
        if (!prov) {
          // No provenance. Check if it's pre-existing (before our migrations).
          if (this.preExistingOids.has(row.oid)) {
            // Pre-existing — not our responsibility. Skip.
            continue
          }
          // Unknown origin — this should never happen with universal
          // snapshotting. The diff should have caught it. Emit an
          // engine-level warning (no file position — internal error).
          allDiagnostics.push({
            message: `function "${row.nspname}"."${row.proname}" has no provenance — this may indicate a bug in the migration tracking pipeline`,
            code: undefined,
            severity: 'warning' as const,
            hint: undefined,
            detail: undefined,
            range: null,
            original: { source: 'internal' as const, error: new Error('missing provenance') },
          })
          continue
        }

        if (row.lanname === 'plpgsql') {
          if (checker === null) continue
          const diags = await this.validatePlpgsqlFunction(
            pg,
            checker,
            row.oid,
            prov,
            row.is_trigger,
          )
          allDiagnostics.push(
            ...diags.map((diagnostic) => ({
              ...diagnostic,
              migrationIndex: prov.migrationIndex,
            })),
          )
        } else if (row.lanname === 'sql') {
          const diags = await this.validateSqlFunction(pg, row.oid, prov)
          allDiagnostics.push(
            ...diags.map((diagnostic) => ({
              ...diagnostic,
              migrationIndex: prov.migrationIndex,
            })),
          )
        }
      }

      this.settled = await this.notes.settle(pg)
      return [...allDiagnostics, ...this.settled.diagnostics]
    } finally {
      await pg.query('ROLLBACK')
    }
  }

  /**
   * Simulate SESSION END: drop the session's temporary objects, and report
   * every tracked function the drop took with it.
   *
   * WHY THIS METHOD EXISTS AT ALL is layered. Read the tests before
   * changing the placement or the DISCARD
   * variant; both are forced by measurements, not preference.
   *
   * Migrations are applied and inspected on ONE connection; the application
   * that later runs against the schema is on a DIFFERENT one. Everything a
   * migration left in `pg_temp_N` is therefore invisible to it — and so is
   * everything PostgreSQL cascades away when that namespace goes. Looking
   * at the catalog BEFORE this point describes a database nobody will
   * connect to. Hence the discard runs first, and `validate` calls it.
   *
   * What this buys, measured (tests/unit/temp-relations-red.test.ts):
   *
   *   - A body referencing a migration's temp table stops passing silently.
   *     PostgreSQL records a temp dependency only when the reference lands
   *     in the TYPE SYSTEM — return type, argument type, a parsed `BEGIN
   *     ATOMIC` body — never through an opaque `sql`/`plpgsql` body. So the
   *     tracked cases leave WITH the table and are self-correcting, while
   *     an untracked one SURVIVES and fails on every call the application
   *     makes. Before the discard `plpgsql_check` sees the table and says
   *     nothing; after it, the same check reports the relation missing,
   *     which is the truth about every session but this one.
   *   - A function whose SIGNATURE names a temp relation stops reaching the
   *     snapshot at all. It cannot survive, so recording it was a promise
   *     the catalog could not keep; now it is simply gone, and the
   *     consistency is structural rather than diagnosed.
   *
   * `DISCARD TEMP`, not `DISCARD ALL`: the stronger form resets GUCs, and
   * `validate` deliberately preserves a migration's non-LOCAL `SET
   * search_path` so unqualified references in function bodies still
   * resolve. It also cannot run inside a transaction block, where this can.
   *
   * BEFORE the `BEGIN`, and that is load-bearing: `DISCARD TEMP` is
   * transactional (measured — a `ROLLBACK` brings the tables back), and
   * `validate` always rolls back. Inside, the discard would be undone and
   * the catalog would be captured from the pre-session-end state again.
   *
   * Public because the coupling to `validate` is a convenience, not a
   * requirement: a consumer that only wants a snapshot should call this
   * between the last `applyMigration` and `snapshotCatalog`.
   */
  async discardTemporaryObjects(pg: PGlite): Promise<SqlDiagnostic[]> {
    const before = await this.snapshotPgProc(pg)
    await pg.query('DISCARD TEMP')
    const after = await this.snapshotPgProc(pg)

    const diagnostics: SqlDiagnostic[] = []
    for (const oid of before.keys()) {
      if (after.has(oid)) continue
      // Untracked casualties are not ours to report: a function with no
      // provenance is either pre-existing or something a DO block created,
      // and in neither case did one of our migration statements promise it.
      const prov = this.provenance.get(oid)
      if (!prov) continue

      const resolved = this.resolveStatement(prov.migrationIndex, prov.statementHash)
      const range = resolved
        ? {
            start: mapStrippedToOriginal(resolved.file.removals, resolved.stmt.stmtStart),
            end: mapStrippedToOriginal(resolved.file.removals, resolved.stmt.stmtEnd),
          }
        : null
      diagnostics.push({
        migrationIndex: prov.migrationIndex,
        message:
          `function ${prov.signature} did not survive the migration: it depends on a ` +
          `temporary relation, and PostgreSQL drops the temporary schema — with everything ` +
          `depending on it — when the session ends`,
        code: undefined,
        severity: 'warning' as const,
        hint:
          'A temporary table exists only for the connection that created it. Give the ' +
          'function a permanent type to depend on, or create the table permanently.',
        detail: undefined,
        range,
        original: {
          source: 'internal' as const,
          error: new Error('dropped by temporary-schema cascade'),
        },
      })
    }
    return diagnostics
  }

  // -------------------------------------------------------------------------
  // Internal: pg_proc snapshot
  // -------------------------------------------------------------------------

  /**
   * Snapshot `pg_proc` as `oid → { prosrc, xmin, ctid }` for user functions.
   *
   * `xmin` and `ctid` are used to detect whether a function was touched by
   * a statement — even when the body is identical (PG still UPDATEs the row,
   * bumping both). This also disambiguates when multiple schemas have the
   * same function name and body: only the replaced one's row is modified.
   *
   * @param proname If provided, filter by function name (targeted snapshot
   *   for `CreateFunctionStmt`/`DropFunctionStmt`). If omitted, snapshot all
   *   user functions (broader, for `DoStmt` which may create functions dynamically).
   */
  private async snapshotPgProc(pg: PGlite, proname?: string): Promise<Map<number, PgProcRowState>> {
    const baseWhere = `
      n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_temp_%'
      AND l.lanname IN ('plpgsql', 'sql')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.objid = p.oid AND d.deptype = 'e'
      )
    `
    const select = 'p.oid, p.prosrc, p.xmin::text AS xmin, p.ctid::text AS ctid'
    const query = proname
      ? `SELECT ${select} FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         JOIN pg_language l  ON l.oid  = p.prolang
         WHERE ${baseWhere} AND p.proname = $1;`
      : `SELECT ${select} FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         JOIN pg_language l  ON l.oid  = p.prolang
         WHERE ${baseWhere};`
    const params = proname ? [proname] : []
    const res = await pg.query<{ oid: number; xmin: string; ctid: string }>(query, params)
    return new Map(
      res.rows.map((r) => [
        r.oid,
        {
          xmin: r.xmin,
          ctid: r.ctid,
        },
      ]),
    )
  }

  /**
   * Fetch `prosrc` for a single function OID (tier-2 on-demand fetch).
   * Called only when the lightweight snapshot detects a change.
   */
  private async fetchProsrc(pg: PGlite, oid: number): Promise<string> {
    const res = await pg.query<{ prosrc: string }>('SELECT prosrc FROM pg_proc WHERE oid = $1', [
      oid,
    ])
    return res.rows[0]?.prosrc ?? ''
  }

  /**
   * Snapshot `pg_trigger` as `oid → row state` for user triggers.
   * Only non-internal triggers (user-created, not system-generated constraints).
   */
  private async snapshotPgTrigger(pg: PGlite): Promise<Map<number, PgTriggerRowState>> {
    const res = await pg.query<{
      oid: number
      relation: string
      tgfoid: number
      tgnewtable: string | null
      tgoldtable: string | null
      xmin: string
      ctid: string
    }>(`
      SELECT t.oid,
             t.tgrelid::regclass::text AS relation,
             t.tgfoid,
             t.tgnewtable,
             t.tgoldtable,
             t.xmin::text AS xmin,
             t.ctid::text AS ctid
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE NOT t.tgisinternal
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_temp_%';
    `)
    return new Map(
      res.rows.map((r) => [
        r.oid,
        {
          relation: r.relation,
          tgfoid: r.tgfoid,
          tgnewtable: r.tgnewtable,
          tgoldtable: r.tgoldtable,
          xmin: r.xmin,
          ctid: r.ctid,
        },
      ]),
    )
  }

  // -------------------------------------------------------------------------
  // Internal: provenance recording
  // -------------------------------------------------------------------------

  /**
   * Record or update provenance for a function OID.
   * Called from `onAfterStatementApplied` when the diff detects a new or
   * replaced function.
   *
   * For `CreateFunctionStmt`: extract body, language, and signature from the
  /**
   * Record or update provenance for a function OID.
   *
   * When `isBodyChange` is true (or new function): update all fields —
   * `statementHash` points at the current statement, `bodyText` is the
   * current prosrc.
   *
   * When `isBodyChange` is false (metadata-only: RENAME, OWNER, SET):
   * preserve `statementHash` and `bodyText` from the existing provenance
   * (pointing at the last body-defining statement), update only `signature`
   * and `language`.
   */
  private async recordProvenance(
    ctx: StmtContext,
    oid: number,
    prosrc: string,
    isBodyChange: boolean,
  ): Promise<void> {
    const existing = this.provenance.get(oid)

    // Always fetch metadata for the signature (name may have changed via RENAME).
    let language: string
    let signature: string

    if (ctx.kind === 'CreateFunctionStmt') {
      language = getFunctionLanguage(ctx.stmt) ?? 'sql'
      signature = formatFunctionRef(ctx.stmt) ?? ''
    } else {
      // Dynamic creation or metadata-only change — query pg_proc.
      const meta = await ctx.pg.query<{ lanname: string; def: string }>(
        `SELECT l.lanname, pg_get_functiondef(p.oid) AS def
         FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
         WHERE p.oid = $1`,
        [oid],
      )
      if (meta.rows.length > 0) {
        language = meta.rows[0]!.lanname
        const defParsed = await parseSql(meta.rows[0]!.def)
        const defStmt = defParsed.stmts![0]!.stmt!
        signature = formatFunctionRef(defStmt) ?? ''
      } else {
        language = existing?.language ?? 'sql'
        signature = existing?.signature ?? ''
      }
    }

    if (isBodyChange || !existing) {
      // Body change (or new function) — update everything.
      this.provenance.set(oid, {
        oid,
        migrationIndex: ctx.migration.index,
        statementHash: ctx.statementHash,
        bodyText: prosrc,
        language,
        signature,
      })
    } else {
      // Metadata-only change — preserve body provenance, update metadata.
      this.provenance.set(oid, {
        ...existing,
        language,
        signature,
      })
    }
  }

  /**
   * Record or update provenance for a trigger OID.
   */
  private recordTriggerProvenance(ctx: StmtContext, oid: number, state: PgTriggerRowState): void {
    this.triggerProvenance.set(oid, {
      oid,
      migrationIndex: ctx.migration.index,
      statementHash: ctx.statementHash,
      relation: state.relation,
      newTable: state.tgnewtable,
      oldTable: state.tgoldtable,
    })
  }

  /**
   * Find the byte offset of the function body within the statement.
   * Uses `Buffer.indexOf` for byte-level search — `String.indexOf` would
   * return UTF-16 code unit indices, which differ from byte offsets when
   * the statement contains multi-byte UTF-8 characters before the body
   * (e.g. comments with accented characters or non-Latin scripts).
   */
  private findBodyOffsetInStatement(stmtBytes: Buffer, bodyText: string): number {
    if (bodyText) {
      const idx = stmtBytes.indexOf(bodyText, 0, 'utf8')
      if (idx !== -1) return idx
    }
    // Fallback: find the first dollar-quote delimiter.
    const stmtText = stmtBytes.toString('latin1')
    const m = /\$[\w]*\$/.exec(stmtText)
    if (m) return m.index + m[0].length
    return -1
  }

  /**
   * Resolve `(migrationIndex, statementHash)` to the matching `ParsedStatement`
   * and its `MigrationFile`. Returns null if the migration file or the statement
   * is not found (deleted or fundamentally changed).
   *
   * This is the bridge between immutable provenance (set during apply) and
   * mutable file state (re-parsed on edit). The statement's byte offsets are
   * always fresh from the latest parse.
   */
  private resolveStatement(
    migrationIndex: number,
    stmtHash: string,
  ): { file: MigrationFile; stmt: ParsedStatement } | null {
    const file = this.migrations.get(migrationIndex)
    if (!file) return null
    const stmt = file.statements.find((s) => s.hash === stmtHash)
    if (!stmt) return null
    return { file, stmt }
  }

  // -------------------------------------------------------------------------
  // Internal: DO block pre-check
  // -------------------------------------------------------------------------

  /**
   * Validate a DO block before it's executed.
   *
   * Creates a `pg_temp` function with the same body, runs
   * `plpgsql_check_function_tb` on it, and throws `StmtDiagnosticsError`
   * if the check finds errors. The temp function is always undone.
   *
   * If the temp function CREATE fails (syntax error in the body), falls
   * back to letting the executor run the DO block directly — PG will
   * report the same syntax error with a position.
   */
  private async validateDoBlock(ctx: StmtContext): Promise<void> {
    const { removals } = ctx.migration
    const bodyText = getDoBlockBody(ctx.stmt) ?? ''
    const tempName = `pg_temp.pgsid_do_check_${this.doBlockCounter++}`

    let quote = '$pgsid$'
    while (bodyText.includes(quote)) quote = `$${quote.slice(1, -1)}_$`
    let checkRows: PlpgsqlCheckRow[]
    try {
      checkRows = await undone(ctx.pg, async () => {
        await ctx.pg.exec(
          `CREATE FUNCTION ${tempName}() RETURNS void LANGUAGE plpgsql AS ${quote}${bodyText}${quote};`,
        )
        await createTemporaryRelations(ctx.pg, { oid: null, body: bodyText })
        const checked = await ctx.pg.query<PlpgsqlCheckRow>(
          `SELECT * FROM ${await plpgsqlChecker(ctx.pg)}('${tempName}()');`,
        )
        return checked.rows
      })
    } catch {
      // The body is no function's, or the check itself failed: the executor runs the DO block, and
      // PostgreSQL reports an error there with its position.
      return
    }

    if (checkRows.length === 0) return // clean — let executor run the DO block.

    // plpgsql_check found errors — extract diagnostics and throw to halt.
    const bodyOffsetInStripped = this.findBodyOffsetInStatement(ctx.stmtBytes, bodyText)
    const bodyOffsetInFile =
      bodyOffsetInStripped !== -1
        ? mapStrippedToOriginal(removals, ctx.stmtStart + bodyOffsetInStripped)
        : mapStrippedToOriginal(removals, ctx.stmtStart)

    const diagnostics: SqlDiagnostic[] = await Promise.all(
      checkRows.map((row) => extractPlpgsqlCheckDiagnostic(row, bodyOffsetInFile, bodyText)),
    )

    // Fill statement range for diagnostics without a precise range.
    for (const diag of diagnostics) {
      if (diag.range === null) {
        diag.range = {
          start: mapStrippedToOriginal(removals, ctx.stmtStart),
          end: mapStrippedToOriginal(removals, ctx.stmtEnd),
        }
      }
    }

    throw new StmtDiagnosticsError(diagnostics)
  }

  // -------------------------------------------------------------------------
  // Internal: per-function validation (phase 2)
  // -------------------------------------------------------------------------

  /**
   * Validate a PL/pgSQL function via `plpgsql_check_function_tb`.
   * Maps diagnostics to the original migration file using stored provenance.
   *
   * For trigger functions (`RETURNS trigger`):
   * - Query `pg_trigger` for all triggers using this function (non-internal).
   * - For each trigger, call `plpgsql_check_function_tb` with the relation
   *   and transition table names (`newtable`/`oldtable` parameters).
   * - A function used by multiple triggers is checked once per trigger —
   *   the body might reference a column that exists on one table but not another.
   * - If no triggers are attached (orphan), skip validation — plpgsql_check
   *   can't resolve `NEW`/`OLD` without a relation.
   * - For each error, attach a `relatedLocations` entry pointing at the
   *   `CREATE TRIGGER` statement (from trigger provenance).
   */
  private async validatePlpgsqlFunction(
    pg: PGlite,
    checker: string,
    oid: number,
    prov: FunctionProvenance,
    isTrigger: boolean,
  ): Promise<SqlDiagnostic[]> {
    // Resolve statement hash to current byte offsets.
    const resolved = this.resolveStatement(prov.migrationIndex, prov.statementHash)
    if (!resolved) {
      // This should never happen in a single apply→validate session: the
      // statementHash was computed from the same ParsedStatement array that
      // resolveStatement searches. If it fires, it's a bug in the pipeline
      // (e.g. MigrationFile was replaced between apply and validate, which
      // only happens when file-modified event handling is implemented).
      return [
        {
          message: `internal error: function provenance references a statement (hash ${prov.statementHash.slice(0, 12)}…) that does not exist in migration ${prov.migrationIndex}. This indicates a bug in the migration tracking pipeline.`,
          code: undefined,
          severity: 'error' as const,
          hint: undefined,
          detail: undefined,
          range: null,
          original: { source: 'internal' as const, error: new Error('unresolvable provenance') },
        },
      ]
    }
    const { file: migration, stmt } = resolved
    const { removals } = migration

    // Compute body offset within the statement.
    let bodyOffset: number
    if (stmt.kind === 'CreateFunctionStmt') {
      bodyOffset = getBodyOffsetFromAst(stmt.stmt, stmt.bytes, stmt.stmtStart)
      if (bodyOffset < 0) {
        bodyOffset = this.findBodyOffsetInStatement(stmt.bytes, prov.bodyText)
      }
    } else if (stmt.kind === 'DoStmt') {
      bodyOffset = this.findBodyOffsetInStatement(stmt.bytes, prov.bodyText)
    } else {
      bodyOffset = -1
    }

    // For trigger functions, query pg_trigger for all trigger bindings.
    let triggerBindings: {
      relation: number
      newTable: string | null
      oldTable: string | null
      triggerOid: number
    }[] = []
    if (isTrigger) {
      const trgRes = await pg.query<{
        oid: number
        relation: number
        tgnewtable: string | null
        tgoldtable: string | null
      }>(
        `
        SELECT t.oid, t.tgrelid AS relation, t.tgnewtable, t.tgoldtable
        FROM pg_trigger t
        WHERE t.tgfoid = $1 AND NOT t.tgisinternal;
      `,
        [oid],
      )
      triggerBindings = trgRes.rows.map((r) => ({
        relation: r.relation,
        newTable: r.tgnewtable,
        oldTable: r.tgoldtable,
        triggerOid: r.oid,
      }))
      if (triggerBindings.length === 0) return [] // orphan — can't validate
    }

    const allDiagnostics: SqlDiagnostic[] = []

    // By OID, which names a function whatever its signature.
    const name = (value: string) => `'${value.replace(/'/g, "''")}'`
    const checkCalls: { query: string; triggerOid: number | null }[] = (
      isTrigger ? triggerBindings : [null]
    ).map((binding) => ({
      query: `SELECT * FROM ${checker}(${[
        `${oid}::oid::regprocedure`,
        ...(binding ? [`${binding.relation}::oid::regclass`] : []),
        ...(binding?.newTable ? [`newtable := ${name(binding.newTable)}`] : []),
        ...(binding?.oldTable ? [`oldtable := ${name(binding.oldTable)}`] : []),
      ].join(', ')});`,
      triggerOid: binding?.triggerOid ?? null,
    }))

    for (const { query, triggerOid } of checkCalls) {
      let checkRows: PlpgsqlCheckRow[]
      try {
        checkRows = await undone(pg, async () => {
          await createTemporaryRelations(pg, { oid, body: prov.bodyText })
          return (await pg.query<PlpgsqlCheckRow>(query)).rows
        })
      } catch (err) {
        // plpgsql_check itself failed for this function/binding.
        // Emit a warning diagnostic so the user knows validation was skipped.
        // This is an engine-level warning, not a migration file diagnostic.
        const errmsg = err instanceof Error ? err.message : String(err)
        const stmtStartOriginal = mapStrippedToOriginal(migration.removals, stmt.stmtStart)
        const stmtEndOriginal = mapStrippedToOriginal(migration.removals, stmt.stmtEnd)
        allDiagnostics.push({
          message: `plpgsql_check failed: ${errmsg}`,
          code: undefined,
          severity: 'warning' as const,
          hint: undefined,
          detail: undefined,
          range: { start: stmtStartOriginal, end: stmtEndOriginal },
          original: {
            source: 'internal' as const,
            error: err instanceof Error ? err : new Error(String(err)),
          },
        })
        continue
      }

      if (checkRows.length === 0) continue

      const canMapPosition = bodyOffset >= 0
      const bodyOffsetInFile = canMapPosition
        ? mapStrippedToOriginal(removals, stmt.stmtStart + bodyOffset)
        : -1

      const diagnostics: SqlDiagnostic[] = await Promise.all(
        checkRows.map(async (row) =>
          canMapPosition
            ? await extractPlpgsqlCheckDiagnostic(row, bodyOffsetInFile, prov.bodyText)
            : {
                message: row.message,
                code: row.sqlstate,
                severity: normalizeSeverity(row.level),
                hint: row.hint ?? undefined,
                detail: row.detail ?? undefined,
                range: null,
                original: { source: 'plpgsql-check' as const, row },
              },
        ),
      )

      const stmtStartOriginal = mapStrippedToOriginal(removals, stmt.stmtStart)
      const stmtEndOriginal = mapStrippedToOriginal(removals, stmt.stmtEnd)
      for (const diag of diagnostics) {
        if (diag.range === null) {
          diag.range = { start: stmtStartOriginal, end: stmtEndOriginal }
        }

        if (triggerOid !== null) {
          const trgProv = this.triggerProvenance.get(triggerOid)
          if (trgProv) {
            const trgResolved = this.resolveStatement(trgProv.migrationIndex, trgProv.statementHash)
            if (trgResolved) {
              const { file: trgFile, stmt: trgStmt } = trgResolved
              const trgStart = mapStrippedToOriginal(trgFile.removals, trgStmt.stmtStart)
              const trgEnd = mapStrippedToOriginal(trgFile.removals, trgStmt.stmtEnd)
              diag.relatedLocations = [
                {
                  range: { start: trgStart, end: trgEnd },
                  message: `trigger on table "${trgProv.relation}"`,
                },
              ]
            }
          }
        }
      }

      allDiagnostics.push(...diagnostics)
    }

    return allDiagnostics
  }

  /**
   * Validate a SQL function by re-issuing `pg_get_functiondef` with
   * `check_function_bodies=on`. The body is verbatim in both the re-issued
   * text and the original migration (verified by the AST comparison test
   * suite), so we can map the error position through the body offset.
   *
   * Position mapping:
   * - `err.position` is one more than the number of characters (not bytes)
   *   of the re-issued `defText` before the token; PostgreSQL transposes an
   *   error inside the body to the CREATE statement sent.
   * - `defBodyOffset` is the byte offset of the body within `defText`, and
   *   the characters before it are those of `defText`'s header.
   * - If the position lies past the header (error is in the body), we find
   *   the token that many characters into the body, as bytes of the body,
   *   and translate:
   *     `errorPosInStripped = prov.stmtStart + prov.bodyOffset + errorPosInBody`
   *     `errorPosInOriginal = mapStrippedToOriginal(removals, errorPosInStripped)`
   *   This works because the body text is identical in both texts.
   * - If the error is in the header (before the body), the re-issued text's
   *   header differs from the original migration's — we can't map. Fall back
   *   to the whole statement range.
   */
  private async validateSqlFunction(
    pg: PGlite,
    _oid: number,
    prov: FunctionProvenance,
  ): Promise<SqlDiagnostic[]> {
    // Resolve statement hash to current byte offsets.
    const resolved = this.resolveStatement(prov.migrationIndex, prov.statementHash)
    if (!resolved) {
      return [
        {
          message: `internal error: function provenance references a statement (hash ${prov.statementHash.slice(0, 12)}…) that does not exist in migration ${prov.migrationIndex}. This indicates a bug in the migration tracking pipeline.`,
          code: undefined,
          severity: 'error' as const,
          hint: undefined,
          detail: undefined,
          range: null,
          original: { source: 'internal' as const, error: new Error('unresolvable provenance') },
        },
      ]
    }
    const { file: migration, stmt } = resolved
    const { removals } = migration

    // Compute body offset within the statement.
    let bodyOffset: number
    if (stmt.kind === 'CreateFunctionStmt') {
      bodyOffset = getBodyOffsetFromAst(stmt.stmt, stmt.bytes, stmt.stmtStart)
      if (bodyOffset < 0) {
        bodyOffset = this.findBodyOffsetInStatement(stmt.bytes, prov.bodyText)
      }
    } else {
      bodyOffset = this.findBodyOffsetInStatement(stmt.bytes, prov.bodyText)
    }

    // Get the function definition (re-runnable CREATE OR REPLACE).
    const res = await pg.query<{ def: string }>(`SELECT pg_get_functiondef($1) AS def;`, [prov.oid])
    const defText = res.rows[0]!.def

    await pg.query('SAVEPOINT pgsid_sql_validate')
    try {
      await pg.query('SET LOCAL check_function_bodies TO on')
      await pg.exec(defText)
      await pg.query('ROLLBACK TO SAVEPOINT pgsid_sql_validate')
      await pg.query('SET LOCAL check_function_bodies TO off')
      return []
    } catch (err) {
      await pg.query('ROLLBACK TO SAVEPOINT pgsid_sql_validate')
      await pg.query('SET LOCAL check_function_bodies TO off')

      const defBytes = Buffer.from(defText, 'utf8')
      const defBodyOffset = this.findBodyOffsetInStatement(defBytes, prov.bodyText)

      // An error in the header has a position, too, but the header is not the migration's text,
      // so it has no range there.
      const diag = await extractExecDiagnostic(
        err,
        defBodyOffset >= 0
          ? Array.from(defBytes.subarray(0, defBodyOffset).toString('utf8')).length
          : 0,
        {
          stmtStrippedOffset: stmt.stmtStart + bodyOffset,
          removals,
          mapStrippedToOriginal,
          ...(defBodyOffset >= 0 && bodyOffset >= 0 ? { sql: prov.bodyText } : {}),
        },
      )

      if (diag.range === null) {
        diag.range = {
          start: mapStrippedToOriginal(removals, stmt.stmtStart),
          end: mapStrippedToOriginal(removals, stmt.stmtEnd),
        }
      }

      return [diag]
    }
  }
}

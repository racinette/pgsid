import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSql } from '../../../src/ast.js'
import { snapshotCatalog } from '../../../src/catalog/snapshot.js'
import { buildNullabilityCatalog } from '../../../src/query/catalog-adapter.js'
import { inferNullability, UnsupportedNodeError } from '../../../src/query/nullability-walk.js'
import type { NullabilityCatalog } from '../../../src/query/types.js'
import { splitPsql } from './pg-regress/split.js'
import { createReplaySession, type ReplaySession } from './pg-regress/replay-session.js'

// ---------------------------------------------------------------------------
// PostgreSQL's own regression suite as a borrowed corpus, read from the
// PostgreSQL tree PGlite builds from, under the PostgreSQL License. It reaches
// constructs no hand-written corpus does, and it asserts column lists and
// refusals, not nullability: most of its data loads through psql features
// this replay does not emulate, so its tables are near-empty.
//
// The files run as pg_regress runs them, minus psql: in parallel_schedule
// order, in one session that keeps the objects each file leaves, each file
// cut into psql-style units. Every statement is executed. Each SELECT or DML
// statement that succeeds is analysed against the catalog as it then stands,
// read again only after something may have changed it, under the session's
// search_path, and:
//
//   - a throw other than a refusal is a finding, listed by statement;
//   - refusals are counted and pinned by site and node type;
//   - the column list matches the one execution returned, by ordered name
//     where the walk names a column.
//
// Between files the session rolls back and discards its state, as a new
// pg_regress connection would start clean. psql metacommands are skipped as
// units, both branches of \if replay, and :'var' interpolation fails as an
// ordinary statement failure. Every statement runs in a killable worker: a
// statement the watchdog kills, or during which PGlite drops an exception,
// loses the instance, so the file is abandoned and counted, and the session
// reboots and runs test_setup again. A statement known to do that is skipped
// by name, with its reason.
//
// The census is pinned exactly, and by name wherever a name exists: the
// corpus is a fixed tree and the walk deterministic, so a moved count is an
// event to read, and a swap must not hide behind a stable total. Execution
// does not depend on the walk, so a change to the walk moves only the counts
// of what was analysed; a moved execution count means the replay changed.
//
// The replay is opt-in, since it reads the catalog after every change an
// analysis follows:
//
//   REGRESS_REPLAY=1 pnpm exec vitest run tests/unit/query/pg-regress.test.ts
//
// Each file's line on stderr gives the elapsed time, the file's statements,
// its slowest statement and its time in catalog reads; a lost instance or a
// failed catalog read is reported where it happens. REGRESS_REPORT=1 prints
// the census. REGRESS_LIMIT=<n> replays the first n scheduled files, under
// which the pins do not hold.
// ---------------------------------------------------------------------------

const REGRESS_DIR = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'pglite',
  'postgres-pglite',
  'src',
  'test',
  'regress',
)
const SQL_DIR = join(REGRESS_DIR, 'sql')

/** Files not replayed, each with its measured reason. */
const SKIP_FILES: Record<string, string> = {}

/**
 * Statements not sent, by file and line, each with its measured reason. A
 * statement during which PGlite drops an exception leaves the instance
 * unusable, so sending it would cost the rest of its file.
 */
const SKIP_STATEMENTS: Record<string, string> = {
  'opr_sanity.sql:555':
    'converts through every default conversion; PGlite lacks the helpers the conversions call and drops the exception',
  'copyencoding.sql:49':
    'client_encoding EUC_JP makes PGlite drop an exception converting every later statement',
  'json.sql:58': 'nesting exhausts the JavaScript stack before max_stack_depth stops it',
  'json.sql:59': 'nesting exhausts the JavaScript stack before max_stack_depth stops it',
  'jsonb.sql:56': 'nesting exhausts the JavaScript stack before max_stack_depth stops it',
  'jsonb.sql:57': 'nesting exhausts the JavaScript stack before max_stack_depth stops it',
  'stats.sql:879':
    'waits for statistics only a new connection would send, longer than the watchdog allows',
}

const ANALYZABLE_ROOTS = new Set([
  'SelectStmt',
  'InsertStmt',
  'UpdateStmt',
  'DeleteStmt',
  'MergeStmt',
])

/** Roots that cannot move the catalog, so they leave the snapshot clean. */
const CATALOG_INERT_ROOTS = new Set([
  ...ANALYZABLE_ROOTS,
  'TransactionStmt',
  'VariableShowStmt',
  'ExplainStmt',
  'PrepareStmt',
  'ExecuteStmt',
  'DeallocateStmt',
  'ListenStmt',
  'NotifyStmt',
  'UnlistenStmt',
  'CheckPointStmt',
  'LockStmt',
  'FetchStmt',
  'ClosePortalStmt',
  'DeclareCursorStmt',
  'CopyStmt',
  'VacuumStmt',
  'ClusterStmt',
  'ReindexStmt',
])

function scheduledOrder(): string[] {
  const schedule = readFileSync(join(REGRESS_DIR, 'parallel_schedule'), 'utf8')
  const ordered: string[] = []
  for (const line of schedule.split('\n')) {
    const m = /^test:\s+(.*)$/.exec(line.trim())
    if (!m) continue
    for (const name of m[1]!.split(/\s+/)) {
      if (name) ordered.push(`${name}.sql`)
    }
  }
  const all = readdirSync(SQL_DIR).filter((f) => f.endsWith('.sql'))
  const scheduled = new Set(ordered)
  return [...ordered.filter((f) => all.includes(f)), ...all.filter((f) => !scheduled.has(f)).sort()]
}

describe.runIf(existsSync(SQL_DIR) && !!process.env.REGRESS_REPLAY)(
  'PostgreSQL regression corpus (shape and refusal replay)',
  () => {
    const tally = {
      files: 0,
      replayed: 0,
      skippedByName: 0,
      abortedFiles: 0,
      statements: 0,
      metacommands: 0,
      copyDataBlocks: 0,
      executedOk: 0,
      executedFailed: 0,
      analyzableOk: 0,
      parseFailedButExecuted: 0,
      analyzed: 0,
      refused: 0,
      engineErrors: 0,
      shapeMismatches: 0,
      nameMismatchColumns: 0,
      snapshots: 0,
      watchdogKills: 0,
      poisonedFiles: 0,
      copyStdinSkipped: 0,
      skippedStatements: 0,
    }
    const skippedStatementKeys = new Set<string>()
    const snapshotFailures = new Map<string, { first: string; count: number }>()
    const refusalKeys = new Map<string, number>()
    const engineErrors: string[] = []
    const shapeMismatches: string[] = []
    const nameMismatchKeys = new Map<string, number>()
    const abortedAt: string[] = []
    const poisonedAt: string[] = []
    let session: ReplaySession

    beforeAll(async () => {
      session = await createReplaySession()
      const limit = process.env.REGRESS_LIMIT ? Number(process.env.REGRESS_LIMIT) : Infinity

      const setupSql = readFileSync(join(SQL_DIR, 'test_setup.sql'), 'utf8')
      const runSetup = async (): Promise<void> => {
        for (const unit of splitPsql(setupSql)) {
          if (unit.kind !== 'statement') continue
          await session.query(unit.text)
        }
      }
      await runSetup()

      // The poison canary. An instance that PGlite left in a state PostgreSQL
      // never cleaned up answers plain SELECTs and lies: empty field lists,
      // ERRORDATA_STACK_SIZE errors, zero rows from constants. A lying backend
      // would feed the shape oracle fabricated mismatches, so any anomaly is
      // adjudicated by this probe before it is allowed to mean anything.
      const healthy = async (): Promise<boolean> => {
        const r = await session.query('SELECT 641 AS canary')
        return (
          r.ok === true &&
          (r.fields ?? []).length === 1 &&
          r.fields![0] === 'canary' &&
          (r.rows ?? []).length === 1
        )
      }

      const files = scheduledOrder().filter((f) => f !== 'test_setup.sql')
      tally.files = files.length

      const startedAt = Date.now()
      const progress = (line: string): void => {
        const seconds = Math.round((Date.now() - startedAt) / 1000)
        const clock = `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`
        process.stderr.write(`pg-regress ${clock} ${line}\n`)
      }
      const oneLine = (sql: string): string => sql.replace(/\s+/g, ' ').slice(0, 100)

      let catalog: NullabilityCatalog | null = null
      let catalogDirty = true
      let snapshotMs = 0

      let failedSnapshots = 0
      const refreshCatalog = async (where: string): Promise<NullabilityCatalog | null> => {
        if (catalog && !catalogDirty) return catalog
        const snapshotStartedAt = Date.now()
        const shim = session.asPGlite()
        // The corpus tunes the planner for its own queries, such as turning
        // index scans off; under those settings the snapshot's catalog queries
        // can outlast the watchdog. They run under the defaults, and the
        // session gets its settings back afterwards.
        let tuned: { name: string; setting: string }[] = []
        // Inside a transaction the file left open, a failing catalog query
        // would abort the file's transaction; the savepoint keeps the snapshot
        // from changing anything the file sees.
        const inTransaction = await shim.exec('SAVEPOINT pgsid_replay_snapshot').then(
          () => true,
          () => false,
        )
        try {
          tuned = (
            await shim.query<{ name: string; setting: string }>(
              `SELECT name, setting, set_config(name, reset_val, false) FROM pg_settings
               WHERE category LIKE 'Query Tuning%' AND source = 'session'`,
            )
          ).rows
          const snapshot = await snapshotCatalog(shim)
          const path = await session.query('SHOW search_path')
          const raw = String(
            (path.rows?.[0] as Record<string, unknown> | undefined)?.['search_path'] ?? 'public',
          )
          const searchPath = raw
            .split(',')
            .map((s) => s.trim().replace(/^"|"$/g, ''))
            .filter((s) => s.length > 0 && s !== '$user')
          catalog = await buildNullabilityCatalog(snapshot, {
            searchPath: searchPath.length > 0 ? searchPath : ['public'],
          })
          tally.snapshots++
          catalogDirty = false
          if (process.env.REGRESS_TRACE_FILE) {
            console.error(
              `SNAP raw_path=${JSON.stringify(raw)} parsed=${JSON.stringify(searchPath)} ` +
                `ct(rngfunc2)=${JSON.stringify(catalog.resolveCompositeType(undefined, 'rngfunc2'))} ` +
                `tbl(rngfunc2)=${JSON.stringify(catalog.resolveTable(undefined, 'rngfunc2')?.columns)}`,
            )
          }
          return catalog
        } catch (error) {
          // Analysis waits for the next snapshot that succeeds; the failure is
          // a finding, reported once per message.
          const message = (error as Error).message
          failedSnapshots++
          const failure = snapshotFailures.get(message) ?? { first: where, count: 0 }
          if (!failure.count) progress(`catalog snapshot failed at ${where}: ${message}`)
          failure.count++
          snapshotFailures.set(message, failure)
          return null
        } finally {
          if (inTransaction)
            await shim.exec(
              'ROLLBACK TO SAVEPOINT pgsid_replay_snapshot; RELEASE SAVEPOINT pgsid_replay_snapshot',
            )
          for (const { name, setting } of tuned) {
            await shim
              .query('SELECT set_config($1, $2, false)', [name, setting])
              .catch(() => undefined)
          }
          snapshotMs += Date.now() - snapshotStartedAt
        }
      }

      // Every way the instance is lost ends the same: the accumulated database
      // is gone, so the file is abandoned and the next one starts fresh.
      const abandon = async (reason: string, where: string, sql: string): Promise<void> => {
        progress(`${reason} at ${where}${sql ? `: ${oneLine(sql)}` : ''}`)
        await session.reboot()
        await runSetup()
        catalogDirty = true
      }

      let replayedCount = 0
      for (const [index, file] of files.entries()) {
        if (replayedCount >= limit) break
        if (SKIP_FILES[file]) {
          tally.skippedByName++
          continue
        }
        replayedCount++
        tally.replayed++
        const fileStartedAt = Date.now()
        let fileStatements = 0
        let slowest = { ms: -1, line: 0 }
        const snapshotsBefore = { count: tally.snapshots, failed: failedSnapshots, ms: snapshotMs }
        const source = readFileSync(join(SQL_DIR, file), 'utf8')
        const units = splitPsql(source)
        let aborted = false

        for (const unit of units) {
          if (unit.kind === 'metacommand') {
            tally.metacommands++
            continue
          }
          if (unit.kind === 'copy-data') {
            tally.copyDataBlocks++
            continue
          }
          tally.statements++

          // COPY from the client crashes PGlite's extended protocol outright or
          // waits forever for data. PostgreSQL reads from the client for FROM
          // STDOUT as well as FROM STDIN. The splitter already consumed the
          // inline data; the statement is not sent, the table stays empty,
          // and the skip is counted rather than silent.
          if (/\bfrom\s+std(?:in|out)\b/i.test(unit.text)) {
            tally.copyStdinSkipped++
            continue
          }
          if (SKIP_STATEMENTS[`${file}:${unit.line}`]) {
            tally.skippedStatements++
            skippedStatementKeys.add(`${file}:${unit.line}`)
            continue
          }

          const killsBefore = session.killedSql.length
          const sentAt = Date.now()
          const result = await session.query(unit.text)
          fileStatements++
          if (Date.now() - sentAt > slowest.ms)
            slowest = { ms: Date.now() - sentAt, line: unit.line }
          if (session.killedSql.length > killsBefore) {
            tally.watchdogKills++
            tally.abortedFiles++
            abortedAt.push(`${file}:${unit.line}`)
            aborted = true
            await abandon('watchdog kill', `${file}:${unit.line}`, unit.text)
            break
          }
          if (result.dropped) {
            tally.poisonedFiles++
            poisonedAt.push(`${file}:${unit.line}`)
            aborted = true
            await abandon(`PGlite dropped "${result.dropped}"`, `${file}:${unit.line}`, unit.text)
            break
          }
          if (!result.ok) {
            if (result.error === 'replay worker exited before answering') {
              // A WASM abort, the crash class poison-hunt records.
              tally.abortedFiles++
              abortedAt.push(`${file}:${unit.line} (worker exit)`)
              aborted = true
              await abandon('worker exit', `${file}:${unit.line}`, unit.text)
              break
            }
            tally.executedFailed++
            if (process.env.REGRESS_TRACE_FILE === file) {
              console.error(
                `TRACE ${file}:${unit.line} FAIL ${result.error?.slice(0, 60)} :: ${unit.text.replace(/\s+/g, ' ').slice(0, 60)}`,
              )
            }
            if (result.error?.includes('ERRORDATA_STACK_SIZE') && !(await healthy())) {
              tally.poisonedFiles++
              poisonedAt.push(`${file}:${unit.line}`)
              aborted = true
              await abandon('error stack overflow', `${file}:${unit.line}`, unit.text)
              break
            }
            continue
          }
          tally.executedOk++
          if (process.env.REGRESS_TRACE_FILE === file) {
            console.error(
              `TRACE ${file}:${unit.line} ok fields=${JSON.stringify(result.fields)} :: ${unit.text.replace(/\s+/g, ' ').slice(0, 60)}`,
            )
          }

          let stmt
          let root = ''
          try {
            const parsed = await parseSql(unit.text)
            stmt = parsed.stmts?.[0]?.stmt
            root = stmt ? (Object.keys(stmt as object)[0] ?? '') : ''
          } catch {
            tally.parseFailedButExecuted++
          }

          const intoSelect =
            root === 'SelectStmt' &&
            !!(stmt as { SelectStmt?: { intoClause?: unknown } } | undefined)?.SelectStmt
              ?.intoClause
          const setsSearchPath =
            root === 'VariableSetStmt' &&
            (stmt as { VariableSetStmt?: { name?: string } } | undefined)?.VariableSetStmt?.name ===
              'search_path'
          if (!root || !CATALOG_INERT_ROOTS.has(root) || intoSelect || setsSearchPath) {
            catalogDirty = true
          }

          if (!stmt || !ANALYZABLE_ROOTS.has(root) || intoSelect) continue
          tally.analyzableOk++

          const killsBeforeSnapshot = session.killedSql.length
          const droppedBeforeSnapshot = session.droppedAt.length
          const generationBeforeSnapshot = session.generation
          const cat = await refreshCatalog(`${file}:${unit.line}`)
          const droppedInSnapshot = session.droppedAt[droppedBeforeSnapshot]
          if (droppedInSnapshot) {
            tally.poisonedFiles++
            poisonedAt.push(`${file}:${unit.line} (catalog snapshot)`)
            aborted = true
            await abandon(
              `PGlite dropped "${droppedInSnapshot.error}" in a catalog snapshot`,
              `${file}:${unit.line}`,
              droppedInSnapshot.sql,
            )
            break
          }
          if (session.generation !== generationBeforeSnapshot) {
            const killed = session.killedSql.length > killsBeforeSnapshot
            if (killed) tally.watchdogKills++
            tally.abortedFiles++
            abortedAt.push(`${file}:${unit.line} (catalog snapshot)`)
            aborted = true
            await abandon(
              killed ? 'watchdog kill in a catalog snapshot' : 'worker exit in a catalog snapshot',
              `${file}:${unit.line}`,
              session.killedSql.at(-1) ?? '',
            )
            break
          }
          if (!cat) continue

          let claims
          try {
            claims = await inferNullability(stmt, cat)
            tally.analyzed++
          } catch (e) {
            if (e instanceof UnsupportedNodeError) {
              tally.refused++
              const key = `${e.site}:${e.nodeType}`
              refusalKeys.set(key, (refusalKeys.get(key) ?? 0) + 1)
            } else {
              tally.engineErrors++
              if (engineErrors.length < 40) {
                engineErrors.push(
                  `${file}:${unit.line}: ${(e as Error).message.slice(0, 120)} :: ${unit.text
                    .replace(/\s+/g, ' ')
                    .slice(0, 100)}`,
                )
              }
            }
            continue
          }

          const fields = result.fields ?? []
          if (fields.length === 0 && claims.length === 0) continue
          if (fields.length === 0 && claims.length > 0 && !(await healthy())) {
            // The backend is lying, not disagreeing.
            tally.poisonedFiles++
            poisonedAt.push(`${file}:${unit.line}`)
            aborted = true
            await abandon('no fields from a live statement', `${file}:${unit.line}`, unit.text)
            break
          }
          if (fields.length !== claims.length) {
            tally.shapeMismatches++
            if (shapeMismatches.length < 40) {
              shapeMismatches.push(
                `${file}:${unit.line}: engine=${claims.length} pg=${fields.length} :: ` +
                  unit.text.replace(/\s+/g, ' ').slice(0, 110),
              )
            }
            continue
          }
          for (let i = 0; i < fields.length; i++) {
            const en = claims[i]!.name
            if (en !== '' && en !== fields[i]) {
              tally.nameMismatchColumns++
              const key = `${file}:${unit.line}#${i} engine=${en} pg=${fields[i]}`
              nameMismatchKeys.set(key, (nameMismatchKeys.get(key) ?? 0) + 1)
            }
          }
        }
        progress(
          `[${index + 1}/${files.length}] ${file}: ${fileStatements} statements in ` +
            `${((Date.now() - fileStartedAt) / 1000).toFixed(1)}s, slowest line ${slowest.line} ` +
            `${slowest.ms}ms, ${tally.snapshots - snapshotsBefore.count} snapshots` +
            (failedSnapshots > snapshotsBefore.failed
              ? ` (${failedSnapshots - snapshotsBefore.failed} failed)`
              : '') +
            ` in ` +
            `${((snapshotMs - snapshotsBefore.ms) / 1000).toFixed(1)}s${aborted ? ', abandoned' : ''}`,
        )
        if (aborted) continue
        // pg_regress runs every file on ITS OWN CONNECTION, and the replay runs
        // one session — so session state leaked across files until this reset:
        // temp.sql leaves `search_path = pg_temp`, after which every later
        // file's unqualified DDL lands in the TEMP schema, invisible to the
        // snapshot while PostgreSQL resolves it fine (measured: the rangefuncs
        // shape mismatches, and a large slice of the unresolvable-relation
        // refusals, were exactly this). ROLLBACK closes any transaction a file
        // left open (a fresh connection would have discarded it); DISCARD ALL
        // resets GUCs, temp objects and plans — the closest one session gets
        // to a new connection.
        await session.exec('ROLLBACK')
        await session.exec('DISCARD ALL')
        catalogDirty = true
        if (!(await healthy())) {
          // Poison that never surfaced as an anomaly mid-file must not leak
          // into the next file's replay.
          tally.poisonedFiles++
          poisonedAt.push(`${file} (end of file)`)
          await abandon('unhealthy after the file', file, '')
        }
      }
    }, 10_800_000)

    afterAll(async () => {
      await session.close()
      console.log(`\npg-regress replay: ${JSON.stringify(tally, null, 1)}`)
      if (process.env.REGRESS_REPORT) {
        console.log(
          `refusals:\n  ${[...refusalKeys.entries()]
            .sort()
            .map(([k, n]) => `${k} ×${n}`)
            .join('\n  ')}`,
        )
        console.log(`engine errors:\n  ${engineErrors.join('\n  ')}`)
        console.log(`shape mismatches:\n  ${shapeMismatches.join('\n  ')}`)
        console.log(`aborted at:\n  ${abortedAt.join('\n  ')}`)
        console.log(`poisoned at:\n  ${poisonedAt.join('\n  ')}`)
        console.log(`name mismatches:\n  ${[...nameMismatchKeys.keys()].slice(0, 60).join('\n  ')}`)
      }
    })

    it('holds the census pins', () => {
      if (process.env.REGRESS_LIMIT) return // development knob; pins need the full corpus
      expect(tally).toEqual(PINS)
    })

    it('skips only statements that exist', () => {
      if (process.env.REGRESS_LIMIT) return
      expect([...skippedStatementKeys].sort()).toEqual(Object.keys(SKIP_STATEMENTS).sort())
    })

    it('every catalog snapshot succeeds', () => {
      expect(Object.fromEntries(snapshotFailures)).toEqual({})
    })

    it('no engine crash on any accepted statement', () => {
      expect(engineErrors).toEqual([])
    })

    it('refusals are pinned by name', () => {
      if (process.env.REGRESS_LIMIT) return
      expect(Object.fromEntries([...refusalKeys.entries()].sort())).toEqual(REFUSAL_PINS)
    })

    it('shape mismatches are triaged by name', () => {
      if (process.env.REGRESS_LIMIT) return
      expect(shapeMismatches.sort()).toEqual(SHAPE_MISMATCH_PINS)
    })

    it('name mismatches are triaged by name', () => {
      if (process.env.REGRESS_LIMIT) return
      expect([...nameMismatchKeys.keys()].sort()).toEqual(NAME_MISMATCH_PINS)
    })
  },
)

// ---------------------------------------------------------------------------
// Standing triage of the pins:
//
//   - Most refusals are an unresolvable relation: system catalogs,
//     information_schema and temporary tables lie outside the schemas the
//     catalog read captures, so a statement over one refuses. The rest are
//     unnest element types the walk does not derive and a star over a
//     subquery's composite column.
//   - The shape mismatches are rangefuncs' functions returning a temporary
//     table's row type. The type name resolves to nothing in the captured
//     catalog, so the call falls to one column: an unresolvable type name
//     cannot be told scalar from composite, and refusing every function of an
//     unknown type would refuse ordinary extension scalars.
//   - The name mismatches are a temporary table shadowing a permanent one of
//     the same name; the walk resolves the only one its catalog holds.
//   - The runtime counts (abandoned files, dropped exceptions, watchdog kills)
//     are pinned with the rest, so a change in PGlite shows.
// ---------------------------------------------------------------------------
const PINS = {
  files: 232,
  replayed: 232,
  skippedByName: 0,
  skippedStatements: 7,
  abortedFiles: 0,
  statements: 49631,
  metacommands: 1425,
  copyDataBlocks: 190,
  executedOk: 34173,
  executedFailed: 15259,
  analyzableOk: 18280,
  parseFailedButExecuted: 0,
  analyzed: 16472,
  refused: 1808,
  engineErrors: 0,
  shapeMismatches: 5,
  nameMismatchColumns: 10,
  snapshots: 3059,
  watchdogKills: 0,
  poisonedFiles: 0,
  copyStdinSkipped: 192,
}

const REFUSAL_PINS: Record<string, number> = {
  'composite-star:ColumnRef': 1,
  'from-item:unnest of an argument whose element type is not derivable (A_ArrayExpr)': 2,
  'from-item:unnest of an argument whose element type is not derivable (A_Indirection)': 2,
  'from-item:unnest of an argument whose element type is not derivable (ColumnRef)': 1,
  'from-item:unnest of an argument whose element type is not derivable (JsonFuncExpr)': 1,
  'from-item:unresolvable relation abbrev_abort_uuids': 20,
  'from-item:unresolvable relation arr_pk_tbl': 2,
  'from-item:unresolvable relation arr_tbl': 2,
  'from-item:unresolvable relation arraggtest': 5,
  'from-item:unresolvable relation arrtest1': 15,
  'from-item:unresolvable relation arrtest_s': 7,
  'from-item:unresolvable relation articles': 4,
  'from-item:unresolvable relation attmp_new': 2,
  'from-item:unresolvable relation bar': 2,
  'from-item:unresolvable relation bitwise_test': 2,
  'from-item:unresolvable relation bool_test': 6,
  'from-item:unresolvable relation box_temp': 12,
  'from-item:unresolvable relation btree_bpchar': 4,
  'from-item:unresolvable relation bug6051': 3,
  'from-item:unresolvable relation bug6051_2': 1,
  'from-item:unresolvable relation bug6051_3': 1,
  'from-item:unresolvable relation child': 4,
  'from-item:unresolvable relation clstr_temp': 1,
  'from-item:unresolvable relation combocidtest': 11,
  'from-item:unresolvable relation compos': 1,
  'from-item:unresolvable relation copy_default': 6,
  'from-item:unresolvable relation copytest': 2,
  'from-item:unresolvable relation copytest2': 2,
  'from-item:unresolvable relation datetimes': 25,
  'from-item:unresolvable relation defc': 3,
  'from-item:unresolvable relation department': 7,
  'from-item:unresolvable relation dest': 3,
  'from-item:unresolvable relation disttable': 4,
  'from-item:unresolvable relation duplicates': 1,
  'from-item:unresolvable relation empsalary': 40,
  'from-item:unresolvable relation exists_tbl': 1,
  'from-item:unresolvable relation filenode_mapping': 1,
  'from-item:unresolvable relation float_table': 1,
  'from-item:unresolvable relation foo': 72,
  'from-item:unresolvable relation foochild': 4,
  'from-item:unresolvable relation forc_test': 2,
  'from-item:unresolvable relation forcetest': 5,
  'from-item:unresolvable relation fullname': 8,
  'from-item:unresolvable relation gcircle_tbl': 4,
  'from-item:unresolvable relation gist_ios_tupdesc': 1,
  'from-item:unresolvable relation gpolygon_tbl': 4,
  'from-item:unresolvable relation graph': 7,
  'from-item:unresolvable relation graph0': 4,
  'from-item:unresolvable relation gstest1': 12,
  'from-item:unresolvable relation gstest2': 21,
  'from-item:unresolvable relation gstest3': 4,
  'from-item:unresolvable relation gstest4': 3,
  'from-item:unresolvable relation gstest5': 2,
  'from-item:unresolvable relation gstest_empty': 9,
  'from-item:unresolvable relation i_table': 3,
  'from-item:unresolvable relation id_alw1': 1,
  'from-item:unresolvable relation id_alw2': 1,
  'from-item:unresolvable relation id_alw3': 1,
  'from-item:unresolvable relation id_alw3_view': 1,
  'from-item:unresolvable relation id_alw4': 1,
  'from-item:unresolvable relation information_schema.check_constraints': 2,
  'from-item:unresolvable relation information_schema.column_column_usage': 2,
  'from-item:unresolvable relation information_schema.column_domain_usage': 1,
  'from-item:unresolvable relation information_schema.columns': 20,
  'from-item:unresolvable relation information_schema.domain_constraints': 1,
  'from-item:unresolvable relation information_schema.domains': 1,
  'from-item:unresolvable relation information_schema.foreign_data_wrapper_options': 1,
  'from-item:unresolvable relation information_schema.foreign_data_wrappers': 1,
  'from-item:unresolvable relation information_schema.foreign_server_options': 1,
  'from-item:unresolvable relation information_schema.foreign_servers': 1,
  'from-item:unresolvable relation information_schema.foreign_table_options': 1,
  'from-item:unresolvable relation information_schema.foreign_tables': 1,
  'from-item:unresolvable relation information_schema.parameters': 1,
  'from-item:unresolvable relation information_schema.role_usage_grants': 2,
  'from-item:unresolvable relation information_schema.routine_column_usage': 1,
  'from-item:unresolvable relation information_schema.routine_routine_usage': 1,
  'from-item:unresolvable relation information_schema.routine_sequence_usage': 1,
  'from-item:unresolvable relation information_schema.routine_table_usage': 1,
  'from-item:unresolvable relation information_schema.sequences': 3,
  'from-item:unresolvable relation information_schema.table_privileges': 1,
  'from-item:unresolvable relation information_schema.tables': 14,
  'from-item:unresolvable relation information_schema.triggers': 2,
  'from-item:unresolvable relation information_schema.usage_privileges': 2,
  'from-item:unresolvable relation information_schema.user_mapping_options': 3,
  'from-item:unresolvable relation information_schema.user_mappings': 1,
  'from-item:unresolvable relation information_schema.views': 26,
  'from-item:unresolvable relation inh_temp_parent': 1,
  'from-item:unresolvable relation interval_tbl_of': 3,
  'from-item:unresolvable relation joinview': 5,
  'from-item:unresolvable relation jsbpoptest': 1,
  'from-item:unresolvable relation json_tab': 1,
  'from-item:unresolvable relation json_table_test': 4,
  'from-item:unresolvable relation jsonb_table_test': 1,
  'from-item:unresolvable relation jsonpaths': 1,
  'from-item:unresolvable relation jspoptest': 1,
  'from-item:unresolvable relation nestjsonb': 6,
  'from-item:unresolvable relation nocols': 1,
  'from-item:unresolvable relation node': 2,
  'from-item:unresolvable relation notinouter': 1,
  'from-item:unresolvable relation nt3': 1,
  'from-item:unresolvable relation numeric_table': 1,
  'from-item:unresolvable relation numerics': 15,
  'from-item:unresolvable relation old_cluster_info': 1,
  'from-item:unresolvable relation op': 1,
  'from-item:unresolvable relation outer_7597': 1,
  'from-item:unresolvable relation outer_text': 1,
  'from-item:unresolvable relation p': 2,
  'from-item:unresolvable relation parent': 12,
  'from-item:unresolvable relation pdt': 4,
  'from-item:unresolvable relation pendtest': 5,
  'from-item:unresolvable relation people': 5,
  'from-item:unresolvable relation pg_aggregate': 15,
  'from-item:unresolvable relation pg_am': 8,
  'from-item:unresolvable relation pg_amop': 7,
  'from-item:unresolvable relation pg_amproc': 3,
  'from-item:unresolvable relation pg_attrdef': 1,
  'from-item:unresolvable relation pg_attribute': 15,
  'from-item:unresolvable relation pg_available_extension_versions': 1,
  'from-item:unresolvable relation pg_available_extensions': 1,
  'from-item:unresolvable relation pg_cast': 6,
  'from-item:unresolvable relation pg_catalog.pg_class': 1,
  'from-item:unresolvable relation pg_catalog.pg_constraint': 1,
  'from-item:unresolvable relation pg_catalog.pg_operator': 4,
  'from-item:unresolvable relation pg_catalog.pg_proc': 1,
  'from-item:unresolvable relation pg_catalog.pg_stats': 1,
  'from-item:unresolvable relation pg_catalog.pg_tablespace': 5,
  'from-item:unresolvable relation pg_class': 240,
  'from-item:unresolvable relation pg_collation': 9,
  'from-item:unresolvable relation pg_constraint': 78,
  'from-item:unresolvable relation pg_conversion': 1,
  'from-item:unresolvable relation pg_cursors': 12,
  'from-item:unresolvable relation pg_default_acl': 2,
  'from-item:unresolvable relation pg_depend': 13,
  'from-item:unresolvable relation pg_description': 6,
  'from-item:unresolvable relation pg_enum': 9,
  'from-item:unresolvable relation pg_event_trigger': 1,
  'from-item:unresolvable relation pg_foreign_data_wrapper': 3,
  'from-item:unresolvable relation pg_foreign_server': 3,
  'from-item:unresolvable relation pg_index': 43,
  'from-item:unresolvable relation pg_indexes': 17,
  'from-item:unresolvable relation pg_inherits': 1,
  'from-item:unresolvable relation pg_init_privs': 1,
  'from-item:unresolvable relation pg_largeobject_metadata': 3,
  'from-item:unresolvable relation pg_locks': 27,
  'from-item:unresolvable relation pg_namespace': 2,
  'from-item:unresolvable relation pg_opclass': 4,
  'from-item:unresolvable relation pg_operator': 32,
  'from-item:unresolvable relation pg_opfamily': 2,
  'from-item:unresolvable relation pg_policies': 2,
  'from-item:unresolvable relation pg_policy': 2,
  'from-item:unresolvable relation pg_prepared_statements': 16,
  'from-item:unresolvable relation pg_prepared_xacts': 11,
  'from-item:unresolvable relation pg_proc': 71,
  'from-item:unresolvable relation pg_publication': 2,
  'from-item:unresolvable relation pg_publication_tables': 7,
  'from-item:unresolvable relation pg_range': 6,
  'from-item:unresolvable relation pg_rewrite': 1,
  'from-item:unresolvable relation pg_roles': 6,
  'from-item:unresolvable relation pg_rules': 6,
  'from-item:unresolvable relation pg_sequence': 1,
  'from-item:unresolvable relation pg_sequences': 1,
  'from-item:unresolvable relation pg_settings': 1,
  'from-item:unresolvable relation pg_shdepend': 1,
  'from-item:unresolvable relation pg_stat_activity': 2,
  'from-item:unresolvable relation pg_stat_all_tables': 8,
  'from-item:unresolvable relation pg_stat_io': 1,
  'from-item:unresolvable relation pg_stat_slru': 1,
  'from-item:unresolvable relation pg_stat_subscription_stats': 2,
  'from-item:unresolvable relation pg_stat_user_tables': 8,
  'from-item:unresolvable relation pg_stat_wal': 1,
  'from-item:unresolvable relation pg_stat_wal_receiver': 1,
  'from-item:unresolvable relation pg_statio_user_tables': 1,
  'from-item:unresolvable relation pg_statistic': 6,
  'from-item:unresolvable relation pg_statistic_ext': 10,
  'from-item:unresolvable relation pg_stats': 35,
  'from-item:unresolvable relation pg_stats_ext': 4,
  'from-item:unresolvable relation pg_stats_ext_exprs': 2,
  'from-item:unresolvable relation pg_subscription': 1,
  'from-item:unresolvable relation pg_tablespace': 3,
  'from-item:unresolvable relation pg_timezone_abbrevs': 4,
  'from-item:unresolvable relation pg_timezone_names': 1,
  'from-item:unresolvable relation pg_trigger': 31,
  'from-item:unresolvable relation pg_ts_config': 2,
  'from-item:unresolvable relation pg_ts_config_map': 1,
  'from-item:unresolvable relation pg_ts_dict': 4,
  'from-item:unresolvable relation pg_ts_parser': 2,
  'from-item:unresolvable relation pg_ts_template': 2,
  'from-item:unresolvable relation pg_type': 58,
  'from-item:unresolvable relation pg_views': 7,
  'from-item:unresolvable relation pg_wait_events': 1,
  'from-item:unresolvable relation phrase_index_test': 1,
  'from-item:unresolvable relation point_gist_tbl': 6,
  'from-item:unresolvable relation products': 2,
  'from-item:unresolvable relation prtx1': 2,
  'from-item:unresolvable relation pxtest3': 1,
  'from-item:unresolvable relation quad_box_tbl_ord_idx1': 1,
  'from-item:unresolvable relation quad_box_tbl_ord_idx2': 1,
  'from-item:unresolvable relation quad_point_tbl_ord_seq1': 3,
  'from-item:unresolvable relation quad_point_tbl_ord_seq2': 2,
  'from-item:unresolvable relation quad_point_tbl_ord_seq3': 2,
  'from-item:unresolvable relation quad_poly_tbl_ord_seq2': 1,
  'from-item:unresolvable relation quadtable': 3,
  'from-item:unresolvable relation reindex_temp_before': 1,
  'from-item:unresolvable relation rescan_bhs': 1,
  'from-item:unresolvable relation rows': 5,
  'from-item:unresolvable relation self_ref_trigger': 2,
  'from-item:unresolvable relation selfref': 2,
  'from-item:unresolvable relation shipped_view': 2,
  'from-item:unresolvable relation skip_fetch': 1,
  'from-item:unresolvable relation snapshot_test': 8,
  'from-item:unresolvable relation sometable': 1,
  'from-item:unresolvable relation t': 28,
  'from-item:unresolvable relation t1': 19,
  'from-item:unresolvable relation t1_1': 1,
  'from-item:unresolvable relation t1_2': 1,
  'from-item:unresolvable relation t3': 3,
  'from-item:unresolvable relation t_append': 1,
  'from-item:unresolvable relation t_gin_test_tbl': 9,
  'from-item:unresolvable relation t_having': 3,
  'from-item:unresolvable relation t_opf': 1,
  'from-item:unresolvable relation tasks': 5,
  'from-item:unresolvable relation tbl_ra': 1,
  'from-item:unresolvable relation tbl_rs': 1,
  'from-item:unresolvable relation tc': 1,
  'from-item:unresolvable relation temp_inh_oncommit_test': 1,
  'from-item:unresolvable relation temp_parted_oncommit': 1,
  'from-item:unresolvable relation temp_parted_oncommit_test': 1,
  'from-item:unresolvable relation temptest': 9,
  'from-item:unresolvable relation temptest1': 1,
  'from-item:unresolvable relation temptest2': 1,
  'from-item:unresolvable relation test_json': 20,
  'from-item:unresolvable relation test_jsonb': 24,
  'from-item:unresolvable relation test_jsonb_subscript': 28,
  'from-item:unresolvable relation test_last_scan': 5,
  'from-item:unresolvable relation test_table': 1,
  'from-item:unresolvable relation test_temp': 4,
  'from-item:unresolvable relation testnull': 1,
  'from-item:unresolvable relation text_support_test': 1,
  'from-item:unresolvable relation tmptz': 1,
  'from-item:unresolvable relation tree': 3,
  'from-item:unresolvable relation tt': 6,
  'from-item:unresolvable relation tt1': 1,
  'from-item:unresolvable relation tt2': 1,
  'from-item:unresolvable relation tt4': 1,
  'from-item:unresolvable relation tt5': 1,
  'from-item:unresolvable relation tt_log': 1,
  'from-item:unresolvable relation twophase_tab': 1,
  'from-item:unresolvable relation u1': 5,
  'from-item:unresolvable relation uctest': 21,
  'from-item:unresolvable relation upsert': 1,
  'from-item:unresolvable relation usersview': 2,
  'from-item:unresolvable relation v_cycle1': 1,
  'from-item:unresolvable relation v_cycle2': 1,
  'from-item:unresolvable relation v_search': 1,
  'from-item:unresolvable relation v_window': 6,
  'from-item:unresolvable relation view_a': 4,
  'from-item:unresolvable relation voo': 6,
  'from-item:unresolvable relation vsubdepartment': 1,
  'from-item:unresolvable relation vw_ord': 5,
  'from-item:unresolvable relation vw_rngfunc': 1,
  'from-item:unresolvable relation with_test': 1,
  'from-item:unresolvable relation x': 11,
  'from-item:unresolvable relation y': 32,
  'from-item:unresolvable relation yy': 3,
  'from-item:unresolvable relation zt2': 2,
  'statement:DO INSTEAD rule (ON DELETE) on european_city_view': 1,
  'statement:DO INSTEAD rule (ON INSERT) on european_city_view': 1,
  'statement:DO INSTEAD rule (ON INSERT) on hats': 6,
  'statement:DO INSTEAD rule (ON UPDATE) on european_city_view': 1,
}

const SHAPE_MISMATCH_PINS: string[] = [
  'rangefuncs.sql:664: engine=1 pg=5 :: SELECT * FROM get_first_user();',
  'rangefuncs.sql:671: engine=1 pg=5 :: SELECT * FROM get_users();',
  'rangefuncs.sql:672: engine=2 pg=6 :: SELECT * FROM get_users() WITH ORDINALITY;',
  'rangefuncs.sql:675: engine=3 pg=7 :: SELECT * FROM ROWS FROM(generate_series(10,11), get_users()) WITH ORDINALITY;',
  'rangefuncs.sql:676: engine=3 pg=7 :: SELECT * FROM ROWS FROM(get_users(), generate_series(10,11)) WITH ORDINALITY;',
]

const NAME_MISMATCH_PINS: string[] = [
  'join.sql:2420#0 engine=aa pg=id',
  'join.sql:2420#1 engine=bb pg=a_id',
  'join.sql:2420#2 engine=aa pg=id',
  'join.sql:2421#0 engine=aa pg=id',
  'join.sql:2421#1 engine=bb pg=a_id',
  'join.sql:988#0 engine=aa pg=i',
  'join.sql:988#1 engine=aa pg=x',
  'join.sql:988#2 engine=bb pg=y',
  'temp.sql:16#0 engine=col pg=tcol',
  'temp.sql:38#0 engine=col pg=tcol',
]

import { PGlite } from '@electric-sql/pglite'

// The child-process half of the regress replay session (replay-session.ts).
//
// A CHILD PROCESS, not a worker thread, and the distinction is the whole
// point: the regress corpus can make PGlite's WASM call `abort()`, and
// emscripten's abort takes the PROCESS down — inside a worker thread that is
// the test runner's own process (measured: the first full replay attempt
// died with the tinypool channel closed). A child's death is an event the
// parent observes; a sibling thread's abort is shared fate.
//
// The kill story is the same as killable-evaluator's otherwise: a PGlite
// query is a synchronous WASM call this process cannot interrupt, so the
// parent owns the clock and SIGKILLs on timeout.
//
// Three operations:
//   { id, sql, op: "query" }  — ONE statement via pg.query, answering the
//     FIELD NAMES (the shape oracle's half) and the rows (the catalog
//     snapshot runs through this channel via the parent's shim).
//   { id, sql, op: "exec" }   — multi-statement bookkeeping via pg.exec.
//   { id, sql, op: "describe" } — pg.describeQuery, for the snapshot.

const pg = await PGlite.create()
process.send({ ready: true })

// PGlite runs PostgreSQL one message at a time and recovers only from
// PostgreSQL's own errors, which reach it as an exception carrying the status
// below. Any other exception thrown while a message runs is caught and dropped:
// the statement answers as if it had succeeded, and the instance is left in a
// state PostgreSQL never cleaned up, which can give wrong answers or hang a
// later statement forever. Wrapping the loop sees every such exception while
// changing nothing about how PGlite handles it.
const POSTGRES_ERROR_LONGJMP = 100
const loopOnce = pg.mod._PostgresMainLoopOnce
let dropped = null
pg.mod._PostgresMainLoopOnce = () => {
  try {
    return loopOnce()
  } catch (e) {
    if (e?.status !== POSTGRES_ERROR_LONGJMP) dropped ??= String(e?.message ?? e)
    throw e
  }
}

process.on('message', async ({ id, sql, params, op }) => {
  dropped = null
  try {
    if (op === 'exec') {
      await pg.exec(sql)
      process.send({ id, ok: true, dropped })
      return
    }
    if (op === 'describe') {
      // The answer carries a parser and a serializer per field, which cannot cross the channel.
      const { queryParams, resultFields } = await pg.describeQuery(sql)
      const described = {
        queryParams: queryParams.map(({ dataTypeID }) => ({ dataTypeID })),
        resultFields: resultFields.map(({ name, dataTypeID }) => ({ name, dataTypeID })),
      }
      process.send({ id, ok: true, described, dropped })
      return
    }
    const result = await pg.query(sql, params ?? [])
    process.send({
      id,
      ok: true,
      fields: (result.fields ?? []).map((f) => f.name),
      rows: result.rows,
      dropped,
    })
  } catch (e) {
    process.send({ id, ok: false, error: e?.message ?? String(e), code: e?.code, dropped })
  }
})

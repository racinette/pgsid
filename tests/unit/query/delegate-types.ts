import { DatabaseError } from '../../../src/errors.js'
import type { Evaluate } from './killable-evaluator.js'
import type { ResolveColumnTypes } from '../../../src/query/types.js'

// ---------------------------------------------------------------------------
// The reference `resolveColumnTypes` — PREPARE, read `result_types`,
// DEALLOCATE.
//
// The engine's other database callbacks are all `Evaluate`, so this is built
// on one rather than on a driver: the harness that already owns a
// time-bounded evaluator gets a time-bounded delegation round for free, and
// the module keeps `src/query`'s no-database-type discipline.
//
// A probe the server refuses answers `[]`, which the walk reads as "no
// delegation" and falls back to the symbolic union. Any other failure, a kill
// among them, fails the walk.
// ---------------------------------------------------------------------------

let counter = 0

export function delegateTypesVia(evaluate: Evaluate): ResolveColumnTypes {
  return async (sql) => {
    // Unique per call: a PREPARE whose name is still held by an earlier probe
    // raises, and the raise would read as "PostgreSQL rejected the probe".
    const name = `pgsid_delegate_${counter++}`
    try {
      await evaluate(`PREPARE ${name} AS ${sql}`)
    } catch (error) {
      if (error instanceof DatabaseError) return []
      throw error
    }
    try {
      const row = await evaluate(
        `SELECT result_types::text[] AS rt FROM pg_prepared_statements WHERE name = '${name}'`,
      )
      const types = row?.['rt']
      return Array.isArray(types) ? (types as string[]) : []
    } finally {
      await evaluate(`DEALLOCATE ${name}`)
    }
  }
}

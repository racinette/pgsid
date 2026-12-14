// ---------------------------------------------------------------------------
// The arity-and-order gate — the consumer boundary.
//
// `inferQueryContract` returns POSITIONAL arrays. A consumer zips them against
// what PostgreSQL reports for the same statement, and nothing has ever checked
// that the two lists describe the same columns before they are zipped.
//
// A mismatch misassigns every flag past the point of divergence, and does so
// while looking authoritative: the count matches, the names read correctly
// because the consumer takes them from PostgreSQL, and the generated types
// compile. An ordinary defect makes ONE claim wrong; this makes every claim
// after position k wrong, silently.
//
// ARITY IS NOT ENOUGH, and the count is the argument. Across four adversarial
// sweeps this gate carries thirteen defects it would have caught, FOUR of them
// arity-preserving: a permuted MERGE `RETURNING *`, `(p).*` reading the alias
// where PostgreSQL reads the column, a quoted `TABLE(…)` name split at a
// space, and a one-arm `ROWS FROM` ignoring the relation alias. A length check
// passes all four. Only the ORDERED NAME SEQUENCE catches them.
//
// It verifies a POSITIONAL join and never joins by name — names are not
// unique (`SELECT a, a FROM t` is legal, and the corpus contains it). An
// unaliased expression carries the name PostgreSQL's parser figures for it,
// so every position compares. The engine reports an EMPTY name only where that
// name depends on analysis, such as a scalar subquery over a star, and
// compares nothing there.
//
// On any mismatch the contract DEGRADES rather than being repaired: every
// column nullable, no presence groups, no rejection sets, and the outcome
// carried where a consumer must look at it. A wrong claim is worse than no
// claim, and the point of the gate is that the wrongness stops being silent.
// ---------------------------------------------------------------------------

import type { DescribeQueryResult } from '@electric-sql/pglite'
import { DatabaseError } from './errors.js'
import type { QueryContract } from './query/nullability-walk.js'

/**
 * What PostgreSQL says a statement's shape is, WITHOUT executing it.
 *
 * The narrowest thing that works, and it must not run the statement: a gate
 * that executed would fire triggers, advance sequences and write rows for
 * every DML query a consumer analysed. PGlite's `describeQuery` is the
 * reference implementation and the whole adapter is:
 *
 *     const describe = describeThrough(pg, d => ({
 *       columns: d.resultFields.map(f => f.name),
 *       params: d.queryParams.length,
 *     }));
 *
 * Measured over the fixture corpus: 515 of 515 statements describe, DML with
 * RETURNING and `$n` parameters included, and nothing executes (a sequence
 * beside the probe does not advance).
 */
export interface DescribedShape {
  /** Output column names in order. Duplicates are preserved and meaningful. */
  columns: readonly string[]
  /** How many `$n` parameters PostgreSQL resolved for the statement. */
  params: number
  /** Canonical PostgreSQL output type names, positional against `columns`. */
  columnTypes?: readonly string[]
  /** Canonical PostgreSQL parameter type names, when the adapter provides them. */
  parameterTypes?: readonly string[]
  /** Type OIDs, positional against `columns` and the parameters, when the adapter provides them. */
  columnTypeOids?: readonly number[]
  parameterTypeOids?: readonly number[]
  /**
   * Every type those OIDs reach, each after the types it is built from, as its catalog row
   * classifies it, for a target that rebuilds the server's type map without a connection.
   */
  types?: readonly DescribedType[]
}

// A type the statement reaches, with the functions the server reads and writes its binary form
// through, as the inventory identifies them, or null where the type has none.
export type DescribedType = {
  oid: number
  name: string
  receive: string | null
  send: string | null
} & (
  | { kind: 'base' }
  | { kind: 'pseudo' }
  | { kind: 'enum'; labels: readonly string[] }
  | { kind: 'domain'; base: number }
  | { kind: 'array'; element: number }
  | { kind: 'composite'; fields: readonly { name: string; type: number }[] }
  | { kind: 'range'; subtype: number }
  | { kind: 'multirange'; range: number }
)

/**
 * PostgreSQL's answer to describing a statement: its shape, or its refusal of
 * the statement, such as one naming a column that does not exist. A refusal's
 * `position` is the one PostgreSQL reports: one more than the number of
 * characters before the offending token in the statement as sent.
 */
export type StatementDescription =
  | { kind: 'described'; shape: DescribedShape }
  | { kind: 'refused'; detail: string; position?: number }

/** Rejects only on a defect: PostgreSQL refusing the statement is an answer. */
export type DescribeStatement = (sql: string) => Promise<StatementDescription>

/**
 * Describe through PGlite. The server's refusal of the statement, an error
 * with its SQLSTATE, is the refused answer; `shape` reads the described one,
 * and a failure there, even the server's, is a defect.
 */
export const describeThrough =
  (
    pg: { describeQuery(sql: string): Promise<DescribeQueryResult> },
    shape: (described: DescribeQueryResult) => DescribedShape | Promise<DescribedShape>,
  ): DescribeStatement =>
  async (sql) => {
    let described: DescribeQueryResult
    try {
      described = await pg.describeQuery(sql)
    } catch (error) {
      if (!(error instanceof DatabaseError)) throw error
      const position = Number(error.position)
      return {
        kind: 'refused',
        detail: error.message,
        ...(Number.isInteger(position) && position > 0 ? { position } : {}),
      }
    }
    return { kind: 'described', shape: await shape(described) }
  }

/**
 * Why the gate refused, or that it did not. Every arm carries both sides,
 * because a consumer reporting this has to be able to say what disagreed —
 * "the shapes differ" is not a diagnostic anyone can act on.
 */
export type GateOutcome =
  | { kind: 'agreed' }
  | {
      kind: 'column-arity'
      engine: readonly string[]
      database: readonly string[]
    }
  | {
      kind: 'column-order'
      /** The first position whose names disagree. */
      at: number
      engine: readonly string[]
      database: readonly string[]
    }
  | { kind: 'param-arity'; engine: number; database: number }
  /** PostgreSQL refused to describe the statement: there is nothing to
   *  compare against and no claim may be trusted. */
  | { kind: 'undescribed'; detail: string }

export interface GatedContract extends QueryContract {
  gate: GateOutcome
}

/** Whether the outcome permits the engine's claims to be used as they are. */
export const gateAgreed = (outcome: GateOutcome): boolean => outcome.kind === 'agreed'

/**
 * Compare the engine's shape against the database's.
 *
 * Pure, and separate from `gateContract` on purpose: the comparison is the
 * part worth reading, and a consumer that already holds both shapes (a
 * language server with a cached description, say) can ask it directly.
 */
export function compareShapes(
  engine: { columns: readonly string[]; params: number },
  database: DescribedShape,
): GateOutcome {
  if (engine.params !== database.params) {
    return { kind: 'param-arity', engine: engine.params, database: database.params }
  }
  if (engine.columns.length !== database.columns.length) {
    return { kind: 'column-arity', engine: engine.columns, database: database.columns }
  }
  for (let i = 0; i < engine.columns.length; i++) {
    // An empty engine name compares as nothing: see the header — only
    // analysis could name it, so the position degrades to the arity check
    // above.
    const name = engine.columns[i]!
    if (name !== '' && name !== database.columns[i]) {
      return { kind: 'column-order', at: i, engine: engine.columns, database: database.columns }
    }
  }
  return { kind: 'agreed' }
}

/**
 * The contract with every claim removed, keeping only the shape a consumer
 * still has to emit something for.
 *
 * The names come from the DATABASE where there is one, because those are the
 * names the consumer's rows will actually arrive under; where PostgreSQL
 * refused the statement there is no database answer and the engine's own
 * names are all that is left. Nothing else survives: a presence group or a
 * rejection set is a claim about POSITIONS, and positions are exactly what the
 * gate just refused to vouch for.
 */
function degraded(
  contract: QueryContract,
  names: readonly string[],
  params = contract.params.length,
): QueryContract {
  return {
    outputs: names.map((name) => ({ name, notNull: false })),
    params: Array.from({ length: params }, (_, index) => ({ number: index + 1, notNull: false })),
    paramRejectionSets: [],
    outputPresenceGroups: [],
    alwaysRaises: false,
  }
}

/**
 * Gate a contract against PostgreSQL's own description of the same statement.
 *
 * `description` must be of the text the contract was inferred from. That is
 * the one invariant the gate cannot check for itself, and getting it wrong
 * turns the gate into a source of the exact failure it exists to catch — so a
 * consumer should thread one statement through both rather than re-deriving
 * the text.
 */
export function gateContract(
  contract: QueryContract,
  description: StatementDescription,
): GatedContract {
  if (description.kind === 'refused') {
    return {
      ...degraded(
        contract,
        contract.outputs.map((o) => o.name),
      ),
      gate: { kind: 'undescribed', detail: description.detail },
    }
  }
  const database = description.shape
  const outcome = compareShapes(
    { columns: contract.outputs.map((o) => o.name), params: contract.params.length },
    database,
  )
  if (outcome.kind === 'agreed') return { ...contract, gate: outcome }
  return { ...degraded(contract, database.columns, database.params), gate: outcome }
}

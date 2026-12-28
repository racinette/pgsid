// What the walk refuses, and how deep it descends.

const MAX_DEPTH = 200

/**
 * Thrown when the walk meets a construct it has no branch for *and* silence
 * would corrupt the result rather than merely blunt it.
 *
 * The three dispatch sites fail differently, so only two of them raise:
 *
 * - An unrecognised **expression** is contained. Whatever it is, it occupies
 *   exactly one target-list entry, so the column list is still right and the
 *   column is reported nullable. Safe; no exception.
 * - An unrecognised **FROM item** contributes no columns, so `SELECT *`
 *   silently loses them.
 * - An unrecognised **statement** yields no columns at all.
 *
 * The last two shift every subsequent column, which makes a positional
 * nullability array actively wrong rather than pessimistic — and wrong in a
 * way that reads as authoritative. Since the caller holds PostgreSQL's own
 * RowDescription (it runs PREPARE for types), it always has a correct escape:
 * catch this and treat every column as nullable.
 */
export class UnsupportedNodeError extends Error {
  constructor(
    readonly site: 'from-item' | 'statement' | 'composite-star' | 'star',
    readonly nodeType: string,
  ) {
    super(
      `Nullability analysis does not support the ${site} node type '${nodeType}'. ` +
        `Unlike an unknown expression, this changes the output column list, so ` +
        `the result would be misaligned rather than merely conservative. ` +
        `Treat every column of this statement as nullable.`,
    )
    this.name = 'UnsupportedNodeError'
  }
}

/**
 * A statement nested deeper than the walk descends. PostgreSQL accepts such a statement, so this
 * is a limit of the analysis the user can reach, not a defect: the caller treats every column of
 * the statement as nullable, as for an unsupported node.
 */
export class NestingTooDeepError extends Error {
  constructor() {
    super(
      `Nullability analysis does not descend more than ${MAX_DEPTH} levels into a statement. ` +
        `Treat every column of this statement as nullable.`,
    )
    this.name = 'NestingTooDeepError'
  }
}

export function checkDepth(depth: number): void {
  if (depth > MAX_DEPTH) throw new NestingTooDeepError()
}

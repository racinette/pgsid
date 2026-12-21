/** A part of a collation that a function reads. */
export type CollationPart = 'order' | 'character type' | 'regex character profile'

/**
 * Thrown where a value cannot be computed here: PostgreSQL has an answer, or an error, that this
 * package cannot give. It names the SQL function or expression, the reason, and the settings or
 * the part of a collation the answer waits on, if any.
 */
export class UnansweredError extends Error {
  readonly kind = 'unanswered'
  readonly function: string
  readonly reason: string
  readonly settings: readonly string[]
  readonly collation: { readonly name: string; readonly part: CollationPart } | undefined
  constructor(
    name: string,
    reason: string,
    waits: {
      readonly settings?: readonly string[]
      readonly collation?: { readonly name: string; readonly part: CollationPart }
    } = {},
  ) {
    const { settings = [], collation } = waits
    const named = [
      ...settings,
      ...(collation ? [`the ${collation.part} of collation "${collation.name}"`] : []),
    ]
    super(
      `pgsid: ${name} is unanswered: ${reason}${named.length ? ` (waits on ${named.join(', ')})` : ''}`,
    )
    this.name = 'UnansweredError'
    this.function = name
    this.reason = reason
    this.settings = [...settings]
    this.collation = collation
  }
}

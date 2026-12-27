import type { CarriedText } from './element-type.js'
import {
  collation,
  collationC,
  collationDefault,
  collationPosix,
  type Collation,
  type CollationParts,
} from './pg/collation.js'
import type { Bpchar, Name, Text, Varchar } from './pg/text.js'
import { SqlError } from './queryable.js'
import { defaultOrderCodepointArgument } from './setting-arguments.js'
import type { ServerEncoding, Settings } from './settings.js'
import { UnansweredError, type CollationPart } from './unanswered.js'

// What a function of text reads of the values it is called with beside their strings: their one
// encoding, and the collation PostgreSQL would derive for the call. A NULL carries neither, so a
// caller gives the values present; of none, there is nothing to settle.

export type TextArgument = Text | Varchar | Bpchar | Name

/** The encoding of a call's values. Those of two servers are no arguments of one call. */
export function argumentEncoding(
  name: string,
  values: readonly TextArgument[],
): ServerEncoding | undefined {
  const [first, ...rest] = values
  for (const { encoding } of rest)
    if (encoding.value !== first!.encoding.value)
      throw new UnansweredError(
        name,
        `Its arguments are text of two encodings, ${first!.encoding.value} and ${encoding.value}.`,
      )
  return first?.encoding
}

/**
 * The collation of a call that reads it, as PostgreSQL derives it from columns: the database's
 * default gives way to another, and two others conflict, with the error the function raises. That
 * names what the function reads the collation for, such as `string comparison`.
 */
export function argumentCollation(
  purpose: string,
  values: readonly TextArgument[],
): Collation | undefined {
  let derived: Collation | undefined
  for (const { collation: given } of values) {
    if (derived === undefined || (derived.isDefault && !given.isDefault)) derived = given
    else if (!given.isDefault && given.name !== derived.name)
      throw new SqlError('42P22', `could not determine which collation to use for ${purpose}`)
  }
  return derived
}

const parts = {
  order: { name: 'order', setting: 'defaultCollation' },
  characterType: { name: 'character type', setting: 'defaultCtype' },
  regexCharacterProfile: { name: 'regex character profile', setting: 'regexCharacterProfile' },
} as const satisfies Record<string, { name: CollationPart; setting: keyof Settings }>

// The order implemented here is that of the characters' code points.
const ordered = ({ order, regexCharacterProfile }: Collation): boolean =>
  order !== null &&
  defaultOrderCodepointArgument({
    defaultCollation: order,
    regexCharacterProfile: regexCharacterProfile ?? undefined,
  })

/** A part of the collation a function reads, or where it is absent, an error naming it. */
export function collationPart<Part extends keyof typeof parts>(
  name: string,
  read: Collation,
  part: Part,
): NonNullable<Collation[Part]> {
  const value = read[part]
  if (value !== null && (part !== 'order' || ordered(read)))
    return value as NonNullable<Collation[Part]>
  const missing = parts[part]
  if (read.isDefault)
    throw new UnansweredError(
      name,
      `The ${missing.name} of the database's default collation is not known.`,
      { settings: [missing.setting] },
    )
  throw new UnansweredError(name, `The collation's ${missing.name} is not implemented.`, {
    collation: { name: read.name, part: missing.name },
  })
}

/**
 * A collation as a value has it: the database's default takes from the settings the parts it lacks and
 * they have, and any other with an order the library's profile, which that may turn on.
 */
export const databaseCollation = (
  settings: Settings,
  given: Collation = collationDefault,
): Collation =>
  collation({
    ...given,
    order: given.order ?? (given.isDefault ? settings.defaultCollation : null) ?? null,
    characterType: given.characterType ?? (given.isDefault ? settings.defaultCtype : null) ?? null,
    regexCharacterProfile:
      given.regexCharacterProfile ??
      (given.isDefault || given.order ? settings.regexCharacterProfile : null) ??
      null,
  })

/** What the values of a container of text carry: the settings' encoding, and a collation. */
export function carriedText(type: string, settings: Settings, given: Collation): CarriedText {
  if (settings.serverEncoding === undefined)
    throw new UnansweredError(type, "The server's encoding is not known.", {
      settings: ['serverEncoding'],
    })
  return {
    encoding: settings.serverEncoding,
    collation: databaseCollation(settings, given),
  }
}

// A collation a container the server sent came with, with the parts there are of it.
export const wholeCollation = (given: CollationParts): Collation =>
  given.isDefault
    ? collation(given)
    : given.name === 'C'
      ? collationC
      : given.name === 'POSIX'
        ? collationPosix
        : collation(given)

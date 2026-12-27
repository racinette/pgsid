import {
  defaultCollation,
  defaultCtype,
  regexCharacterProfile,
  type DefaultCollation,
  type DefaultCtype,
  type RegexCharacterProfile,
} from '../settings.js'
import { must } from './must.js'

/**
 * A collation: its name, whether it is the database's default, whether it is deterministic, and
 * its order, its character type and its regular expressions' character profile, each null where
 * it is not implemented here.
 */
export interface Collation {
  readonly name: string
  readonly isDefault: boolean
  readonly deterministic: boolean
  readonly order: DefaultCollation | null
  readonly characterType: DefaultCtype | null
  readonly regexCharacterProfile: RegexCharacterProfile | null
}

/** What a collation is made of. */
export type CollationParts = Pick<Collation, 'name' | 'isDefault' | 'deterministic'> &
  Partial<Omit<Collation, 'order'>> & { readonly order?: DefaultCollation | string | null }

/** A collation of the parts given, the order by its text too; a part left out is one not implemented here. */
export const collation = ({
  name,
  isDefault,
  deterministic,
  order = null,
  characterType = null,
  regexCharacterProfile: profile = null,
}: CollationParts): Collation =>
  Object.freeze({
    name,
    isDefault,
    deterministic,
    order: typeof order === 'string' ? must(defaultCollation(order)) : order,
    characterType,
    regexCharacterProfile: profile,
  })

/** The database's default, whose parts a value made with it takes from the settings. */
export const collationDefault: Collation = /* @__PURE__ */ collation({
  name: 'default',
  isDefault: true,
  deterministic: true,
})

// C, whose cases are the ASCII letters'.
const madeC = (): Collation => {
  const upper = Array.from({ length: 26 }, (_, index) => 65 + index)
  return collation({
    name: 'C',
    isDefault: false,
    deterministic: true,
    order: must(defaultCollation('C')),
    characterType: must(defaultCtype('C')),
    regexCharacterProfile: must(
      regexCharacterProfile({
        ranges: [
          [0, 8, 160],
          [9, 9, 232],
          [10, 13, 168],
          [14, 31, 160],
          [32, 32, 1128],
          [33, 47, 3360],
          [48, 57, 13617],
          [58, 64, 3360],
          [65, 70, 13622],
          [71, 90, 9526],
          [91, 94, 3360],
          [95, 95, 11552],
          [96, 96, 3360],
          [97, 102, 14130],
          [103, 122, 10034],
          [123, 126, 3360],
          [127, 127, 160],
          [128, 159, 128],
          [160, 0x10ffff, 0],
        ].flat(),
        cases: [
          ...upper.flatMap((letter) => [letter, letter + 32, letter]),
          ...upper.flatMap((letter) => [letter + 32, letter + 32, letter]),
        ],
      }),
    ),
  })
}

/** C, all of whose parts are implemented here. */
export const collationC: Collation = /* @__PURE__ */ madeC()

const madePosix = (): Collation => collation({ ...collationC, name: 'POSIX' })
/** POSIX, which is C under a name of its own. */
export const collationPosix: Collation = /* @__PURE__ */ madePosix()

import {
  defaultCollation,
  defaultCtype,
  regexCharacterProfile,
  type DefaultCollation,
  type DefaultCtype,
  type RegexCharacterProfile,
} from '../settings.js'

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

// The parts of C, whose cases are the ASCII letters'.
const upper = Array.from({ length: 26 }, (_, index) => 65 + index)
const cParts = {
  isDefault: false,
  deterministic: true,
  order: /* @__PURE__ */ defaultCollation.must('C'),
  characterType: /* @__PURE__ */ defaultCtype.must('C'),
  regexCharacterProfile: /* @__PURE__ */ regexCharacterProfile.must({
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
} as const

/** A collation of the parts given; a part left out is one not implemented here. */
export const collation: {
  (parts: Pick<Collation, 'name' | 'isDefault' | 'deterministic'> & Partial<Collation>): Collation
  /** The database's default, whose parts a value made with it takes from the settings. */
  readonly default: Collation
  readonly c: Collation
  readonly posix: Collation
} = /* @__PURE__ */ Object.assign(
  ({
    name,
    isDefault,
    deterministic,
    order = null,
    characterType = null,
    regexCharacterProfile: profile = null,
  }: Pick<Collation, 'name' | 'isDefault' | 'deterministic'> & Partial<Collation>): Collation =>
    Object.freeze({
      name,
      isDefault,
      deterministic,
      order,
      characterType,
      regexCharacterProfile: profile,
    }),
  {
    default: Object.freeze({
      name: 'default',
      isDefault: true,
      deterministic: true,
      order: null,
      characterType: null,
      regexCharacterProfile: null,
    }),
    c: Object.freeze({ name: 'C', ...cParts }),
    posix: Object.freeze({ name: 'POSIX', ...cParts }),
  },
)

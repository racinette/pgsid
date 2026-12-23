import { describe, expect, it } from 'vitest'
import * as codecs from '../../packages/runtime/src/codecs.js'
import {
  collation,
  collationC,
  collationDefault,
  collationPosix,
  type Collation,
} from '../../packages/runtime/src/pg/collation.js'
import { must } from '../../packages/runtime/src/pg/must.js'
import {
  bpchar,
  name,
  nullBpchar,
  nullText,
  nullVarchar,
  text,
  varchar,
  type Bpchar,
  type Name,
  type Text,
  type Varchar,
} from '../../packages/runtime/src/pg/text.js'
import { Typed } from '../../packages/runtime/src/pg/typed.js'
import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import * as settings from '../../packages/runtime/src/settings.js'
import {
  argumentCollation,
  argumentEncoding,
  collationPart,
  databaseCollation,
} from '../../packages/runtime/src/text-arguments.js'
import { UnansweredError } from '../../packages/runtime/src/unanswered.js'
import { wrapTextValue } from '../../packages/runtime/src/wraps.js'

// The text values of the TypeScript package: what each carries beside its string, what it needs of
// the settings, and what a function of several of them reads.

const utf8 = { serverEncoding: must(settings.serverEncoding('UTF8')) }
const latin1 = { serverEncoding: must(settings.serverEncoding('LATIN1')) }
const known = {
  ...utf8,
  defaultCollation: must(settings.defaultCollation('C')),
  defaultCtype: must(settings.defaultCtype('C.UTF-8')),
}
const german = collation({ name: 'de_DE.utf8', isDefault: false, deterministic: true })

function unanswered(call: () => unknown): UnansweredError {
  try {
    call()
  } catch (error) {
    if (error instanceof UnansweredError) return error
    throw error
  }
  throw new Error('the call answered')
}

describe('a text value', () => {
  // Any one of the constructors, whose values are told apart by their type alone.
  type Constructor = (
    settings: settings.Settings,
    text: string,
    collation?: Collation,
  ) => Result<Text | Varchar | Bpchar | Name, SqlError>
  const types: Record<string, Constructor> = { text, varchar, bpchar }
  it.each(Object.entries(types))('%s carries the encoding and a collation', (type, of) => {
    const value = must(of(known, 'é '))
    expect(value).toBeInstanceOf(Typed)
    expect([value.type, value.value, value.encoding]).toEqual([type, 'é ', known.serverEncoding])
    expect(value.collation).toEqual({
      name: 'default',
      isDefault: true,
      deterministic: true,
      order: known.defaultCollation,
      characterType: known.defaultCtype,
      regexCharacterProfile: null,
    })
    expect(must(of(known, 'a', collationPosix)).collation).toBe(collationPosix)
  })

  it('is a NULL of its type, which carries nothing', () => {
    for (const [type, none] of Object.entries({
      text: nullText,
      varchar: nullVarchar,
      bpchar: nullBpchar,
    })) {
      expect(none).toBeInstanceOf(Typed)
      expect({ ...none }).toEqual({ type, value: null })
    }
  })

  it('of name has the collation C unless another is given', () => {
    expect(must(name(known, 'a')).collation).toBe(collationC)
    expect(must(name(known, 'a', german)).collation).toEqual(german)
  })

  it('takes the default collation as none given, and fills only what it lacks', () => {
    const profile = collationC.regexCharacterProfile!
    for (const settings of [utf8, known, { ...known, regexCharacterProfile: profile }])
      for (const of of Object.values(types))
        expect(must(of(settings, 'a', collationDefault))).toEqual(must(of(settings, 'a')))
    expect(must(name(known, 'a', collationDefault)).collation).toEqual(databaseCollation(known))
    const own = collation({ ...collationDefault, characterType: collationC.characterType })
    expect(must(text(known, 'a', own)).collation).toEqual({
      ...databaseCollation(known),
      characterType: collationC.characterType,
    })
    // Another collation takes nothing from the settings.
    expect(must(text(known, 'a', german)).collation).toBe(german)
  })

  it('is immutable', () => {
    const value = must(text(known, 'a', { ...german }))
    for (const held of [value, value.collation, value.encoding])
      expect(Object.isFrozen(held)).toBe(true)
  })

  it('needs the encoding of the server whatever the string', () => {
    for (const of of [...Object.values(types), name as Constructor])
      for (const make of [() => of({}, 'a'), () => must(of({}, '')), () => of({}, 'a\u0000')])
        expect(unanswered(make).settings).toEqual(['serverEncoding'])
  })

  it('needs the limit of an identifier only where the string may pass it', () => {
    expect(must(name(utf8, 'a'.repeat(26))).value).toBe('a'.repeat(26))
    expect(unanswered(() => name(utf8, 'a'.repeat(100))).settings).toEqual(['maxIdentifierBytes'])
    const short = { ...utf8, maxIdentifierBytes: must(settings.maxIdentifierBytes(5)) }
    expect(must(name(short, 'éééé')).value).toBe('éé')
    expect(must(name({ ...short, ...latin1 }, 'éééééé')).value).toBe('ééééé')
    expect(must(text(short, 'éééé')).value).toBe('éééé')
  })

  it('refuses a string, and is made of nothing else', () => {
    const result = text(latin1, '€')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('22P05')
    expect(() => must(text(latin1, '€'))).toThrow('has no equivalent in encoding "LATIN1"')
    for (const value of [null, undefined, 1])
      expect(() => text(utf8, value as never)).toThrow(TypeError)
  })

  it('is sent as its string, and given to the evaluator as it', () => {
    // The session a parameter is sent in reads the string; the value's own encoding does not.
    expect(codecs.encodeText(must(text(latin1, 'é')), 'value')).toBe('é')
    expect(wrapTextValue(must(varchar(latin1, 'é')))).toEqual({ kind: 'Value', value: 'é' })
  })
})

describe('the text values of one call', () => {
  const plain = must(text(known, 'a'))
  const c = must(varchar(known, 'a', collationC))
  const posix = must(bpchar(known, 'a', collationPosix))

  it('are of one encoding', () => {
    expect(argumentEncoding('f', [plain, must(name(known, 'b'))])).toBe(known.serverEncoding)
    expect(argumentEncoding('f', [])).toBe(undefined)
    expect(
      unanswered(() => argumentEncoding('f', [plain, c, must(text(latin1, 'a'))])).message,
    ).toBe('pgsid: f is unanswered: Its arguments are text of two encodings, UTF8 and LATIN1.')
  })

  it('have the collation PostgreSQL derives', () => {
    const of = (...values: Parameters<typeof argumentCollation>[1]) =>
      argumentCollation('string comparison', values)
    expect(of(plain, plain)).toEqual(databaseCollation(known))
    for (const values of [
      [plain, c],
      [c, plain],
      [c, c, plain],
      [must(name(known, 'a')), plain],
    ])
      expect(of(...values)?.name).toBe('C')
    expect(of()).toBe(undefined)
    for (const values of [
      [c, posix],
      [plain, c, posix],
      [c, plain, posix],
    ])
      expect(() => of(...values)).toThrow(
        expect.objectContaining({
          code: '42P22',
          message: 'could not determine which collation to use for string comparison',
        }),
      )
  })

  it('give each part of their collation, or the name of what is missing', () => {
    expect(collationPart('lt', plain.collation, 'order')).toBe(known.defaultCollation)
    expect(collationPart('upper', plain.collation, 'characterType')).toBe(known.defaultCtype)
    expect(collationPart('~', collationC, 'regexCharacterProfile')).toBe(
      collationC.regexCharacterProfile,
    )
    const bare = must(text(utf8, 'a')).collation
    for (const [part, setting] of [
      ['order', 'defaultCollation'],
      ['characterType', 'defaultCtype'],
      ['regexCharacterProfile', 'regexCharacterProfile'],
    ] as const)
      expect(unanswered(() => collationPart('f', bare, part)).settings).toEqual([setting])
    const missing = unanswered(() => collationPart('lt', german, 'order'))
    expect([missing.settings, missing.collation]).toEqual([
      [],
      { name: 'de_DE.utf8', part: 'order' },
    ])
  })
})

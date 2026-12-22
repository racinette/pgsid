import { describe, expect, it } from 'vitest'
import * as codecs from '../../packages/runtime/src/codecs.js'
import { collation } from '../../packages/runtime/src/pg/collation.js'
import { bpchar, name, text, varchar } from '../../packages/runtime/src/pg/text.js'
import { Typed } from '../../packages/runtime/src/pg/typed.js'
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

const utf8 = { serverEncoding: settings.serverEncoding.must('UTF8') }
const latin1 = { serverEncoding: settings.serverEncoding.must('LATIN1') }
const known = {
  ...utf8,
  defaultCollation: settings.defaultCollation.must('C'),
  defaultCtype: settings.defaultCtype.must('C.UTF-8'),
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
  const types = { text, varchar, bpchar }
  it.each(Object.entries(types))('%s carries the encoding and a collation', (type, of) => {
    const value = of.must(known, 'é ')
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
    expect(of.must(known, 'a', collation.posix).collation).toBe(collation.posix)
    expect(of.null.value).toBe(null)
    expect(of.null).toBe(of.null)
  })

  it('of name has the collation C unless another is given', () => {
    expect(name.must(known, 'a').collation).toBe(collation.c)
    expect(name.must(known, 'a', german).collation).toEqual(german)
  })

  it('takes the default collation as none given, and fills only what it lacks', () => {
    const profile = collation.c.regexCharacterProfile!
    for (const settings of [utf8, known, { ...known, regexCharacterProfile: profile }])
      for (const of of [text, varchar, bpchar])
        expect(of.must(settings, 'a', collation.default)).toEqual(of.must(settings, 'a'))
    expect(name.must(known, 'a', collation.default).collation).toEqual(databaseCollation(known))
    const own = collation({ ...collation.default, characterType: collation.c.characterType })
    expect(text.must(known, 'a', own).collation).toEqual({
      ...databaseCollation(known),
      characterType: collation.c.characterType,
    })
    // Another collation takes nothing from the settings.
    expect(text.must(known, 'a', german).collation).toBe(german)
  })

  it('is immutable', () => {
    const value = text.must(known, 'a', { ...german })
    for (const held of [value, value.collation, value.encoding])
      expect(Object.isFrozen(held)).toBe(true)
  })

  it('needs the encoding of the server whatever the string', () => {
    for (const of of [text, varchar, bpchar, name])
      for (const make of [() => of({}, 'a'), () => of.must({}, ''), () => of({}, 'a\u0000')])
        expect(unanswered(make).settings).toEqual(['serverEncoding'])
  })

  it('needs the limit of an identifier only where the string may pass it', () => {
    expect(name.must(utf8, 'a'.repeat(26)).value).toBe('a'.repeat(26))
    expect(unanswered(() => name(utf8, 'a'.repeat(100))).settings).toEqual(['maxIdentifierBytes'])
    const short = { ...utf8, maxIdentifierBytes: settings.maxIdentifierBytes.must(5) }
    expect(name.must(short, 'éééé').value).toBe('éé')
    expect(name.must({ ...short, ...latin1 }, 'éééééé').value).toBe('ééééé')
    expect(text.must(short, 'éééé').value).toBe('éééé')
  })

  it('refuses a string, and is made of nothing else', () => {
    const result = text(latin1, '€')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('22P05')
    expect(() => text.must(latin1, '€')).toThrow('has no equivalent in encoding "LATIN1"')
    for (const value of [null, undefined, 1])
      expect(() => text(utf8, value as never)).toThrow(TypeError)
  })

  it('is sent as its string, and given to the evaluator as it', () => {
    // The session a parameter is sent in reads the string; the value's own encoding does not.
    expect(codecs.encodeText(text.must(latin1, 'é'), 'value')).toBe('é')
    expect(wrapTextValue(varchar.must(latin1, 'é'))).toEqual({ kind: 'Value', value: 'é' })
  })
})

describe('the text values of one call', () => {
  const plain = text.must(known, 'a')
  const c = varchar.must(known, 'a', collation.c)
  const posix = bpchar.must(known, 'a', collation.posix)

  it('are of one encoding', () => {
    expect(argumentEncoding('f', [plain, name.must(known, 'b')])).toBe(known.serverEncoding)
    expect(argumentEncoding('f', [])).toBe(undefined)
    expect(
      unanswered(() => argumentEncoding('f', [plain, c, text.must(latin1, 'a')])).message,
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
      [name.must(known, 'a'), plain],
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
    expect(collationPart('~', collation.c, 'regexCharacterProfile')).toBe(
      collation.c.regexCharacterProfile,
    )
    const bare = text.must(utf8, 'a').collation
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

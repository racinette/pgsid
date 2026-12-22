import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { captureRegexCharacterProfile } from '../check-rust/regex-profile.js'
import { createUserTypes, literal, quoted, type Catalog } from './catalog.js'
import { questionFunctions, type Column } from './questions.js'
import { baseValues, userValues, valueIndex, valueRows } from './values.js'

// The session's settings, each of which the execution context below declares, so that little an
// expression reads is left to the database.
export const sessionSettings = `SET TimeZone='UTC'; SET DateStyle='ISO, MDY'; SET IntervalStyle='postgres';
  SET bytea_output='hex'; SET extra_float_digits=1; SET array_nulls=on; SET xmloption='content';
  SET xmlbinary='base64'; SET quote_all_identifiers=off; SET lc_time='C'; SET lc_monetary='C';
  SET lc_numeric='C'; SET client_encoding='UTF8'; SET client_min_messages='error'`

export async function openServer(): Promise<PGlite> {
  const pg = await PGlite.create()
  await pg.exec(sessionSettings)
  return pg
}

// The context the session runs in, as a project declares it: read from the session where a setting
// of it could be another, and stated where it is what the build is.
export async function readContext(pg: PGlite): Promise<CheckExecutionContext> {
  const single = async <Value>(file: string, name: string): Promise<Value> => {
    const results = await pg.exec(
      await readFile(new URL(`../check-rust/${file}`, import.meta.url), 'utf8'),
    )
    return results.flatMap((result) => result.rows).find((row) => name in row)![name] as Value
  }
  const database = (
    await pg.query(
      `SELECT datcollate, datctype, current_setting('server_encoding') encoding
         FROM pg_database WHERE datname=current_database()`,
    )
  ).rows[0]
  if (
    JSON.stringify(database) !==
    JSON.stringify({ datcollate: 'C', datctype: 'C.UTF-8', encoding: 'UTF8' })
  )
    throw new Error(`The database is not the one declared: ${JSON.stringify(database)}`)
  return {
    defaultCollation: 'C',
    defaultCtype: 'C.UTF-8',
    regexCharacterProfile: await captureRegexCharacterProfile(pg),
    serverEncoding: 'UTF8',
    clientEncoding: 'UTF8',
    nativeByteOrder: 'little',
    maxIdentifierBytes: await single('identifier-context.sql', 'maxIdentifierBytes'),
    trigonometry: 'fdlibm',
    mathLibrary: 'musl',
    identifierInput: { binaryPrefix: false, bareHexPrefix: true, longBits: 32 },
    arrayNulls: true,
    quoteAllIdentifiers: false,
    byteaOutput: 'hex',
    timeZone: 'UTC',
    timeZoneAbbreviations: 'Default',
    intervalStyle: 'postgres',
    dateStyle: { format: 'ISO', order: 'MDY' },
    xmlOption: 'content',
    xmlBinary: 'base64',
    timeLocale: 'C',
    numericLocale: 'C',
    moneyLocale: 'C',
    moneyFractionDigits: await single('money-context.sql', 'moneyFractionDigits'),
    extraFloatDigits: 1,
    xpathRecursionLimit: 5000,
    xpathPowerOfTenBits: await single('xpath-power-context.sql', 'xpathPowerOfTenBits'),
  }
}

const codeOf = (cause: unknown): string => {
  const code = (cause as { code?: unknown } | null)?.code
  if (typeof code !== 'string') throw cause
  return code
}

async function textOf(pg: PGlite, expression: string): Promise<string | null> {
  try {
    return (
      await pg.query<{ text: string | null }>(
        `SELECT CASE WHEN (v) IS DISTINCT FROM NULL THEN format('%s',v) END "text" FROM (SELECT ${expression}) t(v)`,
      )
    ).rows[0]!.text
  } catch (cause) {
    codeOf(cause)
    return null
  }
}

// Texts of each type's values, as its output function writes them and its input reads them back:
// the base types' own, and for a type made of another the values its samples make.
export async function sampleTexts(
  pg: PGlite,
  catalog: Catalog,
): Promise<Map<string, readonly string[]>> {
  const samples = new Map<string, readonly string[]>()
  const read = async (key: string, expressions: readonly string[]): Promise<void> => {
    const texts: string[] = []
    for (const expression of expressions) {
      const text = await textOf(pg, expression)
      if (text !== null && !texts.includes(text)) texts.push(text)
    }
    if (texts.length > 0) samples.set(key, texts)
  }
  const spelled = (key: string): string => catalog.types.get(key)!.spelled
  for (const [key, texts] of Object.entries({ ...baseValues, ...userValues }))
    if (catalog.types.has(key))
      await read(
        key,
        texts.map((text) => `${literal(text)}::${spelled(key)}`),
      )
  for (const type of catalog.types.values()) {
    if (samples.has(type.key)) continue
    if (type.base !== null && samples.has(type.base))
      await read(
        type.key,
        samples
          .get(type.base)!
          .map((text) => `(${literal(text)}::${spelled(type.base!)})::${type.spelled}`),
      )
    else if (type.kind === 'range' && type.subtype !== null && samples.has(type.subtype)) {
      const [a, b = a] = samples
        .get(type.subtype)!
        .map((text) => `${literal(text)}::${spelled(type.subtype!)}`)
      const made = quoted(type.key)
      await read(type.key, [
        `${made}(least(${a},${b}),greatest(${a},${b}),'[]')`,
        `'empty'::${type.spelled}`,
        `${made}(${a},NULL)`,
      ])
    } else if (type.kind === 'composite')
      for (const [name, texts] of samples)
        if (type.key === 'c_' + name)
          await read(type.key, [
            ...texts
              .slice(0, 3)
              .map((text) => `ROW(${literal(text)}::${spelled(name)},'g')::${type.spelled}`),
            `ROW(NULL,'g')::${type.spelled}`,
            `ROW(NULL,NULL)::${type.spelled}`,
          ])
  }
  for (const type of catalog.types.values()) {
    if (type.kind === 'multirange' && type.subtype !== null && !samples.has(type.key)) {
      const range = [...catalog.types.values()].find((item) => item.multirange === type.key)!
      const texts = samples.get(range.key)
      if (texts)
        await read(type.key, [
          `${quoted(type.key)}(${literal(texts[0]!)}::${range.spelled})`,
          `'{}'::${type.spelled}`,
        ])
    }
  }
  for (const type of catalog.types.values()) {
    const texts = type.element === null ? undefined : samples.get(type.element)
    if (!texts) continue
    const cell = (text: string): string => `${literal(text)}::${spelled(type.element!)}`
    const [a, b = a, c = b] = texts.map(cell)
    await read(type.key, [
      `ARRAY[${a},${b},NULL]::${type.spelled}`,
      `'{}'::${type.spelled}`,
      `ARRAY[${b}]::${type.spelled}`,
      `ARRAY[ARRAY[${a},${b}],ARRAY[${c},${a}]]::${type.spelled}`,
      `ARRAY[${texts.slice(0, 5).map(cell).join(',')}]::${type.spelled}`,
    ])
  }
  return samples
}

// An operand that is a value: the `position`-th of its type in the expression.
export type Leaf = { readonly type: string; readonly position: number }
export const leafName = (leaf: Leaf): string => `${leaf.type} ${leaf.position}`

// The text each leaf has in each row, the rows with a NULL after the others: one for the first
// leaf of each type, one for the second, and one where every leaf is NULL.
export function leafTexts(leaf: Leaf, samples: readonly string[]): (string | null)[] {
  const rows: (string | null)[] = []
  const at = (row: number): string => samples[valueIndex(row, leaf.position, samples.length)]!
  for (let row = 0; row < valueRows; row++) rows.push(at(row))
  for (const absent of [0, 1]) rows.push(leaf.position === absent ? null : at(0))
  rows.push(null)
  return rows
}

// A column for each leaf.
export const leafColumns = (
  catalog: Catalog,
  samples: ReadonlyMap<string, readonly string[]>,
  leaves: Iterable<Leaf>,
): Map<string, Column> =>
  new Map(
    [...new Map([...leaves].map((leaf) => [leafName(leaf), leaf])).entries()].map(
      ([name, leaf], at) => [
        name,
        {
          name: `x${at}`,
          spelled: catalog.types.get(leaf.type)!.spelled,
          texts: leafTexts(leaf, samples.get(leaf.type)!),
        },
      ],
    ),
  )

// A server with the users' types and what asks it questions.
export async function prepareServer(): Promise<PGlite> {
  const pg = await openServer()
  await createUserTypes(pg)
  await pg.exec(questionFunctions)
  return pg
}

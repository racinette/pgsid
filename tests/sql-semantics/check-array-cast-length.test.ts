import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { catalogCheckGroups, lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { rustArrayCastAlwaysValid } from '../../src/codegen/shared/check-rust-validity.js'
import { builtinCast } from '../../src/postgres/builtins/inventory.js'
import type { EvalExpression } from '../../src/sql-semantics/eval-expressions.js'
import {
  catalogScalarType,
  type ArrayElementType,
  type ArrayType,
} from '../../src/sql-semantics/expressions.js'
import { evaluateBound } from '../../src/query/expression-evaluation.js'
import { runCheckParity, type Row, type Outcome } from '../../tools/check-rust/parity.js'
import { readArrayBoundFixture } from './check-range-fixtures.js'

const settings: CheckExecutionContext = {
  defaultCollation: 'C',
  serverEncoding: 'UTF8',
  clientEncoding: 'UTF8',
  arrayNulls: true,
  timeZone: 'UTC',
  dateStyle: { format: 'ISO', order: 'MDY' },
  intervalStyle: 'postgres',
  moneyLocale: 'C',
  moneyFractionDigits: 2,
  xmlOption: 'content',
  extraFloatDigits: 1,
}
const origins = ['source', 'stored'] as const

// Text of each source type's values: shorter than, as long as and longer than both lengths a cast
// is tried with, and any the target type has no room for.
const samples: Record<string, { values: string[]; beyond?: string[] }> = {
  bit: { values: ['1', '10', '1011', '101101'] },
  varbit: { values: ['1', '10', '1011', '101101', ''] },
  text: { values: ['a', 'ab', 'abcd', 'abcdef', 'é😊x', 'a     ', ''] },
  varchar: { values: ['a', 'ab', 'abcd', 'abcdef', 'é😊x', 'a     ', ''] },
  bpchar: { values: ['a', 'ab', 'abcd', 'abcdef', 'é😊x', 'a     ', ''] },
  name: { values: ['a', 'ab', 'abcd', 'abcdef', 'é😊x'] },
  xml: { values: ['a', 'ab', 'abcd', '<a/>b'] },
  char: { values: ['a', 'b'] },
  bool: { values: ['t', 'f'] },
  cidr: { values: ['1.2.3.4/32', '::/0'] },
  inet: { values: ['1.2.3.4', '::1'] },
  int2: { values: ['1', '-12'], beyond: ['1234', '12345'] },
  int4: { values: ['1', '-12'], beyond: ['1234', '12345'] },
  int8: { values: ['1', '-12'], beyond: ['1234', '12345'] },
  float4: { values: ['1', '1.5', '-12.25'], beyond: ['99.5', '12345'] },
  float8: { values: ['1', '1.5', '-12.25'], beyond: ['99.5', '12345'] },
  numeric: { values: ['1', '1.5', '-12.25'], beyond: ['99.5', '12345'] },
  money: { values: ['1.00', '1.50', '-12.25'], beyond: ['99.50', '12345.00'] },
  jsonb: { values: ['1', '1.5', '-12.25'], beyond: ['99.5', '12345'] },
  time: { values: ['12:34:56', '12:34:56.12', '12:34:56.123456', '23:59:59.999999'] },
  timetz: { values: ['12:34:56+02', '12:34:56.12+02', '12:34:56.123456-03:30'] },
  date: { values: ['2001-02-03', '1999-12-31'] },
  timestamp: {
    values: ['2001-02-03 12:34:56.12', '2001-02-03 12:34:56.123456', '1999-12-31 23:59:59.999999'],
  },
  timestamptz: {
    values: [
      '2001-02-03 12:34:56.12+00',
      '2001-02-03 12:34:56.123456+00',
      '1999-12-31 23:59:59.999999+00',
    ],
  },
  interval: { values: ['00:00:01', '1 day 12:34:56.123456', '-00:00:00.999999'] },
}
// The evaluator does not read xml as a character type other than text.
const unreadSources = ['xml']

type Pair = { source: string; target: string; values: string[]; beyond: string[] }
const literal = (text: string): string => "'" + text.replaceAll("'", "''") + "'"
const arrayText = (cells: readonly (string | null)[]): string =>
  '{' + cells.map((cell) => (cell === null ? 'NULL' : JSON.stringify(cell))).join(',') + '}'
const own = (type: string): string => `"${type}"`
const sized = (type: string, length: number): string =>
  type === 'bpchar' ? `char(${length})` : `${type}(${length})`

const arrayForms = (a: string, t: string): Record<string, string> => ({
  cast: `(${a})::${sized(t, 2)}[]`,
  row: `ROW(${a},'x')::fields_${t}`,
  domainField: `ROW(${a},'x')::array_field_${t}`,
  domain: `(${a})::array_${t}`,
  rows: `ARRAY[ROW(${a},'x')::fields_${t}]`,
  narrower: `((${a})::${sized(t, 4)}[])::${sized(t, 2)}[]`,
  wider: `((${a})::${sized(t, 2)}[])::${sized(t, 4)}[]`,
  elements: `(${a})::element_${t}[]`,
})
const scalarForms = (v: string, t: string): Record<string, string> => ({
  cast: `(${v})::${sized(t, 2)}`,
  row: `ROW(${v},'x')::field_${t}`,
  domainField: `ROW(${v},'x')::element_field_${t}`,
  domain: `(${v})::element_${t}`,
  narrower: `((${v})::${sized(t, 4)})::${sized(t, 2)}`,
  wider: `((${v})::${sized(t, 2)})::${sized(t, 4)}`,
  constructed: `ARRAY[${v}]::${sized(t, 2)}[]`,
  constructedRow: `ROW(ARRAY[${v}],'x')::fields_${t}`,
  constructedDomain: `ARRAY[${v}]::array_${t}`,
})
const arraysOf = (pair: Pair): string[] => {
  const [a, b, c] = [pair.values[0]!, pair.values.at(-1)!, pair.values[1]!]
  return [
    arrayText([...pair.values, null]),
    '{' + arrayText([a, b]) + ',' + arrayText([null, c]) + '}',
    '{}',
    ...pair.beyond.map((value) => arrayText([a, value])),
  ]
}
const shown = (form: string): string => `((${form})::text COLLATE "C")`

describe('the length a cast gives each element of an array', () => {
  let pg: PGlite
  const pairs: Pair[] = []

  beforeAll(async () => {
    pg = await PGlite.create()
    const casts = (
      await pg.query<{ source: string; target: string }>(
        `SELECT s.typname source, t.typname target
           FROM pg_cast c JOIN pg_type s ON s.oid=c.castsource JOIN pg_type t ON t.oid=c.casttarget
          WHERE EXISTS (SELECT FROM pg_cast l WHERE l.castsource=c.casttarget AND l.casttarget=c.casttarget)
          ORDER BY 2,1`,
      )
    ).rows
    const targets = [...new Set(casts.map((cast) => cast.target))]
    expect([...new Set(casts.map((cast) => cast.source))].sort()).toEqual(
      Object.keys(samples).sort(),
    )
    for (const { source, target } of casts) {
      const { values, beyond = [] } = samples[source]!
      pairs.push({ source, target, values, beyond: target === 'numeric' ? beyond : [] })
    }
    // Text converts through the target's input function where the catalog has no cast for it.
    for (const target of targets)
      if (!casts.some((cast) => cast.source === 'text' && cast.target === target)) {
        const { values, beyond = [] } = samples[target]!
        pairs.push({ source: 'text', target, values, beyond })
      }
    for (const target of targets)
      await pg.exec(`CREATE TYPE fields_${target} AS(a ${sized(target, 2)}[],b text);
        CREATE TYPE field_${target} AS(a ${sized(target, 2)},b text);
        CREATE DOMAIN array_${target} AS ${sized(target, 2)}[];
        CREATE DOMAIN element_${target} AS ${sized(target, 2)};
        CREATE TYPE array_field_${target} AS(a array_${target},b text);
        CREATE TYPE element_field_${target} AS(a element_${target},b text);`)
  }, 120_000)
  afterAll(() => pg.close())

  const answer = async (form: string): Promise<string> => {
    try {
      const { value } = (await pg.query<{ value: string | null }>(`SELECT ${shown(form)} value`))
        .rows[0]!
      return value === null ? 'NULL' : 'value ' + value
    } catch (cause) {
      return 'error ' + (cause as { code: string }).code
    }
  }

  it('is never taken for valid where the length coercion can reject an element', async () => {
    const lengths = (
      await pg.query<{ target: string; routine: string; arguments: number; modifier: number }>(
        `SELECT t.typname target, p.oid::regproc::text routine, p.pronargs::int arguments, a.atttypmod modifier
           FROM pg_cast c JOIN pg_type t ON t.oid=c.casttarget JOIN pg_proc p ON p.oid=c.castfunc
           JOIN pg_attribute a ON a.attrelid=('field_'||t.typname)::regclass AND a.attname='a'
          WHERE c.castsource=c.casttarget ORDER BY 1`,
      )
    ).rows
    const unsound: string[] = []
    let rejecting = 0
    for (const length of lengths)
      for (const explicit of [true, false]) {
        const { values, beyond = [] } = samples[length.target]!
        let rejects = false
        for (const value of [...values, ...beyond])
          try {
            await pg.query(
              `SELECT ${length.routine}(${literal(value)}::${own(length.target)},${length.modifier}${
                length.arguments > 2 ? `,${explicit}` : ''
              })`,
            )
          } catch {
            rejects = true
          }
        if (!rejects) continue
        rejecting++
        // From the type itself, and from each type it is relabelled from.
        const target = catalogScalarType(length.target)! as ArrayElementType
        for (const { source } of pairs.filter((pair) => pair.target === length.target)) {
          const from = catalogScalarType(source)! as ArrayElementType
          const cast = builtinCast(from, target)
          if (from !== target && cast?.method !== 'b') continue
          const node: Extract<EvalExpression, { kind: 'array-coerce' }> = {
            kind: 'array-coerce',
            type: `array:${target}` as ArrayType,
            sourceElementType: from,
            elementType: target,
            conversion: { kind: 'cast', signature: cast!.implementation, type: target },
            explicit,
            modifier: length.modifier,
            operand: { kind: 'uncertain', type: `array:${from}` as ArrayType },
          }
          if (rustArrayCastAlwaysValid(node))
            unsound.push(`${source} to ${length.target}, ${explicit ? 'explicit' : 'implicit'}`)
        }
      }
    expect(rejecting).toBeGreaterThan(0)
    expect(unsound).toEqual([])
  })

  it('is the one PostgreSQL gives where the planner computes the cast', async () => {
    // One stored CHECK holds every value a form gives, and one written one every value all forms
    // give; a form that raises has its own.
    type Check = { pair: Pair; name: string; definition: string; expected: string }
    const raising: Check[] = [],
      byForm: Check[] = [],
      byPair: Check[] = []
    const conjunction = (pair: Pair, name: string, terms: readonly string[]): Check => ({
      pair,
      name,
      definition: `CHECK(${terms.join(' AND ')})`,
      expected: 'true',
    })
    for (const pair of pairs) {
      const given = new Map<string, string[]>()
      const add = async (name: string, value: string, sql: string): Promise<void> => {
        const found = await answer(sql)
        if (found.startsWith('value '))
          given.set(name, [
            ...(given.get(name) ?? []),
            `${shown(sql)}=${literal(found.slice('value '.length))}`,
          ])
        else
          raising.push({
            pair,
            name: `${name} of ${value}`,
            definition: `CHECK(${shown(sql)} IS NOT NULL)`,
            expected: found,
          })
      }
      for (const text of arraysOf(pair))
        for (const [form, sql] of Object.entries(
          arrayForms(`${literal(text)}::${own(pair.source)}[]`, pair.target),
        ))
          await add(`${pair.source} to ${pair.target}, array ${form}`, text, sql)
      for (const value of [pair.values[0]!, pair.values.at(-1)!, ...pair.beyond])
        for (const [form, sql] of Object.entries(
          scalarForms(`${literal(value)}::${own(pair.source)}`, pair.target),
        ))
          await add(`${pair.source} to ${pair.target}, scalar ${form}`, value, sql)
      for (const [name, terms] of given) byForm.push(conjunction(pair, name, terms))
      byPair.push(conjunction(pair, `${pair.source} to ${pair.target}`, [...given.values()].flat()))
    }
    const written = [...raising, ...byPair]
    const kept = [...raising, ...byForm]
    await pg.exec(
      `CREATE TABLE planned(x int4,${kept
        .map((check, index) => `CONSTRAINT c${index} ${check.definition}`)
        .join(',')})`,
    )
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'planned')!
    const stored = catalogCheckGroups(
      [table],
      catalog.domains,
      [],
      catalog.enums,
      catalog.rangeTypes,
      catalog.compositeTypeGraph,
      settings,
    )[0]!.checks
    const planned = [
      ...kept.map((check, index) => ({
        ...check,
        name: check.name + ' (stored)',
        expression: stored.find((item) => item.plan.name === 'c' + index)!.plan.expression,
      })),
      ...written.map((check) => ({
        ...check,
        name: check.name + ' (source)',
        expression: lowerTableCheck(
          table,
          { name: 'written', type: 'check', definition: check.definition },
          catalog.enums,
          catalog.domains,
          'source',
          catalog.rangeTypes,
          catalog.compositeTypeGraph,
          undefined,
          settings,
        )!.expression,
      })),
    ]
    const differences: string[] = []
    const unread = new Set<string>()
    const size = 400
    for (let from = 0; from < planned.length; from += size) {
      const batch = planned.slice(from, from + size)
      const results = evaluateBound(
        batch.map((item) => ({ expression: item.expression, type: 'pg_catalog.bool' })),
        settings,
      )!
      for (const [index, item] of batch.entries()) {
        const result = results[index]
        const found =
          result?.kind === 'Value'
            ? String(result.value)
            : result?.kind === 'Error'
              ? 'error ' +
                (result.value as { state: number }).state
                  .toString(36)
                  .toUpperCase()
                  .padStart(5, '0')
              : (result?.kind ?? 'not supported')
        if (found === 'Unimplemented') unread.add(item.pair.source)
        else if (found !== item.expected)
          differences.push(`${item.name}: ${item.expected}, not ${found}`)
      }
    }
    expect(differences).toEqual([])
    expect([...unread]).toEqual(unreadSources)
  }, 900_000)

  it('is the one PostgreSQL gives in each target, over constants and over columns', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-array-cast-length-'))
    try {
      const joined = (forms: readonly string[]): string =>
        forms.map((form) => `coalesce(${shown(form)},'none')`).join("||'|'||")
      const checks = pairs
        .filter((pair) => !unreadSources.includes(pair.source))
        .flatMap((pair, index) => {
          const over = (text: string): string => `${literal(text)}::${own(pair.source)}`
          const [flat, shaped] = arraysOf(pair)
          const at = { pair, table: 'lengths_' + index }
          const column = [...arraysOf(pair), null]
          return [
            {
              ...at,
              kind: 'arrays',
              rows: column,
              value: joined(Object.values(arrayForms('a', pair.target))),
            },
            {
              ...at,
              kind: 'scalars',
              rows: column,
              value: joined(Object.values(scalarForms('a[1]', pair.target))),
            },
            {
              ...at,
              kind: 'flat',
              rows: [null],
              value: joined(Object.values(arrayForms(over(flat!) + '[]', pair.target))),
            },
            {
              ...at,
              kind: 'shaped',
              rows: [null],
              value: joined(Object.values(arrayForms(over(shaped!) + '[]', pair.target))),
            },
            {
              ...at,
              kind: 'constants',
              rows: [null],
              value: joined(
                [pair.values[0]!, pair.values.at(-1)!].flatMap((value) =>
                  Object.values(scalarForms(over(value), pair.target)),
                ),
              ),
            },
          ].map((check) => ({
            ...check,
            definition: `CHECK((${check.value}) COLLATE "C"=expected)`,
          }))
        })
      const tables = new Map<string, typeof checks>()
      for (const check of checks)
        tables.set(check.table, [...(tables.get(check.table) ?? []), check])
      for (const [table, held] of tables)
        await pg.exec(
          `CREATE TABLE ${table}(a ${own(held[0]!.pair.source)}[],expected text,${held
            .map((check) => `CONSTRAINT ${check.kind} ${check.definition}`)
            .join(',')})`,
        )
      const catalog = await snapshotCatalog(pg)
      // A target type at a time, so that no generated module holds them all.
      for (const target of new Set(checks.map((check) => check.pair.target))) {
        const chosen = checks.filter((check) => check.pair.target === target)
        const plans = chosen.flatMap((check) => {
          const table = catalog.tables.find((item) => item.name === check.table)!
          return origins.map((origin) => ({
            name: `${check.table}_${check.kind}_${origin}`,
            identity: {
              schema: 'public',
              kind: 'table' as const,
              owner: table.name,
              constraint: `${check.kind}_${origin}`,
            },
            expression: lowerTableCheck(
              table,
              table.constraints.find((item) => item.name === check.kind)!,
              catalog.enums,
              catalog.domains,
              origin,
              catalog.rangeTypes,
              catalog.compositeTypeGraph,
              origin === 'source' ? check.definition : undefined,
              settings,
            )!.expression,
          }))
        })
        const group = prepareCheckRustGroup(plans, settings)
        expect(
          group.checks.flatMap((check, index) =>
            check.kind === 'supported' ? [] : [plans[index]!.name + ': ' + JSON.stringify(check)],
          ),
        ).toEqual([])
        const fixtures: { name: string; row: Row; expected: Outcome }[] = []
        for (const check of chosen)
          for (const text of check.rows) {
            const source = own(check.pair.source)
            const array = await readArrayBoundFixture(
              pg,
              `array:${catalogScalarType(check.pair.source)!}`,
              `${source}[]`,
              text,
            )
            let value = '',
              code: string | null = null
            try {
              value = (
                await pg.query<{ value: string }>(
                  `SELECT ${check.value} value FROM (SELECT $1::${source}[] a) input`,
                  [text],
                )
              ).rows[0]!.value
            } catch (cause) {
              code = (cause as { code: string }).code
            }
            for (const answer of code === null ? [value, value + '|'] : [''])
              for (const origin of origins)
                fixtures.push({
                  name: `${check.table}_${check.kind}_${origin}`,
                  row: {
                    a: array === null ? { kind: 'Null' } : { kind: 'Value', value: array },
                    expected: { kind: 'Value', value: answer },
                  },
                  expected:
                    code === null
                      ? { kind: answer === value ? 'True' : 'False' }
                      : { kind: 'Error', value: { state: parseInt(code, 36) } },
                })
          }
        const directory = join(root, target)
        await mkdir(directory)
        await runCheckParity(
          directory,
          'arraycastlength' + target,
          group,
          plans.map((plan) => plan.name),
          fixtures,
        )
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 1_800_000)
})

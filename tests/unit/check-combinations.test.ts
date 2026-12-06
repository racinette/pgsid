import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { runQuestions, type Observed, type Wrong } from '../../tools/check-combinations/batch.js'
import { answerText, bucketOf, buckets, type Ours } from '../../tools/check-combinations/buckets.js'
import {
  complaints,
  everyForm,
  fixtureQuestion,
  type CombinationFixture,
} from '../../tools/check-combinations/fixtures.js'
import { tellingRow } from '../../tools/check-combinations/forms.js'
import {
  expressionNodes,
  nodeCoverage,
  nodesOfExpression,
} from '../../tools/check-combinations/nodes.js'
import { askAlone, askRows, createGiven } from '../../tools/check-combinations/questions.js'
import { merge, without } from '../../tools/check-combinations/run.js'
import { compileEntries } from '../../tools/check-combinations/run-entries.js'
import { prepareServer, readContext } from '../../tools/check-combinations/server.js'
import {
  groupFindings,
  shrink,
  type Asking,
  type Finding,
  type Part,
  type Shrunk,
  type WrongCase,
} from '../../tools/check-combinations/shrink.js'
import { baseValues, valueIndex, valueRows } from '../../tools/check-combinations/values.js'
import type { Answer } from '../../tools/check-combinations/questions.js'
import {
  combinationSql,
  nested,
  type Combination,
  type Instance,
} from '../../tools/check-combinations/plan.js'
import type { Catalog, SqlType } from '../../tools/check-combinations/catalog.js'
import { kindOf } from '../../tools/check-combinations/kinds.js'
import { reportTitles, withSection } from '../../tools/check-combinations/report.js'
import type { Step } from '../../tools/check-combinations/steps.js'
import { representatives } from '../../tools/check-combinations/triples.js'
import { builtinMetadata } from '../../src/postgres/builtins/inventory.js'

const value = (text: string): Answer & { kind: 'value' } => ({ kind: 'value', text })
const error = (code: string): Answer & { kind: 'error' } => ({ kind: 'error', code })
const none: Answer & { kind: 'null' } = { kind: 'null' }

describe('the bucket of a case', () => {
  it('is one for every answer beside every outcome', () => {
    const servers: Answer[] = [value('1'), none, error('22012')]
    const given: Record<string, readonly [Ours, ...string[]]> = {
      'the same value': [value('1'), 'agrees', 'wrong value', 'wrong error'],
      'another value': [value('2'), 'wrong value', 'wrong value', 'wrong error'],
      null: [none, 'wrong value', 'agrees', 'wrong error'],
      'the same error': [error('22012'), 'wrong error', 'wrong error', 'agrees'],
      'another error': [error('22003'), 'wrong error', 'wrong error', 'wrong error'],
      present: [{ kind: 'present' }, 'undecided by the database', 'wrong value', 'wrong error'],
      unknown: [{ kind: 'unknown' }, ...servers.map(() => 'undecided by the database')],
      unimplemented: [{ kind: 'unimplemented' }, ...servers.map(() => 'unsupported')],
      unsupported: [{ kind: 'unsupported', reason: 'x' }, ...servers.map(() => 'unsupported')],
      refused: [{ kind: 'refused', code: '0A000' }, ...servers.map(() => 'refused by the server')],
      'over budget': [{ kind: 'over budget', limit: '1 s' }, ...servers.map(() => 'over budget')],
      threw: [{ kind: 'threw', message: 'x' }, ...servers.map(() => 'generator fault')],
    }
    for (const [name, [ours, ...expected]] of Object.entries(given))
      expect([name, servers.map((server) => bucketOf(server, ours))]).toEqual([name, expected])
    expect(new Set(Object.values(given).flatMap(([, ...expected]) => expected))).toEqual(
      new Set(buckets),
    )
  })

  it('is the budget’s where the server was not asked', () => {
    expect(bucketOf({ kind: 'large' }, { kind: 'unknown' })).toBe('over budget')
  })

  it('fails the run for an outcome it does not know', () => {
    expect(() => bucketOf(none, { kind: 'strange' } as unknown as Ours)).toThrow('Unclassified')
  })
})

it('a row stands for the others by how much it tells', () => {
  expect(tellingRow([none, { kind: 'large' }, value(''), error('22012'), value('a')])).toBe(4)
  expect(tellingRow([none, value(''), error('22012')])).toBe(2)
  expect(tellingRow([{ kind: 'large' }, none])).toBe(1)
})

it('each leaf takes every value its type has over the rows', () => {
  for (const { length } of Object.values(baseValues))
    for (const position of [0, 1, 2, 5])
      expect(
        new Set(
          [...Array(valueRows * length).keys()].map((row) => valueIndex(row, position, length)),
        ).size,
      ).toBe(length)
})

describe('what did not end', () => {
  const task = { batch: 1, positions: [10, 11, 12, 13, 14] }
  const positions = (from: number, to: number): (readonly number[])[] =>
    without(task, { from, to }).map((item) => item.positions)
  it('is taken out alone where it is told', () => {
    expect(positions(2, 3)).toEqual([[10, 11, 13, 14]])
  })
  it('is looked for in halves where it is not', () => {
    expect(positions(1, 4)).toEqual([[10, 14], [11], [12, 13]])
    expect(positions(0, 5)).toEqual([
      [10, 11],
      [12, 13, 14],
    ])
  })
})

it('tallies are added up', () => {
  const wrong = { id: 1 } as Wrong
  expect(
    merge([
      { counts: { a: 1 }, reasons: { r: 2 }, untaken: { u: 1 }, wrong: [wrong] },
      { counts: { a: 2, b: 1 }, reasons: {}, untaken: { u: 2, v: 1 }, wrong: [] },
    ]),
  ).toEqual({
    counts: { a: 3, b: 1 },
    reasons: { r: 2 },
    untaken: { u: 3, v: 1 },
    wrong: [wrong],
  })
})

describe('a wrong case of two steps', () => {
  const instance = (name: string): Instance => ({
    id: name,
    applied: null,
    step: { kind: 'function', name, operands: ['int4'], derived: false, sql: () => name },
    types: ['int4'],
    sql: ([operand]) => `${name}(${operand})`,
    result: 'int4',
  })
  const combination = (outer: Instance, inner: Instance | null): Combination => ({
    outer,
    slot: 0,
    inner,
    constants: true,
    result: 'int4',
  })
  const form = 'written, columns'
  const asCase = (item: Combination, texts: string[]): WrongCase => ({
    combination: item,
    texts,
    wrong: {
      id: 0,
      form,
      bucket: 'wrong value',
      rows: 1,
      row: 0,
      expression: item.outer.sql([item.inner?.sql(texts) ?? texts[0]!]),
      server: 'value 1',
      ours: 'value 2',
    },
  })
  const [f, g] = [instance('f'), instance('g')]
  const whole = asCase(combination(f, g), ['7'])
  // The server gives 8 for g(7), or fails, and our side is wrong of the steps named.
  const asking = (wrong: readonly string[], fails = false): Asking => ({
    partsOf: (cases) =>
      Promise.resolve(
        cases.map(({ combination: item, texts }) => ({
          inner: { combination: combination(item.inner!, null), texts, form },
          outer: fails ? null : { combination: combination(f, null), texts: ['8'], form },
        })),
      ),
    wrongOf: (parts: readonly Part[]) =>
      Promise.resolve(
        parts.map((part) =>
          wrong.includes(part.combination.outer.step.name)
            ? asCase(part.combination, [...part.texts] as string[])
            : null,
        ),
      ),
  })
  const left = async (wrong: readonly string[], fails = false): Promise<string[]> =>
    (await shrink([whole], asking(wrong, fails))).map((item) => item.expression)

  it('is the inner step’s where that is wrong by itself', async () => {
    expect(await left(['f', 'g'])).toEqual(['g(7)'])
  })
  it('is the outer step’s where that is wrong over what the server gives for the inner', async () => {
    expect(await left(['f'])).toEqual(['f(8)'])
  })
  it('is of both where neither is', async () => {
    expect(await left([])).toEqual(['f(g(7))'])
    expect(await left(['f'], true)).toEqual(['f(g(7))'])
  })
  it('stays as it is where it is of one step', async () => {
    const single = asCase(combination(f, null), ['7'])
    expect((await shrink([single], asking(['f']))).map((item) => item.expression)).toEqual(['f(7)'])
  })
})

describe('a wrong case of three steps', () => {
  const instance = (name: string): Instance => ({
    id: name,
    applied: null,
    step: { kind: 'function', name, operands: ['int4'], derived: false, sql: () => name },
    types: ['int4'],
    sql: ([operand]) => `${name}(${operand})`,
    result: 'int4',
  })
  const [f, g, h] = [instance('f'), instance('g'), instance('h')]
  const combination = (outer: Instance, inner: Instance | null): Combination => ({
    outer,
    slot: 0,
    inner,
    constants: true,
    result: 'int4',
  })
  const form = 'written, columns'
  const asCase = (item: Combination, texts: readonly (string | null)[]): WrongCase => ({
    combination: item,
    texts,
    wrong: {
      id: 0,
      form,
      bucket: 'wrong value',
      rows: 1,
      row: 0,
      expression: combinationSql(item, texts as string[]),
      server: 'value 1',
      ours: 'value 2',
    },
  })
  const whole = asCase(combination(f, nested(g, 0, h, 'int4')), ['7'])
  // The server gives 8 for h(7) and 9 for g(8), and our side is wrong of the expressions named.
  const asking = (wrong: readonly string[]): Asking => ({
    partsOf: (cases) =>
      Promise.resolve(
        cases.map(({ combination: item, texts }) => {
          const within = item.inner!.within
          const part = (of: Combination, given: readonly (string | null)[]): Part => ({
            combination: of,
            texts: given,
            form,
          })
          return within === undefined
            ? {
                inner: part(combination(item.inner!, null), texts),
                outer: part(combination(item.outer as Instance, null), ['8']),
              }
            : {
                inner: part({ ...within, constants: true, result: 'int4' }, texts),
                outer: part(combination(item.outer as Instance, null), ['9']),
                between: part(
                  combination(item.outer as Instance, { ...within.outer, result: 'int4' }),
                  ['8'],
                ),
              }
        }),
      ),
    wrongOf: (parts: readonly Part[]) =>
      Promise.resolve(
        parts.map((part) =>
          wrong.includes(combinationSql(part.combination, part.texts as string[]))
            ? asCase(part.combination, part.texts)
            : null,
        ),
      ),
  })
  const left = async (wrong: readonly string[]): Promise<Shrunk> =>
    (await shrink([whole], asking(wrong)))[0]!

  it('is the inner pair’s, shrunk in its turn, where that is wrong by itself', async () => {
    expect((await left(['g(h(7))', 'h(7)'])).expression).toBe('h(7)')
    expect((await left(['g(h(7))', 'g(8)'])).expression).toBe('g(8)')
    expect((await left(['g(h(7))'])).expression).toBe('g(h(7))')
  })
  it('is the outer step’s over what the server gives for the inner pair', async () => {
    expect((await left(['f(9)', 'f(g(8))'])).expression).toBe('f(9)')
  })
  it('is the outer and the middle step’s over what the server gives for the inner one', async () => {
    const found = await left(['f(g(8))'])
    expect(found.expression).toBe('f(g(8))')
    expect(found.steps.map((step) => step.name)).toEqual(['f', 'g'])
  })
  it('is of all three where nothing less is wrong', async () => {
    const found = await left([])
    expect(found.expression).toBe('f(g(h(7)))')
    expect(found.steps.map((step) => step.name)).toEqual(['f', 'g', 'h'])
  })
})

describe('wrong cases as findings', () => {
  const item = (steps: [string, string][], rest: Partial<Shrunk> = {}): Shrunk => ({
    steps: steps.map(([kind, name]) => ({ kind, name, result: name.split('::').at(-1)! })),
    form: 'written, columns',
    bucket: 'wrong value',
    expression: steps.map(([, name]) => name).join(' over '),
    server: 'value 1',
    ours: 'value 2',
    ...rest,
  })
  const told = (items: readonly Shrunk[]): [string, Finding['sorts']][] =>
    groupFindings(items).map(({ steps, sorts }) => [steps, sorts])

  it('one step wrong in many combinations and forms is one', () => {
    const found = groupFindings([
      item([['function', 'f(int4)']], { expression: 'f(123)' }),
      item([['function', 'f(int4)']], { expression: 'f(1)', form: 'stored, columns' }),
      item([['function', 'f(int8)']], { expression: 'f(1234)' }),
      item([['function', 'f(int8)']], { expression: 'f(1234)', form: 'stored, columns' }),
    ])
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({
      steps: 'function f',
      sorts: [['wrong value', 4]],
      forms: ['stored, columns', 'written, columns'],
    })
    expect(found[0]!.representative.expression).toBe('f(1)')
  })
  it('a kind of cast wrong for many types is one, its sorts together', () => {
    const constants = { form: 'written, constants' }
    expect(
      told([
        item([['array cast', 'text[]::a[]']], constants),
        item([['array cast', 'int4[]::b[]']], { ...constants, bucket: 'wrong error' }),
        item([['array cast', 'int8[]::b[]']], constants),
      ]),
    ).toEqual([
      [
        'array cast',
        [
          ['wrong value', 2],
          ['wrong error', 1],
        ],
      ],
    ])
  })
  it('a kind of cast wrong in another place is another', () => {
    expect(
      told([
        item([['array cast', 'text[]::a[]']], { form: 'written, constants' }),
        item([['array cast', 'int4[]::b[]']]),
      ]),
    ).toHaveLength(2)
  })
  it('what a type’s input reads is told by the type and the answers', () => {
    const read = (expression: string, server: string, ours: string): Shrunk =>
      item([['cast from text', 'text::time']], { expression, server, ours, bucket: 'wrong error' })
    expect(
      told([
        read('a', 'error 22007', 'value 00:00:00'),
        read('b', 'error 22007', 'value 01:00:00'),
        read('c', 'error 22023', 'error 22007'),
        {
          ...read('d', 'error 22023', 'error 22007'),
          steps: [{ kind: 'cast from text', name: 'text::"d_time"', result: 'd_time' }],
        },
        {
          ...read('e', 'error 22007', 'error 22P02'),
          steps: [{ kind: 'cast from text', name: 'text::"time"[]', result: 'time[]' }],
        },
        {
          ...read('f', 'error 42704', 'error 22P02'),
          steps: [{ kind: 'cast from text', name: 'text::"oid"[]', result: 'oid[]' }],
        },
      ]),
    ).toEqual([
      ['cast from text to an array (error 22P02 for another)', [['wrong error', 2]]],
      ['cast from text to time (a value for error 22007)', [['wrong error', 2]]],
      ['cast from text to time (error 22007 for error 22023)', [['wrong error', 2]]],
    ])
  })
  it('a step wrong by itself is what is wrong over others in the same place', () => {
    const wrong = item([['array cast', 'text[]::a[]']])
    const over = (form: string): Shrunk =>
      item(
        [
          ['array cast', 'int4[]::b[]'],
          ['function', 'f(int4)'],
        ],
        { form },
      )
    expect(told([wrong, over('stored, columns')])).toEqual([['array cast', [['wrong value', 2]]]])
    expect(told([wrong, over('stored, constants')]).map(([steps]) => steps)).toEqual([
      'array cast',
      'array cast over function',
    ])
  })
  it('a step wrong together with many is one with their kind', () => {
    expect(
      told(
        ['f', 'g', 'h'].map((name) =>
          item([
            ['function', `${name}(text)`],
            ['subscript', 'subscript'],
          ]),
        ),
      ),
    ).toEqual([['function over subscript', [['wrong value', 3]]]])
    expect(
      told([
        item([
          ['slice', 'slice'],
          ['function', 'f(int4)'],
        ]),
        item([
          ['slice', 'slice'],
          ['operator', '+(int4,int4)'],
        ]),
      ]),
    ).toEqual([['slice over steps of 2 kinds', [['wrong value', 2]]]])
  })
  it('steps wrong together with many are one with the kinds of the others', () => {
    expect(
      told([
        item([
          ['function', 'f(int4)'],
          ['CASE', 'CASE'],
          ['cast', 'int4::text'],
        ]),
        item([
          ['function', 'g(int4)'],
          ['CASE', 'CASE'],
          ['operator', '+(int4,int4)'],
        ]),
      ]),
    ).toEqual([['function over CASE over steps of 2 kinds', [['wrong value', 2]]]])
  })
  it('the worst come first', () => {
    expect(
      told([
        item([['function', 'f()']], { bucket: 'generator fault', ours: 'threw x' }),
        item([['function', 'g()']], { bucket: 'wrong error' }),
        item([['function', 'h()']]),
      ]).map(([steps]) => steps),
    ).toEqual(['function h', 'function g', 'threw x'])
  })
  it('what was thrown is one wherever it was met', () => {
    const threw = { bucket: 'generator fault', ours: 'threw x' } as const
    expect(
      told([
        item([['function', 'f()']], threw),
        item(
          [
            ['subscript', 'subscript'],
            ['function', 'g()'],
          ],
          { ...threw, form: 'stored, constants' },
        ),
      ]),
    ).toEqual([['threw x', [['generator fault', 2]]]])
  })
})

describe('the fixtures’ answers', () => {
  const fixture: CombinationFixture = {
    cause: '',
    expression: '$1',
    operands: [['int4', '1']],
    server: 'value 1',
    forms: ['written, columns'],
  }
  const seen = (server: Answer, ours: Ours): Observed => ({
    id: 0,
    form: 'written, columns',
    row: 0,
    server,
    ours,
    bucket: bucketOf(server, ours),
    named: '',
  })
  const marked = { ...fixture, open: { 'written, columns': 'value 2' } }
  it('are silent where they are as they should be', () => {
    expect(complaints([fixture], [seen(value('1'), value('1'))])).toEqual([])
    expect(complaints([marked], [seen(value('1'), value('2'))])).toEqual([])
  })
  it('complain of everything else', () => {
    const reasons = (item: CombinationFixture, observed: Observed[]): string[] =>
      complaints([item], observed).map((text) => text.slice('$1 (written, columns): '.length))
    expect(reasons(fixture, [seen(value('1'), value('2'))])).toEqual(['value 2, not value 1'])
    expect(reasons(fixture, [seen(value('1'), { kind: 'unknown' })])).toEqual([
      'unknown, not value 1',
    ])
    expect(reasons(fixture, [seen(value('3'), value('3'))])).toEqual(['the server answers value 3'])
    expect(reasons(fixture, [])).toEqual(['not asked'])
    expect(reasons(marked, [seen(value('1'), value('1'))])).toEqual([
      'marked as open, and agrees with the server',
    ])
    expect(reasons(marked, [seen(value('1'), value('3'))])).toEqual(['value 3, not value 2'])
  })
  it('complain of a case left to the database that names other than the entry does', () => {
    const left = { ...fixture, open: { 'written, columns': 'unknown' }, named: 'the ctype' }
    const named = (what: string): Observed => ({
      ...seen(value('1'), { kind: 'unknown' }),
      named: what,
    })
    expect(complaints([left], [named('It reads the ctype.')])).toEqual([])
    expect(complaints([left], [named('')])).toEqual([
      '$1 (written, columns): names nothing, not the ctype',
    ])
    expect(complaints([left], [named('The zone.')])).toEqual([
      '$1 (written, columns): names The zone., not the ctype',
    ])
  })
  it('are asked in the operand forms of the forms they name, and in all where they name none', () => {
    expect(fixtureQuestion(fixture, 0).forms).toEqual(['columns'])
    expect(
      fixtureQuestion({ ...fixture, forms: ['stored, constants', 'written, fields'] }, 0).forms,
    ).toEqual(['constants', 'fields'])
    const { forms: _, ...unnamed } = fixture
    expect(fixtureQuestion(unnamed, 0).forms).toBeUndefined()
  })
})

describe('a result left to the database', () => {
  it('is traced to the call of the runtime that first gives it, reading none', () => {
    const [made, read] = compileEntries(
      [
        {
          expression: {
            kind: 'eval-scalar',
            expression: { kind: 'uncertain', type: 'pg_catalog.int4', reason: 'context' },
          },
          type: 'pg_catalog.int4',
        },
        {
          expression: {
            kind: 'eval-scalar',
            expression: { kind: 'input', type: 'pg_catalog.int4', name: 'x' },
          },
          type: 'pg_catalog.int4',
        },
      ],
      {},
    )
    const args = new Map([['x', { kind: 'Unknown' } as const]])
    if (made?.kind !== 'entry' || read?.kind !== 'entry') throw new Error('not compiled')
    expect([made.run(args), made.cause(args)]).toEqual([{ kind: 'unknown' }, 'int4Unresolved'])
    // What the value read already is, no call gives.
    expect([read.run(args), read.cause(args)]).toEqual([{ kind: 'unknown' }, null])
  })
})

describe('what is asked of the server', () => {
  let pg: PGlite
  beforeAll(async () => {
    pg = await prepareServer()
  }, 120_000)
  afterAll(() => pg.close())

  it('is answered row by row, an error alone', async () => {
    await createGiven(
      pg,
      [
        { name: 'a', spelled: 'text', texts: ['{1}', 'x', null] },
        { name: 'b', spelled: 'text', texts: ['', '', ''] },
      ],
      3,
    )
    const ask = (sql: string, large = 'false') => askRows(pg, [{ sql, large }])
    expect(await ask('(r.a::int4[])::text')).toEqual([[value('{1}'), error('22P02'), none]])
    // Over a constant `b` the planner drops the field that fails.
    expect(await ask('(ROW(r.a::int4[], r.b) IS NULL)::text')).toEqual([
      [value('false'), error('22P02'), value('false')],
    ])
    expect(await ask('r.a', "r.a='x'")).toEqual([[value('{1}'), { kind: 'large' }, none]])
    expect(await ask('r.a + 1')).toEqual(['42883'])
    expect(await askAlone(pg, ["'v'", 'NULL::text', '(1/0)::text'])).toEqual([
      value('v'),
      none,
      error('22012'),
    ])
  })

  it('is asked in every form an operand’s type takes, the same values in each', async () => {
    const observed: Observed[] = []
    const { untaken } = await runQuestions(
      { pg, context: await readContext(pg), values: new Map() },
      [
        {
          id: 0,
          kind: 'k',
          step: null,
          steps: 'k',
          contextual: [],
          columns: [{ name: 'a', spelled: '"int4"', texts: ['1', null] }],
          sql: ([a]) => `(${a} + 1)::text`,
        },
        {
          id: 1,
          kind: 'k',
          step: null,
          steps: 'k',
          contextual: [],
          columns: [{ name: 'b', spelled: '"int4"[]', texts: ['{1,2}', null] }],
          sql: ([b]) => `cardinality(${b})::text`,
        },
      ],
      2,
      undefined,
      (seen) => observed.push(seen),
    )
    const answers = (id: number): Map<string, string[]> => {
      const found = new Map<string, string[]>()
      for (const item of observed.filter((seen) => seen.id === id))
        found.set(item.form, [...(found.get(item.form) ?? []), answerText(item.server)])
      return found
    }
    const overRows = everyForm.filter((form) => !form.endsWith('constants'))
    expect([...answers(0).keys()].sort()).toEqual([...everyForm].sort())
    for (const form of overRows)
      expect([form, answers(0).get(form)]).toEqual([form, ['value 2', 'null']])
    expect([...answers(1).keys()].sort()).toEqual(
      everyForm.filter((form) => !form.endsWith('elements')).sort(),
    )
    expect(untaken).toEqual({ 'elements|"int4"[]|it has no array type': 1 })
  }, 120_000)

  it('is each node the parser puts in an expression, or told to be refused', async () => {
    expect(
      [...nodesOfExpression('CASE WHEN x THEN 1 ELSE (SELECT y + 1 FROM t) END')].sort(),
    ).toEqual(['A_Const', 'A_Expr', 'CaseExpr', 'CaseWhen', 'ColumnRef', 'String', 'SubLink'])
    expect(expressionNodes({ CreateStmt: { tableElts: [{ ColumnDef: {} }] } }).size).toBe(0)
    const coverage = await nodeCoverage(pg, new Set(['A_Expr', 'SubLink', 'NewNode']), ['1 + 1'])
    expect(coverage.constructed).toEqual(['A_Expr'])
    expect(coverage.refused['SubLink']).toBe('0A000')
    expect(coverage.missing).toEqual(['NewNode'])
  })
})

it('the report was written by runs that ended', () => {
  const report = readFileSync(
    new URL('../../tools/check-combinations/report.txt', import.meta.url),
    'utf8',
  )
  const runs = [...report.matchAll(/^ {2}(\d+) of (\d+) batches\.$/gmu)]
  expect(runs.length).toBeGreaterThan(0)
  for (const [, run, all] of runs) expect(run).toBe(all)
})

describe('the report’s sections', () => {
  const [two, three] = reportTitles.map((title) => `${title}\nbody of ${title}\n`)
  it('are each replaced by a run of their depth, the other kept', () => {
    expect(withSection(two!, three!)).toBe(two! + three!)
    expect(withSection(two! + three!, `${reportTitles[0]}\nnew\n`)).toBe(
      `${reportTitles[0]}\nnew\n` + three!,
    )
    expect(withSection(two! + three!, `${reportTitles[1]}\nnew\n`)).toBe(
      two! + `${reportTitles[1]}\nnew\n`,
    )
    expect(withSection(three!, two!)).toBe(two! + three!)
  })
})

describe('the kind of a step', () => {
  const catalog: Catalog = {
    types: new Map(
      ['int4', 'text', 'any'].map((key) => [
        key,
        {
          key,
          oid: 0,
          spelled: key,
          identity: key === 'any' ? 'pg_catalog."any"' : `pg_catalog.${key}`,
          kind: key === 'any' ? 'pseudo' : 'base',
          category: '',
          element: null,
          base: null,
          subtype: null,
          multirange: null,
          contextual: false,
          collatable: key === 'text',
          io: { input: 'i', output: 'i' },
          sized: [],
        } satisfies SqlType,
      ]),
    ),
    casts: [],
  }
  const called = (signature: string): Step => ({
    kind: 'function',
    name: signature,
    operands: [],
    derived: false,
    callable: builtinMetadata(signature),
    sql: () => '',
  })
  const plus = called('function:["pg_catalog","int4pl"](pg_catalog.int4,pg_catalog.int4)')
  const minus = called('function:["pg_catalog","int4mi"](pg_catalog.int4,pg_catalog.int4)')
  const concat = called('function:["pg_catalog","concat"](pg_catalog."any")')
  it('is the same for steps our code tells apart by nothing', () => {
    expect(kindOf(plus, catalog)).toBe(kindOf(minus, catalog))
    expect(kindOf(plus, catalog)).toBe('function: strict, immutable')
  })
  it('names what it is told apart by', () => {
    expect(kindOf(concat, catalog)).toBe(
      'function: not strict, stable, over any, variadic "any", resolved generally',
    )
  })
  it('is a construct’s own', () => {
    expect(kindOf({ ...plus, kind: 'CASE', callable: undefined }, catalog)).toBe('CASE')
  })
})

it('the steps standing for a kind are spread over its steps and types', () => {
  const instance = (name: string, type: string): Instance => {
    const step = steps.get(name) ?? {
      kind: 'k',
      name,
      operands: ['T'],
      derived: false,
      sql: () => name,
    }
    steps.set(name, step)
    return {
      id: `${name}(${type})`,
      applied: type,
      step,
      types: [type],
      sql: () => '',
      result: type,
    }
  }
  const steps = new Map<string, Step>()
  const all = [
    instance('a', 'int4'),
    instance('a', 'text'),
    instance('b', 'int4'),
    instance('c', 'int4'),
    instance('c', 'numeric'),
  ]
  expect([...representatives(all, () => 'k', 3).get('k')!].map((item) => item.id)).toEqual([
    'a(int4)',
    'c(numeric)',
    'a(text)',
  ])
})

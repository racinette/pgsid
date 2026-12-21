import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { TableInfo } from '../../src/catalog/types.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { portableCheckAtoms } from '../../src/codegen/shared/check-atom-support.js'
import type { CheckConstraintIdentity } from '../../src/codegen/shared/check-rust-names.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { buildNullabilityCatalog } from '../../src/query/catalog-adapter.js'
import { catalogCheckGroups } from '../../src/sql-semantics/catalog-checks.js'
import type { EvalBoolExpression } from '../../src/sql-semantics/check-expressions.js'
import { heldColumn, routineName } from '../../tools/check-combinations/batch.js'
import { literal, quoted } from '../../tools/check-combinations/catalog.js'
import {
  comparison,
  Lowerings,
  storedDefinition,
  unboundReason,
} from '../../tools/check-combinations/evaluate.js'
import {
  everyForm,
  fixtureQuestion,
  settingsKey,
  type CombinationFixture,
} from '../../tools/check-combinations/fixtures.js'
import {
  formName,
  operandForms,
  origins,
  type OperandForm,
  type Origin,
} from '../../tools/check-combinations/forms.js'
import { constantOf, type Column } from '../../tools/check-combinations/questions.js'
import { openServer, readContext, sessionSettings } from '../../tools/check-combinations/server.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'
import type { RangeInputCell } from '../../tools/check-rust/range-input.js'
import { combinationFixtures } from '../fixtures/sql-semantics/combinations.js'
import { rangeBoundProjection, readRangeBoundCell } from './check-range-fixtures.js'

// A fixture in one operand form: a table of its columns and the text it is compared with, whose
// one CHECK is the expression, in each origin the fixture names for that form.
type Case = {
  readonly fixture: CombinationFixture
  readonly id: number
  readonly form: OperandForm
  readonly origins: readonly Origin[]
  readonly table: string
  readonly written: string
  // The columns as the table has them, with the constant each is given in the row.
  readonly columns: readonly { readonly column: Column; readonly constant: string }[]
}

const constraint = 'combination'

const stateOf = (code: string): number => parseInt(code, 36)

// What a CHECK comparing the expression's text with the server's comes to, by what the expression
// gives: the server's answer agrees, and an open mark tells what our side answers instead.
function outcomeOf(answer: string, server: string): Outcome | { readonly unsupported: string } {
  if (answer.startsWith('unsupported: ')) return { unsupported: answer.slice(13) }
  if (answer === 'unknown') return { kind: 'Unknown' }
  if (answer === 'unimplemented') return { kind: 'Unimplemented' }
  if (answer === 'null') return { kind: 'Null' }
  if (answer.startsWith('error '))
    return { kind: 'Error', value: { state: stateOf(answer.slice(6)) } }
  if (answer.startsWith('value ')) return { kind: answer === server ? 'True' : 'False' }
  throw new Error(`No CHECK outcome for ${answer}`)
}

// The text the row gives the CHECK to compare with: the server's value, or any where it gives none.
const expectedText = (server: string): string =>
  server.startsWith('value ') ? server.slice(6) : ''

// What the server does with a row the CHECK is true, NULL, false or failing over.
const insertedFor = (server: string): string =>
  server.startsWith('error ') ? server.slice(6) : 'taken'

// The evaluator's input of a value, read from the server.
function inputOf(cell: RangeInputCell, text: string): Input {
  switch (cell.kind) {
    case 'Null':
    case 'Unknown':
      return { kind: cell.kind }
    case 'Error':
      return cell
    case 'Enum':
      return { kind: 'Value', value: cell.value.ordinal }
    // Their inputs are made from the text.
    case 'Numeric':
    case 'Bit':
    case 'Json':
    case 'Jsonb':
    case 'Network':
    case 'Macaddr':
    case 'Macaddr8':
    case 'Uuid':
      return { kind: 'Value', value: text }
    case 'Bytea':
      return { kind: 'Value', value: Buffer.from(cell.value).toString('hex') }
    case 'Float4UnspecifiedNan':
    case 'Float8UnspecifiedNan':
    case 'XmlRenderedText':
      throw new Error(`No input of ${cell.kind}`)
    default:
      return { kind: 'Value', value: cell.value }
  }
}

async function readInput(
  pg: PGlite,
  type: string,
  spelled: string,
  constant: string,
): Promise<Input> {
  const { rows } = await pg.query<{ value: string | null; text: string | null }>(
    `SELECT ${rangeBoundProjection('v', type)} AS value, v::text AS text FROM (SELECT ${constant}) t(v)`,
  )
  const { value, text } = rows[0]!
  if (value === null || text === null) return { kind: 'Null' }
  return inputOf(await readRangeBoundCell(pg, type, value, spelled), text)
}

describe('expressions that were answered wrongly, compiled in every target', () => {
  let pg: PGlite, context: CheckExecutionContext, directory: string
  beforeAll(async () => {
    pg = await openServer()
    context = await readContext(pg)
    for (const { setup } of combinationFixtures) if (setup !== undefined) await pg.exec(setup)
    directory = await mkdtemp(join(tmpdir(), 'pgsid-check-combinations-'))
  }, 120_000)
  afterAll(async () => {
    await pg.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })

  // The cases of the fixtures, each operand form a table, made and given its row in the session as
  // it stands.
  async function makeCases(
    fixtures: readonly (readonly [CombinationFixture, number])[],
  ): Promise<{ cases: Case[]; complaints: string[] }> {
    const cases: Case[] = [],
      complaints: string[] = []
    for (const [fixture, id] of fixtures) {
      const question = fixtureQuestion(fixture, id)
      const named = fixture.forms ?? everyForm
      for (const [at, form] of operandForms.entries()) {
        const own = origins.filter((origin) => named.includes(formName(origin, form)))
        if (own.length === 0) continue
        const say = (what: string): void => {
          for (const origin of own)
            complaints.push(`${fixture.expression} (${formName(origin, form)}): ${what}`)
        }
        const columns: Column[] = []
        for (const column of question.columns) {
          const held = form.holder ? await heldColumn(pg, form.holder, column) : column
          if (typeof held === 'string') say(`not asked: ${held}`)
          else columns.push(held)
        }
        if (columns.length < question.columns.length) continue
        const references = columns.map((column) => column.name)
        let written: string
        if (form.body !== undefined) {
          const routine = routineName(form, question)
          await pg.exec(
            form.body.made(
              routine,
              columns.map((column) => column.spelled),
              question.sql(columns.map((_, position) => `$${position + 1}`)),
            ),
          )
          written = `${quoted(routine)}(${references.join(',')})`
        } else
          written = question.sql(
            columns.map((column, position) => form.operand(column, 0, references[position]!)),
          )
        const table = `combination_${id}_${at}`
        try {
          await pg.exec(
            `CREATE TABLE ${table}(${[
              ...columns.map((column) => `${column.name} ${column.spelled}`),
              'expected text',
              `CONSTRAINT ${constraint} ${storedDefinition(written)}`,
            ].join(',')})`,
          )
        } catch (cause) {
          say(`refused by the server: ${(cause as { code?: string }).code}`)
          continue
        }
        const constants = columns.map((column) => constantOf(column, 0))
        let inserted = 'taken'
        try {
          await pg.exec(
            `INSERT INTO ${table} VALUES (${[
              ...constants,
              literal(expectedText(fixture.server)),
            ].join(',')})`,
          )
        } catch (cause) {
          inserted = (cause as { code?: string }).code ?? String(cause)
        }
        if (inserted !== insertedFor(fixture.server))
          say(`the server's CHECK comes to ${inserted}, not ${fixture.server}`)
        cases.push({
          fixture,
          id,
          form,
          origins: own,
          table,
          written,
          columns: columns.map((column, position) => ({
            column,
            constant: constants[position]!,
          })),
        })
      }
    }
    return { cases, complaints }
  }

  // The CHECKs of the cases as each origin lowers them, compiled and run in Rust, Go and TypeScript
  // over the row the server was given.
  async function runCases(
    cases: readonly Case[],
    declared: CheckExecutionContext,
    folder: string,
  ): Promise<{ complaints: string[]; lowered: number }> {
    const complaints: string[] = []
    const snapshot = await snapshotCatalog(pg)
    const { domains, enums, rangeTypes, compositeTypeGraph, functions } = snapshot
    const tableOf = (name: string): TableInfo =>
      snapshot.tables.find((table) => table.name === name)!
    const names = await buildNullabilityCatalog(snapshot)
    const stored = new Map(
      catalogCheckGroups(
        cases.map((item) => tableOf(item.table)),
        domains,
        [],
        enums,
        rangeTypes,
        compositeTypeGraph,
        declared,
        functions,
      ).map((group) => [group.source.name, group.checks[0]!.plan.expression]),
    )
    // The written one as an SQL expression of a query is lowered: its comparison, which reads the
    // row's text as a column.
    const lowered: {
      readonly item: Case
      readonly origin: Origin
      readonly name: string
      readonly expression: EvalBoolExpression
      readonly unbound?: string
    }[] = []
    for (const item of cases)
      for (const origin of item.origins) {
        const name = `${item.id} ${formName(origin, item.form)}`
        if (origin === 'stored') {
          const expression: EvalBoolExpression = stored.get(item.table) ?? { kind: 'uncertain' }
          const unbound = unboundReason(expression)
          lowered.push({
            item,
            origin,
            name,
            expression,
            ...(unbound === undefined ? {} : { unbound }),
          })
          continue
        }
        const [written] = Lowerings.ofTable(declared, snapshot, tableOf(item.table), names).written(
          [comparison(item.written)],
        )
        if (written!.kind === 'value')
          lowered.push({ item, origin, name, expression: written!.entry.expression })
        else if (written!.kind === 'unbound')
          lowered.push({
            item,
            origin,
            name,
            expression: { kind: 'uncertain' },
            unbound: written!.reason,
          })
        else
          complaints.push(
            `${item.fixture.expression} (${formName(origin, item.form)}): ${JSON.stringify(written)}`,
          )
      }
    const identity = ({ item, origin }: (typeof lowered)[number]): CheckConstraintIdentity => ({
      schema: 'public',
      kind: 'table',
      owner: item.table,
      constraint: origin,
    })
    const prepared = prepareCheckRustGroup(
      lowered.map((entry) => ({
        expression: portableCheckAtoms(entry.expression),
        identity: identity(entry),
      })),
      declared,
    )
    const supported = lowered.filter((entry, at) => {
      const check: { kind: string; reason?: string } =
        entry.unbound === undefined
          ? prepared.checks[at]!
          : { kind: 'unsupported', reason: entry.unbound }
      const { fixture } = entry.item
      const form = formName(entry.origin, entry.item.form)
      const marked = fixture.open?.[form]
      const expected = outcomeOf(marked ?? fixture.server, fixture.server)
      if (check.kind === 'supported') {
        if ('unsupported' in expected)
          complaints.push(`${fixture.expression} (${form}): supported, not ${marked}`)
        return !('unsupported' in expected)
      }
      if (!('unsupported' in expected) || expected.unsupported !== check.reason)
        complaints.push(
          `${fixture.expression} (${form}): unsupported: ${check.reason}, not ${marked ?? fixture.server}`,
        )
      return false
    })
    if (supported.length === 0) return { complaints, lowered: lowered.length }
    const group = prepareCheckRustGroup(
      supported.map((entry) => ({
        expression: portableCheckAtoms(entry.expression),
        identity: identity(entry),
      })),
      declared,
    )
    const rows: { name: string; row: Row; expected: Outcome }[] = []
    for (const [at, entry] of supported.entries()) {
      const check = group.checks[at]!
      if (check.kind !== 'supported') throw new Error(`${entry.name} is no longer supported`)
      const { fixture } = entry.item
      const row: Row = {
        expected: { kind: 'Value', value: expectedText(fixture.server) },
      }
      for (const input of check.inputs) {
        if (input.name === 'expected') continue
        const { column, constant } = entry.item.columns.find(
          (item) => item.column.name === input.name,
        )!
        row[input.name] = await readInput(pg, input.type, column.spelled, constant)
      }
      const form = formName(entry.origin, entry.item.form)
      const marked = fixture.open?.[form]
      const typescriptOnly = fixture.typescriptOnly?.includes(form) === true
      rows.push({
        name: entry.name,
        row,
        expected: outcomeOf(
          (typescriptOnly ? undefined : marked) ?? fixture.server,
          fixture.server,
        ) as Outcome,
        ...(typescriptOnly && marked !== undefined
          ? { typescript: outcomeOf(marked, fixture.server) as Outcome }
          : {}),
      })
    }
    const own = join(directory, folder)
    await rm(own, { recursive: true, force: true })
    await mkdir(own, { recursive: true })
    await runCheckParity(
      own,
      `combinations_${folder}`,
      group,
      supported.map((entry) => entry.name),
      rows,
    )
    return { complaints, lowered: lowered.length }
  }

  it('have the server’s answer as CHECKs in Rust, Go and TypeScript, but for those marked as open', async () => {
    const bySettings = new Map<string, (readonly [CombinationFixture, number])[]>()
    combinationFixtures.forEach((fixture, id) => {
      const key = settingsKey(fixture.settings)
      bySettings.set(key, [...(bySettings.get(key) ?? []), [fixture, id]])
    })
    const found: string[] = []
    let lowered = 0
    for (const [at, fixtures] of [...bySettings.values()].entries()) {
      const settings = fixtures[0]![0].settings
      if (settings !== undefined) await pg.exec(settings.sql)
      try {
        const made = await makeCases(fixtures)
        found.push(...made.complaints)
        const run = await runCases(
          made.cases,
          { ...context, ...settings?.context },
          `settings_${at}`,
        )
        found.push(...run.complaints)
        lowered += run.lowered
      } finally {
        if (settings !== undefined) await pg.exec(sessionSettings)
      }
    }
    expect(found).toEqual([])
    expect(lowered).toBe(
      combinationFixtures.reduce((sum, fixture) => sum + (fixture.forms ?? everyForm).length, 0),
    )
  }, 1_200_000)
})

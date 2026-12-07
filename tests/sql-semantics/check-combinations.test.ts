import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { runQuestions, type Observed } from '../../tools/check-combinations/batch.js'
import {
  complaints,
  fixtureQuestion,
  settingsKey,
  type CombinationFixture,
} from '../../tools/check-combinations/fixtures.js'
import { openServer, readContext, sessionSettings } from '../../tools/check-combinations/server.js'
import { questionFunctions } from '../../tools/check-combinations/questions.js'
import { combinationFixtures } from '../fixtures/sql-semantics/combinations.js'

describe('expressions that were answered wrongly', () => {
  let pg: PGlite, context: CheckExecutionContext
  beforeAll(async () => {
    pg = await openServer()
    context = await readContext(pg)
    await pg.exec(questionFunctions)
    for (const { setup } of combinationFixtures) if (setup !== undefined) await pg.exec(setup)
  }, 120_000)
  afterAll(() => pg.close())

  const answers = async (
    fixtures: readonly CombinationFixture[],
    declared: CheckExecutionContext,
  ): Promise<string[]> => {
    const observed: Observed[] = []
    await runQuestions(
      { pg, context: declared, values: new Map() },
      fixtures.map(fixtureQuestion),
      1,
      undefined,
      (seen) => observed.push(seen),
    )
    return complaints(fixtures, observed)
  }

  it('have the server’s answer in every form, but for those marked as open', async () => {
    const own = combinationFixtures.filter((fixture) => fixture.settings === undefined)
    expect(own.length).toBeGreaterThan(0)
    expect(await answers(own, context)).toEqual([])
  }, 300_000)

  it('have it under the settings an entry names', async () => {
    const others = new Map<string, CombinationFixture[]>()
    for (const fixture of combinationFixtures)
      if (fixture.settings !== undefined) {
        const key = settingsKey(fixture.settings)
        others.set(key, [...(others.get(key) ?? []), fixture])
      }
    expect(others.size).toBeGreaterThan(0)
    const found: string[] = []
    for (const fixtures of others.values()) {
      const { sql, context: declared } = fixtures[0]!.settings!
      await pg.exec(sql)
      found.push(...(await answers(fixtures, { ...context, ...declared })))
      await pg.exec(sessionSettings)
    }
    expect(found).toEqual([])
  }, 300_000)

  it('are each one entry', () => {
    const keys = combinationFixtures.map((fixture) =>
      JSON.stringify([fixture.expression, fixture.operands, settingsKey(fixture.settings)]),
    )
    expect(keys.filter((key, at) => keys.indexOf(key) !== at)).toEqual([])
  })
})

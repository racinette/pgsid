import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { check, runAggregate, runRule } from 'espalier'
import { worldPurpose } from './world-purpose.js'
// Espalier rules are runtime JavaScript modules, not TypeScript sources.
// @ts-expect-error -- this in-repository .mjs rule intentionally has no declaration file
import * as fixtureRule from '../../../espalier/tests/unit/query/worlds/[world]/[fixture].sql.mjs'
// @ts-expect-error -- this in-repository .mjs rule intentionally has no declaration file
import * as healthRule from '../../../espalier/tests/unit/query/worlds/[...world]/world-health.mjs'
// @ts-expect-error -- this in-repository .mjs rule intentionally has no declaration file
import * as rungReachRule from '../../../espalier/tests/unit/query/worlds/[...world]/rung-reach.mjs'
// @ts-expect-error -- this in-repository .mjs rule intentionally has no declaration file
import * as sharedFixtureRule from '../../../espalier/tests/unit/query/fixtures/[fixture].sql.mjs'
// @ts-expect-error -- this in-repository .mjs rule intentionally has no declaration file
import * as checkSeedRule from '../../../espalier/tests/unit/query/worlds/[world]/check-seed.sql.mjs'

const PATH = 'tests/unit/query/worlds/example/contract.sql'
const GROUPED = `-- @args [1, 2]
-- @param 1 nullable
-- @param 2 nullable
-- @param-reject 1,2
-- @null-group 0*,1
SELECT
  $1 AS left_value,  -- @nullable
  $2 AS right_value -- @nullable
`

async function codes(source: string) {
  const issues = await runRule(fixtureRule, {
    path: PATH,
    tree: { [PATH]: source },
  })
  return issues.map((issue) => issue.code)
}

async function sharedCodes(source: string) {
  const path = 'tests/unit/query/fixtures/example.sql'
  const issues = await runRule(sharedFixtureRule, {
    path,
    tree: { [path]: source },
  })
  return issues.map((issue) => issue.code)
}

function worldCorpus(sourceWorld = '001_shipping', targetWorld = sourceWorld) {
  const directory = join(__dirname, 'worlds', sourceWorld)
  const sourcePaths = readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort()
  const paths = sourcePaths.map((name) => `tests/unit/query/worlds/${targetWorld}/${name}`)
  const tree = Object.fromEntries(
    sourcePaths.map((name) => [
      `tests/unit/query/worlds/${targetWorld}/${name}`,
      readFileSync(join(directory, name), 'utf8'),
    ]),
  )
  const matches = paths.map((path) => ({ path, captures: { world: [targetWorld] } }))
  return { matches, paths, tree }
}

describe('Espalier query-fixture rule', () => {
  const checkOptions = {
    cwd: process.cwd(),
    config: 'espalier.config.yaml',
  } as const

  it('accepts the complete governed non-world query test tree', async () => {
    const paths = readdirSync(__dirname)
      .filter((name) => name !== 'worlds')
      .map((name) => `tests/unit/query/${name}`)
    const issues = await check({
      ...checkOptions,
      paths,
    })

    // A constraint over the whole repository reports its recorded debt here too.
    expect(issues.filter((issue) => issue.severity !== 'info' && !issue.debt)).toEqual([])
  })

  it('accepts every governed world declaration', async () => {
    const rules = [
      'tests/unit/query/worlds/[world]/[fixture].sql.mjs',
      'tests/unit/query/worlds/[world]/data.sql.mjs',
      'tests/unit/query/worlds/[world]/check-seed.sql.mjs',
      'tests/unit/query/worlds/[world]/schema.sql.mjs',
    ]
    const checks = await Promise.all(
      rules.map((rule) => check({ ...checkOptions, paths: ['tests/unit/query/worlds'], rule })),
    )
    expect(checks.flat().filter((issue) => issue.severity !== 'info')).toEqual([])
  })

  it('accepts the complete world health aggregate', async () => {
    const issues = await check({
      ...checkOptions,
      paths: ['tests/unit/query/worlds'],
      rule: 'tests/unit/query/worlds/[...world]/world-health.mjs',
    })
    expect(issues.filter((issue) => issue.severity !== 'info')).toEqual([])
    const foundCodes = issues.map((issue) => issue.code)
    const worldCount = readdirSync(join(__dirname, 'worlds')).filter((name) =>
      statSync(join(__dirname, 'worlds', name)).isDirectory(),
    ).length
    expect(foundCodes.filter((code) => code === 'world_health')).toHaveLength(1)
    expect(foundCodes.filter((code) => code === 'world_health_ratios')).toHaveLength(1)
    expect(foundCodes.filter((code) => code === 'world_health_composition')).toHaveLength(1)
    expect(foundCodes.filter((code) => code === 'world_health_detail')).toHaveLength(worldCount)
  }, 180_000)

  it('accepts the complete world rung-reach aggregate', async () => {
    const issues = await check({
      ...checkOptions,
      paths: ['tests/unit/query/worlds'],
      rule: 'tests/unit/query/worlds/[...world]/rung-reach.mjs',
    })
    expect(issues.filter((issue) => issue.severity !== 'info')).toEqual([])
    const foundCodes = issues.map((issue) => issue.code)
    const worldCount = readdirSync(join(__dirname, 'worlds')).filter(
      (name) =>
        statSync(join(__dirname, 'worlds', name)).isDirectory() &&
        worldPurpose(readFileSync(join(__dirname, 'worlds', name, 'schema.sql'), 'utf8')) ===
          'queries',
    ).length
    expect(foundCodes.filter((code) => code === 'world_rung_reach')).toHaveLength(1)
    expect(foundCodes.filter((code) => code === 'world_rung_reach_detail')).toHaveLength(worldCount)
  }, 180_000)

  it('accepts a fully declared grouped contract', async () => {
    await expect(codes(GROUPED)).resolves.toEqual([])
  })

  it('accepts explicit empty contract channels', async () => {
    const source = `-- @params none
-- @null-groups none
-- @param-rejections none
SELECT 1 -- @notNull
`
    await expect(codes(source)).resolves.toEqual([])
  })

  it('rejects more than one SQL statement in a fixture', async () => {
    expect(await codes(`${GROUPED};\nSELECT 1 -- @notNull\n`)).toContain('fixture_statement_count')
  })

  it.each([
    [
      'output nullability',
      (source: string) => source.replace(/\s*-- @nullable/g, ''),
      'missing_output_contract',
    ],
    [
      'parameter nullability',
      (source: string) => source.replace('-- @param 2 nullable\n', ''),
      'missing_parameter_contract',
    ],
    [
      'control bindings',
      (source: string) => source.replace('-- @args [1, 2]\n', ''),
      'missing_control_binding',
    ],
    [
      'output groups',
      (source: string) => source.replace('-- @null-group 0*,1\n', ''),
      'missing_output_group_contract',
    ],
    [
      'parameter groups',
      (source: string) => source.replace('-- @param-reject 1,2\n', ''),
      'missing_parameter_group_contract',
    ],
  ])('rejects a missing %s declaration', async (_name, mutate, expected) => {
    expect(await codes(mutate(GROUPED))).toContain(expected)
  })

  it('rejects a group member presented as flat not-null', async () => {
    expect(
      await codes(GROUPED.replace('left_value,  -- @nullable', 'left_value,  -- @notNull')),
    ).toContain('invalid_output_group_member')
  })

  it('rejects an unconditionally required parameter in a joint set', async () => {
    expect(await codes(GROUPED.replace('-- @param 1 nullable', '-- @param 1 notNull'))).toContain(
      'invalid_parameter_group_member',
    )
  })
})

describe('Espalier CHECK input policy', () => {
  it.each([
    ["timezone(interval '2147483648 seconds', timetz '12:00+02')", true],
    ["pg_catalog.timezone(interval '16 hours', timestamptz '2000-01-01+00')", true],
    ["timezone(interval '1 hour', timestamp '2000-01-01')::timestamptz", true],
    ["timezone(text 'America/New_York', timetz '12:00+02')", false],
    ['clock_timestamp()', false],
    ["timezone(interval '1 hour', current_timestamp)", false],
    ["timezone(interval '1 hour', (SELECT timetz '12:00+02'))", false],
    ["other.timezone(interval '1 hour', timetz '12:00+02')", false],
  ])('checks constant construction for %s', async (input, allowed) => {
    const path = 'tests/unit/query/worlds/example/check-seed.sql'
    const issues = await runRule(checkSeedRule, {
      path,
      tree: { [path]: `-- name: input\nINSERT INTO example (value) VALUES (${input});` },
    })
    expect(issues.map((issue) => issue.code).includes('check_seed_literal')).toBe(!allowed)
  })
})

describe('Espalier shared-fixture group rule', () => {
  it('accepts independently declared positive groups', async () => {
    await expect(sharedCodes(GROUPED)).resolves.toEqual([])
  })

  it('accepts explicit empty group channels', async () => {
    const source = `-- @null-groups none
-- @param-rejections none
SELECT 1 -- @notNull
`
    await expect(sharedCodes(source)).resolves.toEqual([])
  })

  it.each([
    ['output', '-- @param-rejections none\n', 'missing_output_group_contract'],
    ['parameter', '-- @null-groups none\n', 'missing_parameter_group_contract'],
  ])('rejects a missing %s group channel', async (_name, retained, expected) => {
    expect(await sharedCodes(`${retained}SELECT 1 -- @notNull\n`)).toContain(expected)
  })

  it('rejects positive and empty declarations for the same channel', async () => {
    const found = await sharedCodes(
      `-- @null-group 0*,1
-- @null-groups none
-- @param-reject 1,2
-- @param-rejections none
-- @param 1 nullable
-- @param 2 nullable
SELECT $1, -- @nullable
       $2  -- @nullable
`,
    )
    expect(found).toContain('contradictory_output_group_contract')
    expect(found).toContain('contradictory_parameter_group_contract')
  })

  it('rejects malformed and duplicate positive declarations', async () => {
    const found = await sharedCodes(
      `-- @null-group 0,1
-- @null-group 1*,0
-- @null-group 0*,1
-- @param-reject 1,1
-- @param-reject 2,1
-- @param-reject 1,2
-- @param 1 nullable
-- @param 2 nullable
SELECT $1, -- @nullable
       $2  -- @nullable
`,
    )
    expect(found).toContain('invalid_output_group_contract')
    expect(found).toContain('duplicate_output_group_contract')
    expect(found).toContain('invalid_parameter_group_contract')
    expect(found).toContain('duplicate_parameter_group_contract')
  })

  it('rejects group members whose flat contracts are inconsistent', async () => {
    const found = await sharedCodes(
      GROUPED.replace('left_value,  -- @nullable', 'left_value,  -- @notNull').replace(
        '-- @param 1 nullable',
        '-- @param 1 notNull',
      ),
    )
    expect(found).toContain('invalid_output_group_member')
    expect(found).toContain('invalid_parameter_group_member')
  })
})

describe('Espalier world-health aggregate', () => {
  const checkCorpus = (
    schema: string,
    seed = '-- name: accepted\nINSERT INTO arrivals (id,local_at,instant_at) VALUES (1,1,1);\n-- name: rejected\nINSERT INTO arrivals (id,local_at,instant_at) VALUES (2,1,2);\n',
  ) => {
    const tree = {
      'tests/unit/query/worlds/001_arrivals/schema.sql': schema,
      'tests/unit/query/worlds/001_arrivals/data.sql': 'INSERT INTO arrivals VALUES (0,0,0);',
      'tests/unit/query/worlds/001_arrivals/check-seed.sql': seed,
    }
    return {
      tree,
      matches: Object.keys(tree).map((path) => ({ path, captures: { world: ['001_arrivals'] } })),
    }
  }
  const checkSchema = `-- @world checks
CREATE TABLE arrivals (id int PRIMARY KEY, local_at int, instant_at int,
  CHECK (local_at = instant_at));`

  it('accepts a CHECK world without query fixtures or join quotas', async () => {
    const corpus = checkCorpus(checkSchema)
    const options = {
      ...corpus,
      pattern: 'tests/unit/query/worlds/**/*.sql',
      at: 'tests/unit/query/worlds/',
    }
    const health = await runAggregate(healthRule, options)
    const reach = await runAggregate(rungReachRule, options)
    expect([...health, ...reach].filter((issue) => issue.severity !== 'info')).toEqual([])
    expect(health.find((issue) => issue.code === 'world_health')!.metadata).toMatchObject({
      queryWorlds: 0,
      checkWorlds: 1,
    })
    expect(reach.find((issue) => issue.code === 'world_rung_reach')!.metadata).toMatchObject({
      worlds: { count: 0 },
    })
  })

  it('retains query requirements when a world omits its CHECK declaration', async () => {
    const corpus = checkCorpus(checkSchema.replace('-- @world checks\n', ''))
    const issues = await runAggregate(healthRule, {
      ...corpus,
      patterns: ['tests/unit/query/worlds/**/*.sql'],
      at: 'tests/unit/query/worlds/',
    })
    expect(
      issues.some(
        (issue) => issue.code === 'world_health_violation' && issue.message.includes('no fixtures'),
      ),
    ).toBe(true)
  })

  it('rejects CHECK worlds with empty INSERT cases or no constraints', async () => {
    for (const corpus of [
      checkCorpus(checkSchema, ''),
      checkCorpus(
        '-- @world checks\nCREATE TABLE arrivals (id int, local_at int, instant_at int);',
      ),
    ]) {
      const issues = await runAggregate(healthRule, {
        ...corpus,
        patterns: ['tests/unit/query/worlds/**/*.sql'],
        at: 'tests/unit/query/worlds/',
      })
      expect(issues.some((issue) => issue.code === 'world_health_violation')).toBe(true)
    }
  })

  it('rejects CHECK declarations that hide query fixtures', async () => {
    const corpus = checkCorpus(checkSchema)
    const path = 'tests/unit/query/worlds/001_arrivals/question.sql'
    const issues = await runAggregate(healthRule, {
      tree: { ...corpus.tree, [path]: 'SELECT * FROM arrivals;' },
      matches: [...corpus.matches, { path, captures: { world: ['001_arrivals'] } }],
      patterns: ['tests/unit/query/worlds/**/*.sql'],
      at: 'tests/unit/query/worlds/',
    })
    expect(
      issues.some(
        (issue) =>
          issue.code === 'world_health_violation' &&
          issue.message.includes('cannot contain query fixtures'),
      ),
    ).toBe(true)
  })

  it('rejects duplicate or unrecognized world purposes', () => {
    expect(() => worldPurpose('-- @world checks\n-- @world queries')).toThrow('exactly one')
    expect(() => worldPurpose('-- @world typo')).toThrow('exactly one')
  })
  it('cannot silently pass an empty corpus', async () => {
    expect(healthRule.aggregate).toBe(true)
    expect(healthRule.targets).toEqual(['*/*.sql'])

    const issues = await runAggregate(healthRule, { matches: [] })
    expect(issues.map((issue) => issue.code)).toContain('world_corpus_empty')
  })

  it('rejects a world whose schema loses its required shape', async () => {
    const { matches, tree } = worldCorpus()
    tree['tests/unit/query/worlds/001_shipping/schema.sql'] = 'SELECT 1;\n'

    const issues = await runAggregate(healthRule, {
      matches,
      patterns: ['tests/unit/query/worlds/**/*.sql'],
      at: 'tests/unit/query/worlds/',
      tree,
    })

    expect(issues).toContainEqual(
      expect.objectContaining({
        code: 'world_health_violation',
        path: 'tests/unit/query/worlds/001_shipping/schema.sql',
      }),
    )
    expect(issues).toContainEqual(
      expect.objectContaining({
        code: 'world_composition_regression',
        message: 'additivity: 99 → 0',
      }),
    )
  })

  it('requires composition growth as worlds are added', async () => {
    const shipping = worldCorpus()
    const flat = worldCorpus('001_shipping', '002_flat')
    flat.tree['tests/unit/query/worlds/002_flat/schema.sql'] =
      `CREATE TABLE parent (id int PRIMARY KEY);
CREATE TABLE child (id int PRIMARY KEY, parent_id int NOT NULL REFERENCES parent (id));
CREATE TABLE sibling (id int PRIMARY KEY, parent_id int NOT NULL REFERENCES parent (id));
`

    const issues = await runAggregate(healthRule, {
      matches: [...shipping.matches, ...flat.matches],
      patterns: ['tests/unit/query/worlds/**/*.sql'],
      at: 'tests/unit/query/worlds/',
      tree: { ...shipping.tree, ...flat.tree },
    })

    expect(issues).toContainEqual(
      expect.objectContaining({
        code: 'world_composition_growth_below_floor',
        message: 'composition growth surplus is 0 across 2 worlds; 1 required',
      }),
    )
    expect(issues).toContainEqual(
      expect.objectContaining({
        code: 'world_composition_marginal_below_floor',
        path: 'tests/unit/query/worlds/002_flat/schema.sql',
      }),
    )
  })
})

describe('Espalier world rung-reach aggregate', () => {
  it('rejects a world that does not reach its individual floors', async () => {
    const { matches, paths, tree } = worldCorpus()
    for (const path of paths) {
      if (!path.endsWith('/schema.sql') && !path.endsWith('/data.sql')) tree[path] = 'SELECT 1;\n'
    }

    const issues = await runAggregate(rungReachRule, {
      matches,
      patterns: ['tests/unit/query/worlds/**/*.sql'],
      at: 'tests/unit/query/worlds/',
      tree,
    })

    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining([
        'world_rung_reach_below_floor',
        'world_pair_reach_below_floor',
        'world_pair_diversity_below_floor',
      ]),
    )
  })

  it('rejects a new world that merely repeats existing pair reach', async () => {
    const shipping = worldCorpus()
    const library = worldCorpus('002_library')
    const duplicate = worldCorpus('001_shipping', '003_shipping-copy')

    const issues = await runAggregate(rungReachRule, {
      matches: [...shipping.matches, ...library.matches, ...duplicate.matches],
      patterns: ['tests/unit/query/worlds/**/*.sql'],
      at: 'tests/unit/query/worlds/',
      tree: { ...shipping.tree, ...library.tree, ...duplicate.tree },
    })

    expect(issues).toContainEqual(
      expect.objectContaining({
        code: 'world_pair_marginal_below_floor',
        path: 'tests/unit/query/worlds/003_shipping-copy/schema.sql',
        message: '003_shipping-copy: adds 0 rung pairs beyond its predecessors; 4 required',
      }),
    )
    expect(issues.map((issue) => issue.code)).not.toContain('world_pair_diversity_below_floor')
    expect(issues.map((issue) => issue.code)).not.toContain('world_rung_reach_below_floor')
    expect(issues.map((issue) => issue.code)).not.toContain('world_pair_reach_below_floor')
  })

  it('requires a zero-padded admission prefix', async () => {
    const corpus = worldCorpus('001_shipping', 'shipping')

    const issues = await runAggregate(rungReachRule, {
      matches: corpus.matches,
      patterns: ['tests/unit/query/worlds/**/*.sql'],
      at: 'tests/unit/query/worlds/',
      tree: corpus.tree,
    })

    expect(issues).toContainEqual(
      expect.objectContaining({
        code: 'world_admission_order_invalid',
        path: 'tests/unit/query/worlds/shipping/schema.sql',
      }),
    )
  })

  it('requires contiguous admission ordinals starting at 001', async () => {
    const corpus = worldCorpus('001_shipping', '002_shipping')

    const issues = await runAggregate(rungReachRule, {
      matches: corpus.matches,
      patterns: ['tests/unit/query/worlds/**/*.sql'],
      at: 'tests/unit/query/worlds/',
      tree: corpus.tree,
    })

    expect(issues).toContainEqual(
      expect.objectContaining({
        code: 'world_admission_order_invalid',
        message: 'world admission prefixes must be unique and contiguous from 001; found 002',
      }),
    )
  })
})

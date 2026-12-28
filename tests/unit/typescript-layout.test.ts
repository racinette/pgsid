import { describe, expect, it } from 'vitest'
import { parseConfigString } from '../../src/config/loader.js'
import { withColumnFacts } from '../support/column-facts.js'
import { createTypescriptCodegenTarget } from '../../src/codegen/typescript/target.js'

const parse = (runtime: string) =>
  parseConfigString(`
migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  codegen:
    typescript:
      jsonSchemas:
        types: packages/types/jsonschemas
        ${runtime}
      queries:
        out:
          queries: {types: packages/types/queries, runtime: apps/api/db/queries}
          queries/reports: {types: packages/types/reports}
`)

const catalog = withColumnFacts({ 'public.events.payload': { jsonSchema: 'Payload' } })

describe('TypeScript declaration and runtime configuration', () => {
  it('normalizes validator runtime shorthand and inherits automatic checking by default', () => {
    const config = parse('runtime: packages/validation')
    expect(config.sql.codegen?.typescript?.jsonSchemas).toEqual({
      types: 'packages/types/jsonschemas',
      runtime: { outDir: 'packages/validation', validate: true },
    })
  })

  it('retains manual validators when automatic checking is disabled', () => {
    expect(
      parse('runtime: {outDir: packages/validation, validate: false}').sql.codegen?.typescript
        ?.jsonSchemas.runtime,
    ).toEqual({ outDir: 'packages/validation', validate: false })
    expect(parse('').sql.codegen?.typescript?.jsonSchemas.runtime).toBeUndefined()
  })

  it('routes declarations and runtime independently, preserving SQL source layout', () => {
    const config = parse('')
    const target = createTypescriptCodegenTarget(
      config,
      {},
      { baseDirectory: '/workspace', catalog, key: 'layout' },
    )!
    expect(target.routeQuery('queries/admin/events.sql')?.outputs).toEqual([
      { kind: 'types', path: '/workspace/packages/types/queries/admin/events' },
      {
        kind: 'runtime',
        path: '/workspace/apps/api/db/queries/admin/events',
        root: '/workspace/apps/api/db/queries',
      },
    ])
    expect(target.routeQuery('queries/reports/Monthly.sql')?.outputs).toEqual([
      { kind: 'types', path: '/workspace/packages/types/reports/Monthly' },
    ])
  })
  it('emits shared declarations without a validator runtime or database implementation', () => {
    const target = createTypescriptCodegenTarget(
      parse(''),
      { Payload: { type: 'object' } },
      { baseDirectory: '/workspace', catalog, key: 'types' },
    )!
    const result = target.renderSupport!()
    expect(result.diagnostics).toEqual([])
    expect(result.artifacts.map((artifact) => artifact.path)).toEqual([
      '/workspace/packages/types/jsonschemas/Payload.ts',
      '/workspace/packages/types/jsonschemas/index.ts',
    ])
    expect(result.artifacts.every((artifact) => artifact.kind === 'types')).toBe(true)
  })

  it('rejects keys it does not know', () => {
    expect(() =>
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql: {codegen: {typescript: {queries: {out: {queries: {types: types, wrappers: runtime}}}}}}',
      ),
    ).toThrow('wrappers')
    expect(() =>
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql: {codegen: {typescript: {jsonSchemas: {runtimeValidation: true}}}}',
      ),
    ).toThrow('runtimeValidation')
  })

  it('reports declaration/runtime module collisions and unsupported shared validators', () => {
    const config = parse('runtime: packages/types/jsonschemas')
    const target = createTypescriptCodegenTarget(
      config,
      { Payload: { type: 'object' } },
      { baseDirectory: '/workspace', catalog, key: 'collision' },
    )!
    expect(target.renderSupport!().diagnostics[0]?.message).toContain(
      'different module destinations',
    )
    const unsupported = createTypescriptCodegenTarget(
      parse('runtime: packages/validation'),
      { Payload: { unevaluatedProperties: false } },
      { baseDirectory: '/workspace', catalog, key: 'unsupported' },
    )!
    expect(unsupported.renderSupport!().diagnostics[0]?.message).toContain(
      'Unsupported JSON Schema assertion',
    )
    expect(
      unsupported.renderQueries([], {
        target: 'typescript',
        outputs: [{ kind: 'types', path: '/workspace/types' }],
      }).artifacts,
    ).toEqual([])
  })
})

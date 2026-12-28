import { describe, expect, it } from 'vitest'
import { parseConfigString } from '../../src/config/loader.js'
import { printNode } from '../../src/codegen/typescript/ast.js'
import { resolveTypescriptPgType } from '../../src/codegen/typescript/type-mapping.js'
import { createGoTypeContext, resolveGoPgType } from '../../src/codegen/go/type-mapping.js'
import { go, printGoFile } from '../../src/codegen/go/ast.js'
import {
  assertDeclaredDimensionTargets,
  declaredDimensions,
  entryDimensions,
  entryDimensionsSetting,
  resolveArrayDimensions,
} from '../../src/codegen/shared/array-dimensions.js'
import { parseQueryFile } from '../../src/query-file.js'
import type { ValueLineage } from '../../src/query/value-lineage.js'

const config = parseConfigString(
  'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n    typescript: {}',
)
const column: ValueLineage = {
  kind: 'column',
  column: { schema: 'public', relation: 'arrays', column: 'matrix' },
  resolvedType: 'integer[]',
}
const columns = { 'public.arrays.matrix': { dimensions: [2] } }

describe('array dimensions', () => {
  it('types an array by each count declared', () => {
    const type = resolveTypescriptPgType(
      'integer[]',
      config,
      undefined,
      undefined,
      undefined,
      [1, 2],
    ).type
    expect(printNode(type).replace(/\s+/gu, ' ')).toBe(
      '_PgsidPg.PgArray<_PgsidPg.Int4, 1> | _PgsidPg.PgArray<_PgsidPg.Int4, 2>',
    )
    expect(
      printNode(
        resolveTypescriptPgType('integer[]', config, undefined, undefined, undefined, 2).type,
      ),
    ).toBe('_PgsidPg.PgArray<_PgsidPg.Int4, 2>')
  })

  it('names the Go array type of a fixed depth and a shared pgsid interface for a union', () => {
    const context = createGoTypeContext('example.com/app/schema', config)
    const fixed = resolveGoPgType('integer[]', config, undefined, undefined, context, 3)
    const union = resolveGoPgType('integer[]', config, undefined, undefined, context, [2, 1])
    const source = printGoFile({
      package: 'arrays',
      imports: union.imports.map((item) => ({ path: item.path, alias: item.as })),
      declarations: [go.type('Cube', fixed.type), go.type('Flexible', union.type)],
    })
    expect(source).toContain('type Cube pgsid.Array3[int32]')
    expect(source).toContain('type Flexible pgsid.Array1Or2[int32]')
    expect(union.arrayDimensions).toEqual([1, 2])
  })

  it('keeps slices dimensioned and scalar subscripts independent of their source dimensions', () => {
    const access = (slice: boolean): ValueLineage => ({
      kind: 'transform',
      operation: { kind: 'array-access', slice },
      inputs: [column],
      resolvedType: slice ? 'integer[]' : 'integer',
    })
    expect(resolveArrayDimensions(access(true), columns)).toEqual({ dimensions: 2 })
    expect(resolveArrayDimensions(access(false), columns)).toBeNull()
    expect(() => resolveArrayDimensions({ ...column, resolvedType: 'integer' }, columns)).toThrow(
      'require a PostgreSQL array',
    )
  })

  it('combines source depths across choices without guessing through unknown transformations', () => {
    const ordinary: ValueLineage = { ...column, column: { ...column.column, column: 'ordinary' } }
    const choice: ValueLineage = {
      kind: 'transform',
      operation: { kind: 'choice', form: 'case' },
      inputs: [column, ordinary],
      resolvedType: 'integer[]',
    }
    expect(resolveArrayDimensions(choice, columns)).toEqual({ dimensions: [1, 2] })
    expect(
      resolveArrayDimensions(
        { ...choice, inputs: [column, { kind: 'unknown', resolvedType: 'integer[]' }] },
        columns,
      ),
    ).toBeNull()
  })
})

describe('declared dimensions', () => {
  const parse = (header: string, sql = 'SELECT @items::integer[] AS value, @n::integer AS n;') =>
    parseQueryFile(`-- name: Entry :one\n${header}${sql}\n`)
  const entry = async (...args: Parameters<typeof parse>) => {
    const parsed = await parse(...args)
    if (!('file' in parsed)) throw new Error(`The entry does not parse: ${parsed.failure.message}`)
    return parsed.file.queries[0]!.dimensions
  }
  const refusal = async (...args: Parameters<typeof parse>) => {
    const parsed = await parse(...args)
    return 'failure' in parsed ? parsed.failure : null
  }

  it('reads parameters as the statement writes them and columns by their folded name', async () => {
    const declared = await entry(
      '-- dimensions: @Items [2, 1]\n-- a comment between declarations\n-- dimensions: "Value" 2\n-- dimensions: plain 3\n',
    )
    expect([...declared.parameters]).toEqual([[1, { dimensions: [2, 1] }]])
    expect([...declared.columns]).toEqual([
      ['Value', { dimensions: 2 }],
      ['plain', { dimensions: 3 }],
    ])
    const positional = await entry('-- dimensions: $2 2\n', 'SELECT $1::integer, $2::integer[];')
    expect([...positional.parameters]).toEqual([[2, { dimensions: 2 }]])
  })

  it.each([
    ['-- dimensions: @items\n', 'declares dimensions as'],
    ['-- dimensions: @items 7\n', 'outside 1 to 6'],
    ['-- dimensions: @items [1, 1]\n', 'outside 1 to 6, or one count twice'],
    ['-- dimensions: @items 2\n-- dimensions: @items 1\n', "declares @items's dimensions twice"],
    ['-- dimensions: @missing 2\n', 'has no parameter @missing'],
    ['-- dimensions: $1 2\n', 'names $1, but its parameters are named'],
  ])('refuses %j', async (header, message) => {
    expect(await refusal(header)).toMatchObject({
      code: 'invalid-dimensions',
      message: expect.stringContaining(message),
    })
  })

  it('refuses a declaration after the statement starts', async () => {
    expect(await refusal('', 'SELECT @items::integer[]\n-- dimensions: @items 2\n;')).toMatchObject(
      { message: expect.stringContaining('after its statement starts') },
    )
  })

  it('overrides what lineage resolves and names the declaration in messages', () => {
    const definition = {
      name: 'Entry',
      dimensions: {
        parameters: new Map([[1, { dimensions: 1 }]]),
        columns: new Map([['matrix', { dimensions: [1, 2] }]]),
      },
    }
    expect(entryDimensions(definition, { column: 'matrix' }, 'integer[]', column, columns)).toEqual(
      { dimensions: [1, 2] },
    )
    expect(entryDimensions(definition, { column: 'other' }, 'integer[]', column, columns)).toEqual({
      dimensions: 2,
    })
    expect(entryDimensionsSetting(definition, { parameter: 1 }, undefined)).toBe(
      'the dimensions declared for parameter $1 of "Entry"',
    )
    expect(entryDimensionsSetting(definition, { parameter: 2 }, undefined)).toBe(
      'a dimensions declaration for parameter $2 of "Entry"',
    )
    expect(() => declaredDimensions(definition, { parameter: 1 }, 'integer')).toThrow(
      'require a PostgreSQL array',
    )
    expect(() => assertDeclaredDimensionTargets(definition, 0, ['matrix'])).toThrow(
      'declares dimensions for $1, but it takes 0 parameters',
    )
    expect(() => assertDeclaredDimensionTargets(definition, 1, ['value'])).toThrow(
      'declares dimensions for "matrix", which is not one of its result columns',
    )
  })
})

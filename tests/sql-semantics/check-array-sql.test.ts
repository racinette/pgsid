import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { renderGoSchemaArtifacts } from '../../src/codegen/go/schema.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { portableCheckAtoms } from '../../src/codegen/shared/check-atom-support.js'
import { bindProbe, valueRepresentation } from '../../scripts/check-measurements/probes.js'
import { hasUncertain } from '../../scripts/check-measurements/expression-facts.js'
import { catalogScalarType } from '../../src/sql-semantics/expressions.js'
import { parseConfigString } from '../../src/config/loader.js'
import { writeCheckRustSources } from '../../tools/check-rust/sources.js'
import { arrayFixtureSource } from './check-array-fixtures.js'
import { serverCheckResults } from '../support/check-server-results.js'
import { internalCheckRows } from '../support/check-entries.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { evaluating, malformedInput } from './check-evaluations.js'

it('binds public arrays, metadata and owned composition through Rust, Go and TypeScript', async () => {
  const pg = await PGlite.create()
  const root = await mkdtemp(join(tmpdir(), 'pgsid-array-sql-'))
  const run = promisify(execFile)
  const scalarTypes = [
    'smallint',
    'integer',
    'bigint',
    'timestamp',
    'timestamptz',
    'public.array_stage',
    'date',
    'text',
    'boolean',
    'numeric',
    'json',
    'jsonb',
    'inet',
    'bit varying',
    'bytea',
    'macaddr',
    'macaddr8',
    'uuid',
    'real',
    'double precision',
    'time',
    'timetz',
    'interval',
    'point',
    'line',
    'lseg',
    'box',
    'path',
    'polygon',
    'circle',
    'money',
    '"char"',
    'oid',
    'xid',
    'cid',
    'pg_snapshot',
    'xid8',
    'pg_lsn',
    'tid',
    'jsonpath',
  ]
  try {
    await pg.exec(`CREATE TYPE array_stage AS ENUM ('new','done'); CREATE DOMAIN retained_array AS integer[];
      CREATE TABLE array_metadata(value retained_array,fallback integer[],dimension integer,expected_count integer,expected_ndims integer,expected_length integer,expected_lower integer,expected_upper integer,expected_dims text,bypass boolean,
      CONSTRAINT count CHECK(cardinality(value) IS NOT DISTINCT FROM expected_count),
      CONSTRAINT ndims CHECK(array_ndims(value) IS NOT DISTINCT FROM expected_ndims),
      CONSTRAINT length CHECK(array_length(value,dimension) IS NOT DISTINCT FROM expected_length),
      CONSTRAINT lower_bound CHECK(array_lower(value,dimension) IS NOT DISTINCT FROM expected_lower),
      CONSTRAINT upper_bound CHECK(array_upper(value,dimension) IS NOT DISTINCT FROM expected_upper),
      CONSTRAINT dimensions CHECK(array_dims(value) COLLATE "C" IS NOT DISTINCT FROM expected_dims COLLATE "C"),
      CONSTRAINT composition CHECK(cardinality(COALESCE(CASE WHEN bypass THEN NULL::integer[] ELSE value END,fallback)) IS NOT DISTINCT FROM expected_count))`)
    for (const [index, type] of scalarTypes.entries())
      await pg.exec(
        `CREATE TABLE family_${index + 1}(value ${type}[],expected_count integer NOT NULL,CONSTRAINT count CHECK(cardinality(value) IS NOT DISTINCT FROM expected_count))`,
      )
    await pg.exec(
      'CREATE TABLE null_arrays(value integer[],CONSTRAINT present CHECK(value IS NOT NULL))',
    )
    const catalog = await snapshotCatalog(pg)
    catalog.tables.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    const plans = catalog.tables.flatMap((table) =>
      table.constraints
        .filter(
          (c) =>
            (c.type === 'check' && ['count', 'present'].includes(c.name)) ||
            table.name === 'array_metadata',
        )
        .map((constraint) => ({
          expression: portableCheckAtoms(
            lowerTableCheck(table, constraint, catalog.enums, catalog.domains)!.expression,
          ),
          identity: {
            schema: table.schema,
            kind: 'table' as const,
            owner: table.name,
            constraint: constraint.name,
          },
        })),
    )
    for (const plan of plans)
      expect(hasUncertain(plan.expression), JSON.stringify(plan.identity)).toBe(false)
    const group = prepareCheckRustGroup(plans)
    for (const check of group.checks)
      expect(check.kind, 'reason' in check ? check.reason : '').toBe('supported')
    expect(group.evaluatorSource).toContain('ArrayValue')
    expect(group.evaluatorSource).toContain('.clone()')
    expect(catalogScalarType('numeric(12,2)[][]')).toBe('array:pg_catalog."numeric"')
    expect(catalogScalarType('pg_catalog._jsonb')).toBe('array:pg_catalog.jsonb')
    expect(catalogScalarType('pg_catalog._tsvector')).toBe('array:pg_catalog.tsvector')
    expect(valueRepresentation('pg_catalog._int4').represented).toBe(true)
    writeCheckRustSources(join(root, 'checks.rs'), group.source!)
    const familyChecks = group.checks.slice(7, 47)
    const nativeCases = familyChecks
      .map((check, index) => {
        if (check.kind !== 'supported') throw new Error('Missing family')
        const arrayInput = check.inputs.find((input) => input.rustType === 'ArrayValue')!
        return `{let mut builder=make_array_arguments(${JSON.stringify(arrayInput.type.slice(6))},${index + 1});builder=append_array_dimension(builder,-2,2);builder=append_array_argument(builder,array_fixture_element(${index + 1}));builder=append_array_argument(builder,ArrayElement::Null);let value=finish_array_arguments(builder);assert!(${check.entryName}(${check.inputs.map((input) => (input.rustType === 'ArrayValue' ? 'value' : 'make_int4_value(2)')).join(',')})==CheckOutcome::True);}`
      })
      .join('\n')
    await writeFile(
      join(root, 'checks_test.rs'),
      `include!("checks.rs");\n${arrayFixtureSource}\n#[test]fn public_array_families(){${nativeCases}}`,
    )
    await run('rustc', [
      '--edition',
      '2021',
      '-Awarnings',
      '--test',
      join(root, 'checks_test.rs'),
      '-o',
      join(root, 'native'),
    ])
    await run(join(root, 'native'), []).catch((error) => {
      throw new Error(error.stdout + error.stderr)
    })
    const ts = renderTypescriptSchemaCheckArtifacts(
      catalog.tables,
      catalog.domains,
      catalog.domains,
      { enums: catalog.enums },
    )
    const go = renderGoSchemaArtifacts(
      catalog,
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: { outDir: schema }\n',
      ),
      {},
      join(root, 'schema'),
      'arraysql/schema',
    )
    expect(go.diagnostics).toEqual([])
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
    await writeFile(join(root, 'checks.ts'), ts.checks)
    for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
      const path = join(root, 'checks-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
    }
    for (const artifact of go.artifacts) {
      await mkdir(dirname(artifact.path), { recursive: true })
      await writeFile(artifact.path, artifact.content)
    }
    // The typed bundle declares two dimensions for family_2's array, as a column mapping does.
    const typed = renderTypescriptSchemaCheckArtifacts(
      catalog.tables.filter((table) => table.name === 'family_2'),
      [],
      catalog.domains,
      {
        enums: catalog.enums,
        typedInputs: true,
        rustModuleSpecifier: '../checks-rust/checks.js',
        columnMappings: { 'public.family_2.value': { dimensions: 2 } },
      },
    )
    await mkdir(join(root, 'typed'), { recursive: true })
    await writeFile(join(root, 'helpers.ts'), 'export type InferSelect<T> = T\n')
    await writeFile(
      join(root, 'typed/tables.ts'),
      'export type Family2 = { value: unknown; expected_count: number }\n',
    )
    await writeFile(join(root, 'typed/checks.ts'), typed.checks)
    await writeFile(
      join(root, 'typed/usage.ts'),
      `import { evaluatePublicFamily2Checks, type PublicFamily2CheckInput } from './checks.js'
const single: PublicFamily2CheckInput = {value:[[1]],expected_count:1}
const nested: PublicFamily2CheckInput = {value:[[1,null]],expected_count:2}
evaluatePublicFamily2Checks(single)
evaluatePublicFamily2Checks(nested)
`,
    )
    const generatedEvidence = 'artifacts/array-sql/generated'
    await mkdir(generatedEvidence, { recursive: true })
    await writeFile(join(generatedEvidence, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(generatedEvidence, 'checks.ts'), ts.checks)
    for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
      const path = join(generatedEvidence, 'checks-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
    }
    await run('node_modules/.bin/tsc', [
      '--strict',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--outDir',
      join(root, 'js'),
      join(root, 'checks.ts'),
      join(root, 'typed/usage.ts'),
    ]).catch((error) => {
      throw new Error(error.stdout + error.stderr)
    })
    const module = await import(pathToFileURL(join(root, 'js/checks.js')).href)
    const generated = evaluating(module)
    const runtime = await import(
      pathToFileURL(join(root, 'js/checks-rust/checkruntime/runtime.js')).href
    )
    const operations = await import(
      pathToFileURL(join(root, 'js/checks-rust/pg_catalog/operations.js')).href
    )
    // States no public array expresses (lower bounds other than 1, unknown or failed cells and
    // arrays, null bitmap metadata) go to the evaluator entries directly.
    const entries = await import(pathToFileURL(join(root, 'js/checks-rust/checks.js')).href)
    const internal = internalCheckRows(ts.checks, entries)
    const storedRows = internal
    const stored = (payload: {
      elementType: string
      elementKind: number
      dimensions: readonly { lower: number; length: number }[]
      elements: readonly unknown[]
      nullBitmap?: unknown
    }): unknown => runtime.makeArrayValue({ nullBitmap: { kind: 'Unknown' }, ...payload })
    const int4 = (value: number | null) =>
      value === null ? runtime.int4Null() : runtime.makeInt4Value(value)
    const True = { kind: 'True' }
    for (const table of catalog.tables.filter((table) => table.name.startsWith('family_'))) {
      const bound = bindProbe(
        'cardinality(value) IS NOT DISTINCT FROM expected_count',
        table.columns,
        catalog.enums,
      )
      expect(bound.fullyBound, table.name).toBe(true)
    }
    const expressions = Array.from(
      arrayFixtureSource.matchAll(/if kind==(\d+) \{return (.*);\};/gu),
    ).map((match) => match[2]!)
    expect(expressions).toHaveLength(40)
    const camel = (name: string) =>
      name.replace(/_([a-z0-9])/gu, (_, part: string) => part.toUpperCase())
    const pascal = (name: string) =>
      name.replace(/(^|_)([a-z0-9])/gu, (_, _separator: string, part: string) => part.toUpperCase())
    const construct = (source: string) =>
      Function(
        'runtime',
        'operations',
        'return ' +
          source
            .replace(/(\d+)i64/gu, '$1n')
            .replace(
              /\b([a-z][a-z0-9_]+)\(/gu,
              (_, name: string) => `(runtime.${camel(name)} ?? operations.${camel(name)})(`,
            ),
      )(runtime, operations)
    const goExpression = (source: string) =>
      source
        .replace(/(\d+)i64/gu, '$1')
        .replace(
          /\b([a-z][a-z0-9_]+)\(/gu,
          (_, name: string) =>
            `${['path_from_text', 'polygon_from_text', 'snapshot_from_text', 'jsonpath_from_coerced_source_utf8'].includes(name) ? 'pg_catalog' : 'checkruntime'}.${pascal(name)}(`,
        )
    const goCases: string[] = []
    for (const [index, check] of familyChecks.entries()) {
      if (check.kind !== 'supported') throw new Error('Missing family')
      const input = check.inputs.find((input) => input.rustType === 'ArrayValue')!
      const elementType = input.type.slice(6),
        family = index + 1,
        cell = construct(expressions[index]!)
      let builder = runtime.makeArrayArguments(elementType, family)
      builder = runtime.appendArrayDimension(builder, -2, 2)
      builder = runtime.appendArrayArgument(builder, cell)
      builder = runtime.appendArrayArgument(builder, { kind: 'Null' })
      expect(
        internal(`public.family_${family}`, {
          value: runtime.finishArrayArguments(builder),
          expected_count: int4(2),
        }),
      ).toEqual({ count: True })
      const result = generated[`evaluatePublicFamily${family}Checks`]({
        value: [null, null],
        expected_count: 2,
      })
      expect(result).toHaveLength(1)
      expect(result[0].result).toEqual({ ok: true, value: true })
      goCases.push(
        `{builder:=checkruntime.MakeArrayArguments(${JSON.stringify(elementType)},${family});builder=checkruntime.AppendArrayDimension(builder,-2,2);builder=checkruntime.AppendArrayArgument(builder,${goExpression(expressions[index]!)});builder=checkruntime.AppendArrayArgument(builder,checkruntime.ArrayElement{Kind:checkruntime.ArrayElementNull});value:=checkruntime.FinishArrayArguments(builder);result:=func() []checkEvaluation {r, e := evaluatePublicFamily${family}Checks(publicFamily${family}CheckInput{Value:checkKnownValue(value),ExpectedCount:checkKnownValue(int32(2))}); if e != nil {panic(e)}; return r}();if len(result)!=1 || !resultDecided(result[0]) || !resultValid(result[0]) || !resultTrue(result[0]) {t.Fatalf("family ${family}: %+v",result)}}`,
      )
    }
    const shapedEmpty = "array_cat(''::int2vector,''::int2vector)"
    for (const [sql, dimensions] of [
      [shapedEmpty, [{ lower: 0, length: 0 }]],
      [
        `ARRAY[${shapedEmpty},${shapedEmpty}]`,
        [
          { lower: 1, length: 2 },
          { lower: 0, length: 0 },
        ],
      ],
      [
        `ARRAY[ARRAY[${shapedEmpty}]]`,
        [
          { lower: 1, length: 1 },
          { lower: 1, length: 1 },
          { lower: 0, length: 0 },
        ],
      ],
    ] as const) {
      const native = (
        await pg.query<{ count: number; rank: number }>(
          `SELECT cardinality(${sql}) count,array_ndims(${sql}) rank`,
        )
      ).rows[0]!
      expect(native).toEqual({ count: 0, rank: dimensions.length })
      expect(
        internal('public.family_1', {
          value: stored({
            elementType: 'pg_catalog.int2',
            elementKind: 1,
            dimensions,
            elements: [],
          }),
          expected_count: int4(native.count),
        }),
      ).toEqual({ count: True })
      goCases.push(
        `{value:=checkruntime.ArrayValue{Kind:checkruntime.ArrayValueValue,Value:checkruntime.ArrayPayload{ElementType:"pg_catalog.int2",ElementKind:1,Dimensions:[]checkruntime.ArrayDimension{${dimensions.map((dimension) => `{Lower:${dimension.lower},Length:${dimension.length}}`).join(',')}},Elements:[]checkruntime.ArrayElement{}}};result:=func() []checkEvaluation {r, e := evaluatePublicFamily1Checks(publicFamily1CheckInput{Value:checkKnownValue(value),ExpectedCount:checkKnownValue(int32(0))}); if e != nil {panic(e)}; return r}()[0];if !resultDecided(result) || !resultValid(result) || !resultTrue(result) {t.Fatal("shaped-empty public array",result)}}`,
      )
    }
    const outcomes: unknown[] = []
    for (const [literal, dimensions, elements] of [
      ['{}', [], []],
      [
        '{1,NULL,3}',
        [{ lower: 1, length: 3 }],
        [{ kind: 'Int4', value: 1 }, { kind: 'Null' }, { kind: 'Int4', value: 3 }],
      ],
      [
        '[0:1][-3:-2]={{1,NULL},{3,4}}',
        [
          { lower: 0, length: 2 },
          { lower: -3, length: 2 },
        ],
        [
          { kind: 'Int4', value: 1 },
          { kind: 'Null' },
          { kind: 'Int4', value: 3 },
          { kind: 'Int4', value: 4 },
        ],
      ],
    ] as const)
      for (const dimension of [-1, 0, 1, 2, 3, 2147483647]) {
        const row = (
          await pg.query<Record<string, unknown>>(
            `SELECT cardinality($1::int[]) AS expected_count,array_ndims($1::int[]) AS expected_ndims,array_length($1::int[],$2) AS expected_length,array_lower($1::int[],$2) AS expected_lower,array_upper($1::int[],$2) AS expected_upper,array_dims($1::int[]) AS expected_dims`,
            [literal, dimension],
          )
        ).rows[0]!
        const value = stored({
          elementType: 'pg_catalog.int4',
          elementKind: 2,
          dimensions,
          elements,
        })
        const results = internal('public.array_metadata', {
          ...Object.fromEntries(
            Object.entries(row).map(([name, item]) => [
              name,
              name === 'expected_dims'
                ? item === null
                  ? runtime.textNull()
                  : runtime.makeTextValue(item)
                : int4(item as number | null),
            ]),
          ),
          value,
          fallback: value,
          dimension: int4(dimension),
          bypass: runtime.makeBoolValue(false),
        })
        for (const result of Object.values(results)) expect(result).toEqual(True)
        // Arrays that start at 1 are public values.
        if (dimensions.every((item) => item.lower === 1)) {
          const cells = (elements as readonly { kind: string; value?: number }[]).map((cell) =>
            cell.kind === 'Null' ? null : cell.value!,
          )
          const list = dimensions.length ? cells : []
          for (const result of generated.evaluatePublicArrayMetadataChecks({
            ...row,
            value: list,
            fallback: list,
            dimension,
            bypass: false,
          }))
            expect(result.result).toEqual({ ok: true, value: true })
        }
        outcomes.push({ literal, dimension, expected: row })
      }
    expect(
      generated.evaluatePublicFamily2Checks({ value: null, expected_count: 2 })[0].result,
    ).toEqual({ ok: true, value: false })
    expect(
      generated.evaluatePublicFamily2Checks({ value: undefined, expected_count: 2 })[0].result,
    ).toMatchObject({ ok: false, error: { kind: 'database' } })
    const family2 = (value: unknown, count = 2) =>
      internal('public.family_2', { value, expected_count: int4(count) })['count']
    expect(family2(runtime.arrayNull())).toEqual({ kind: 'False' })
    expect(['Unknown', 'Unimplemented']).toContain(
      (family2(runtime.arrayUnknown()) as { kind: string }).kind,
    )
    const failure = (code: string) => ({ kind: 'Error', value: { state: parseInt(code, 36) } })
    expect(family2(failure('22012'))).toEqual(failure('22012'))
    const partial = {
      elementType: 'pg_catalog.int4',
      elementKind: 2,
      dimensions: [{ lower: 0, length: 2 }],
      elements: [{ kind: 'Unknown' }, { kind: 'Null' }],
    }
    expect(family2(stored(partial))).toEqual(True)
    const upperBoundary = {
      elementType: 'pg_catalog.int4',
      elementKind: 2,
      dimensions: [{ lower: 2147483646, length: 2 }],
      elements: [
        { kind: 'Int4', value: 0 },
        { kind: 'Int4', value: 1 },
      ],
    }
    expect(family2(stored(upperBoundary))).toEqual(True)
    for (const nullBitmap of [
      undefined,
      { kind: 'Unknown' },
      ...[false, true].map((value) => ({ kind: 'Value', value })),
    ])
      expect(family2(stored({ ...upperBoundary, ...(nullBitmap ? { nullBitmap } : {}) }))).toEqual(
        True,
      )
    for (const nullBitmap of [{ kind: 'Unknown' }, { kind: 'Value', value: true }])
      expect(family2(stored({ ...partial, nullBitmap }))).toEqual(True)
    // A bitmap that is not a known boolean decides nothing about the cells' nulls.
    for (const nullBitmap of [{ kind: 'Null' }, { kind: 'Error', value: { state: 1 } }])
      expect(['Unknown', 'Unimplemented']).toContain(
        (family2(stored({ ...upperBoundary, nullBitmap })) as { kind: string }).kind,
      )
    for (const nullBitmap of [{ kind: 'Null' }, { kind: 'Error', value: { state: 1 } }])
      expect(
        family2(
          stored({
            ...upperBoundary,
            nullBitmap,
            elements: [failure('22012'), { kind: 'Int4', value: 1 }],
          }),
        ),
      ).toEqual(failure('22012'))
    goCases.push(
      `{for _,flag:=range []checkruntime.BoolValue{{Kind:checkruntime.BoolValueNull},{Kind:checkruntime.BoolValueError,Error:checkruntime.SqlError{State:1}}} {value:=checkruntime.ArrayValue{Kind:checkruntime.ArrayValueValue,Value:checkruntime.ArrayPayload{ElementType:"pg_catalog.int4",ElementKind:2,Dimensions:[]checkruntime.ArrayDimension{{Lower:1,Length:1}},Elements:[]checkruntime.ArrayElement{{Kind:checkruntime.ArrayElementError,Error:checkruntime.SqlError{State:3452582}}},NullBitmap:flag}};result:=func() []checkEvaluation {r, e := evaluatePublicFamily2Checks(publicFamily2CheckInput{Value:checkKnownValue(value),ExpectedCount:checkKnownValue(int32(1))}); if e != nil {panic(e)}; return r}()[0];if !resultDecided(result) || resultCode(result)!="22012" {t.Fatal("incoming error before bitmap validation",flag,result)}}}`,
    )
    // Payloads, bitmaps included, are not public values.
    for (const nullBitmap of [
      null,
      false,
      { kind: 'Value', value: 'false' },
      { kind: 'Value', value: false },
    ])
      expect(() =>
        generated.evaluatePublicFamily2Checks({
          value: { kind: 'Value', value: { ...partial, nullBitmap } },
          expected_count: 2,
        }),
      ).toThrow(TypeError)
    goCases.push(
      `{for _,flag:=range []checkruntime.BoolValue{{Kind:checkruntime.BoolValueUnknown},{Kind:checkruntime.BoolValueValue,Value:false},{Kind:checkruntime.BoolValueValue,Value:true},{Kind:checkruntime.BoolValueNull},{Kind:checkruntime.BoolValueError,Error:checkruntime.SqlError{State:1}}} {for _,nullCell:=range []bool{false,true} {cell:=checkruntime.ArrayElement{Kind:checkruntime.ArrayElementInt4,Int4:1};if nullCell {cell=checkruntime.ArrayElement{Kind:checkruntime.ArrayElementNull}};value:=checkruntime.ArrayValue{Kind:checkruntime.ArrayValueValue,Value:checkruntime.ArrayPayload{ElementType:"pg_catalog.int4",ElementKind:2,Dimensions:[]checkruntime.ArrayDimension{{Lower:1,Length:1}},Elements:[]checkruntime.ArrayElement{cell},NullBitmap:flag}};r,e:=evaluatePublicFamily2Checks(publicFamily2CheckInput{Value:checkKnownValue(value),ExpectedCount:checkKnownValue(int32(1))});if flag.Kind==checkruntime.BoolValueValue && !flag.Value && nullCell {if e==nil {t.Fatal("bitmap denies its NULL cell",r)};continue};if e!=nil {panic(e)};result:=r[0];valid:=flag.Kind==checkruntime.BoolValueUnknown || (flag.Kind==checkruntime.BoolValueValue && (flag.Value || !nullCell));if resultDecided(result)!=valid || (valid && (!resultValid(result) || !resultTrue(result))) {t.Fatal("bitmap metadata",flag,nullCell,result)}}}}`,
    )
    expect(
      (
        await pg.query<{ value: string }>(
          "SELECT array_prepend(0,'[2147483646:2147483646]={1}'::int[])::text AS value",
        )
      ).rows[0]!.value,
    ).toBe('[2147483646:2147483647]={0,1}')
    goCases.push(
      `{value:=checkruntime.ArrayValue{Kind:checkruntime.ArrayValueValue,Value:checkruntime.ArrayPayload{ElementType:"pg_catalog.int4",ElementKind:2,Dimensions:[]checkruntime.ArrayDimension{{Lower:2147483646,Length:2}},Elements:[]checkruntime.ArrayElement{{Kind:checkruntime.ArrayElementInt4,Int4:0},{Kind:checkruntime.ArrayElementInt4,Int4:1}}}};result:=func() []checkEvaluation {r, e := evaluatePublicFamily2Checks(publicFamily2CheckInput{Value:checkKnownValue(value),ExpectedCount:checkKnownValue(int32(2))}); if e != nil {panic(e)}; return r}()[0];if !resultDecided(result) || !resultValid(result) || !resultTrue(result) {t.Fatal("inclusive upper bound",result)}}`,
    )
    expect(
      storedRows('public.array_metadata', {
        value: runtime.arrayUnknown(),
        fallback: stored(partial),
        bypass: runtime.makeBoolValue(true),
        expected_count: int4(2),
        dimension: int4(null),
        expected_ndims: int4(null),
        expected_length: int4(null),
        expected_lower: int4(null),
        expected_upper: int4(null),
        expected_dims: runtime.textNull(),
      })['composition'],
    ).toEqual(True)
    expect(
      generated
        .evaluatePublicArrayMetadataChecks({
          value: undefined,
          fallback: [null, null],
          bypass: true,
          expected_count: 2,
        })
        .find((check: { constraint: string }) => check.constraint === 'composition').result,
    ).toEqual({ ok: true, value: true })
    const present = (value: unknown) => storedRows('public.null_arrays', { value })['present']
    expect(present(stored(partial))).toEqual(True)
    expect(present(runtime.arrayNull())).toEqual({ kind: 'False' })
    expect(['Unknown', 'Unimplemented']).toContain(
      (present(runtime.arrayUnknown()) as { kind: string }).kind,
    )
    expect(present(failure('22012'))).toEqual(failure('22012'))
    for (const [value, expected] of [
      [[null, 1], { ok: true, value: true }],
      [null, { ok: true, value: false }],
      [[], { ok: true, value: true }],
    ] as const)
      expect(generated.evaluatePublicNullArraysChecks({ value })[0].result).toEqual(expected)
    expect(generated.evaluatePublicNullArraysChecks({ value: undefined })[0].result).toMatchObject({
      ok: false,
      error: { kind: 'database' },
    })
    goCases.push(
      `{for _,value:=range []checkruntime.ArrayValue{checkruntime.ArrayNull(),checkruntime.ArrayUnknown(),{Kind:checkruntime.ArrayValueError,Error:checkruntime.SqlError{State:3452558}}} {result:=func() []checkEvaluation {r, e := evaluatePublicNullArraysChecks(publicNullArraysCheckInput{Value:checkKnownValue(value)}); if e != nil {panic(e)}; return r}()[0];if value.Kind==checkruntime.ArrayValueNull && (!resultDecided(result) || !resultValid(result) || resultTrue(result)) {t.Fatal("NULL array",result)};if value.Kind==checkruntime.ArrayValueUnknown && resultDecided(result) {t.Fatal("Unknown array",result)};if value.Kind==checkruntime.ArrayValueError && (!resultDecided(result) || resultCode(result)=="") {t.Fatal("array error",result)}}}`,
    )
    // A stored JSONPath keeps its stored text; the public value is the path's text.
    expect(
      internal('public.family_40', {
        value: stored({
          elementType: 'pg_catalog.jsonpath',
          elementKind: 40,
          dimensions: [{ lower: 1, length: 1 }],
          elements: [{ kind: 'JsonpathStoredText', value: '$.a' }],
        }),
        expected_count: int4(1),
      }),
    ).toEqual({ count: True })
    expect(() =>
      generated.evaluatePublicFamily40Checks({
        value: {
          kind: 'Value',
          value: {
            elementType: 'pg_catalog.jsonpath',
            elementKind: 40,
            dimensions: [{ lower: 1, length: 1 }],
            elements: [{ kind: 'JsonpathStoredText', value: '' }],
          },
        },
        expected_count: 1,
      }),
    ).toThrow(TypeError)
    for (const value of [['$.a'], ['']])
      expect
        .soft(
          generated.evaluatePublicFamily40Checks({ value, expected_count: 1 })[0].result,
          JSON.stringify(value),
        )
        .toEqual(
          await serverCheckResults(pg, 'family_40', {
            value: `{${value.map((item) => JSON.stringify(item)).join(',')}}`,
            expected_count: '1',
          }).then((results) => results['count']),
        )
    goCases.push(
      `{value:=checkruntime.ArrayValue{Kind:checkruntime.ArrayValueValue,Value:checkruntime.ArrayPayload{ElementType:"pg_catalog.jsonpath",ElementKind:40,Dimensions:[]checkruntime.ArrayDimension{{Lower:1,Length:1}},Elements:[]checkruntime.ArrayElement{{Kind:checkruntime.ArrayElementJsonpathStoredText,JsonpathStoredText:"$.a"}}}};result:=func() []checkEvaluation {r, e := evaluatePublicFamily40Checks(publicFamily40CheckInput{Value:checkKnownValue(value),ExpectedCount:checkKnownValue(int32(1))}); if e != nil {panic(e)}; return r}()[0];if !resultDecided(result) || !resultValid(result) || !resultTrue(result) {t.Fatal("stored JSONPath array",result)}}`,
    )
    // A fractional element is no number a driver sends as an integer.
    expect(module.evaluatePublicFamily2Checks({ value: [1.5], expected_count: 1 })).toEqual(
      malformedInput('value'),
    )
    const invalid = [
      {},
      1,
      '{1}',
      [1n],
      ['1'],
      [undefined],
      { kind: 'Value', value: {} },
      {
        kind: 'Value',
        value: {
          elementType: 'pg_catalog.int4',
          elementKind: 2,
          dimensions: [{ lower: 1, length: 1 }],
          elements: [{ kind: 'Int4', value: 1.5 }],
        },
      },
      {
        kind: 'Value',
        value: { elementType: 'pg_catalog.text', elementKind: 8, dimensions: [], elements: [] },
      },
      { kind: 'Null' },
      { kind: 'Unknown' },
      { kind: 'Error', value: { state: parseInt('22012', 36) } },
    ]
    for (const value of invalid)
      expect(
        () => generated.evaluatePublicFamily2Checks({ value, expected_count: 1 }),
        JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? `${item}n` : item)),
      ).toThrow(TypeError)
    // Structure no array can have: an upper bound past the integer limit, or a shape that does
    // not match its cells. Nested lists that do not match are malformed array input instead.
    for (const shape of [
      {
        dimensions: [{ lower: 2147483647, length: 2 }],
        elements: [
          { kind: 'Int4', value: 1 },
          { kind: 'Int4', value: 2 },
        ],
      },
      { dimensions: [{ lower: 1, length: 2 }], elements: [{ kind: 'Int4', value: 1 }] },
    ])
      expect(() =>
        generated.evaluatePublicFamily2Checks({
          value: {
            kind: 'Value',
            value: { elementType: 'pg_catalog.int4', elementKind: 2, ...shape },
          },
          expected_count: 1,
        }),
      ).toThrow(TypeError)
    // The column declares one dimension, so a nested list is one int4 element: a type error.
    for (const value of [[[1, 2], [3]], [[1], 2], [[1, null]]])
      expect(
        () => generated.evaluatePublicFamily2Checks({ value, expected_count: 1 }),
        JSON.stringify(value),
      ).toThrow(TypeError)
    // Under two declared dimensions, sub-arrays that do not match are malformed array input as
    // the server reads them, and a level that is not a list is a type error.
    const twoDimensional = evaluating(
      await import(pathToFileURL(join(root, 'js/typed/checks.js')).href),
    )
    for (const [value, text] of [
      [[[1, 2], [3]], '{{1,2},{3}}'],
      [[[1, null]], '{{1,NULL}}'],
      [[[1], [2]], '{{1},{2}}'],
      [[], '{}'],
    ] as const)
      expect(
        twoDimensional.evaluatePublicFamily2Checks({ value, expected_count: 2 })[0].result,
        text,
      ).toEqual(
        await serverCheckResults(pg, 'family_2', { value: text, expected_count: '2' }).then(
          (results) => results['count'],
        ),
      )
    for (const value of [[[1], 2], [1], [[[1]]]])
      expect(
        () => twoDimensional.evaluatePublicFamily2Checks({ value, expected_count: 1 }),
        JSON.stringify(value),
      ).toThrow(TypeError)
    goCases.push(
      `{for _,dimension:=range []checkruntime.ArrayDimension{{Lower:2147483647,Length:2},{Lower:1,Length:3}} {value:=checkruntime.ArrayValue{Kind:checkruntime.ArrayValueValue,Value:checkruntime.ArrayPayload{ElementType:"pg_catalog.int4",ElementKind:2,Dimensions:[]checkruntime.ArrayDimension{dimension},Elements:[]checkruntime.ArrayElement{{Kind:checkruntime.ArrayElementInt4,Int4:1},{Kind:checkruntime.ArrayElementInt4,Int4:2}}}};_,e:=evaluatePublicFamily2Checks(publicFamily2CheckInput{Value:checkKnownValue(value),ExpectedCount:checkKnownValue(int32(1))});if e==nil {t.Fatal("malformed array shape",dimension)}}}`,
    )
    const { readFile } = await import('node:fs/promises')
    await writeFile(
      join(root, 'go.mod'),
      (await readFile('tests/fixtures/codegen/project/go.mod', 'utf8')).replace(
        /^module .*$/mu,
        'module arraysql',
      ),
    )
    await writeFile(
      join(root, 'go.sum'),
      await readFile('tests/fixtures/codegen/project/go.sum', 'utf8'),
    )
    await writeFile(
      join(root, 'schema/public/check_results_test.go'),
      goCheckResultHelpers('public'),
    )
    await writeFile(
      join(root, 'schema/public/checks_test.go'),
      `package public\nimport("testing";"arraysql/schema/public/internal/evaluator/checkruntime";"arraysql/schema/public/internal/evaluator/pg_catalog")\nfunc TestArrayFamilies(t *testing.T){${goCases.join('\n')}}`,
    )
    await run('go', ['test', '-p', '1', './...'], {
      cwd: root,
      env: process.env,
    }).catch((error) => {
      throw new Error(error.stdout + error.stderr)
    })
    await mkdir('artifacts/array-sql', { recursive: true })
    await writeFile(
      'artifacts/array-sql/public-inputs.json',
      JSON.stringify(
        { families: 40, metadataReferences: outcomes, invalidInputs: invalid.length },
        null,
        2,
      ) + '\n',
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 240_000)

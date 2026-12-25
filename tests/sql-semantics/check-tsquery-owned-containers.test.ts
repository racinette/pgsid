import {
  compositeGoInput,
  compositeTypescriptInput,
  type CompositeInputPayload,
} from '../../tools/check-rust/composite-input.js'
import {
  comparableOutcomes,
  differingChecks,
  serverCheckResults,
} from '../support/check-server-results.js'
import { readTsqueryFixture } from './check-tsquery-fixtures.js'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { portableCheckAtoms } from '../../src/codegen/shared/check-atom-support.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { renderGoSchemaCheckArtifactsUnder } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { parseConfigString } from '../../src/config/loader.js'
import { go, printGoFile } from '../../src/codegen/go/ast.js'
import {
  arrayGoInput,
  arrayTypescriptInput,
  type OwnedArrayInputCell,
  type OwnedArrayInputPayload,
} from '../../tools/check-rust/array-input.js'
import { tsqueryGoPayload, type TsqueryInputPayload } from '../../tools/check-rust/tsquery-input.js'
import {
  runCheckParity,
  type Input,
  type Row,
  type Outcome,
} from '../../tools/check-rust/parity.js'
import { internalCheckRows, storedOrRejected } from '../support/check-entries.js'
import { goCheckResultHelpers, writeGoCheckValues } from '../support/go-check-results.js'
import { evaluating } from './check-evaluations.js'
import { publicValueConstructors, withValues } from './public-value-constructors.js'
import { writeGoModule } from '../support/go-module.js'
import { arrayOf, listedArraysOf } from '../support/typescript-arrays.js'
import { compositesOf } from '../support/typescript-composites.js'

const composites = compositesOf({ 'public.owned_vector_bundle': ['head', 'items'] })
it('validates owned tsquery arrays and record fields through native INSERTs and public Go and TypeScript inputs', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-tsquery-owned-')),
    run = promisify(execFile)
  const context = { serverEncoding: 'UTF8', defaultCollation: 'C', arrayNulls: true } as const
  const known = (value: Extract<Input, { kind: 'Value' }>['value'] | null): Input =>
    value === null ? { kind: 'Null' } : { kind: 'Value', value }
  const array = (
    elements: OwnedArrayInputCell[],
    dimensions = elements.length ? [{ lower: 1, length: elements.length }] : [],
  ): OwnedArrayInputPayload => ({
    elementType: 'pg_catalog.tsquery',
    elementKind: 48,
    elements,
    dimensions,
    nullBitmap: { kind: 'Value', value: elements.some((c) => c.kind === 'Null') },
  })
  const forms: Record<string, string> = {
    bundle_head: '(bundle).head IS NOT DISTINCT FROM needle',
    bundle_array: '(bundle).items IS NOT DISTINCT FROM items',
    bundle_json:
      "to_jsonb(bundle)=jsonb_build_object('head',to_jsonb(needle),'items',to_jsonb(items))",
    bundle_presence: 'bundle IS NULL',
    same: 'items=reference',
    less: 'items<reference',
    sorted: 'array_sort(items)=array_sort(reference)',
    located: 'array_position(items,needle)=1',
    json: 'to_jsonb(items)=to_jsonb(reference)',
    projected: '((ROW(needle,items)::owned_vector_bundle).items) IS NOT DISTINCT FROM items',
    joined: "array_to_string(items,'|','missing') IS NOT NULL",
    presence: 'items IS NULL',
    lazy: 'CASE WHEN bypass THEN true ELSE items=reference END',
  }
  try {
    await pg.exec('CREATE TYPE owned_vector_bundle AS(head tsquery,items tsquery[])')
    const columns =
      'items tsquery[],reference tsquery[],needle tsquery,bypass bool,bundle owned_vector_bundle'
    await pg.exec(
      `CREATE TABLE owned_vectors(${columns},${Object.entries(forms)
        .map(([n, s]) => `CONSTRAINT ${n} CHECK(${s})`)
        .join(',')})`,
    )
    for (const [n, s] of Object.entries(forms))
      await pg.exec(`CREATE TABLE owned_${n}(${columns},CONSTRAINT rule CHECK(${s}))`)
    const catalog = await snapshotCatalog(pg),
      table = catalog.tables.find((t) => t.name === 'owned_vectors')!,
      bundleIdentity = catalog.compositeTypeGraph!.definitions.find(
        (t) => t.schema === 'public' && t.name === 'owned_vector_bundle',
      )!.identity
    const checks = Object.entries(forms).flatMap(([name, sql]) => {
      const c = table.constraints.find((c) => c.name === name)!
      return (['source', 'stored'] as const).map((origin) => ({
        identity: {
          schema: 'public',
          kind: 'table' as const,
          owner: table.name,
          constraint: name + '_' + origin,
        },
        expression: portableCheckAtoms(
          lowerTableCheck(
            table,
            origin === 'source' ? { ...c, definition: `CHECK(${sql})` } : c,
            [],
            catalog.domains,
            origin,
            catalog.rangeTypes,
            catalog.compositeTypeGraph,
          )!.expression,
        ),
      }))
    })
    const group = prepareCheckRustGroup(checks, context)
    group.checks.forEach((c, i) =>
      expect(c.kind, checks[i]!.identity.constraint + ('reason' in c ? ': ' + c.reason : '')).toBe(
        'supported',
      ),
    )
    const a = (await readTsqueryFixture(pg, "SELECT 'a'::tsquery item", 'item'))!,
      z = (await readTsqueryFixture(pg, "SELECT 'z:A'::tsquery item", 'item'))!,
      grouped = (await readTsqueryFixture(pg, "SELECT 'a & (b & c)'::tsquery item", 'item'))!,
      flat = (await readTsqueryFixture(pg, "SELECT '(a & b) & c'::tsquery item", 'item'))!
    const cell = (value: TsqueryInputPayload): OwnedArrayInputCell => ({ kind: 'Tsquery', value })
    const samples = [
      { sql: "ARRAY['a'::tsquery,'z:A'::tsquery]", value: array([cell(a), cell(z)]) },
      { sql: "ARRAY['z:A'::tsquery,'a'::tsquery]", value: array([cell(z), cell(a)]) },
      { sql: "ARRAY['a'::tsquery,NULL::tsquery]", value: array([cell(a), { kind: 'Null' }]) },
      { sql: 'ARRAY[]::tsquery[]', value: array([]) },
      { sql: 'NULL::tsquery[]', value: null },
      {
        sql: "ARRAY[['a'::tsquery,'z:A'::tsquery]]",
        value: array(
          [cell(a), cell(z)],
          [
            { lower: 1, length: 1 },
            { lower: 1, length: 2 },
          ],
        ),
      },
      {
        sql: "array_fill('a'::tsquery,ARRAY[2],ARRAY[-3])",
        value: array([cell(a), cell(a)], [{ lower: -3, length: 2 }]),
      },
    ]
    samples.push({
      sql: "ARRAY['a & (b & c)'::tsquery,'(a & b) & c'::tsquery]",
      value: array([cell(grouped), cell(flat)]),
    })
    const reference = samples[0]!,
      fixtures: { name: string; row: Row; expected: Outcome }[] = [],
      cases: { row: Row; expected: Record<string, Outcome> }[] = []
    let inserts = 0,
      rejections = 0
    for (const s of samples)
      for (const needle of [
        { sql: "'a'::tsquery", value: a },
        { sql: 'NULL::tsquery', value: null },
      ]) {
        const row: Row = {
            items: known(s.value),
            reference: known(reference.value),
            needle: known(needle.value),
            bypass: known(false),
            bundle: known({
              typeName: bundleIdentity,
              fields: [
                needle.value === null ? { kind: 'Null' } : cell(needle.value),
                s.value === null ? { kind: 'Null' } : { kind: 'Array', value: s.value },
              ],
            }),
          },
          expected: Record<string, Outcome> = {}
        for (const [name, sql] of Object.entries(forms)) {
          const source = `SELECT ${s.sql} items,${reference.sql} reference,${needle.sql} needle,false bypass,ROW(${needle.sql},${s.sql})::owned_vector_bundle bundle`
          let value: boolean | null = null,
            state: string | undefined
          try {
            value = (await pg.query<{ v: boolean | null }>(`SELECT ${sql} v FROM(${source}) q`))
              .rows[0]!.v
          } catch (e) {
            state = (e as { code: string }).code
          }
          let failure: string | undefined
          try {
            await pg.exec(`INSERT INTO owned_${name} ${source}`)
          } catch (e) {
            failure = (e as { code: string }).code
          }
          expect(failure).toBe(state ?? (value === false ? '23514' : undefined))
          inserts++
          if (failure) rejections++
          expected[name] = state
            ? { kind: 'Error', value: { state: parseInt(state, 36) } }
            : { kind: value === null ? 'Null' : value ? 'True' : 'False' }
          for (const origin of ['source', 'stored'])
            fixtures.push({ name: name + '_' + origin, row, expected: expected[name]! })
        }
        cases.push({ row, expected })
      }
    const base = cases[0]!,
      missing = array([cell({ ...a, nativeBytes: -1 }), cell(z)])
    const missingExpected = { ...base.expected }
    for (const name of ['same', 'less', 'sorted', 'located', 'projected', 'lazy', 'bundle_array'])
      missingExpected[name] = { kind: 'Unknown' }
    const partial = { row: { ...base.row, items: known(missing) }, expected: missingExpected }
    cases.push(partial)
    for (const [name, expected] of Object.entries(partial.expected))
      for (const origin of ['source', 'stored'])
        fixtures.push({ name: name + '_' + origin, row: partial.row, expected })
    const lazy = {
      row: { ...partial.row, bypass: known(true) },
      expected: { ...partial.expected, lazy: { kind: 'True' } as Outcome },
    }
    cases.push(lazy)
    for (const [name, expected] of Object.entries(lazy.expected))
      for (const origin of ['source', 'stored'])
        fixtures.push({ name: name + '_' + origin, row: lazy.row, expected })
    await runCheckParity(
      root,
      'tsqueryowned',
      group,
      checks.map((c) => c.identity.constraint),
      fixtures,
    )
    const tsBundle = renderTypescriptSchemaCheckArtifacts([table], catalog.domains, [], {
        executionContext: context,
        compositeTypeGraph: catalog.compositeTypeGraph,
        rangeTypes: catalog.rangeTypes,
      }),
      tsRoot = join(root, 'public-ts')
    await mkdir(tsRoot)
    await writeFile(join(tsRoot, 'package.json'), '{"type":"module"}')
    await writeFile(join(tsRoot, 'checks.ts'), tsBundle.checks)
    for (const a of checkTypescriptArtifacts(tsBundle.rustFiles!)) {
      const path = join(tsRoot, 'checks-rust', a.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, a.content)
    }
    await run('node', [
      'node_modules/typescript/bin/tsc',
      '--strict',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--outDir',
      join(tsRoot, 'js'),
      join(tsRoot, 'checks.ts'),
    ]).catch((e: { stdout: string; stderr: string }) => {
      throw new Error(e.stdout + e.stderr)
    })
    const api = evaluating(await import(pathToFileURL(join(tsRoot, 'js/checks.js')).href))
    // The columns' texts are values the server sent.
    const { tsqueryRead } = await publicValueConstructors()
    const values = (row: Record<string, unknown>) => ({
      ...withValues(row, { items: tsqueryRead, reference: tsqueryRead, needle: tsqueryRead }),
      bundle:
        row.bundle === null
          ? null
          : withValues(row.bundle as Record<string, unknown>, {
              head: tsqueryRead,
              items: tsqueryRead,
            }),
    })
    const evaluate = (row: Record<string, unknown>): Record<string, unknown> =>
      Object.fromEntries(
        api
          .evaluatePublicOwnedVectorsChecks(listedArraysOf(values(row), [], composites))
          .map((c: { constraint: string; result: unknown }) => [c.constraint, c.result]),
      )
    // Public tsqueries are the server's text, in arrays that start at 1 with the one dimension
    // the columns declare; each row decides as the server does with the same values. A sample with
    // more dimensions goes to the evaluator entries below.
    const mismatches: ReturnType<typeof differingChecks> = []
    for (const s of samples)
      for (const needle of ["'a'", null]) {
        const { items, text } = (
          await pg.query<{ items: unknown; text: string | null }>(
            `SELECT array_to_json(x::text[]) items, regexp_replace(x::text, '^[^{]*', '') text FROM (SELECT ${s.sql} x) q`,
          )
        ).rows[0]!
        if (Array.isArray(items) && items.some((item) => Array.isArray(item))) continue
        const bundle = (
          await pg.query<{ text: string }>(
            'SELECT ROW($1::tsquery,$2::tsquery[])::owned_vector_bundle::text text',
            [needle, text],
          )
        ).rows[0]!.text
        const row = {
          items,
          reference: ["'a'", "'z':A"],
          needle,
          bypass: false,
          bundle: { head: needle, items },
        }
        const before = structuredClone(row)
        mismatches.push(
          ...differingChecks(
            JSON.stringify(row),
            evaluate(row),
            await serverCheckResults(pg, 'owned_vectors', {
              items: text,
              reference: `{"'a'","'z':A"}`,
              needle,
              bypass: 'false',
              bundle,
            }),
          ),
        )
        expect(row).toEqual(before)
      }
    for (const items of [
      [1],
      [{ kind: 'Tsquery', value: a }],
      { kind: 'Value', value: reference.value },
      { kind: 'Null' },
    ])
      expect(() =>
        evaluate({ items, reference: [], needle: null, bypass: false, bundle: null }),
      ).toThrow(TypeError)
    // A plain text is no value of the type.
    expect(() =>
      api.evaluatePublicOwnedVectorsChecks({
        items: arrayOf(['a']),
        reference: arrayOf([]),
        needle: null,
        bypass: false,
        bundle: null,
      }),
    ).toThrow(TypeError)
    // Stored queries go to the evaluator entries directly: a list starting at -3, cells whose
    // wire bytes are unknown, and malformed stored queries.
    const checkRuntime = await import(pathToFileURL(join(tsRoot, 'js/checks-rust/checks.js')).href)
    const internal = internalCheckRows(tsBundle.checks, checkRuntime)
    const storedRows = internal
    const stored = (row: Row) => ({
      items:
        row.items!.kind === 'Value'
          ? checkRuntime.makeArrayValue(
              arrayTypescriptInput(row.items!.value as OwnedArrayInputPayload, checkRuntime),
            )
          : checkRuntime.arrayNull(),
      reference: checkRuntime.makeArrayValue(
        arrayTypescriptInput(
          row.reference!.kind === 'Value'
            ? (row.reference!.value as OwnedArrayInputPayload)
            : array([]),
          checkRuntime,
        ),
      ),
      needle:
        row.needle!.kind === 'Value'
          ? checkRuntime.makeTsqueryValue(row.needle!.value as TsqueryInputPayload)
          : checkRuntime.tsqueryNull(),
      bypass: checkRuntime.makeBoolValue(
        row.bypass!.kind === 'Value' && row.bypass!.value === true,
      ),
      bundle: checkRuntime.makeCompositeValue(
        compositeTypescriptInput(
          (row.bundle as { value: CompositeInputPayload }).value,
          checkRuntime,
        ),
      ),
    })
    for (const [index, c] of cases.entries())
      expect(
        comparableOutcomes(storedRows('public.owned_vectors', stored(c.row))),
        String(index),
      ).toEqual(c.expected)
    const badPayloads: unknown[] = [
      { ...a, nativeBytes: -2 },
      { ...a, root: 999 },
      { ...a, nodes: [{ ...a.nodes[0]!, text: '\ud800' }] },
      { ...a, nodes: [{ ...a.nodes[0]!, text: 'a\0' }] },
      { ...a, nodes: [{ ...a.nodes[0]!, weight: 16 }] },
      { ...a, nodes: [{ ...a.nodes[0]!, kind: 99 }] },
    ]
    for (const bad of badPayloads) {
      // A malformed stored query is no runtime value: the runtime rejects it or decides nothing.
      const built = storedOrRejected(() =>
        checkRuntime.makeArrayValue(
          arrayTypescriptInput(
            {
              ...reference.value!,
              elements: [{ kind: 'Tsquery', value: bad as TsqueryInputPayload }, cell(z)],
            },
            checkRuntime,
          ),
        ),
      )
      if (built === undefined) continue
      const results = storedRows('public.owned_vectors', { ...stored(base.row), items: built })
      expect(['Unknown', 'Unimplemented']).toContain((results['same'] as { kind: string }).kind)
    }
    const goRoot = join(root, 'public-go'),
      goBundle = renderGoSchemaCheckArtifactsUnder({
        serverEncoding: 'UTF8',
        defaultCollation: 'C',
        arrayNulls: true,
      })(
        [table],
        'checks',
        catalog.domains,
        [],
        catalog,
        parseConfigString(
          'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
        ),
        undefined,
        'tsquery-owned',
      )
    await mkdir(goRoot)
    await writeGoModule(goRoot, 'tsquery-owned')
    await writeFile(join(goRoot, 'checks.go'), goBundle.checks)
    await writeGoCheckValues(goRoot, 'tsquery-owned', goBundle.values)
    await writeFile(join(goRoot, 'check_results_test.go'), goCheckResultHelpers('checks'))
    for (const [name, source] of Object.entries(goBundle.rustFiles!)) {
      if (!source) continue
      const path = join(
        goRoot,
        'evaluator',
        name === 'checks'
          ? 'checks.go'
          : name === 'runtime'
            ? 'checkruntime/runtime.go'
            : name === 'language'
              ? 'langruntime/runtime.go'
              : name === 'regex'
                ? 'regexengine/regex.go'
                : 'pg_catalog/operations.go',
      )
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, source)
    }
    const runtime = (name: string) => go.selector(go.ident('checkruntime'), name)
    const rows = cases.map((c) =>
      go.composite(
        go.ident('publicOwnedVectorsCheckInput'),
        Object.entries(c.row).map(([name, input]) => {
          let value
          if (name === 'bypass')
            value = go.ident(input.kind === 'Value' ? String(input.value) : 'false')
          else if (input.kind === 'Null')
            value = go.call(runtime(name === 'needle' ? 'TsqueryNull' : 'ArrayNull'), [])
          else if (name === 'bundle' && input.kind === 'Value')
            value = compositeGoInput(input.value as CompositeInputPayload)
          else if (input.kind === 'Value')
            value =
              name === 'needle'
                ? go.call(runtime('MakeTsqueryValue'), [
                    tsqueryGoPayload(input.value as TsqueryInputPayload),
                  ])
                : arrayGoInput(input.value as OwnedArrayInputPayload)
          else throw new Error('Unsupported public case')
          return go.keyValue(
            name[0]!.toUpperCase() + name.slice(1),
            go.call(go.ident('checkKnownValue'), [value]),
          )
        }),
      ),
    )
    const rowSource = printGoFile({
      package: 'checks',
      imports: [{ path: 'github.com/racinette/pgsid/go/checkruntime' }],
      declarations: [
        go.function(
          'getOwnedRows',
          [],
          [{ type: go.slice(go.ident('publicOwnedVectorsCheckInput')) }],
          [go.return(go.composite(go.slice(go.ident('publicOwnedVectorsCheckInput')), rows))],
        ),
      ],
    })
    await writeFile(join(goRoot, 'rows_test.go'), rowSource)
    const assertions = cases.flatMap((c, i) =>
      Object.entries(c.expected).map(
        ([name, o]) =>
          `if r:=results[${i}]["${name}"]; ${o.kind === 'Unknown' ? 'resultDecided(r)' : o.kind === 'Error' ? `resultCode(r)!="${o.value.state.toString(36).toUpperCase().padStart(5, '0')}"` : o.kind === 'Null' ? 'resultKind(r)!="value"||resultValid(r)' : `resultKind(r)!="value"||!resultValid(r)||resultTrue(r)!=${o.kind === 'True'}`}{t.Fatalf("${i} ${name}: %+v",r)}`,
      ),
    )
    await writeFile(
      join(goRoot, 'checks_test.go'),
      `package checks
import("testing";checkruntime "github.com/racinette/pgsid/go/checkruntime")
func TestOwned(t *testing.T){ownedRows:=getOwnedRows();results:=[]map[string]checkEvaluation{};for _,row:=range ownedRows{values:=map[string]checkEvaluation{};for _,c:=range func() []checkEvaluation {r, e := evaluatePublicOwnedVectorsChecks(row); if e != nil {panic(e)}; return r}(){values[c.Constraint()]=c};results=append(results,values)}
${assertions.join('\n')}
for _,badKind:=range []int{0,1,2}{row:=ownedRows[0];bad:=row.Items.value;bad.Value.Elements=append([]checkruntime.ArrayElement(nil),bad.Value.Elements...);payload:=bad.Value.Elements[0].Tsquery;payload.Nodes=append([]checkruntime.TsqueryNode(nil),payload.Nodes...);if badKind==0{payload.NativeBytes=-2};if badKind==1{payload.Nodes[0].Text="a\\x00"};if badKind==2{payload.Root=999};bad.Value.Elements[0].Tsquery=payload;row.Items=checkKnownValue(bad);for _,c:=range func() []checkEvaluation {r, e := evaluatePublicOwnedVectorsChecks(row); if e != nil {return nil}; return r}(){if(c.Constraint()=="same"||c.Constraint()=="presence")&&resultDecided(c){t.Fatal("malformed tsquery cell accepted",badKind,c)}}}}
`,
    )
    await run('go', ['test', '-p', '1', './...'], { cwd: goRoot }).catch(
      (e: { stdout: string; stderr: string }) => {
        throw new Error(e.stdout + e.stderr)
      },
    )
    // Every public case decides as the server does.
    expect(mismatches).toEqual([])
    await mkdir('artifacts/goal-checks/tsquery-containers-active', { recursive: true })
    await writeFile(
      'artifacts/goal-checks/tsquery-containers-active/owned-reference.json',
      JSON.stringify(
        {
          nativeInserts: inserts,
          nativeRejections: rejections,
          fixtures: fixtures.length,
          publicRowsPerTarget: cases.length,
          malformedTypeScriptRows: badPayloads.length,
          malformedGoRows: 3,
        },
        null,
        2,
      ) + '\n',
    )
    console.log(
      `owned tsquery containers: ${inserts} native INSERTs, ${fixtures.length} parity fixtures, ${cases.length} public rows per target`,
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)

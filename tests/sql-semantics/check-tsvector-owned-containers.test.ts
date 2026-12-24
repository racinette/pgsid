import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { internalCheckRows, storedOrRejected } from '../support/check-entries.js'
import {
  comparableOutcomes,
  differingChecks,
  serverCheckResults,
  type ServerCheckResult,
} from '../support/check-server-results.js'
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
  type OwnedArrayInputCell,
  type OwnedArrayInputPayload,
} from '../../tools/check-rust/array-input.js'
import {
  tsvectorGoPayload,
  type TsvectorInputPayload,
} from '../../tools/check-rust/tsvector-input.js'
import {
  runCheckParity,
  type Input,
  type Row,
  type Outcome,
} from '../../tools/check-rust/parity.js'
import { goCheckResultHelpers, writeGoCheckValues } from '../support/go-check-results.js'
import { evaluating } from './check-evaluations.js'
import {
  expectRefusedAsServer,
  publicValueConstructors,
  withValues,
} from './public-value-constructors.js'
import { writeGoModule } from '../support/go-module.js'
import { arrayOf, listedArraysOf } from '../support/typescript-arrays.js'

it('validates owned tsvector arrays and record fields through native INSERTs and public Go and TypeScript inputs', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-tsvector-owned-')),
    run = promisify(execFile)
  const context = { serverEncoding: 'UTF8', defaultCollation: 'C', arrayNulls: true } as const
  const known = (value: Extract<Input, { kind: 'Value' }>['value'] | null): Input =>
    value === null ? { kind: 'Null' } : { kind: 'Value', value }
  const array = (
    elements: OwnedArrayInputCell[],
    dimensions = elements.length ? [{ lower: 1, length: elements.length }] : [],
  ): OwnedArrayInputPayload => ({
    elementType: 'pg_catalog.tsvector',
    elementKind: 47,
    elements,
    dimensions,
    nullBitmap: { kind: 'Value', value: elements.some((c) => c.kind === 'Null') },
  })
  const forms: Record<string, string> = {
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
    await pg.exec('CREATE TYPE owned_vector_bundle AS(head tsvector,items tsvector[])')
    const columns = 'items tsvector[],reference tsvector[],needle tsvector,bypass bool'
    await pg.exec(
      `CREATE TABLE owned_vectors(${columns},${Object.entries(forms)
        .map(([n, s]) => `CONSTRAINT ${n} CHECK(${s})`)
        .join(',')})`,
    )
    for (const [n, s] of Object.entries(forms))
      await pg.exec(`CREATE TABLE owned_${n}(${columns},CONSTRAINT rule CHECK(${s}))`)
    const catalog = await snapshotCatalog(pg),
      table = catalog.tables.find((t) => t.name === 'owned_vectors')!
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
    const a: TsvectorInputPayload = { lexemes: [{ text: 'a', positions: [] }], nativeBytes: 13 },
      z: TsvectorInputPayload = {
        lexemes: [{ text: 'z', positions: [{ position: 1, weight: 3 }] }],
        nativeBytes: 18,
      }
    for (const [sql, payload] of [
      ["'a'::tsvector", a],
      ["'z:1A'::tsvector", z],
    ] as const)
      expect(
        (await pg.query<{ size: number }>(`SELECT pg_column_size(${sql}) size`)).rows[0]!.size,
      ).toBe(payload.nativeBytes)
    const cell = (value: TsvectorInputPayload): OwnedArrayInputCell => ({ kind: 'Tsvector', value })
    const samples = [
      {
        sql: "ARRAY['a'::tsvector,'z:1A'::tsvector]",
        value: array([cell(a), cell(z)]),
        public: ['a', 'z:1A'],
      },
      {
        sql: "ARRAY['z:1A'::tsvector,'a'::tsvector]",
        value: array([cell(z), cell(a)]),
        public: ['z:1A', 'a'],
      },
      {
        sql: "ARRAY['a'::tsvector,NULL::tsvector]",
        value: array([cell(a), { kind: 'Null' }]),
        public: ['a', null],
      },
      { sql: 'ARRAY[]::tsvector[]', value: array([]), public: [] },
      { sql: 'NULL::tsvector[]', value: null, public: null },
      // The column declares one dimension, so a two-dimensional array has no public value here.
      {
        sql: "ARRAY[['a'::tsvector,'z:1A'::tsvector]]",
        public: undefined,
        value: array(
          [cell(a), cell(z)],
          [
            { lower: 1, length: 1 },
            { lower: 1, length: 2 },
          ],
        ),
      },
      // An array starting at -3 has no public value.
      {
        sql: "array_fill('a'::tsvector,ARRAY[2],ARRAY[-3])",
        value: array([cell(a), cell(a)], [{ lower: -3, length: 2 }]),
        public: undefined,
      },
    ]
    const reference = samples[0]!,
      fixtures: { name: string; row: Row; expected: Outcome }[] = [],
      cases: { row: Row; expected: Record<string, Outcome>; public?: object }[] = []
    let inserts = 0,
      rejections = 0
    for (const s of samples)
      for (const needle of [
        { sql: "'a'::tsvector", value: a, public: 'a' },
        { sql: 'NULL::tsvector', value: null, public: null },
      ]) {
        const row: Row = {
            items: known(s.value),
            reference: known(reference.value),
            needle: known(needle.value),
            bypass: known(false),
          },
          expected: Record<string, Outcome> = {}
        for (const [name, sql] of Object.entries(forms)) {
          const source = `SELECT ${s.sql} items,${reference.sql} reference,${needle.sql} needle,false bypass`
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
        cases.push({
          row,
          expected,
          ...(s.public === undefined
            ? {}
            : {
                public: {
                  items: s.public,
                  reference: reference.public,
                  needle: needle.public,
                  bypass: false,
                },
              }),
        })
      }
    const base = cases[0]!,
      missing = array([cell({ ...a, nativeBytes: -1 }), cell(z)])
    const missingExpected = { ...base.expected }
    // Binary input lays lexemes out in arrival order, so a value's stored size can differ from
    // its canonical layout; ordering one whose size the caller did not supply waits on the caller.
    for (const name of ['same', 'less', 'sorted', 'located', 'projected', 'lazy'])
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
      'tsvectorowned',
      group,
      checks.map((c) => c.identity.constraint),
      fixtures,
    )
    const result = (o: Outcome) =>
      o.kind === 'Unknown'
        ? { ok: false, error: expect.objectContaining({ kind: 'database' }) }
        : o.kind === 'Unimplemented'
          ? { ok: false, error: expect.objectContaining({ kind: 'unsupported' }) }
          : o.kind === 'Error'
            ? {
                ok: false,
                error: expect.objectContaining({
                  kind: 'sql',
                  code: o.value.state.toString(36).toUpperCase().padStart(5, '0'),
                }),
              }
            : { ok: true, value: o.kind === 'Null' ? null : o.kind === 'True' }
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
    const module = await import(pathToFileURL(join(tsRoot, 'js/checks.js')).href)
    const api = evaluating(module)
    // The columns' texts are values the server sent, which hold any text it may send.
    const { tsvector, tsvectorRead } = await publicValueConstructors()
    const values = (row: unknown) =>
      withValues(row as Record<string, unknown>, {
        items: tsvectorRead,
        reference: tsvectorRead,
        needle: tsvectorRead,
      })
    const evaluate = (row: unknown): Record<string, unknown> =>
      Object.fromEntries(
        api
          .evaluatePublicOwnedVectorsChecks(listedArraysOf(values(row)))
          .map((c: { constraint: string; result: unknown }) => [c.constraint, c.result]),
      )
    // Public tsvectors are the server's text, so each public row decides what PostgreSQL decides.
    let publicRows = 0
    for (const c of cases)
      if (c.public) {
        const before = structuredClone(c.public)
        expect(evaluate(c.public), JSON.stringify(c.public)).toEqual(
          Object.fromEntries(Object.entries(c.expected).map(([n, o]) => [n, result(o)])),
        )
        expect(c.public).toEqual(before)
        publicRows++
      }
    // Two samples have no public value: one starts at -3, one has two dimensions.
    expect(publicRows).toBe(10)
    // Text that is no tsvector at all makes no value.
    await expectRefusedAsServer(pg, 'tsvector', tsvector, ["'a", 'a:1E', "'a\\'"])
    const quoted = (value: string) => `"${value.replace(/["\\]/gu, (c) => '\\' + c)}"`
    const mismatches: ReturnType<typeof differingChecks> = []
    for (const items of [['a:0'], ['z a'], ['a:16384'], ['a:0', 'z:1A']]) {
      const row = { items, reference: ['a', 'z:1A'], needle: 'a', bypass: false }
      mismatches.push(
        ...differingChecks(
          JSON.stringify(items),
          evaluate(row) as Record<string, ServerCheckResult>,
          await serverCheckResults(pg, 'owned_vectors', {
            items: `{${items.map(quoted).join(',')}}`,
            reference: '{a,z:1A}',
            needle: 'a',
            bypass: 'false',
          }),
        ),
      )
    }
    expect(mismatches).toEqual([])
    // Arrays not starting at 1, a stored value whose size the caller did not supply and rows that
    // skip it are no public values; every row also goes to the evaluator entries directly.
    const checksRuntime = await import(pathToFileURL(join(tsRoot, 'js/checks-rust/checks.js')).href)
    const internal = internalCheckRows(tsBundle.checks, checksRuntime)
    const stored = (row: Row) =>
      internal(
        'public.owned_vectors',
        Object.fromEntries(
          Object.entries(row).map(([name, input]) => [
            name,
            input.kind !== 'Value'
              ? input
              : name === 'bypass'
                ? checksRuntime.makeBoolValue(input.value)
                : name === 'needle'
                  ? checksRuntime.makeTsvectorValue(input.value)
                  : checksRuntime.makeArrayValue(input.value),
          ]),
        ),
      )
    for (const c of cases)
      expect(comparableOutcomes(stored(c.row)), JSON.stringify(c.expected)).toEqual(c.expected)
    const badPayloads: unknown[] = [
      { ...a, nativeBytes: -2 },
      { ...a, lexemes: [{ text: '\ud800', positions: [] }] },
      { ...a, lexemes: [{ text: 'a\0', positions: [] }] },
      { ...a, lexemes: [{ text: 'a', positions: [{ position: -1, weight: 3 }] }] },
      { ...a, lexemes: [{ text: 'a', positions: [{ position: 1, weight: 4 }] }] },
      {
        ...a,
        lexemes: [
          { text: 'z', positions: [] },
          { text: 'a', positions: [] },
        ],
      },
    ]
    for (const bad of badPayloads) {
      const shown = JSON.stringify(bad, (_key, item) =>
        typeof item === 'bigint' ? String(item) : item,
      )
      const items: OwnedArrayInputPayload = {
        ...array([cell(a), cell(z)]),
        elements: [cell(bad as TsvectorInputPayload), cell(z)],
      }
      // The former payloads are not public values.
      expect(
        () => evaluate({ ...cases[0]!.public, items: { kind: 'Value', value: items } }),
        shown,
      ).toThrow(TypeError)
      expect(() => evaluate({ ...cases[0]!.public, items: [bad] }), shown).toThrow(TypeError)
      expect(() => evaluate({ ...cases[0]!.public, items: [['a', 'z:1A']] })).toThrow(TypeError)
      // A stored cell no tsvector has never decides what reads it.
      const outcomes = storedOrRejected(() =>
        stored({ ...base.row, items: { kind: 'Value', value: items } }),
      )
      if (outcomes)
        for (const name of ['same', 'presence'])
          expect(['Unknown', 'Unimplemented'], `${shown} ${name}`).toContain(
            (outcomes[name] as { kind: string }).kind,
          )
    }
    for (const bad of [1, a])
      expect(() => evaluate({ ...cases[0]!.public, items: [bad] }), String(bad)).toThrow(TypeError)
    // A plain text is no value of the type.
    expect(() =>
      api.evaluatePublicOwnedVectorsChecks({
        ...(listedArraysOf(values(cases[0]!.public)) as object),
        items: arrayOf(['a']),
      }),
    ).toThrow(TypeError)
    // UTF-8, which drivers send text in, has no lone surrogate, so no value is made of one.
    expect(() => tsvector('\ud800')).toThrow('invalid byte sequence for encoding "UTF8"')
    // The server refuses a parameter whose text has a NUL byte when the client encoding is UTF8,
    // before any expression reads it, which these checks leave undeclared: every check that reads
    // the array, its NULL test included, waits on the server.
    expect(evaluate({ ...cases[0]!.public, items: ['a\0'], bypass: false })).toEqual(
      Object.fromEntries(
        Object.keys(evaluate(cases[0]!.public)).map((name) => [
          name,
          { ok: false, error: expect.objectContaining({ kind: 'database' }) },
        ]),
      ),
    )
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
        'tsvector-owned',
      )
    await mkdir(goRoot)
    await writeGoModule(goRoot, 'tsvector-owned')
    await writeFile(join(goRoot, 'checks.go'), goBundle.checks)
    await writeGoCheckValues(goRoot, 'tsvector-owned', goBundle.values)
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
        go.ident('PublicOwnedVectorsCheckInput'),
        Object.entries(c.row).map(([name, input]) => {
          let value
          if (name === 'bypass')
            value = go.ident(input.kind === 'Value' ? String(input.value) : 'false')
          else if (input.kind === 'Null')
            value = go.call(runtime(name === 'needle' ? 'TsvectorNull' : 'ArrayNull'), [])
          else if (input.kind === 'Value')
            value =
              name === 'needle'
                ? go.call(runtime('MakeTsvectorValue'), [
                    tsvectorGoPayload(input.value as TsvectorInputPayload),
                  ])
                : arrayGoInput(input.value as OwnedArrayInputPayload)
          else throw new Error('Unsupported public case')
          return go.keyValue(
            name[0]!.toUpperCase() + name.slice(1),
            go.call(go.selector(go.ident('pgsid'), 'KnownCheckValue'), [value]),
          )
        }),
      ),
    )
    const rowSource = printGoFile({
      package: 'checks',
      imports: [
        { path: 'github.com/racinette/pgsid/go/checkruntime' },
        { path: 'github.com/racinette/pgsid/go' },
      ],
      declarations: [
        go.function(
          'getOwnedRows',
          [],
          [{ type: go.slice(go.ident('PublicOwnedVectorsCheckInput')) }],
          [go.return(go.composite(go.slice(go.ident('PublicOwnedVectorsCheckInput')), rows))],
        ),
      ],
    })
    await writeFile(join(goRoot, 'rows_test.go'), rowSource)
    const assertions = cases.flatMap((c, i) =>
      Object.entries(c.expected).map(
        ([name, o]) =>
          `if r:=results[${i}]["${name}"]; ${o.kind === 'Unknown' ? 'resultKind(r)!="database"' : o.kind === 'Unimplemented' ? 'resultKind(r)!="unsupported"' : o.kind === 'Error' ? `resultCode(r)!="${o.value.state.toString(36).toUpperCase().padStart(5, '0')}"` : o.kind === 'Null' ? 'resultKind(r)!="value"||resultValid(r)' : `resultKind(r)!="value"||!resultValid(r)||resultTrue(r)!=${o.kind === 'True'}`}{t.Fatalf("${i} ${name}: %+v",r)}`,
      ),
    )
    await writeFile(
      join(goRoot, 'checks_test.go'),
      `package checks
import("testing";checkruntime "github.com/racinette/pgsid/go/checkruntime";pgsid "github.com/racinette/pgsid/go")
func TestOwned(t *testing.T){ownedRows:=getOwnedRows();results:=[]map[string]pgsid.CheckEvaluation{};for _,row:=range ownedRows{values:=map[string]pgsid.CheckEvaluation{};for _,c:=range func() []pgsid.CheckEvaluation {r, e := EvaluatePublicOwnedVectorsChecks(row); if e != nil {panic(e)}; return r}(){values[c.Constraint()]=c};results=append(results,values)}
${assertions.join('\n')}
for _,badKind:=range []int{0,1,2}{row:=ownedRows[0];bad,_:=row.Items.Value();bad.Value.Elements=append([]checkruntime.ArrayElement(nil),bad.Value.Elements...);payload:=bad.Value.Elements[0].Tsvector;payload.Lexemes=append([]checkruntime.TsvectorLexeme(nil),payload.Lexemes...);if badKind==0{payload.NativeBytes=-2};if badKind==1{payload.Lexemes[0].Text="a\\x00"};if badKind==2{payload.Lexemes[0].Positions=[]checkruntime.TsvectorPosition{{Position:-1,Weight:3}}};bad.Value.Elements[0].Tsvector=payload;row.Items=pgsid.KnownCheckValue(bad);for _,c:=range func() []pgsid.CheckEvaluation {r, e := EvaluatePublicOwnedVectorsChecks(row); if e != nil {return nil}; return r}(){if(c.Constraint()=="same"||c.Constraint()=="presence")&&resultDecided(c){t.Fatal("malformed tsvector cell accepted",badKind,c)}}}}
`,
    )
    await run('go', ['test', '-p', '1', './...'], { cwd: goRoot }).catch(
      (e: { stdout: string; stderr: string }) => {
        throw new Error(e.stdout + e.stderr)
      },
    )
    await mkdir('artifacts/goal-checks/tsvector-containers-active', { recursive: true })
    await writeFile(
      'artifacts/goal-checks/tsvector-containers-active/owned-reference.json',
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
      `owned tsvector containers: ${inserts} native INSERTs, ${fixtures.length} parity fixtures, ${cases.length} public rows per target`,
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)

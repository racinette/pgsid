import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { renderGoSchemaArtifactsUnder } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { parseConfigString } from '../../src/config/loader.js'
import { go, printGoFile, type GoDeclaration } from '../../src/codegen/go/ast.js'
import { rangeGoInput, rangeTypescriptInput } from '../../tools/check-rust/range-input.js'
import {
  multirangeGoInput,
  multirangeTypescriptInput,
} from '../../tools/check-rust/multirange-input.js'
import {
  arrayGoInput,
  arrayTypescriptInput,
  type OwnedArrayInputPayload,
} from '../../tools/check-rust/array-input.js'
import { internalCheckRows, storedOrRejected } from '../support/check-entries.js'
import { expectUndecidedOrRejected } from './check-public-inputs.js'
import { differingChecks, serverCheckResults } from '../support/check-server-results.js'
import { customRangeProfiles } from './check-custom-range-fixtures.js'
import { readRangeFixture } from './check-range-fixtures.js'
import { readMultirangeFixture } from './check-multirange-fixtures.js'
import { rangeArrayText, readRangeArrayFixture } from './check-range-array-fixtures.js'
import { readMultirangeArrayFixture } from './check-multirange-array-fixtures.js'
import { arrayInputPlan } from '../../src/codegen/shared/check-array-types.js'
import { writeGoModule } from '../support/go-module.js'
import { goCheckResultHelpers } from '../support/go-check-results.js'
import { evaluating } from './check-evaluations.js'
import { publicSystemConstructors } from './public-value-constructors.js'
import { arrayOf, arraysOf } from '../support/typescript-arrays.js'
import { multirangeOf } from '../support/typescript-ranges.js'

it('decodes complete profile words before validating caller hints in public range, multirange and nested arrays', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-range-profile-words-')),
    run = promisify(execFile),
    made = await publicSystemConstructors()
  try {
    const profiles = [
      ['name', '[a,z]'],
      ['regclass', '[100,200]'],
      ['regprocedure', '[100,200]'],
      ['oidvector', '[100,200]'],
    ] as const
    await pg.exec(
      profiles
        .map(
          (
            [type],
            i,
          ) => `CREATE TYPE word_span_${i} AS RANGE(subtype=${type},multirange_type_name=word_set_${i});CREATE DOMAIN word_history_${i} AS word_span_${i}[];
      CREATE TABLE word_batches_${i}(items word_span_${i}[],chosen word_span_${i},packs word_set_${i}[],chosen_pack word_set_${i},histories word_history_${i}[],bypass bool,
        CONSTRAINT selected CHECK(CASE WHEN bypass THEN true ELSE array_position(items,chosen) IS NOT DISTINCT FROM -2 END),
        CONSTRAINT packed CHECK(CASE WHEN bypass THEN true ELSE array_position(packs,chosen_pack) IS NOT DISTINCT FROM -2 END),
        CONSTRAINT nested CHECK(CASE WHEN bypass THEN true ELSE array_sort(histories)=histories END));`,
        )
        .join('\n'),
    )
    const catalog = await snapshotCatalog(pg),
      captured = customRangeProfiles(catalog),
      context = { defaultCollation: 'C' as const, serverEncoding: 'UTF8' as const }
    const ts = renderTypescriptSchemaCheckArtifacts(
      catalog.tables,
      catalog.domains,
      catalog.domains,
      { enums: catalog.enums, rangeTypes: catalog.rangeTypes, executionContext: context },
    )
    const generatedGo = renderGoSchemaArtifactsUnder({
      defaultCollation: 'C',
      serverEncoding: 'UTF8',
    })(
      catalog,
      parseConfigString(
        'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go:\n      schema: {outDir: schema}\n',
      ),
      {},
      join(root, 'schema'),
      'profilewords/schema',
    )
    expect(generatedGo.diagnostics).toEqual(
      ['regclass', 'regprocedure'].map((subtype) =>
        expect.objectContaining({
          code: 'unchecked-range-type',
          severity: 'info',
          message: expect.stringContaining(`the order of ${subtype} is not implemented`),
        }),
      ),
    )
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(root, 'checks.ts'), ts.checks)
    for (const a of [
      ...checkTypescriptArtifacts(ts.rustFiles!).map((a) => ({
        ...a,
        path: join(root, 'checks-rust', a.path),
      })),
      ...generatedGo.artifacts,
    ]) {
      await mkdir(dirname(a.path), { recursive: true })
      await writeFile(a.path, a.content)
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
    ]).catch((e: { stdout: string; stderr: string }) => {
      throw new Error(e.stdout + e.stderr, { cause: e })
    })
    const generated = evaluating(await import(pathToFileURL(join(root, 'js/checks.js')).href)),
      runtime = await import(pathToFileURL(join(root, 'js/checks-rust/checks.js')).href),
      internal = internalCheckRows(ts.checks, runtime),
      declarations: GoDeclaration[] = [],
      assertions: string[] = [],
      mismatches: ReturnType<typeof differingChecks> = []
    const quoted = (value: string) => `"${value.replace(/["\\]/gu, (c) => '\\' + c)}"`
    for (const [i, [type, text]] of profiles.entries()) {
      const p = captured.find((p) => p.name === `word_span_${i}`)!,
        multi = `{${text}}`,
        array = rangeArrayText([text, null], -2),
        packText = rangeArrayText([multi, null], -2)
      const words = arrayInputPlan('array:' + p.rangeType)
      expect(words[5]!.codePointAt(0)).toBeGreaterThan(127)
      expect(Buffer.byteLength(words[5]!)).toBeGreaterThan(words[5]!.length)
      const v = (await readRangeFixture(pg, `SELECT $1::${p.identity} span`, 'span', p.rangeType, [
          text,
        ]))!,
        m = (await readMultirangeFixture(pg, p.multirangeType, multi))!,
        items = (await readRangeArrayFixture(pg, p.rangeType, array))!,
        packs = (await readMultirangeArrayFixture(pg, p.multirangeType, packText))!
      const histories: OwnedArrayInputPayload = {
        elementType: `"public"."word_history_${i}"`,
        elementKind: 41,
        dimensions: [{ lower: 1, length: 2 }],
        elements: [{ kind: 'Array', value: structuredClone(items) }, { kind: 'Null' }],
        nullBitmap: { kind: 'Value', value: true },
      }
      // Public bounds are the subtype's values. Arrays start at 1 and declare one dimension, so an
      // element of a multirange array is a whole multirange and one of the array domain's array a
      // whole history, each a list; each row decides what PostgreSQL decides.
      const [lowerText, upperText] = text
        .slice(1, -1)
        .split(',')
        .map((bound) => (type === 'name' ? bound : made[type](bound)))
      const chosen = {
        empty: false,
        lower: { value: lowerText, inclusive: true },
        upper: { value: upperText, inclusive: true },
      }
      // Arrays of the row's lists, but for the lists of ranges that are multiranges.
      const evaluate = (row: Record<string, unknown>) =>
        generated[`evaluatePublicWordBatches${i}Checks`](
          arraysOf(
            {
              ...row,
              packs: Array.isArray(row['packs'])
                ? row['packs'].map((item: unknown) =>
                    Array.isArray(item) ? multirangeOf(item) : item,
                  )
                : row['packs'],
              histories: Array.isArray(row['histories'])
                ? row['histories'].map((item: unknown) =>
                    Array.isArray(item) ? arrayOf(item) : item,
                  )
                : row['histories'],
            },
            { chosen_pack: 0 },
          ),
        )
      for (const bypass of [false, true]) {
        const row = {
          items: [chosen, null],
          chosen,
          packs: [[chosen], null],
          chosen_pack: [chosen],
          histories: [[chosen, null], null],
          bypass,
        }
        const before = JSON.stringify(row)
        mismatches.push(
          ...differingChecks(
            `${p.name} ${JSON.stringify(row)}`,
            Object.fromEntries(
              (
                evaluate(row) as {
                  constraint: string
                  result: unknown
                }[]
              ).map((c) => [c.constraint, c.result]),
            ),
            await serverCheckResults(pg, `word_batches_${i}`, {
              items: `{${quoted(text)},NULL}`,
              chosen: text,
              packs: `{${quoted(multi)},NULL}`,
              chosen_pack: multi,
              histories: `{${quoted(`{${quoted(text)},NULL}`)},NULL}`,
              bypass: String(bypass),
            }),
          ),
        )
        expect(JSON.stringify(row)).toBe(before)
      }
      // The former payloads are not public values.
      for (const [column, value] of [
        ['items', { kind: 'Value', value: items }],
        ['packs', { kind: 'Value', value: packs }],
        ['chosen_pack', { kind: 'Value', value: m }],
        ['histories', { kind: 'Value', value: histories }],
      ] as const)
        expect(
          () =>
            evaluate({
              items: null,
              chosen: null,
              packs: null,
              chosen_pack: null,
              histories: null,
              bypass: true,
              [column]: value,
            }),
          `${p.name} ${column}`,
        ).toThrow(TypeError)
      // The parts of a range are no range value, wherever they sit.
      for (const malformed of [
        {
          empty: false,
          lower: lowerText,
          upper: upperText,
          lowerInclusive: true,
          upperInclusive: true,
        },
        { empty: false, lower: { value: null, inclusive: true }, upper: chosen.upper },
        { empty: false, lower: chosen.lower, upper: { value: upperText } },
      ])
        for (const [column, value] of [
          ['chosen', malformed],
          ['items', [malformed, null]],
          ['chosen_pack', [malformed]],
          ['histories', [[malformed]]],
        ] as const)
          expect(
            () =>
              evaluate({
                items: null,
                chosen: null,
                packs: null,
                chosen_pack: null,
                histories: null,
                bypass: true,
                [column]: value,
              }),
            `${p.name} ${column} ${JSON.stringify(malformed)}`,
          ).toThrow(TypeError)
      // A range where a multirange belongs is no multirange; a multirange over a subtype not
      // converted yet leaves the whole array undecided instead.
      expectUndecidedOrRejected(
        () =>
          evaluate({
            items: null,
            chosen: null,
            packs: [chosen],
            chosen_pack: null,
            histories: null,
            bypass: false,
          }),
        p.name,
        ['packed'],
      )
      // Arrays starting at -2 and arrays of the array domain with elements are no public values;
      // the evaluator entries take them as stored, with the support each range carries.
      const stored = (forged: boolean) => {
        const value = structuredClone({ items, v, packs, m, histories })
        const forge = (item: unknown): void => {
          if (!item || typeof item !== 'object') return
          if ('bounds' in item) Object.assign(item, { support: { comparison: 99, canonical: 99 } })
          for (const child of Object.values(item)) {
            if (Array.isArray(child)) child.forEach(forge)
            else forge(child)
          }
        }
        if (forged) forge(value)
        return storedOrRejected(() =>
          internal(`public.word_batches_${i}`, {
            items: runtime.makeArrayValue(arrayTypescriptInput(value.items, runtime)),
            chosen: runtime.makeCoercedRangeValue(rangeTypescriptInput(value.v, runtime)),
            packs: runtime.makeArrayValue(arrayTypescriptInput(value.packs, runtime)),
            chosen_pack: runtime.makeCoercedMultirangeValue(
              multirangeTypescriptInput(value.m, runtime),
            ),
            histories: runtime.makeArrayValue(arrayTypescriptInput(value.histories, runtime)),
            bypass: runtime.makeBoolValue(false),
          }),
        )
      }
      const own = stored(false)
      expect(own, p.name).toBeDefined()
      for (const [name, outcome] of Object.entries(own!))
        expect(outcome, `${p.name} ${name}`).toEqual({ kind: 'True' })
      // Support other than the type's own never decides a check wrongly.
      for (const [name, outcome] of Object.entries(stored(true) ?? {}))
        expect(['True', 'Unknown', 'Unimplemented'], `${p.name} ${name}`).toContain(
          (outcome as { kind: string }).kind,
        )
      await pg.query(
        `INSERT INTO word_batches_${i}(items,chosen,packs,chosen_pack,histories,bypass) VALUES($1::word_span_${i}[],$2,$3,$4,ARRAY[($1::word_span_${i}[])::word_history_${i},NULL::word_history_${i}],false)`,
        [array, text, packText, multi],
      )
      await expect(
        pg.query(
          `INSERT INTO word_batches_${i}(items,chosen,packs,chosen_pack,histories,bypass) VALUES($1::word_span_${i}[],$2,$3,$4,ARRAY[($1::word_span_${i}[])::word_history_${i},NULL::word_history_${i}],false)`,
          [array, 'empty', packText, multi],
        ),
      ).rejects.toMatchObject({ code: '23514' })
      const known = (v: ReturnType<typeof go.ident>) => go.call(go.ident('checkKnownValue'), [v])
      declarations.push({
        kind: 'function',
        name: `wordFixture${i}`,
        parameters: [],
        results: [{ type: go.ident(`publicWordBatches${i}CheckInput`) }],
        body: [
          {
            kind: 'assign',
            targets: [go.ident('skip')],
            expressions: [go.ident('false')],
            operator: ':=',
          },
          {
            kind: 'return',
            expressions: [
              go.composite(go.ident(`publicWordBatches${i}CheckInput`), [
                go.keyValue(
                  'Items',
                  known(
                    arrayGoInput({
                      ...items,
                      elements: items.elements.map((c) =>
                        c.kind === 'Range'
                          ? {
                              ...c,
                              value: { ...c.value, support: { comparison: 0, canonical: 0 } },
                            }
                          : c,
                      ),
                    }),
                  ),
                ),
                go.keyValue(
                  'Chosen',
                  known(rangeGoInput({ ...v, support: { comparison: 0, canonical: 0 } })),
                ),
                go.keyValue(
                  'Packs',
                  known(
                    arrayGoInput({
                      ...packs,
                      elements: packs.elements.map((c) =>
                        c.kind === 'Multirange'
                          ? {
                              ...c,
                              value: {
                                ...c.value,
                                ranges: c.value.ranges.map((r) =>
                                  r.kind === 'Value'
                                    ? {
                                        ...r,
                                        value: {
                                          ...r.value,
                                          support: { comparison: 0, canonical: 0 },
                                        },
                                      }
                                    : r,
                                ),
                              },
                            }
                          : c,
                      ),
                    }),
                  ),
                ),
                go.keyValue(
                  'ChosenPack',
                  known(
                    multirangeGoInput({
                      ...m,
                      ranges: m.ranges.map((r) =>
                        r.kind === 'Value'
                          ? {
                              ...r,
                              value: { ...r.value, support: { comparison: 0, canonical: 0 } },
                            }
                          : r,
                      ),
                    }),
                  ),
                ),
                go.keyValue(
                  'Histories',
                  known(
                    arrayGoInput({
                      ...histories,
                      elements: [
                        {
                          kind: 'Array',
                          value: {
                            ...items,
                            elements: items.elements.map((c) =>
                              c.kind === 'Range'
                                ? {
                                    ...c,
                                    value: { ...c.value, support: { comparison: 0, canonical: 0 } },
                                  }
                                : c,
                            ),
                          },
                        },
                        { kind: 'Null' },
                      ],
                    }),
                  ),
                ),
                go.keyValue('Bypass', known(go.ident('skip'))),
              ]),
            ],
          },
        ],
      })
      assertions.push(`{
row:=wordFixture${i}();row.Items.value=forgeProfileWords(row.Items.value);row.Packs.value=forgeProfileWords(row.Packs.value);row.Histories.value=forgeProfileWords(row.Histories.value)
beforeItems:=checkruntime.CopyArrayValue(row.Items.value);beforePacks:=checkruntime.CopyArrayValue(row.Packs.value);beforeHistory:=checkruntime.CopyArrayValue(row.Histories.value)
for _,c:=range func() []checkEvaluation {r, e := evaluatePublicWordBatches${i}Checks(row); if e != nil {panic(e)}; return r}(){if resultKind(c)!="value"||!resultValid(c)||!resultTrue(c){t.Fatal(${i},"profile",c)}}
if !reflect.DeepEqual(beforeItems,row.Items.value)||!reflect.DeepEqual(beforePacks,row.Packs.value)||!reflect.DeepEqual(beforeHistory,row.Histories.value){t.Fatal("caller mutated")}
}`)
    }
    // Soft, so the Go cases still run while ranges over vectors and arrays of the array domain
    // stay undecided.
    expect.soft(mismatches).toEqual([])
    await writeFile(
      join(root, 'schema/public/profile_words_fixture_test.go'),
      printGoFile({
        package: 'public',
        imports: [
          {
            alias: 'checkruntime',
            path: 'github.com/racinette/pgsid/go/checkruntime',
          },
        ],
        declarations,
      }),
    )
    await writeFile(
      join(root, 'schema/public/profile_words_test.go'),
      `package public
import("testing";"reflect";checkruntime "github.com/racinette/pgsid/go/checkruntime")
func forgeProfileWords(input checkruntime.ArrayValue)checkruntime.ArrayValue{for i,c:=range input.Value.Elements{if c.Kind==checkruntime.ArrayElementRange{input.Value.Elements[i].Range.Support=checkruntime.MakeRangeSupport(99,99)};if c.Kind==checkruntime.ArrayElementMultirange{for j:=range input.Value.Elements[i].Multirange.Ranges{input.Value.Elements[i].Multirange.Ranges[j].Value.Support=checkruntime.MakeRangeSupport(99,99)}};if c.Kind==checkruntime.ArrayElementArray{input.Value.Elements[i].Array=forgeProfileWords(checkruntime.ArrayValue{Kind:checkruntime.ArrayValueValue,Value:c.Array}).Value}};return input}
func TestProfileWords(t *testing.T){${assertions.join('\n')}}\n`,
    )
    await writeGoModule(root, 'profilewords')
    await writeFile(
      join(root, 'schema/public/check_results_test.go'),
      goCheckResultHelpers('public'),
    )
    await run('go', ['test', '-p', '1', './...'], { cwd: root }).catch(
      (e: { stdout: string; stderr: string }) => {
        throw new Error(e.stdout + e.stderr, { cause: e })
      },
    )
    await mkdir('artifacts/range-profile-words', { recursive: true })
    await writeFile(
      'artifacts/range-profile-words/report.json',
      JSON.stringify({
        profiles: profiles.length,
        nativeInserts: profiles.length * 2,
        callerOverride: true,
        ownedSnapshots: true,
      }) + '\n',
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)

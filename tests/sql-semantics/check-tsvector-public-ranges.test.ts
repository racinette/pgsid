import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { catalogCompositeType } from '../../src/sql-semantics/composite-profiles.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { portableCheckAtoms } from '../../src/codegen/shared/check-atom-support.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { renderGoSchemaCheckArtifactsUnder } from '../support/declared-settings.js'
import { goCheckResultHelpers, writeGoCheckValues } from '../support/go-check-results.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { parseConfigString } from '../../src/config/loader.js'
import { go, printGoFile, type GoExpression } from '../../src/codegen/go/ast.js'
import { goFixtureBinding } from '../../tools/check-rust/go-fixtures.js'
import {
  rangeGoInput,
  rangeTypescriptInput,
  type RangeInputPayload,
} from '../../tools/check-rust/range-input.js'
import {
  multirangeGoInput,
  multirangeTypescriptInput,
  type MultirangeInputPayload,
} from '../../tools/check-rust/multirange-input.js'
import {
  arrayGoInput,
  arrayTypescriptInput,
  type OwnedArrayInputPayload,
} from '../../tools/check-rust/array-input.js'
import {
  compositeGoInput,
  compositeTypescriptInput,
  type CompositeInputPayload,
} from '../../tools/check-rust/composite-input.js'
import {
  comparableOutcome,
  differingChecks,
  serverCheckResults,
  decided,
} from '../support/check-server-results.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'
import { customRangeProfiles } from './check-custom-range-fixtures.js'
import { readRangeFixture } from './check-range-fixtures.js'
import { readMultirangeFixture } from './check-multirange-fixtures.js'
import { readRangeArrayFixture } from './check-range-array-fixtures.js'
import { readCompositeFixture } from './check-composite-fixtures.js'
import { internalCheckRows, storedOrRejected } from '../support/check-entries.js'
import { evaluating } from './check-evaluations.js'
import { publicValueConstructors } from './public-value-constructors.js'
import { writeGoModule } from '../support/go-module.js'
import { listedArraysOf } from '../support/typescript-arrays.js'
import { compositesOf } from '../support/typescript-composites.js'

const packet = 'artifacts/goal-checks/tsvector-public-ranges-active'
const context = {
  serverEncoding: 'UTF8',
  clientEncoding: 'UTF8',
  defaultCollation: 'C',
  arrayNulls: true,
} as const
const known = (value: Extract<Input, { kind: 'Value' }>['value'] | null): Input =>
  value === null ? { kind: 'Null' } : { kind: 'Value', value }
const forms = {
  ordered: 'v<w',
  contained: 'm @> v',
  located: 'array_position(items,v)=-2',
  projected: '(bundle).span IS NOT DISTINCT FROM v',
  recursive: '(bundle).history[-2] IS NOT DISTINCT FROM v',
  text: 'v::text IS NOT DISTINCT FROM expected_text',
  wire: "encode(range_send(v),'hex') IS NOT DISTINCT FROM expected_wire",
  multi_wire: "encode(multirange_send(m),'hex') IS NOT DISTINCT FROM expected_multi_wire",
  missing_hash: 'hash_range(v) IS NULL',
  missing_extended_hash: 'hash_multirange_extended(m,seed) IS NULL',
}

const records = (family: number) =>
  compositesOf({
    'public.document_fields': ['head', 'items'],
    [`public.window_bundle_${family}`]: ['span', 'members', 'history', 'document'],
  })
function visitObjects(
  value: unknown,
  visitor: (value: Record<string, unknown>) => boolean,
): boolean {
  if (!value || typeof value !== 'object') return false
  if (visitor(value as Record<string, unknown>)) return true
  return Object.values(value).some((child) => visitObjects(child, visitor))
}

function changeDocument(value: unknown, change: (payload: Record<string, unknown>) => void) {
  expect(
    visitObjects(value, (node) => {
      if (!Array.isArray(node.lexemes)) return false
      change(node)
      return true
    }),
  ).toBe(true)
}

it('validates public tsvector range, array, record and nested range inputs with native output, send and missing-hash parity', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-tsvector-public-ranges-')),
    run = promisify(execFile)
  try {
    const definitions = `CREATE DOMAIN imported_document AS tsvector;
      CREATE TYPE document_fields AS(head tsvector,items tsvector[]);
      CREATE TYPE document_span AS RANGE(subtype=tsvector,multirange_type_name=document_ranges);
      CREATE TYPE array_span AS RANGE(subtype=tsvector[],multirange_type_name=array_ranges);
      CREATE TYPE record_span AS RANGE(subtype=document_fields,multirange_type_name=record_ranges);
      CREATE TYPE nested_span AS RANGE(subtype=document_span,multirange_type_name=nested_ranges);
      CREATE TYPE imported_span AS RANGE(subtype=imported_document,multirange_type_name=imported_ranges);`
    await pg.exec(definitions)
    const profiles = customRangeProfiles(await snapshotCatalog(pg))
    expect(profiles).toHaveLength(5)
    const columns = (index: number) => {
      const p = profiles[index]!
      return `v ${p.identity},w ${p.identity},m ${p.multirange},items ${p.identity}[],bundle window_bundle_${index},expected_text text,expected_wire text,expected_multi_wire text,seed int8,bypass bool`
    }
    const expression = (sql: string) => `CASE WHEN bypass THEN true ELSE ${sql} END`
    const tables = profiles
      .map((p, i) => {
        return `CREATE TYPE window_bundle_${i} AS(span ${p.identity},members ${p.multirange},history ${p.identity}[],document tsvector);
        CREATE TABLE owned_range_${i}(${columns(i)},${Object.entries(forms)
          .map(([name, sql]) => `CONSTRAINT ${name} CHECK(${expression(sql)})`)
          .join(',')});`
      })
      .join('\n')
    await pg.exec(tables)
    for (const [i] of profiles.entries())
      for (const [name, sql] of Object.entries(forms))
        await pg.exec(
          `CREATE TABLE native_range_${i}_${name}(${columns(i)},CONSTRAINT rule CHECK(${expression(sql)}))`,
        )
    const catalog = await snapshotCatalog(pg),
      owners = profiles.map((_, i) => catalog.tables.find((t) => t.name === `owned_range_${i}`)!)
    const plans = owners.flatMap((table) =>
      Object.entries(forms).flatMap(([name, sql]) => {
        const constraint = table.constraints.find((c) => c.name === name)!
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
              origin === 'source'
                ? { ...constraint, definition: `CHECK(${expression(sql)})` }
                : constraint,
              catalog.enums,
              catalog.domains,
              origin,
              catalog.rangeTypes,
              catalog.compositeTypeGraph,
            )!.expression,
          ),
        }))
      }),
    )
    const group = prepareCheckRustGroup(plans, context)
    for (const [i, check] of group.checks.entries())
      expect(check.kind, JSON.stringify({ plan: plans[i]!.identity, check })).toBe('supported')
    const fixtures: { name: string; row: Row; expected: Outcome }[] = [],
      cases: {
        family: number
        row: Row
        expected: Record<string, Outcome>
        source?: { left: string; right: string; seed: bigint | null; bypass: boolean }
      }[] = [],
      references: unknown[] = []
    let nativeInserts = 0
    for (const [index, p] of profiles.entries()) {
      const bound = (text: string) =>
        p.name === 'array_span'
          ? `ARRAY['${text}'::tsvector,NULL]`
          : p.name === 'record_span'
            ? `ROW('${text}'::tsvector,ARRAY['${text}'::tsvector,NULL])::document_fields`
            : p.name === 'nested_span'
              ? `document_span('${text}'::tsvector,NULL)`
              : `'${text}'::${p.subtype}`
      const first = `${p.identity}(${bound('a')},${bound('zzzzzzzzzz')},'[)')`,
        last = `${p.identity}(${bound('bb')},NULL,'[)')`
      for (const [sample, left, right, seed] of [
        ['finite', first, last, 0n],
        ['reverse', last, first, -1n],
        ['empty', `'empty'::${p.identity}`, `'(,)'::${p.identity}`, null],
        ['empty_members', `'empty'::${p.identity}`, `'empty'::${p.identity}`, 0n],
        ['unbounded', `'(,)'::${p.identity}`, first, 1n],
        [
          'unicode',
          `${p.identity}(${bound('é:1A')},${bound('日本:1A')},'[)')`,
          `${p.identity}(${bound('日本:1A')},NULL,'[)')`,
          2n,
        ],
        ['null', `NULL::${p.identity}`, `NULL::${p.identity}`, null],
      ] as const) {
        const source = `SELECT v,w,m,items,ROW(v,m,items,'a'::tsvector)::window_bundle_${index} bundle FROM(SELECT v,w,CASE WHEN v IS NULL THEN NULL ELSE ${p.multirange}(v,w) END m,('[-2:0]='::text || ARRAY[v,NULL,w]::text)::${p.identity}[] items FROM(SELECT ${left} v,${right} w) bounds) members`
        const native = (
          await pg.query<{
            v: string | null
            w: string | null
            m: string | null
            items: string
            text: string | null
            wire: string | null
            multi_wire: string | null
          }>(
            `SELECT v::text,w::text,m::text,items::text,v::text text,encode(range_send(v),'hex') wire,encode(multirange_send(m),'hex') multi_wire FROM(${source}) candidate`,
          )
        ).rows[0]!
        const read = (text: string | null) =>
          readRangeFixture(pg, `SELECT $1::${p.identity} value`, 'value', p.rangeType, [text])
        const values = {
          v: known(await read(native.v)),
          w: known(await read(native.w)),
          m: known(await readMultirangeFixture(pg, p.multirangeType, native.m)),
          items: known(await readRangeArrayFixture(pg, p.rangeType, native.items)),
          bundle: known(
            await readCompositeFixture(
              pg,
              source,
              'bundle',
              catalogCompositeType(
                `public.window_bundle_${index}`,
                catalog.compositeTypeGraph,
                catalog.rangeTypes,
              )!,
            ),
          ),
          seed: known(seed),
        }
        for (const bypass of [false, true]) {
          const row: Row = {
              ...values,
              expected_text: known(native.text),
              expected_wire: known(native.wire),
              expected_multi_wire: known(native.multi_wire),
              bypass: known(bypass),
            },
            expected: Record<string, Outcome> = {}
          for (const [name, sql] of Object.entries(forms)) {
            const from = `FROM(${source}) candidate CROSS JOIN(SELECT $1::text expected_text,$2::text expected_wire,$3::text expected_multi_wire,$4::int8 seed,$5::bool bypass) expected`,
              parameters = [native.text, native.wire, native.multi_wire, seed, bypass]
            let value: boolean | null = null,
              state: string | undefined
            try {
              value = (
                await pg.query<{ value: boolean | null }>(
                  `SELECT ${expression(sql)} value ${from}`,
                  parameters,
                )
              ).rows[0]!.value
            } catch (error) {
              state = (error as { code: string }).code
            }
            let rejected: string | undefined
            try {
              await pg.query(
                `INSERT INTO native_range_${index}_${name} SELECT v,w,m,items,bundle,expected_text,expected_wire,expected_multi_wire,seed,bypass ${from}`,
                parameters,
              )
            } catch (error) {
              rejected = (error as { code: string }).code
            }
            expect(rejected).toBe(state ?? (value === false ? '23514' : undefined))
            nativeInserts++
            const outcome: Outcome = state
              ? { kind: 'Error', value: { state: parseInt(state, 36) } }
              : { kind: value === null ? 'Null' : value ? 'True' : 'False' }
            // An array's send writes its element type's OID, which a built-in element fixes; a
            // record's send is left to the database.
            const deploymentIds = p.name === 'record_span',
              spans =
                name === 'multi_wire'
                  ? values.m.kind === 'Value'
                    ? (values.m.value as MultirangeInputPayload).ranges.flatMap((r) =>
                        r.kind === 'Value' ? [r.value] : [],
                      )
                    : []
                  : values.v.kind === 'Value'
                    ? [values.v.value as RangeInputPayload]
                    : [],
              reachedFinite = spans.some((span) =>
                span.bounds.some((bound) => bound.kind !== 'Null'),
              )
            expected[name] =
              !bypass &&
              deploymentIds &&
              reachedFinite &&
              (name === 'wire' || name === 'multi_wire')
                ? { kind: 'Unknown' }
                : outcome
            references.push({
              family: p.name,
              sample,
              name,
              bypass,
              native: outcome,
              expected: expected[name],
            })
            for (const origin of ['source', 'stored'])
              fixtures.push({
                name: `owned_range_${index}_${name}_${origin}`,
                row,
                expected: expected[name]!,
              })
          }
          cases.push({ family: index, row, expected, source: { left, right, seed, bypass } })
        }
      }
    }
    await mkdir(packet, { recursive: true })
    await writeFile(
      join(packet, 'public-native.json'),
      JSON.stringify({ nativeInserts, fixtures: fixtures.length, references }, null, 2) + '\n',
    )
    for (const [family] of profiles.entries()) {
      const base = cases.find((c) => c.family === family)!
      const missing = structuredClone(base)
      delete missing.source
      changeDocument(missing.row.v, (node) => {
        node.nativeBytes = -1
      })
      // Binary input lays lexemes out in arrival order, so a value's stored size can differ from
      // its canonical layout; ordering one whose size the caller did not supply waits on the caller.
      for (const name of ['ordered', 'contained', 'located', 'projected', 'recursive'])
        missing.expected[name] = { kind: 'Unknown' }
      for (const additional of [missing]) {
        cases.push(additional)
        for (const [name, expected] of Object.entries(additional.expected))
          for (const origin of ['source', 'stored'])
            fixtures.push({
              name: `owned_range_${family}_${name}_${origin}`,
              row: additional.row,
              expected,
            })
      }
    }
    console.log(
      `native tsvector ranges: ${nativeInserts} INSERTs; checking ${fixtures.length} Rust/Go/TypeScript fixtures`,
    )
    await runCheckParity(
      root,
      'tsvectorranges',
      group,
      plans.map((p) => p.identity.owner + '_' + p.identity.constraint),
      fixtures,
    )
    console.log('tsvector range evaluator parity passed; checking public adapters')

    const ts = renderTypescriptSchemaCheckArtifacts(owners, catalog.domains, [], {
      executionContext: context,
      compositeTypeGraph: catalog.compositeTypeGraph,
      rangeTypes: catalog.rangeTypes,
    })
    const shifted = await PGlite.create()
    try {
      await shifted.exec(
        'CREATE TABLE discarded_ids(value text);DROP TABLE discarded_ids;' + definitions + tables,
      )
      const other = await snapshotCatalog(shifted)
      expect(
        (await shifted.query<{ id: number }>("SELECT 'document_span'::regtype::oid id")).rows[0]!
          .id,
      ).not.toBe(
        (await pg.query<{ id: number }>("SELECT 'document_span'::regtype::oid id")).rows[0]!.id,
      )
      expect(
        renderTypescriptSchemaCheckArtifacts(other.tables, other.domains, [], {
          executionContext: context,
          compositeTypeGraph: other.compositeTypeGraph,
          rangeTypes: other.rangeTypes,
        }),
      ).toEqual(ts)
    } finally {
      await shifted.close()
    }
    const tsRoot = join(root, 'public-ts')
    await mkdir(tsRoot)
    await writeFile(join(tsRoot, 'package.json'), '{"type":"module"}')
    await writeFile(join(tsRoot, 'checks.ts'), ts.checks)
    for (const artifact of checkTypescriptArtifacts(ts.rustFiles!)) {
      const path = join(tsRoot, 'checks-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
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
    ]).catch((error: { stdout: string; stderr: string }) => {
      throw new Error(error.stdout + error.stderr)
    })
    const api = evaluating(await import(pathToFileURL(join(tsRoot, 'js/checks.js')).href))
    const evaluate = (family: number, row: unknown): Record<string, unknown> =>
      Object.fromEntries(
        api[`evaluatePublicOwnedRange${family}Checks`](
          listedArraysOf(row, ['m', 'members'], records(family)),
        ).map((c: { constraint: string; result: unknown }) => [c.constraint, c.result]),
      )
    // Public ranges hold their subtype's public values: a tsvector, lists of it, records of it and
    // ranges of it. The arrays here start at 1, so these rows hold the stored items from 1.
    const { tsvector } = await publicValueConstructors()
    const documents = (value: unknown): unknown =>
      typeof value === 'string'
        ? tsvector(value)
        : Array.isArray(value)
          ? value.map(documents)
          : value && typeof value === 'object'
            ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, documents(item)]))
            : value
    const printed = (row: unknown) =>
      JSON.stringify(row, (_key, item) => (typeof item === 'bigint' ? `${item}n` : item))
    const mismatches: ReturnType<typeof differingChecks> = [],
      typeErrors: string[] = []
    const publicRange = (expression: string, bound: (value: string) => string) =>
      `CASE WHEN (${expression}) IS NULL THEN NULL WHEN isempty(${expression}) THEN json_build_object('empty',true) ELSE json_build_object('empty',false,'lower',CASE WHEN lower_inf(${expression}) THEN NULL ELSE json_build_object('value',${bound(`lower(${expression})`)},'inclusive',lower_inc(${expression})) END,'upper',CASE WHEN upper_inf(${expression}) THEN NULL ELSE json_build_object('value',${bound(`upper(${expression})`)},'inclusive',upper_inc(${expression})) END) END`
    for (const [family, p] of profiles.entries()) {
      const text = (value: string) => `to_json((${value})::text)`
      const bound =
        p.name === 'array_span'
          ? (value: string) => `array_to_json((${value})::text[])`
          : p.name === 'record_span'
            ? (value: string) =>
                `CASE WHEN (${value}) IS NULL THEN NULL ELSE json_build_object('head',(${value}).head::text,'items',array_to_json((${value}).items::text[])) END`
            : p.name === 'nested_span'
              ? (value: string) => publicRange(value, text)
              : text
      const deploymentIds = ['array_span', 'record_span'].includes(p.name)
      for (const c of cases.filter((c) => c.family === family && c.source)) {
        const { left, right, seed, bypass } = c.source!
        const values = (
          await pg.query<Record<string, unknown>>(
            `SELECT ${publicRange('v', bound)} v,${publicRange('w', bound)} w,
              CASE WHEN m IS NULL THEN NULL ELSE COALESCE((SELECT json_agg(${publicRange('r', bound)} ORDER BY n) FROM unnest(m) WITH ORDINALITY u(r,n)),'[]') END m,
              v::text v_text,w::text w_text,m::text m_text,ARRAY[v,NULL,w]::text items_text,
              ROW(v,m,ARRAY[v,NULL,w],'a'::tsvector)::window_bundle_${family}::text bundle_text
            FROM(SELECT v,w,CASE WHEN v IS NULL THEN NULL ELSE ${p.multirange}(v,w) END m FROM(SELECT ${left} v,${right} w) bounds) members`,
          )
        ).rows[0]!
        const [v, w, m] = [values['v'], values['w'], values['m']].map(documents)
        const items = [v, null, w]
        const row = {
          v,
          w,
          m,
          items,
          bundle: { span: v, members: m, history: items, document: documents("'a'") },
          expected_text: c.row.expected_text!.kind === 'Value' ? c.row.expected_text!.value : null,
          expected_wire: c.row.expected_wire!.kind === 'Value' ? c.row.expected_wire!.value : null,
          expected_multi_wire:
            c.row.expected_multi_wire!.kind === 'Value' ? c.row.expected_multi_wire!.value : null,
          seed,
          bypass,
        }
        const before = printed(row)
        const local = evaluate(family, row),
          server = await serverCheckResults(pg, `owned_range_${family}`, {
            v: values['v_text'] as string | null,
            w: values['w_text'] as string | null,
            m: values['m_text'] as string | null,
            items: values['items_text'] as string,
            bundle: values['bundle_text'] as string,
            expected_text: row.expected_text as string | null,
            expected_wire: row.expected_wire as string | null,
            expected_multi_wire: row.expected_multi_wire as string | null,
            seed: seed === null ? null : String(seed),
            bypass: String(bypass),
          })
        // Sending an array or record writes its element types' catalog OIDs.
        if (deploymentIds && !bypass)
          for (const name of ['wire', 'multi_wire']) {
            if (decided(local[name])) expect(local[name], `${p.name} ${name}`).toEqual(server[name])
            delete local[name]
            delete server[name]
          }
        mismatches.push(...differingChecks(`${p.name} ${printed(row)}`, local, server))
        expect(printed(row)).toBe(before)
        // Payloads are not public values.
        for (const field of ['v', 'm', 'items'] as const)
          if (c.row[field]!.kind === 'Value')
            try {
              evaluate(family, { ...row, [field]: c.row[field] })
              typeErrors.push(`${p.name} ${field}`)
            } catch (error) {
              if (!(error instanceof TypeError)) throw error
            }
      }
    }
    // Stored values go to the evaluator entries directly: items starting at -2, documents whose
    // stored size is unknown, support the caller forged and malformed stored documents.
    const checkRuntime = await import(pathToFileURL(join(tsRoot, 'js/checks-rust/checks.js')).href)
    const internal = internalCheckRows(ts.checks, checkRuntime)
    const stored = (row: Row) =>
      Object.fromEntries(
        Object.entries(row).map(([name, input]) => {
          const value = input.kind === 'Value' ? input.value : null
          return [
            name,
            name === 'v' || name === 'w'
              ? value === null
                ? checkRuntime.rangeNull()
                : checkRuntime.makeCoercedRangeValue(
                    rangeTypescriptInput(value as RangeInputPayload, checkRuntime),
                  )
              : name === 'm'
                ? value === null
                  ? checkRuntime.multirangeNull()
                  : checkRuntime.makeCoercedMultirangeValue(
                      multirangeTypescriptInput(value as MultirangeInputPayload, checkRuntime),
                    )
                : name === 'items'
                  ? value === null
                    ? checkRuntime.arrayNull()
                    : checkRuntime.makeArrayValue(
                        arrayTypescriptInput(value as OwnedArrayInputPayload, checkRuntime),
                      )
                  : name === 'bundle'
                    ? value === null
                      ? checkRuntime.compositeNull()
                      : checkRuntime.makeCompositeValue(
                          compositeTypescriptInput(value as CompositeInputPayload, checkRuntime),
                        )
                    : name === 'seed'
                      ? value === null
                        ? checkRuntime.int8Null()
                        : checkRuntime.makeInt8Value(value)
                      : name === 'bypass'
                        ? checkRuntime.makeBoolValue(value)
                        : value === null
                          ? checkRuntime.textNull()
                          : checkRuntime.makeTextValue(value),
          ]
        }),
      )
    const undecided = ['Unknown', 'Unimplemented']
    for (const c of cases) {
      const results = internal(`public.owned_range_${c.family}`, stored(c.row))
      for (const [name, outcome] of Object.entries(c.expected))
        if (outcome.kind === 'Unknown')
          expect(undecided, `${c.family} ${name}`).toContain(
            (results[name] as { kind: string }).kind,
          )
        else expect(comparableOutcome(results[name]), `${c.family} ${name}`).toEqual(outcome)
    }
    for (const [family] of profiles.entries()) {
      const base = cases.find((c) => c.family === family)!
      const forged = structuredClone(base.row)
      visitObjects(forged, (node) => {
        if (Array.isArray(node.bounds) || Array.isArray(node.ranges))
          node.support = { comparison: 1, canonical: 2 }
        return false
      })
      // Forged support never decides a check differently from the stored value's own.
      const forgedResults = internal(`public.owned_range_${family}`, stored(forged))
      for (const [name, outcome] of Object.entries(base.expected))
        if (!undecided.includes((forgedResults[name] as { kind: string }).kind))
          expect(comparableOutcome(forgedResults[name]), `${family} forged ${name}`).toEqual(
            outcome,
          )
      for (const [field, constraint] of [
        ['v', 'ordered'],
        ['m', 'contained'],
        ['items', 'located'],
        ['bundle', 'projected'],
      ] as const)
        for (const defect of ['size', 'text', 'position']) {
          const bad = structuredClone(base.row)
          changeDocument(bad[field], (node) => {
            if (defect === 'size') node.nativeBytes = -2
            if (defect === 'text') node.lexemes = [{ text: 'a\0', positions: [] }]
            if (defect === 'position')
              node.lexemes = [{ text: 'a', positions: [{ position: 1, weight: 4 }] }]
          })
          // A malformed stored document is no runtime value: the runtime rejects it, or the
          // checks reading it decide nothing while a bypassed row still decides.
          const built = storedOrRejected(() => stored(bad))
          if (built === undefined) continue
          const results = internal(`public.owned_range_${family}`, built)
          expect(undecided, `${family} ${field} ${defect}`).toContain(
            (results[constraint] as { kind: string }).kind,
          )
          expect(
            Object.values(
              internal(`public.owned_range_${family}`, {
                ...built,
                bypass: checkRuntime.makeBoolValue(true),
              }),
            ),
          ).toEqual(Object.keys(forms).map(() => ({ kind: 'True' })))
        }
    }
    const runtime = (name: string) => go.selector(go.ident('checkruntime'), name)
    const goRoot = join(root, 'public-go'),
      generatedGo = renderGoSchemaCheckArtifactsUnder({
        serverEncoding: 'UTF8',
        clientEncoding: 'UTF8',
        defaultCollation: 'C',
        arrayNulls: true,
      })(
        owners,
        'checks',
        catalog.domains,
        [],
        catalog,
        parseConfigString(
          'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
        ),
        undefined,
        'tsvector-ranges',
      )
    await mkdir(goRoot)
    await writeGoModule(goRoot, 'tsvector-ranges')
    await writeFile(join(goRoot, 'checks.go'), generatedGo.checks)
    await writeGoCheckValues(goRoot, 'tsvector-ranges', generatedGo.values)
    await writeFile(join(goRoot, 'check_results_test.go'), goCheckResultHelpers('checks'))
    for (const [name, source] of Object.entries(generatedGo.rustFiles!)) {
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
    const declarations = profiles.map((_, family) => {
      const rows = cases
        .filter((c) => c.family === family)
        .map((c) =>
          go.composite(
            go.ident(`PublicOwnedRange${family}CheckInput`),
            Object.entries(c.row).map(([name, input]) => {
              const field = name
                .split('_')
                .map((part) => part[0]!.toUpperCase() + part.slice(1))
                .join('')
              let value: GoExpression
              if (['v', 'w', 'm', 'items', 'bundle'].includes(name)) {
                if (input.kind === 'Null')
                  value = go.call(
                    runtime(
                      name === 'v' || name === 'w'
                        ? 'RangeNull'
                        : name === 'm'
                          ? 'MultirangeNull'
                          : name === 'items'
                            ? 'ArrayNull'
                            : 'CompositeNull',
                    ),
                    [],
                  )
                else if (input.kind === 'Value')
                  value =
                    name === 'v' || name === 'w'
                      ? rangeGoInput(input.value as RangeInputPayload)
                      : name === 'm'
                        ? multirangeGoInput(input.value as MultirangeInputPayload)
                        : name === 'items'
                          ? arrayGoInput(input.value as OwnedArrayInputPayload)
                          : compositeGoInput(input.value as CompositeInputPayload)
                else throw new Error('Unsupported public range state')
              } else if (input.kind === 'Null')
                return go.keyValue(
                  field,
                  go.call(
                    go.index(
                      go.selector(go.ident('pgsid'), 'NullCheckValue'),
                      go.ident(name === 'seed' ? 'int64' : name === 'bypass' ? 'bool' : 'string'),
                    ),
                    [],
                  ),
                )
              else if (input.kind === 'Value')
                value =
                  name === 'seed'
                    ? go.call(go.ident('int64'), [go.number(input.value as bigint)])
                    : name === 'bypass'
                      ? go.ident(String(input.value))
                      : go.string(String(input.value))
              else throw new Error('Unsupported primitive state')
              return go.keyValue(
                field,
                go.call(go.selector(go.ident('pgsid'), 'KnownCheckValue'), [value]),
              )
            }),
          ),
        )
      const binding = goFixtureBinding(
        go.composite(go.slice(go.ident(`PublicOwnedRange${family}CheckInput`)), rows),
        'row',
      )
      return go.function(
        `getRows${family}`,
        [],
        [{ type: go.slice(go.ident(`PublicOwnedRange${family}CheckInput`)) }],
        [...binding.statements, go.return(binding.expression)],
      )
    })
    for (const [family, declaration] of declarations.entries())
      await writeFile(
        join(goRoot, `rows_${family}_test.go`),
        printGoFile({
          package: 'checks',
          imports: [
            { path: 'github.com/racinette/pgsid/go/checkruntime' },
            { path: 'github.com/racinette/pgsid/go' },
          ],
          declarations: [declaration],
        }),
      )
    // The public entry reads every supplied value before any check runs, as the server does, so a
    // malformed document leaves the checks reading it undecided even in a bypassed row, where the
    // internal evaluator above decides around it.
    const assertions = profiles.map((_, family) => {
      const familyCases = cases.filter((c) => c.family === family)
      return `{rows:=getRows${family}();results:=[]map[string]pgsid.CheckEvaluation{};for _,row:=range rows{before:=snapshot(row);values:=map[string]pgsid.CheckEvaluation{};for _,c:=range func() []pgsid.CheckEvaluation {r, e := EvaluatePublicOwnedRange${family}Checks(row); if e != nil {panic(e)}; return r}(){values[c.Constraint()]=c};after:=snapshot(row);if !bytes.Equal(before,after){t.Fatal("mutated public row",${family})};results=append(results,values)}
      ${familyCases.flatMap((c, index) => Object.entries(c.expected).map(([name, outcome]) => `if r:=results[${index}]["${name}"];${outcome.kind === 'Unknown' ? 'resultKind(r)!="database"' : outcome.kind === 'Unimplemented' ? 'resultKind(r)!="unsupported"' : outcome.kind === 'Error' ? `!resultDecided(r)||resultCode(r)!="${outcome.value.state.toString(36).toUpperCase().padStart(5, '0')}"` : outcome.kind === 'Null' ? 'resultKind(r)!="value"||resultValid(r)' : `resultKind(r)!="value"||!resultValid(r)||resultTrue(r)!=${outcome.kind === 'True'}`}{t.Fatalf("${family}/${index}/${name}: %+v",r)}`)).join('\n')}
      row:=getRows${family}()[0];v:=known(row.V);v.Value.Support=checkruntime.RangeSupport{Comparison:1,Canonical:2};row.V=pgsid.KnownCheckValue(v);for _,c:=range func() []pgsid.CheckEvaluation {r, e := EvaluatePublicOwnedRange${family}Checks(row); if e != nil {panic(e)}; return r}(){if c.Constraint()=="ordered"&&(!resultDecided(c)||!resultValid(c)||!resultTrue(c)){t.Fatal("caller support overrode compiled range",${family},c)}}
      for field:=0;field<4;field++{for defect:=0;defect<3;defect++{row:=getRows${family}()[0];var element checkruntime.ArrayElement;name:="";switch field{case 0:element=checkruntime.ArrayElement{Kind:checkruntime.ArrayElementRange,Range:known(row.V).Value};name="ordered";case 1:element=checkruntime.ArrayElement{Kind:checkruntime.ArrayElementMultirange,Multirange:known(row.M).Value};name="contained";case 2:element=checkruntime.ArrayElement{Kind:checkruntime.ArrayElementArray,Array:known(row.Items).Value};name="located";case 3:element=checkruntime.ArrayElement{Kind:checkruntime.ArrayElementComposite,Composite:known(row.Bundle).Value};name="projected"};if !corruptDocument(&element,defect){t.Fatal("no document in public fixture",${family},field)};switch field{case 0:value:=known(row.V);value.Value=element.Range;row.V=pgsid.KnownCheckValue(value);case 1:value:=known(row.M);value.Value=element.Multirange;row.M=pgsid.KnownCheckValue(value);case 2:value:=known(row.Items);value.Value=element.Array;row.Items=pgsid.KnownCheckValue(value);case 3:value:=known(row.Bundle);value.Value=element.Composite;row.Bundle=pgsid.KnownCheckValue(value)};before:=snapshot(row);for _,c:=range func() []pgsid.CheckEvaluation {r, e := EvaluatePublicOwnedRange${family}Checks(row); if e != nil {return nil}; return r}(){if c.Constraint()==name&&resultDecided(c){t.Fatal("invalid nested document accepted",${family},field,defect,c)}};after:=snapshot(row);if !bytes.Equal(before,after){t.Fatal("mutated invalid public row",${family},field,defect)};row.Bypass=pgsid.KnownCheckValue(true);for _,c:=range func() []pgsid.CheckEvaluation {r, e := EvaluatePublicOwnedRange${family}Checks(row); if e != nil {return nil}; return r}(){if c.Constraint()==name&&resultDecided(c){t.Fatal("guard decided around an unread document",${family},field,defect,c)};if resultDecided(c)&&(!resultValid(c)||!resultTrue(c)){t.Fatal("bypassed row refused",${family},field,defect,c)}}}}
      }`
    })
    await writeFile(
      join(goRoot, 'checks_test.go'),
      `package checks
import("testing";"bytes";"encoding/json";"reflect";checkruntime "github.com/racinette/pgsid/go/checkruntime";pgsid "github.com/racinette/pgsid/go")
func known[T any](v pgsid.CheckValue[T])T{value,_:=v.Value();return value}
// Every input field's state and value, to tell whether evaluating a row changed it.
func snapshot(row any)[]byte{fields:=reflect.ValueOf(row);parts:=[]any{};for i:=0;i<fields.NumField();i++{if !fields.Type().Field(i).IsExported(){continue};field:=fields.Field(i);value:=field.MethodByName("Value").Call(nil);parts=append(parts,[]any{field.MethodByName("Omitted").Call(nil)[0].Interface(),field.MethodByName("Null").Call(nil)[0].Interface(),value[0].Interface(),value[1].Interface()})};out,err:=json.Marshal(parts);if err!=nil{panic(err)};return out}
func corruptDocument(value *checkruntime.ArrayElement,defect int)bool{
switch value.Kind{
case checkruntime.ArrayElementTsvector:switch defect{case 0:value.Tsvector.NativeBytes=-2;case 1:value.Tsvector.Lexemes[0].Text="a\\x00";case 2:value.Tsvector.Lexemes[0].Positions=[]checkruntime.TsvectorPosition{{Position:1,Weight:4}}};return true
case checkruntime.ArrayElementRange:for i:=range value.Range.Bounds{if corruptDocument(&value.Range.Bounds[i],defect){return true}}
case checkruntime.ArrayElementMultirange:for i:=range value.Multirange.Ranges{member:=&value.Multirange.Ranges[i];if member.Kind==checkruntime.RangeValueValue{for j:=range member.Value.Bounds{if corruptDocument(&member.Value.Bounds[j],defect){return true}}}}
case checkruntime.ArrayElementArray:for i:=range value.Array.Elements{if corruptDocument(&value.Array.Elements[i],defect){return true}}
case checkruntime.ArrayElementComposite:for i:=range value.Composite.Fields{if corruptDocument(&value.Composite.Fields[i],defect){return true}}
};return false}
func TestPublicRanges(t *testing.T){${assertions.join('\n')}}
`,
    )
    await run('go', ['test', '-p', '1', './...'], { cwd: goRoot }).catch(
      (error: { stdout: string; stderr: string }) => {
        throw new Error(error.stdout + error.stderr)
      },
    )
    // Every public case decides as the server does, and payloads are type errors.
    expect({ mismatches, typeErrors }).toEqual({ mismatches: [], typeErrors: [] })
    await writeFile(
      join(packet, 'public-validation.json'),
      JSON.stringify(
        {
          nativeInserts,
          fixtures: fixtures.length,
          publicRowsPerTarget: cases.length,
          malformedRowsPerPublicTarget: profiles.length * 4 * 3,
          independentCatalogs: true,
        },
        null,
        2,
      ) + '\n',
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot, TableInfo } from '../../src/catalog/types.js'
import { lowerTableCheck, catalogCheckGroups } from '../../src/sql-semantics/catalog-checks.js'
import {
  prepareCheckRust,
  prepareCheckRustGroup,
  printCheckRustItems,
} from '../../src/codegen/shared/check-rust-source.js'
import { emitCheckRustEvaluator } from '../../src/codegen/shared/check-rust-evaluator.js'
import { hasUncertain } from '../../scripts/check-measurements/expression-facts.js'
import {
  runCheckParity,
  type Input,
  type Row,
  type Outcome,
} from '../../tools/check-rust/parity.js'
import type { CheckResult } from '../support/check-server-results.js'
import { evaluating } from './check-evaluations.js'

const supported = {
  equal: "plain = 'a'",
  unequal: "plain <> ''",
  peers: 'plain = peer',
  direct_equal: "pg_catalog.texteq(plain, 'a')",
  direct_unequal: "pg_catalog.textne(plain, 'a')",
  literals: "'a'::text <> 'A'::text",
  membership: "plain IN ('a', 'A', 'café', NULL)",
  nonmembership: "plain NOT IN ('a', 'A', NULL)",
  any: "plain = ANY (ARRAY['a', '😀', NULL]::text[])",
  all: "plain <> ALL (ARRAY['a', '😀']::text[])",
  simple_case:
    "CASE plain WHEN NULL THEN false WHEN 'a' THEN flag WHEN '😀' THEN amount > 0 ELSE NULL END",
  scalar_case: "(CASE WHEN flag THEN plain ELSE 'a' END) = 'a'",
  literal_case: "(CASE WHEN flag THEN 'a' ELSE 'A' END) = 'a'",
  scalar_null: '(CASE WHEN flag THEN plain END) IS NULL',
  lazy_case: "CASE plain WHEN 'a' THEN true ELSE amount + 1 > 0 END",
  custom_equal: "det = 'a'",
  custom_unequal: "det <> 'a'",
  custom_peers: 'det = det_peer',
  custom_cast: "det::text = 'a'",
  cast_c: "note::text = 'a'",
  override_left: 'ci COLLATE pg_catalog."C" = \'A\'',
  override_right: 'ci = (\'A\' COLLATE pg_catalog."C")',
  c_default: 'note = plain',
  override_order: 'plain < (\'z\' COLLATE pg_catalog."C")',
  override_membership: "ci IN ('A' COLLATE pg_catalog.\"C\", 'a')",
  // A deterministic collation compares a prefix byte for byte.
  prefix: "starts_with(plain, 'a')",
  literal_prefix: "starts_with('abc', 'a')",
  custom_prefix: "starts_with(det, 'e')",
}
const unsupported = {
  nondeterministic: "ci = 'a'",
  nondeterministic_peers: 'ci = ci_peer',
  nondeterministic_ne: "ci <> 'a'",
  nondeterministic_in: "plain IN ('a', ci)",
  nondeterministic_case: "CASE ci WHEN 'a' THEN true ELSE false END",
  conflict: 'det = other_det',
  c_conflict: 'note = det',
  scalar_conflict: "(CASE WHEN flag THEN det ELSE other_det END) = 'a'",
  membership_conflict: 'plain IN (det, other_det)',
  explicit_unknown: "plain = ('a' COLLATE public.insensitive)",
  explicit_conflict: 'plain COLLATE pg_catalog."C" = (\'a\' COLLATE public.insensitive)',
  foreign_c: 'plain COLLATE public."C" = \'a\'',
  custom_ordering: "det > 'a'",
  nondeterministic_prefix: "starts_with(ci, 'a')",
}

describe('CHECK text collation', () => {
  let pg: PGlite
  let directory: string
  let catalog: CatalogSnapshot
  let table: TableInfo

  beforeAll(async () => {
    pg = await PGlite.create()
    directory = await mkdtemp(join(tmpdir(), 'pgsid-check-collation-'))
    await pg.exec(`
      CREATE COLLATION public.deterministic (provider = icu, locale = 'und', deterministic = true);
      CREATE COLLATION public.other_deterministic FROM public.deterministic;
      CREATE COLLATION public.insensitive (provider = icu, locale = 'und', deterministic = false);
      CREATE COLLATION public."C" FROM public.insensitive;
      CREATE DOMAIN public.text_label AS text CHECK (VALUE <> '');
      CREATE DOMAIN public.nested_text_label AS public.text_label;
      CREATE TABLE public.collation_checks (
        plain text, peer text,
        det text COLLATE public.deterministic, det_peer text COLLATE public.deterministic,
        other_det text COLLATE public.other_deterministic,
        ci text COLLATE public.insensitive, ci_peer text COLLATE public.insensitive,
        note text COLLATE pg_catalog."C", flag bool, amount int4,
        ${Object.entries(supported)
          .map(([name, sql]) => `CONSTRAINT "${name}" CHECK (${sql})`)
          .join(',')}
      );
    `)
    catalog = await snapshotCatalog(pg)
    table = catalog.tables.find((table) => table.name === 'collation_checks')!
  })
  afterAll(async () => {
    if (pg && !pg.closed) await pg.close()
    if (directory) await rm(directory, { recursive: true, force: true })
  })

  const bind = (sql: string) =>
    lowerTableCheck(table, {
      name: 'probe',
      type: 'check',
      definition: `CHECK (${sql})`,
    })!.expression

  it('captures deterministic evidence and distinct collation identities', () => {
    const columns = Object.fromEntries(table.columns.map((column) => [column.name, column]))
    expect(columns['plain']).toMatchObject({
      collationDeterministic: true,
      collationIsDefault: true,
      collationIsC: false,
    })
    expect(columns['det']).toMatchObject({
      collationDeterministic: true,
      collationIsDefault: false,
      collationIsC: false,
    })
    expect(columns['ci']).toMatchObject({ collationDeterministic: false })
    expect(columns['note']).toMatchObject({ collationIsC: true })
    expect(columns['det']!.collationOid).toBe(columns['det_peer']!.collationOid)
    expect(columns['det']!.collationOid).not.toBe(columns['other_det']!.collationOid)
    for (const group of catalogCheckGroups([], catalog.domains))
      for (const { plan } of group.checks)
        expect(prepareCheckRust(plan.expression).kind, group.name).toBe('supported')
  })

  // Provider-defined collation behavior needs the database only on rows a NULL argument does not
  // decide, so those expressions bind, as do implicit conflicts, which raise 42P22 once a call
  // needs the missing collation; explicit conflicts and bytewise deterministic operations do not.
  const providerDependent = new Set([
    'nondeterministic',
    'nondeterministic_peers',
    'nondeterministic_ne',
    'nondeterministic_in',
    'explicit_unknown',
    'foreign_c',
    'custom_ordering',
    'conflict',
    'c_conflict',
    'scalar_conflict',
    'membership_conflict',
    'nondeterministic_prefix',
  ])
  it.each(Object.entries(unsupported))('defers %s', (name, sql) => {
    const expression = bind(sql)
    if (providerDependent.has(name)) {
      expect(expression.kind).toBe('eval-scalar')
      expect(hasUncertain(expression)).toBe(false)
    } else expect(expression).toEqual({ kind: 'uncertain' })
  })

  it('retains default ordering for resolution through declared execution context', () => {
    const expression = bind("plain < 'z'")
    expect(expression.kind).not.toBe('uncertain')
    expect(prepareCheckRust(expression).kind).toBe('supported')
  })

  it('distinguishes PostgreSQL ICU equality from byte equality', async () => {
    const result = (
      await pg.query(`SELECT
      'e\u0301' COLLATE public.insensitive = 'é' AS normalized,
      'e\u0301' COLLATE public.deterministic = 'é' AS separate
    `)
    ).rows[0]
    expect(result).toEqual({ normalized: true, separate: false })
    await expect(
      pg.query(`SELECT ('a' COLLATE pg_catalog."C") = ('a' COLLATE public.deterministic)`),
    ).rejects.toMatchObject({ code: '42P21' })
    await expect(
      pg.query(
        `SELECT det = other_det FROM (SELECT 'a'::text COLLATE public.deterministic AS det, 'a'::text COLLATE public.other_deterministic AS other_det) candidate`,
      ),
    ).rejects.toMatchObject({ code: '42P22' })
  })

  it('does not order by deterministic evidence in the Rust emitter', () => {
    const expression = bind('plain < (\'z\' COLLATE pg_catalog."C")')
    expect(expression.kind).toBe('eval-scalar')
    if (expression.kind !== 'eval-scalar' || expression.expression.kind !== 'call')
      throw new Error('Expected call')
    const call = expression.expression
    if (call.call.kind === 'cast') throw new Error('Expected operator')
    const operation = call.call
    expect(
      printCheckRustItems(
        emitCheckRustEvaluator({
          ...expression,
          expression: {
            ...call,
            call: { ...operation, collation: 'deterministic' },
          },
        }).items,
      ),
    ).not.toMatch(/sql__pg_catalog__text_lt__/u)
  })

  it('matches PGlite in native Rust and both transpiled targets', async () => {
    const names = Object.keys(supported)
    const group = prepareCheckRustGroup(
      names.map((name) => ({
        expression: lowerTableCheck(
          table,
          table.constraints.find((constraint) => constraint.name === name)!,
        )!.expression,
        identity: { schema: 'public', kind: 'table', owner: table.name, constraint: name },
      })),
    )
    for (const [index, check] of group.checks.entries())
      expect(check.kind, names[index]).toBe('supported')
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    // The generated module, as the project generator writes it for PGlite's session, whose UTF8
    // client and server encodings decide text beyond ASCII.
    const generated = renderTypescriptSchemaCheckArtifacts([table], [], [], {
      executionContext: { clientEncoding: 'UTF8', serverEncoding: 'UTF8' },
    })
    const root = join(directory, 'generated')
    await mkdir(root)
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(root, 'checks.ts'), generated.checks)
    for (const artifact of checkTypescriptArtifacts(generated.rustFiles!)) {
      const path = join(root, 'checks-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
    }
    await promisify(execFile)('node_modules/.bin/tsc', [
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
    ])
    const evaluate = evaluating(await import(pathToFileURL(join(root, 'js/checks.js')).href))
      .evaluatePublicCollationChecksChecks as (
      row: object,
    ) => { constraint: string; result: CheckResult }[]
    const value = (value: number | boolean | string | null): Input =>
      value === null ? { kind: 'Null' } : { kind: 'Value', value }
    const projection = table.columns
      .map(
        (column, index) =>
          `$${index + 1}::${column.typeName}${['det', 'det_peer'].includes(column.name) ? ' COLLATE public.deterministic' : ['ci', 'ci_peer'].includes(column.name) ? ' COLLATE public.insensitive' : column.name === 'other_det' ? ' COLLATE public.other_deterministic' : column.name === 'note' ? ' COLLATE pg_catalog."C"' : ''} AS ${column.name}`,
      )
      .join(',')
    for (const left of [null, '', 'a', 'A', 'café', 'e\u0301', 'é', '😀'])
      for (const right of [null, '', 'a', 'A', 'e\u0301', 'é', '😀']) {
        const input = {
          plain: left,
          peer: right,
          det: left,
          det_peer: right,
          other_det: right,
          ci: left,
          ci_peer: right,
          note: left,
          flag: right !== null,
          amount: 1,
        }
        const row = Object.fromEntries(
          Object.entries(input).map(([name, item]) => [name, value(item)]),
        )
        const expected = new Map<string, boolean | null>()
        for (const [name, sql] of Object.entries(supported)) {
          const result = (
            await pg.query<{ value: boolean | null }>(
              `SELECT (${sql}) AS value FROM (SELECT ${projection}) candidate`,
              table.columns.map((column) => input[column.name as keyof typeof input]),
            )
          ).rows[0]!.value
          fixtures.push({
            name,
            row,
            expected: { kind: result === null ? 'Null' : result ? 'True' : 'False' },
          })
          expected.set(name, result)
        }
        for (const item of evaluate(input))
          expect(item.result, item.constraint).toEqual({
            ok: true,
            value: expected.get(item.constraint),
          })
      }
    const row: Row = Object.fromEntries(
      table.columns.map((column) => [column.name, { kind: 'Unknown' }]),
    )
    for (const name of [
      'equal',
      'unequal',
      'simple_case',
      'scalar_case',
      'custom_equal',
      'membership',
    ])
      fixtures.push({ name, row, expected: { kind: 'Unknown' } })
    fixtures.push({
      name: 'scalar_case',
      row: { ...row, flag: value(false) },
      expected: { kind: 'True' },
    })
    fixtures.push({
      name: 'lazy_case',
      row: { ...row, plain: value('a') },
      expected: { kind: 'True' },
    })
    const error: Input = { kind: 'Error', value: { state: Number.parseInt('22003', 36) } }
    fixtures.push({ name: 'equal', row: { ...row, plain: error }, expected: error })
    fixtures.push({
      name: 'lazy_case',
      row: { ...row, plain: value('a'), amount: error },
      expected: { kind: 'True' },
    })
    fixtures.push({
      name: 'lazy_case',
      row: { ...row, plain: value('b'), amount: value(2147483647) },
      expected: error,
    })
    await runCheckParity(directory, 'collation-checks', group, names, fixtures)
  }, 120_000)
})

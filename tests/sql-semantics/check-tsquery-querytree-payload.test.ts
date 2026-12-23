import { readTsqueryFixture } from './check-tsquery-fixtures.js'
import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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
import { internalCheckRows } from '../support/check-entries.js'
import { parseConfigString } from '../../src/config/loader.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'
import type { CheckResult } from '../support/check-server-results.js'
import { goCheckResultHelpers, writeGoCheckValues } from '../support/go-check-results.js'
import { evaluating } from './check-evaluations.js'
import {
  expectRefusedAsServer,
  publicValueConstructors,
  withValues,
} from './public-value-constructors.js'
import { writeGoModule } from '../support/go-module.js'

it('extracts owned query trees independently of native sizes through public Go and TypeScript validators', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-tsquery-querytree-payload-')),
    packet = 'artifacts/goal-checks/tsquery-querytree-active',
    run = promisify(execFile)
  const context = { defaultCollation: 'C' } as const
  const definitions: Record<string, string> = {
    rendered: 'querytree(item)=querytree(reference)',
    presence: 'item IS NULL',
    untouched: 'querytree(item)=item::text',
    negated: "querytree(!!item)='T'",
    identity: "querytree(item && ''::tsquery)=querytree(item)",
    phrase: 'querytree(tsquery_phrase(item,reference,2))=querytree(item <-> reference)',
    nested: 'querytree(item && (reference || item))=querytree((item && reference) || item)',
    selected: 'querytree(CASE WHEN choose_first THEN item ELSE reference END)=querytree(item)',
    coalesced: 'querytree(COALESCE(item,reference))=querytree(item)',
    domain_value: 'querytree(item::nested_query)=querytree(item)',
    lazy: "CASE WHEN bypass THEN true ELSE querytree(!!item)='T' END",
    null_literal: 'querytree(NULL::tsquery) IS NULL',
  }
  const known = (value: Extract<Input, { kind: 'Value' }>['value'] | null): Input =>
    value === null ? { kind: 'Null' } : { kind: 'Value', value }
  try {
    await pg.exec(
      'CREATE DOMAIN imported_query AS tsquery;CREATE DOMAIN nested_query AS imported_query',
    )

    await pg.exec('CREATE TABLE binary_queries(key text,value tsquery)')
    const binary = [
      { key: '__empty_operand', word: '', distance: null },
      { key: '__negative_phrase', word: 'a', distance: -1 },
      { key: '__minimum_phrase', word: 'a', distance: -32768 },
      { key: '__wide_phrase', word: 'a', distance: 32767 },
    ]
    for (const sample of binary) {
      const term = (text: string) =>
          Buffer.concat([Buffer.from([1, 0, 0]), Buffer.from(text), Buffer.from([0])]),
        count = Buffer.alloc(4),
        operator = Buffer.alloc(4)
      count.writeUInt32BE(sample.distance === null ? 1 : 3)
      operator[0] = 2
      operator[1] = 4
      operator.writeUInt16BE((sample.distance ?? 0) + ((sample.distance ?? 0) < 0 ? 65536 : 0), 2)
      const wire = Buffer.concat([
          count,
          ...(sample.distance === null
            ? [term(sample.word)]
            : [operator, term('b'), term(sample.word)]),
        ]),
        header = Buffer.alloc(19),
        columns = Buffer.alloc(2),
        keySize = Buffer.alloc(4),
        valueSize = Buffer.alloc(4)
      Buffer.from('5047434f50590aff0d0a00', 'hex').copy(header)
      columns.writeUInt16BE(2)
      keySize.writeUInt32BE(Buffer.byteLength(sample.key))
      valueSize.writeUInt32BE(wire.length)
      await pg.exec("COPY binary_queries FROM '/dev/blob' (FORMAT binary)", {
        blob: new Blob([
          new Uint8Array(
            Buffer.concat([
              header,
              columns,
              keySize,
              Buffer.from(sample.key),
              valueSize,
              wire,
              Buffer.from('ffff', 'hex'),
            ]),
          ),
        ]),
      })
    }
    const querySql = (parameter: string) =>
      `CASE WHEN ${parameter}::text IN (${binary.map((b) => "'" + b.key + "'").join(',')}) THEN (SELECT value FROM binary_queries WHERE key=${parameter}::text) ELSE ${parameter}::tsquery END`
    const columns = 'item nested_query,reference tsquery,choose_first bool,bypass bool'
    await pg.exec(
      `CREATE TABLE query_rows(${columns},${Object.entries(definitions)
        .map(([name, sql]) => `CONSTRAINT ${name} CHECK(${sql})`)
        .join(',')})`,
    )
    for (const [name, sql] of Object.entries(definitions))
      await pg.exec(`CREATE TABLE payload_${name}(${columns},CONSTRAINT rule CHECK(${sql}))`)
    const catalog = await snapshotCatalog(pg),
      table = catalog.tables.find((t) => t.name === 'query_rows')!
    const checks = Object.entries(definitions).flatMap(([name, sql]) => {
      const c = table.constraints.find((c) => c.name === name)!
      return (['raw', 'stored'] as const).map((origin) => ({
        identity: {
          schema: 'public',
          kind: 'table' as const,
          owner: table.name,
          constraint: name + '_' + origin,
        },
        expression: portableCheckAtoms(
          lowerTableCheck(
            table,
            origin === 'raw' ? { ...c, definition: `CHECK(${sql})` } : c,
            [],
            catalog.domains,
            origin === 'raw' ? 'source' : 'stored',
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
    const fixtures: { name: string; row: Row; expected: Outcome }[] = [],
      publicCases: { row: Row; expected: Record<string, Outcome> }[] = []
    const payloads = new Map<string, Input>()
    const capture = async (text: string | null): Promise<Input> => {
      if (text === null) return known(null)
      const cached = payloads.get(text)
      if (cached) return cached
      const value = await readTsqueryFixture(pg, `SELECT ${querySql('$1')} item`, 'item', [text])
      if (!value) throw Error('Missing query fixture')
      const result = known(value)
      payloads.set(text, result)
      return result
    }
    let inserts = 0,
      rejections = 0
    const samples = [
      null,
      '',
      'a',
      'a & b',
      'a & (b & c)',
      '(a & b) & c',
      'a <2> (b <3> c)',
      'é',
      'a:A',
      '!a',
      '!!a',
      'a & !b',
      'a | !b',
      '!a <2> b',
      'a <2> !b',
      '(a | !b) <3> c',
      'a <2> (b & !c)',
      ...binary.map((b) => b.key),
    ]
    for (let i = 0; i < samples.length; i++)
      for (let variant = 0; variant < 4; variant++) {
        const source = samples[i]!,
          reference =
            variant === 0
              ? source
              : variant === 1
                ? null
                : source === 'a:A'
                  ? 'a:*B'
                  : source === 'é'
                    ? 'ê'
                    : source === 'a'
                      ? 'a & b'
                      : 'a',
          choose = variant % 2 === 0,
          bypass = variant === 3
        const values = [source, reference, choose, bypass],
          query = `SELECT (${querySql('$1')})::nested_query item,${querySql('$2')} reference,$3::bool choose_first,$4::bool bypass`
        const native = (
          await pg.query<Record<string, boolean | null>>(
            `SELECT ${Object.entries(definitions)
              .map(([name, sql]) => `(${sql}) AS ${name}`)
              .join(',')} FROM (${query}) input`,
            values,
          )
        ).rows[0]!
        const row: Row = {
            item: await capture(source),
            reference: await capture(reference),
            choose_first: known(choose),
            bypass: known(bypass),
          },
          expected: Record<string, Outcome> = {}
        for (const [name, value] of Object.entries(native)) {
          expected[name] = { kind: value === null ? 'Null' : value ? 'True' : 'False' }
          let failure: string | undefined
          try {
            await pg.query(`INSERT INTO payload_${name} ${query}`, values)
          } catch (e) {
            failure = (e as { code: string }).code
          }
          expect(failure).toBe(value === false ? '23514' : undefined)
          inserts++
          if (failure) rejections++
          for (const origin of ['raw', 'stored'])
            fixtures.push({ name: name + '_' + origin, row, expected: expected[name]! })
        }
        publicCases.push({ row, expected })
      }
    const base = publicCases[12]!.row
    for (const item of [
      { kind: 'Unknown' } as Input,
      { kind: 'Error', value: { state: parseInt('22003', 36) } } as Input,
    ]) {
      const row = { ...base, item },
        expected: Record<string, Outcome> = {}
      for (const name of Object.keys(definitions)) {
        expected[name] =
          name === 'null_literal'
            ? { kind: 'True' }
            : item.kind === 'Error'
              ? item
              : { kind: 'Unknown' }
        for (const origin of ['raw', 'stored'])
          fixtures.push({ name: name + '_' + origin, row, expected: expected[name]! })
      }
      publicCases.push({ row, expected })
    }
    const complete = base.item!
    if (
      complete.kind !== 'Value' ||
      typeof complete.value !== 'object' ||
      !('nodes' in complete.value)
    )
      throw new Error('Missing owned query witness')
    const row = { ...base, item: known({ ...complete.value, nativeBytes: -1 }) },
      expected = { ...publicCases[12]!.expected }
    for (const name of Object.keys(definitions))
      for (const origin of ['raw', 'stored'])
        fixtures.push({ name: name + '_' + origin, row, expected: expected[name]! })
    publicCases.push({ row, expected })
    await mkdir(packet, { recursive: true })
    await writeFile(
      join(packet, 'payload-reference.json'),
      JSON.stringify(
        {
          nativeInserts: inserts,
          nativeRejections: rejections,
          fixtures: fixtures.length,
          publicRows: publicCases.length,
        },
        null,
        2,
      ) + '\n',
    )
    await mkdir(join(root, 'parity'))
    await runCheckParity(
      join(root, 'parity'),
      'tsquerypayload',
      group,
      checks.map((c) => c.identity.constraint),
      fixtures,
    )
    const compile = async (directory: string, executionContext: typeof context | object) => {
      const bundle = renderTypescriptSchemaCheckArtifacts(
          [table],
          catalog.domains,
          catalog.domains,
          { executionContext },
        ),
        tsRoot = join(root, directory)
      await mkdir(tsRoot)
      await writeFile(join(tsRoot, 'package.json'), '{"type":"module"}')
      await writeFile(join(tsRoot, 'checks.ts'), bundle.checks)
      for (const artifact of checkTypescriptArtifacts(bundle.rustFiles!)) {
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
      ]).catch((e: { stdout: string; stderr: string }) => {
        throw new Error(e.stdout + e.stderr)
      })
      const module = await import(pathToFileURL(join(tsRoot, 'js/checks.js')).href)
      return {
        bundle,
        api: evaluating(module),
        runtime: await import(pathToFileURL(join(tsRoot, 'js/checks-rust/checks.js')).href),
      }
    }
    const { bundle: tsBundle, api, runtime } = await compile('public-ts', context)
    // Reading non-ASCII text depends on the server encoding, and whether the server refuses a NUL
    // byte on the client encoding, which the bundle above leaves undeclared; one declaring them
    // reads such text as the server does.
    const encoded = (
      await compile('public-ts-utf8', {
        ...context,
        serverEncoding: 'UTF8',
        clientEncoding: 'UTF8',
      })
    ).api
    const internal = internalCheckRows(tsBundle.checks, runtime)
    type Result = CheckResult
    // The columns' texts are values the server sent, which hold any text it may send.
    const { tsqueryRead, tsquery } = await publicValueConstructors()
    const values = (row: Record<string, unknown>) =>
      withValues(row, { item: tsqueryRead, reference: tsqueryRead })
    const evaluate = (row: Record<string, unknown>): Record<string, Result> =>
      Object.fromEntries(
        api
          .evaluatePublicQueryRowsChecks(values(row))
          .map((c: { constraint: string; result: Result }) => [c.constraint, c.result]),
      )
    // Each constraint evaluated by the server over the same parameters; a parameter a check does
    // not read cannot fail it.
    const server = async (row: Record<string, unknown>) => {
      const results: Record<string, Result> = {}
      for (const [name, sql] of Object.entries(definitions)) {
        const reads = (column: string) => new RegExp(`\\b${column}\\b`, 'u').test(sql)
        try {
          const { rows } = await pg.query<{ value: boolean | null }>(
            `SELECT (${sql}) AS value FROM (SELECT $1::nested_query item,$2::tsquery reference,$3::bool choose_first,$4::bool bypass) input`,
            ['item', 'reference', 'choose_first', 'bypass'].map((column) =>
              reads(column) ? row[column] : null,
            ),
          )
          results[name] = { ok: true, value: rows[0]!.value }
        } catch (error) {
          results[name] = {
            ok: false,
            error: expect.objectContaining({ kind: 'sql', code: (error as { code: string }).code }),
          }
        }
      }
      return results
    }
    // A tsquery's public value is its text, which the server reads through the tsquery input.
    // Values only binary input can store reach the public API as the text the server prints for
    // them, and those whose printed text the input rejects reach it only as that text.
    const spelled = async (sample: string | null) =>
      sample !== null && binary.some((b) => b.key === sample)
        ? (
            await pg.query<{ text: string }>(
              'SELECT value::text AS text FROM binary_queries WHERE key=$1',
              [sample],
            )
          ).rows[0]!.text
        : sample
    const readable = async (text: string | null) =>
      text === null ||
      (await pg.query('SELECT $1::tsquery', [text]).then(
        () => true,
        () => false,
      ))
    const publicRows: Record<string, unknown>[] = [],
      storedOnly: string[] = []
    for (let i = 0; i < samples.length; i++) {
      const source = await spelled(samples[i]!)
      if (!(await readable(source))) {
        storedOnly.push(source!)
        continue
      }
      for (let variant = 0; variant < 4; variant++) {
        const reference =
          variant === 0
            ? source
            : variant === 1
              ? null
              : source === 'a:A'
                ? 'a:*B'
                : source === 'é'
                  ? 'ê'
                  : source === 'a'
                    ? 'a & b'
                    : 'a'
        publicRows.push({
          item: source,
          reference,
          choose_first: variant % 2 === 0,
          bypass: variant === 3,
        })
      }
    }
    expect(storedOnly).toHaveLength(binary.length)
    for (const row of publicRows) {
      const expected = await server(row)
      expect({
        row,
        results: Object.fromEntries(
          encoded
            .evaluatePublicQueryRowsChecks(values(row))
            .map((c: { constraint: string; result: Result }) => [c.constraint, c.result]),
        ),
      }).toEqual({ row, results: expected })
      if (![row.item, row.reference].some((text) => /[^\0-\x7f]/u.test(String(text))))
        expect({ row, results: evaluate(row) }).toEqual({ row, results: expected })
      else
        for (const [name, result] of Object.entries(evaluate(row)))
          expect(
            [expected[name], { ok: false, error: expect.objectContaining({ kind: 'database' }) }],
            name,
          ).toContainEqual(result)
    }
    const publicBase = publicRows[12]!
    expect(publicBase.item).toBe('a & b')
    expect(evaluate({ ...publicBase, item: undefined })).toEqual(
      Object.fromEntries(
        Object.keys(definitions).map((name) => [
          name,
          name === 'null_literal'
            ? { ok: true, value: true }
            : { ok: false, error: expect.objectContaining({ kind: 'database' }) },
        ]),
      ),
    )
    // Text that is no tsquery at all makes no value.
    await expectRefusedAsServer(pg, 'tsquery', tsquery, ['a &', '(a', 'a:Z', '!', "'a'b"])
    // Text the tsquery input rejects fails every check that reads it.
    for (const item of ['a', 'a <0> b', 'a <16385> b', ...storedOnly])
      expect({ item, results: evaluate({ ...publicBase, item }) }).toEqual({
        item,
        results: await server({ ...publicBase, item }),
      })
    // The server refuses text with a NUL byte on a UTF8 client before any input function reads it;
    // without the client encoding a check that reads such text waits on the server.
    {
      const row = { ...publicBase, item: 'a\0' },
        expected = await server(row)
      expect(
        Object.fromEntries(
          encoded
            .evaluatePublicQueryRowsChecks(values(row))
            .map((c: { constraint: string; result: Result }) => [c.constraint, c.result]),
        ),
      ).toEqual(expected)
      for (const [name, result] of Object.entries(evaluate(row)))
        expect(
          [expected[name], { ok: false, error: expect.objectContaining({ kind: 'database' }) }],
          name,
        ).toContainEqual(result)
    }
    const good = complete.value
    const saved = structuredClone(good)
    evaluate(publicBase)
    expect(good).toEqual(saved)
    const malformed: unknown[] = [
      3,
      {},
      { kind: 'Unknown' },
      { kind: 'Null' },
      { kind: 'Value', value: null },
      complete,
      ...[NaN, 1.5, '8', -2, 1073741824].map((nativeBytes) => ({
        kind: 'Value',
        value: { ...good, nativeBytes },
      })),
      ...[NaN, 1.5, '0', -1, good.nodes.length].map((root) => ({
        kind: 'Value',
        value: { ...good, root },
      })),
      { kind: 'Value', value: { ...good, nodes: null } },
      ...['\ud800', 'a\0'].map((text) => ({
        kind: 'Value',
        value: {
          nodes: [{ kind: 0, text, weight: 0, prefix: false, distance: 0, left: 0, right: 0 }],
          root: 0,
          nativeBytes: -1,
        },
      })),
      {
        kind: 'Value',
        value: {
          nodes: [
            { kind: 0, text: 'a', weight: 16, prefix: false, distance: 0, left: 0, right: 0 },
          ],
          root: 0,
          nativeBytes: -1,
        },
      },
      {
        kind: 'Value',
        value: {
          nodes: [{ kind: 1, text: '', weight: 0, prefix: false, distance: 0, left: 0, right: 0 }],
          root: 0,
          nativeBytes: -1,
        },
      },
      { kind: 'Error', value: { state: parseInt('22003', 36) } },
      { kind: 'Error', value: { state: -1 } },
      { kind: 'Error', value: { state: 1.5 } },
    ]
    for (const bad of malformed)
      expect(
        () => evaluate({ ...publicBase, item: bad }),
        JSON.stringify(bad, (_key, item) => (typeof item === 'bigint' ? String(item) : item)),
      ).toThrow(TypeError)
    // A plain text is no value of the type.
    expect(() => api.evaluatePublicQueryRowsChecks({ ...values(publicBase), item: 'a' })).toThrow(
      TypeError,
    )
    // UTF-8, which drivers send text in, has no lone surrogate, so no value is made of one.
    expect(() => tsquery('\ud800')).toThrow('invalid byte sequence for encoding "UTF8"')
    // Unknown and failed items handed to the evaluator directly.
    const stored = (input: Input) =>
      input.kind === 'Value' && typeof input.value === 'object'
        ? runtime.makeTsqueryValue(input.value)
        : input
    const internalBase = {
      item: stored(base.item!),
      reference: stored(base.reference!),
      choose_first: runtime.makeBoolValue(true),
      bypass: runtime.makeBoolValue(false),
    }
    expect(internal('public.query_rows', internalBase)).toEqual(publicCases[12]!.expected)
    for (const item of [
      { kind: 'Unknown' },
      { kind: 'Error', value: { state: parseInt('22003', 36) } },
    ])
      expect(internal('public.query_rows', { ...internalBase, item })).toEqual(
        Object.fromEntries(
          Object.keys(definitions).map((name) => [
            name,
            name === 'null_literal' ? { kind: 'True' } : item,
          ]),
        ),
      )
    // Every stored value of the matrix, including those only binary input stores and those whose
    // stored size the caller did not supply, decides through the entries as the server did.
    for (const c of publicCases)
      expect(
        internal(
          'public.query_rows',
          Object.fromEntries(Object.entries(c.row).map(([name, input]) => [name, stored(input)])),
        ),
      ).toEqual(c.expected)
    const goRoot = join(root, 'public-go'),
      goBundle = renderGoSchemaCheckArtifactsUnder({ defaultCollation: 'C' })(
        [table],
        'checks',
        catalog.domains,
        [],
        catalog,
        parseConfigString(
          'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: {}\n',
        ),
        undefined,
        'tsquery-public',
      )
    await mkdir(goRoot)
    await writeGoModule(goRoot, 'tsquery-public')
    await writeFile(join(goRoot, 'checks.go'), goBundle.checks)
    await writeGoCheckValues(goRoot, 'tsquery-public', goBundle.values)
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
    const goInput = (name: string, input: Input): string => {
      const query = name === 'item' || name === 'reference',
        type = query ? 'checkruntime.TsqueryValue' : 'bool'
      if (input.kind === 'Null') return `checkNullValue[${type}]()`
      if (input.kind === 'Unknown') return `checkOptional[${type}] {}`
      if (input.kind === 'Error')
        return `checkKnownValue(checkruntime.TsqueryValue{Kind:checkruntime.TsqueryValueError,Error:checkruntime.SqlError{State:${input.value.state}}})`

      if (typeof input.value === 'object' && 'nodes' in input.value) {
        const v = input.value
        return `checkKnownValue(checkruntime.MakeTsqueryValue(checkruntime.TsqueryPayload{NativeBytes:${v.nativeBytes},Root:${v.root},Nodes:[]checkruntime.TsqueryNode{${v.nodes.map((n) => `{Kind:${n.kind},Text:${JSON.stringify(n.text)},Weight:${n.weight},Prefix:${n.prefix},Distance:${n.distance},Left:${n.left},Right:${n.right}}`).join(',')}}}))`
      }
      return `checkKnownValue(${type}(${input.value}))`
    }
    const goRows = publicCases.map(
      (c) =>
        'publicQueryRowsCheckInput{' +
        Object.entries(c.row)
          .map(
            ([name, input]) =>
              name
                .split('_')
                .map((p) => p[0]!.toUpperCase() + p.slice(1))
                .join('') +
              ':' +
              goInput(name, input),
          )
          .join(',') +
        '}',
    )
    const assertions = publicCases.flatMap((c, i) =>
      Object.entries(c.expected).map(
        ([name, outcome]) =>
          `if r:=results[${i}][${JSON.stringify(name)}]; ${outcome.kind === 'Unknown' ? 'resultDecided(r)' : outcome.kind === 'Error' ? `resultCode(r) != "${outcome.value.state.toString(36).toUpperCase()}"` : outcome.kind === 'Null' ? 'resultKind(r) != "value" || resultValid(r)' : `resultKind(r) != "value" || !resultValid(r) || resultTrue(r) != ${outcome.kind === 'True'}`} {t.Fatalf("${i} ${name}: %+v",r)}`,
      ),
    )
    await writeFile(
      join(goRoot, 'checks_test.go'),
      `package checks
import("testing";checkruntime "github.com/racinette/pgsid/go/checkruntime")
func TestPayloads(t *testing.T){rows:=[]publicQueryRowsCheckInput{${goRows.join(',')}};results:=[]map[string]checkEvaluation{};for _,row:=range rows{values:=map[string]checkEvaluation{};for _,check:=range func() []checkEvaluation {r, e := evaluatePublicQueryRowsChecks(row); if e != nil {panic(e)}; return r}(){values[check.Constraint()]=check};results=append(results,values)}
${assertions.join('\n')}

base:=rows[12];for _,v:=range []checkruntime.TsqueryValue{
 {Kind:checkruntime.TsqueryValueValue,Value:checkruntime.TsqueryPayload{NativeBytes:-2}},
 {Kind:checkruntime.TsqueryValueValue,Value:checkruntime.TsqueryPayload{NativeBytes:1073741824}},
 {Kind:checkruntime.TsqueryValueValue,Value:checkruntime.TsqueryPayload{NativeBytes:-1,Nodes:[]checkruntime.TsqueryNode{{Text:string([]byte{255})}}}},
 {Kind:checkruntime.TsqueryValueValue,Value:checkruntime.TsqueryPayload{NativeBytes:-1,Nodes:[]checkruntime.TsqueryNode{{Text:"a",Weight:16}}}},
 {Kind:checkruntime.TsqueryValueValue,Value:checkruntime.TsqueryPayload{NativeBytes:-1,Nodes:[]checkruntime.TsqueryNode{{Kind:1}}}},
 {Kind:checkruntime.TsqueryValueKind(99)},
}{base.Item=checkKnownValue(v);for _,c:=range func() []checkEvaluation {r, e := evaluatePublicQueryRowsChecks(base); if e != nil {return nil}; return r}(){if (c.Constraint()=="rendered"||c.Constraint()=="presence")&&resultDecided(c){t.Fatal("malformed query became certain",c)}}}


}`,
    )
    await writeFile(
      join(packet, 'public-go-test.go'),
      await readFile(join(goRoot, 'checks_test.go'), 'utf8'),
    )
    await run('go', ['test', '-p', '1', './...'], { cwd: goRoot }).catch(
      (e: { stdout: string; stderr: string }) => {
        throw new Error(e.stdout + e.stderr)
      },
    )
    console.log(
      `tsquery payloads: ${inserts} native INSERTs, ${fixtures.length} parity fixtures and ${publicCases.length} public rows per target`,
    )
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 600_000)

import { expectRefusedAsServer, publicValueConstructors } from './public-value-constructors.js'
import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { portableCheckAtoms } from '../../src/codegen/shared/check-atom-support.js'
import { hasUncertain } from '../../scripts/check-measurements/expression-facts.js'
import { renderTypescriptSchemaCheckArtifacts } from '../support/declared-settings.js'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import {
  jsonbInputForms,
  invalidJsonbInputForms,
  deferredJsonbEncodingForms,
} from './check-jsonb-input-forms.js'
import { internalCheckRows } from '../support/check-entries.js'
import {
  serverCheckResults,
  type CheckResult,
  resultValue,
  entryOutcome,
} from '../support/check-server-results.js'
import { evaluating, malformedInput } from './check-evaluations.js'

it('validates public JSONB logical payloads, rejects malformed graphs and preserves SQL-coerced semantics through real INSERTs', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-jsonb-payload-'))
  try {
    const scalarTargets = {
      numeric: 'numeric',
      int2: 'int2',
      int4: 'int4',
      int8: 'int8',
      float4: 'float4',
      float8: 'float8',
      limited: 'numeric(6,2)',
    }
    const scalarSend: Record<string, string> = {
      numeric: 'numeric_send',
      int2: 'int2send',
      int4: 'int4send',
      int8: 'int8send',
      float4: 'float4send',
      float8: 'float8send',
      limited: 'numeric_send',
    }
    await pg.exec(`CREATE DOMAIN stored_document AS jsonb;CREATE DOMAIN retained_document AS stored_document;
    CREATE TABLE jsonb_payloads(document retained_document,expected_kind text,expected_source text,bypass boolean,
    CONSTRAINT shape CHECK(jsonb_typeof(document) COLLATE "C"=expected_kind COLLATE "C"),
    CONSTRAINT source CHECK(document::text COLLATE "C"=expected_source COLLATE "C"),
    CONSTRAINT present CHECK(document IS NOT NULL),
    CONSTRAINT guarded CHECK(CASE WHEN bypass THEN true ELSE jsonb_typeof(document) COLLATE "C"=expected_kind COLLATE "C" END));
    CREATE TABLE jsonb_text_inputs(source_text text,expected_source text,bypass boolean,
    CONSTRAINT canonical CHECK(CASE WHEN bypass THEN true ELSE source_text::retained_document::text COLLATE "C"=expected_source COLLATE "C" END));
    CREATE TABLE jsonb_read_inputs(document retained_document,field_name text,element_index integer,expected_json text,expected_text text,expected_element_json text,expected_element_text text,expected_count integer,expected_exists boolean,check_count boolean,bypass boolean,
    CONSTRAINT field_source CHECK(CASE WHEN bypass THEN true ELSE (document->field_name)::text COLLATE "C" IS NOT DISTINCT FROM expected_json COLLATE "C" END),
    CONSTRAINT field_text CHECK(CASE WHEN bypass THEN true ELSE (document->>field_name) COLLATE "C" IS NOT DISTINCT FROM expected_text COLLATE "C" END),
    CONSTRAINT element_source CHECK(CASE WHEN bypass THEN true ELSE (document->element_index)::text COLLATE "C" IS NOT DISTINCT FROM expected_element_json COLLATE "C" END),
    CONSTRAINT element_text CHECK(CASE WHEN bypass THEN true ELSE (document->>element_index) COLLATE "C" IS NOT DISTINCT FROM expected_element_text COLLATE "C" END),
    CONSTRAINT array_length CHECK(CASE WHEN bypass OR NOT check_count THEN true ELSE jsonb_array_length(document) IS NOT DISTINCT FROM expected_count END),
    CONSTRAINT key_exists CHECK(CASE WHEN bypass THEN true ELSE (document ? field_name) IS NOT DISTINCT FROM expected_exists END));
    CREATE TABLE jsonb_relation_inputs(lhs retained_document,rhs jsonb,expected_equal boolean,expected_unequal boolean,expected_contains boolean,expected_contained boolean,expected_lower boolean,expected_order integer,bypass boolean,
    CONSTRAINT same_value CHECK(CASE WHEN bypass THEN true ELSE (lhs=rhs) IS NOT DISTINCT FROM expected_equal END),
    CONSTRAINT different_value CHECK(CASE WHEN bypass THEN true ELSE (lhs<>rhs) IS NOT DISTINCT FROM expected_unequal END),
    CONSTRAINT includes_value CHECK(CASE WHEN bypass THEN true ELSE (lhs @> rhs) IS NOT DISTINCT FROM expected_contains END),
    CONSTRAINT included_value CHECK(CASE WHEN bypass THEN true ELSE (lhs <@ rhs) IS NOT DISTINCT FROM expected_contained END),
    CONSTRAINT ordered_value CHECK(CASE WHEN bypass THEN true ELSE (lhs<rhs) IS NOT DISTINCT FROM expected_lower END),
    CONSTRAINT compared_value CHECK(CASE WHEN bypass THEN true ELSE jsonb_cmp(lhs,rhs) IS NOT DISTINCT FROM expected_order END));
    CREATE TABLE jsonb_scalar_inputs(numeric_document retained_document,boolean_document jsonb,expected_bool boolean,${Object.keys(
      scalarTargets,
    )
      .map((name) => 'expected_' + name + ' text')
      .join(',')},bypass boolean,
    CONSTRAINT flag_value CHECK(CASE WHEN bypass THEN true ELSE boolean_document::bool IS NOT DISTINCT FROM expected_bool END),
    ${Object.entries(scalarTargets)
      .map(
        ([name, type]) =>
          `CONSTRAINT cast_${name} CHECK(CASE WHEN bypass THEN true ELSE encode(${scalarSend[name]}(numeric_document::${type}),'hex') COLLATE "C" IS NOT DISTINCT FROM expected_${name} COLLATE "C" END)`,
      )
      .join(',')});`)
    await pg.exec(`CREATE TABLE jsonb_edit_inputs(lhs retained_document,rhs jsonb,key_name text,element_index integer,expected_concat jsonb,expected_key jsonb,expected_index jsonb,delete_members boolean,delete_positions boolean,bypass boolean,
    CONSTRAINT merged_document CHECK(CASE WHEN bypass THEN true ELSE (lhs||rhs) IS NOT DISTINCT FROM expected_concat END),
    CONSTRAINT without_key CHECK(CASE WHEN bypass OR NOT delete_members THEN true ELSE (lhs-key_name) IS NOT DISTINCT FROM expected_key END),
    CONSTRAINT without_index CHECK(CASE WHEN bypass OR NOT delete_positions THEN true ELSE (lhs-element_index) IS NOT DISTINCT FROM expected_index END))`)
    await pg.exec(`CREATE TABLE jsonb_format_inputs(document retained_document,strip_arrays boolean,expected_default jsonb,expected_strip jsonb,expected_pretty text,bypass boolean,
    CONSTRAINT default_stripped CHECK(CASE WHEN bypass THEN true ELSE jsonb_strip_nulls(document) IS NOT DISTINCT FROM expected_default END),
    CONSTRAINT flag_stripped CHECK(CASE WHEN bypass THEN true ELSE jsonb_strip_nulls(document,strip_arrays) IS NOT DISTINCT FROM expected_strip END),
    CONSTRAINT pretty_layout CHECK(CASE WHEN bypass THEN true ELSE jsonb_pretty(jsonb_strip_nulls(document,strip_arrays)) COLLATE "C" IS NOT DISTINCT FROM expected_pretty COLLATE "C" END))`)
    const conversionTypes = {
      text: 'text',
      number: 'numeric',
      flag: 'boolean',
      integer: 'bigint',
      json: 'json',
      jsonb: 'jsonb',
      uuid: 'uuid',
      oid: 'oid',
    }
    await pg.exec(`CREATE TABLE jsonb_conversion_inputs(${Object.entries(conversionTypes)
      .map(([name, type]) => `source_${name} ${type},expected_${name} jsonb`)
      .join(',')},bypass boolean,
      ${Object.keys(conversionTypes)
        .map(
          (name) =>
            `CONSTRAINT converted_${name} CHECK(CASE WHEN bypass THEN true ELSE to_jsonb(source_${name}) IS NOT DISTINCT FROM expected_${name} END)`,
        )
        .join(',')})`)
    await pg.exec(`CREATE TYPE conversion_label AS ENUM('plain');
    CREATE FUNCTION conversion_label_json(conversion_label) RETURNS json LANGUAGE SQL IMMUTABLE STRICT AS $$ SELECT '"custom"'::json $$;
    CREATE CAST(conversion_label AS json) WITH FUNCTION conversion_label_json(conversion_label);
    CREATE TABLE jsonb_conversion_legacy(flag boolean, CONSTRAINT converted CHECK(jsonb_typeof(to_jsonb(flag)) COLLATE "C"='boolean'));
    CREATE TABLE jsonb_conversion_boundaries(label conversion_label,expected jsonb,bypass boolean,
      CONSTRAINT custom_conversion CHECK(CASE WHEN bypass THEN true ELSE to_jsonb(label) IS NOT DISTINCT FROM expected END))`)
    const catalog = await snapshotCatalog(pg),
      table = catalog.tables.find((t) => t.name === 'jsonb_payloads')!
    const textTable = catalog.tables.find((t) => t.name === 'jsonb_text_inputs')!
    const readTable = catalog.tables.find((t) => t.name === 'jsonb_read_inputs')!
    const relationTable = catalog.tables.find((t) => t.name === 'jsonb_relation_inputs')!
    const scalarTable = catalog.tables.find((t) => t.name === 'jsonb_scalar_inputs')!
    const editTable = catalog.tables.find((t) => t.name === 'jsonb_edit_inputs')!
    const formatTable = catalog.tables.find((t) => t.name === 'jsonb_format_inputs')!
    const conversionTable = catalog.tables.find((t) => t.name === 'jsonb_conversion_inputs')!
    const conversionBoundaries = catalog.tables.find(
      (t) => t.name === 'jsonb_conversion_boundaries',
    )!
    const legacyConversion = catalog.tables.find((t) => t.name === 'jsonb_conversion_legacy')!
    const boundCustom = lowerTableCheck(
      conversionBoundaries,
      conversionBoundaries.constraints[0]!,
      catalog.enums,
      catalog.domains,
    )!
    expect(hasUncertain(boundCustom.expression)).toBe(false)
    expect(hasUncertain(portableCheckAtoms(boundCustom.expression))).toBe(false)
    const bundle = renderTypescriptSchemaCheckArtifacts(
      [
        table,
        textTable,
        readTable,
        relationTable,
        scalarTable,
        editTable,
        formatTable,
        conversionTable,
        conversionBoundaries,
        legacyConversion,
      ],
      catalog.domains,
      catalog.domains,
      // PGlite's server is built against musl, whose memcmp magnitude jsonb_cmp returns for strings.
      {
        enums: catalog.enums,
        executionContext: {
          defaultCollation: 'C',
          clientEncoding: 'UTF8',
          serverEncoding: 'UTF8',
          mathLibrary: 'musl',
        },
      },
    )
    const deferred = renderTypescriptSchemaCheckArtifacts(
      [relationTable],
      catalog.domains,
      undefined,
      {
        rustModuleSpecifier: './deferred-rust/checks.js',
      },
    )
    await writeFile(join(root, 'deferred-checks.ts'), deferred.checks)
    for (const artifact of checkTypescriptArtifacts(deferred.rustFiles!)) {
      const path = join(root, 'deferred-rust', artifact.path)
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, artifact.content)
    }
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await symlink(resolve('node_modules'), join(root, 'node_modules'), 'dir')
    await writeFile(join(root, 'checks.ts'), bundle.checks)
    for (const artifact of checkTypescriptArtifacts(bundle.rustFiles!)) {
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
      join(root, 'deferred-checks.ts'),
    ]).catch((e: { stdout: string; stderr: string; message: string }) => {
      throw new Error(e.stdout + e.stderr || e.message, { cause: e })
    })
    const module = await import(pathToFileURL(join(root, 'js/checks.js')).href)
    const generated = evaluating(module)
    expect(generated.evaluatePublicJsonbConversionLegacyChecks({ flag: true })[0].result).toEqual({
      ok: true,
      value: true,
    })
    const runtime = await import(pathToFileURL(join(root, 'js/checks-rust/checks.js')).href)
    const internal = internalCheckRows(bundle.checks, runtime)
    type Outcome = { kind: string; value?: { state: number } }
    const resultOf = (outcome: Outcome) =>
      outcome.kind === 'True' || outcome.kind === 'False'
        ? { ok: true, value: outcome.kind === 'True' }
        : outcome.kind === 'Null'
          ? { ok: true, value: null }
          : outcome.kind === 'Error'
            ? {
                ok: false,
                error: expect.objectContaining({
                  kind: 'sql',
                  code: outcome.value!.state.toString(36).toUpperCase().padStart(5, '0'),
                }),
              }
            : outcome.kind === 'Unimplemented'
              ? { ok: false, error: expect.objectContaining({ kind: 'unsupported' }) }
              : { ok: false, error: expect.objectContaining({ kind: 'database' }) }
    // A stored JSONB value keeps what no public JSON value carries (a number's exact digits, a
    // top-level JSON null, its node layout), so rows holding one go to each check's evaluator
    // entry. Other columns convert by their JavaScript type; a missing one is undecided.
    const stored = (
      table: string,
      row: Record<string, unknown>,
      typed: Record<string, (value: never) => unknown> = {},
    ): { constraint: string; result: ReturnType<typeof resultOf> }[] => {
      const values: Record<string, unknown> = {}
      for (const { name } of catalog.tables.find((t) => t.name === table)!.columns) {
        const value = row[name]
        values[name] =
          value === undefined
            ? { kind: 'Unknown' }
            : value === null
              ? { kind: 'Null' }
              : typeof value === 'object'
                ? value
                : typed[name]
                  ? typed[name]!(value as never)
                  : typeof value === 'string'
                    ? runtime.makeTextValue(value)
                    : typeof value === 'boolean'
                      ? runtime.makeBoolValue(value)
                      : typeof value === 'number'
                        ? runtime.makeInt4Value(value)
                        : typeof value === 'bigint'
                          ? runtime.makeInt8Value(value)
                          : value
      }
      return Object.entries(internal('public.' + table, values)).map(([constraint, outcome]) => ({
        constraint,
        result: resultOf(outcome as Outcome),
      }))
    }
    // Marks a column's JSON text: its public value is the json or jsonb made of that text; a
    // JSON null document is a value, apart from SQL NULL.
    const constructors = await publicValueConstructors()
    const jsonText = Symbol('json text')
    // A JSON value to send; undefined and SQL NULL pass as themselves.
    const publicJson = (value: unknown) =>
      value === undefined || value === null ? value : constructors.jsonb(value)
    const json = (text: string | null) => ({ [jsonText]: text })
    // The public checks of a row decide as the server does on the same values sent as text; a
    // column the row leaves out is NULL on both sides.
    const publicMatchesServer = async (table: string, row: Record<string, unknown>) => {
      const local: Record<string, unknown> = {},
        sent: Record<string, string | null> = {}
      for (const { name } of catalog.tables.find((t) => t.name === table)!.columns) {
        const value = row[name] ?? null
        const marked =
          value !== null && typeof value === 'object' && jsonText in value
            ? ((value as Record<symbol, string | null>)[jsonText] ?? null)
            : undefined
        // A marked column is SQL NULL for a null text, else a value of its type made of the text.
        local[name] =
          marked === undefined
            ? value
            : marked === null
              ? null
              : name === 'source_json'
                ? constructors.jsonText(marked)
                : constructors.jsonbText(marked)
        sent[name] = marked !== undefined ? marked : value === null ? null : String(value)
      }
      const evaluateRow = generated[
        'evaluatePublic' +
          table.replace(/(?:^|_)(\w)/gu, (_: string, c: string) => c.toUpperCase()) +
          'Checks'
      ] as (row: object) => { constraint: string; result: unknown }[]
      expect(
        Object.fromEntries(evaluateRow(local).map((c) => [c.constraint, c.result])),
        JSON.stringify(sent),
      ).toEqual(await serverCheckResults(pg, table, sent))
    }
    expect(
      (await pg.query<{ value: string }>(`SELECT to_jsonb('plain'::conversion_label)::text value`))
        .rows[0]!.value,
    ).toBe('"custom"')
    for (const bypass of [false, true]) {
      const result = generated.evaluatePublicJsonbConversionBoundariesChecks({
        label: 'plain',
        expected: constructors.jsonb('custom'),
        bypass,
      })[0].result
      expect(result).toEqual(
        bypass
          ? { ok: true, value: true }
          : { ok: false, error: expect.objectContaining({ kind: 'database' }) },
      )
    }
    expect(
      generated.evaluatePublicJsonbConversionBoundariesChecks({
        label: null,
        expected: null,
        bypass: false,
      })[0].result,
    ).toEqual({ ok: true, value: true })
    await pg.exec(`INSERT INTO jsonb_conversion_boundaries VALUES('plain','"custom"',false)`)
    const conversions = (input: Record<string, unknown>) =>
      stored('jsonb_conversion_inputs', input, {
        source_number: runtime.makeNumericValue,
        source_uuid: runtime.makeUuidValue,
      })
    for (const sample of [
      {
        text: '[1,null]',
        number: '9007199254740993.12300',
        flag: true,
        integer: '9223372036854775807',
        json: '{"a":1,"a":2}',
        jsonb: '{"aa":1,"é":2}',
        uuid: '550e8400-e29b-41d4-a716-446655440000',
        oid: '4294967295',
      },
      {
        text: '雪😊\n"',
        number: 'NaN',
        flag: false,
        integer: '-9223372036854775808',
        json: 'null',
        jsonb: 'null',
        uuid: '00000000-0000-0000-0000-000000000000',
        oid: '0',
      },
      Object.fromEntries(Object.keys(conversionTypes).map((name) => [name, null])),
    ]) {
      const input: Record<string, unknown> = { bypass: false },
        args: unknown[] = []
      for (const [name, type] of Object.entries(conversionTypes)) {
        const value = (sample as Record<string, unknown>)[name]
        const output = (
          await pg.query<{ value: string | null }>(`SELECT to_jsonb($1::${type})::text value`, [
            value,
          ])
        ).rows[0]!.value
        input['source_' + name] =
          value === null
            ? null
            : name === 'integer'
              ? BigInt(value as string)
              : name === 'oid'
                ? runtime.makeOidValue(BigInt(value as string))
                : name === 'json'
                  ? runtime.makeJsonValue(value)
                  : name === 'jsonb'
                    ? runtime.makeJsonbValue(value)
                    : value
        input['expected_' + name] = output === null ? null : runtime.makeJsonbValue(output)
        args.push(value, output)
      }
      const before = structuredClone(input)
      for (const result of conversions(input))
        expect(result.result, result.constraint).toEqual({ ok: true, value: true })
      expect(input).toEqual(before)
      await publicMatchesServer(
        'jsonb_conversion_inputs',
        Object.fromEntries([
          ['bypass', false],
          ...Object.keys(conversionTypes).flatMap((name, i) => {
            const value = args[i * 2] as string | boolean | null
            return [
              [
                'source_' + name,
                name === 'json' || name === 'jsonb'
                  ? json(value as string | null)
                  : name === 'oid' && value !== null
                    ? Number(value)
                    : name === 'integer' && value !== null
                      ? BigInt(value as string)
                      : name === 'number' && value !== null
                        ? constructors.numeric(value as string)
                        : name === 'uuid' && value !== null
                          ? constructors.uuid(value as string)
                          : value,
              ],
              ['expected_' + name, json(args[i * 2 + 1] as string | null)],
            ]
          }),
        ]),
      )
      await pg.query(
        `INSERT INTO jsonb_conversion_inputs VALUES(${Object.entries(conversionTypes)
          .flatMap(([_, type], i) => [`$${i * 2 + 1}::${type}`, `$${i * 2 + 2}::jsonb`])
          .join(',')},false)`,
        args,
      )
      input.expected_text = runtime.makeJsonbValue('false')
      expect(
        conversions(input).find((c: { constraint: string }) => c.constraint === 'converted_text')!
          .result,
      ).toEqual({ ok: true, value: false })
      input.bypass = true
      for (const result of conversions(input))
        expect(result.result).toEqual({ ok: true, value: true })
    }
    const conversionInput = {
      source_json: runtime.makeJsonValue('"\\u0000"'),
      expected_json: runtime.makeJsonbValue('null'),
      bypass: false,
    }
    expect(
      conversions(conversionInput).find(
        (c: { constraint: string }) => c.constraint === 'converted_json',
      )!.result,
    ).toEqual({ ok: false, error: expect.objectContaining({ kind: 'sql', code: '22P05' }) })
    // A JSON string holding NUL is sent escaped, so the public value fails the same way.
    expect(
      generated
        .evaluatePublicJsonbConversionInputsChecks({
          source_json: constructors.json('\0'),
          expected_json: null,
          bypass: false,
        })
        .find((c: { constraint: string }) => c.constraint === 'converted_json').result,
    ).toEqual({ ok: false, error: expect.objectContaining({ kind: 'sql', code: '22P05' }) })
    await publicMatchesServer('jsonb_conversion_inputs', {
      source_json: json('"\\u0000"'),
      expected_json: json('null'),
      bypass: false,
    })
    await expect(
      pg.query(
        'INSERT INTO jsonb_conversion_inputs(source_json,expected_json,bypass) VALUES($1::json,$2::jsonb,false)',
        ['"\\u0000"', 'null'],
      ),
    ).rejects.toMatchObject({ code: '22P05' })
    // An escape survives only in stored JSON text, until the conversion decodes it.
    conversionInput.source_json = runtime.makeJsonValue('"\\u96ea"')
    expect(
      conversions(conversionInput).find(
        (c: { constraint: string }) => c.constraint === 'converted_json',
      )!.result,
    ).toEqual({ ok: true, value: false })
    await expect(
      pg.query(
        'INSERT INTO jsonb_conversion_inputs(source_json,expected_json,bypass) VALUES($1::json,$2::jsonb,false)',
        ['"\\u96ea"', 'null'],
      ),
    ).rejects.toMatchObject({ code: '23514' })
    conversionInput.expected_json = runtime.makeJsonbValue('"雪"')
    expect(
      conversions(conversionInput).find(
        (c: { constraint: string }) => c.constraint === 'converted_json',
      )!.result,
    ).toEqual({ ok: true, value: true })
    for (const expected of ['雪', 'null'])
      await publicMatchesServer('jsonb_conversion_inputs', {
        source_json: json('"雪"'),
        expected_json: json(JSON.stringify(expected)),
        bypass: false,
      })
    await pg.query(
      'INSERT INTO jsonb_conversion_inputs(source_json,expected_json,bypass) VALUES($1::json,$2::jsonb,false)',
      ['"\\u96ea"', '"雪"'],
    )
    const conversion = (source: unknown) =>
      generated.evaluatePublicJsonbConversionInputsChecks({
        source_text: source,
        expected_text: null,
        bypass: false,
      })
    expect(
      conversion(undefined).find((c: { constraint: string }) => c.constraint === 'converted_text')
        .result,
    ).toEqual({ ok: false, error: expect.objectContaining({ kind: 'database' }) })
    // Text columns take strings, so value wrappers are malformed there.
    for (const source of [
      { kind: 'Unknown' },
      { kind: 'Error', value: { state: parseInt('22003', 36) } },
    ])
      expect(() => conversion(source)).toThrow(TypeError)
    expect(
      conversions({
        source_number: { kind: 'Error', value: { state: parseInt('22003', 36) } },
        expected_number: runtime.makeJsonbValue('null'),
        bypass: false,
      }).find((c: { constraint: string }) => c.constraint === 'converted_number')!.result,
    ).toEqual({ ok: false, error: expect.objectContaining({ kind: 'sql', code: '22003' }) })
    for (const source of [
      { kind: 'Error', value: { state: parseInt('22003', 36) } },
      { kind: 'Value', value: '1' },
    ])
      expect(() =>
        generated.evaluatePublicJsonbConversionInputsChecks({
          source_number: source,
          expected_number: null,
          bypass: false,
        }),
      ).toThrow(TypeError)
    for (const source of [
      null,
      'null',
      '{"a":null,"b":[null,1]}',
      '[null,{"a":null},[null]]',
      '{"a":1,"a":null}',
      '{"aa":null,"é":2}',
      '{"aa":1,"é":2}',
      '{"n":9007199254740993.00,"a":null}',
    ])
      for (const arrays of [false, true, null]) {
        const row = (
          await pg.query<{
            source: string | null
            default_strip: string | null
            stripped: string | null
            pretty: string | null
          }>(
            `SELECT document::text source,jsonb_strip_nulls(document)::text default_strip,jsonb_strip_nulls(document,$2::bool)::text stripped,jsonb_pretty(jsonb_strip_nulls(document,$2::bool)) pretty FROM(SELECT $1::jsonb document)q`,
            [source, arrays],
          )
        ).rows[0]!
        const wrapped = (text: string | null) =>
          text === null ? null : runtime.makeJsonbValue(text)
        const input = {
          document: wrapped(row.source),
          strip_arrays: arrays,
          expected_default: wrapped(row.default_strip),
          expected_strip: wrapped(row.stripped),
          expected_pretty: row.pretty,
          bypass: false,
        }
        const before = JSON.stringify(input)
        for (const c of stored('jsonb_format_inputs', input))
          expect(c.result).toEqual({ ok: true, value: true })
        expect(JSON.stringify(input)).toBe(before)
        await publicMatchesServer('jsonb_format_inputs', {
          document: json(row.source),
          strip_arrays: arrays,
          expected_default: json(row.default_strip),
          expected_strip: json(row.stripped),
          expected_pretty: row.pretty,
          bypass: false,
        })
        await pg.query(
          'INSERT INTO jsonb_format_inputs VALUES($1::jsonb,$2,$3::jsonb,$4::jsonb,$5,false)',
          [source, arrays, row.default_strip, row.stripped, row.pretty],
        )
      }
    const formatInput = {
      document: runtime.makeJsonbValue('{"a":null,"b":[null,1]}'),
      strip_arrays: true,
      expected_default: runtime.makeJsonbValue('{"b":[null,1]}'),
      expected_strip: runtime.makeJsonbValue('{"b":[1]}'),
      expected_pretty: 'wrong',
      bypass: false,
    }
    expect(
      stored('jsonb_format_inputs', formatInput).find(
        (c: { constraint: string }) => c.constraint === 'pretty_layout',
      )!.result,
    ).toEqual({ ok: true, value: false })
    const publicFormat = {
      document: constructors.jsonb({ a: null, b: [null, 1] }),
      strip_arrays: true,
      expected_default: constructors.jsonb({ b: [null, 1] }),
      expected_strip: constructors.jsonb({ b: [1] }),
      expected_pretty: 'wrong',
      bypass: false,
    }
    expect(
      generated
        .evaluatePublicJsonbFormatInputsChecks(publicFormat)
        .find((c: { constraint: string }) => c.constraint === 'pretty_layout').result,
    ).toEqual({ ok: true, value: false })
    for (const c of generated.evaluatePublicJsonbFormatInputsChecks({
      ...publicFormat,
      document: undefined,
    }))
      expect(c.result).toEqual({ ok: false, error: expect.objectContaining({ kind: 'database' }) })
    for (const c of stored('jsonb_format_inputs', {
      ...formatInput,
      document: { kind: 'Unknown' },
    }))
      expect(c.result).toEqual({ ok: false, error: expect.objectContaining({ kind: 'database' }) })
    // Any JSON value is a document, even one shaped like an internal value.
    for (const document of [
      '{}',
      { kind: 'Unknown' },
      { kind: 'Value', value: { root: 0, nodes: [], characters: [] } },
    ])
      await publicMatchesServer('jsonb_format_inputs', {
        document: json(JSON.stringify(document)),
        strip_arrays: true,
        expected_default: json('{"b":[null,1]}'),
        expected_strip: json('{"b":[1]}'),
        expected_pretty: 'wrong',
        bypass: false,
      })
    for (const c of stored('jsonb_format_inputs', {
      ...formatInput,
      document: { kind: 'Error', value: { state: parseInt('22003', 36) } },
    }))
      expect(c.result).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'sql', code: '22003' }),
      })
    for (const [lhs, rhs, key, index, members, positions] of [
      ['{"a":1,"b":2}', '{"a":3}', 'a', 0, true, false],
      ['{"aa":1,"é":2}', '{"雪":3,"aa":4}', 'é', 0, true, false],
      ['["a",1,"a",["a"],{"a":1}]', '[null]', 'a', -1, true, true],
      ['[]', '{}', 'missing', -2147483648, true, true],
      ['null', '[]', 'missing', 0, false, false],
      [null, '{}', 'missing', 0, true, true],
      ['[9007199254740993.00]', '[2]', 'a', 0, true, true],
    ] as const) {
      const row = (
        await pg.query<{
          lhs: string | null
          rhs: string | null
          combined: string | null
          removed_key: string | null
          removed_index: string | null
        }>(
          `SELECT lhs::text lhs,rhs::text rhs,(lhs||rhs)::text combined,CASE WHEN $5::bool THEN (lhs-$3::text)::text ELSE NULL END removed_key,CASE WHEN $6::bool THEN (lhs-$4::int)::text ELSE NULL END removed_index FROM(SELECT $1::jsonb lhs,$2::jsonb rhs)q`,
          [lhs, rhs, key, index, members, positions],
        )
      ).rows[0]!
      const wrapped = (source: string | null) =>
        source === null ? null : runtime.makeJsonbValue(source)
      const input = {
        lhs: wrapped(row.lhs),
        rhs: wrapped(row.rhs),
        key_name: key,
        element_index: index,
        expected_concat: wrapped(row.combined),
        expected_key: wrapped(row.removed_key),
        expected_index: wrapped(row.removed_index),
        delete_members: members,
        delete_positions: positions,
        bypass: false,
      }
      const before = JSON.stringify(input)
      expect(
        stored('jsonb_edit_inputs', input).every(
          (c: { result: unknown }) => resultValue(c.result) === true,
        ),
      ).toBe(true)
      expect(JSON.stringify(input)).toBe(before)
      await publicMatchesServer('jsonb_edit_inputs', {
        lhs: json(row.lhs),
        rhs: json(row.rhs),
        key_name: key,
        element_index: index,
        expected_concat: json(row.combined),
        expected_key: json(row.removed_key),
        expected_index: json(row.removed_index),
        delete_members: members,
        delete_positions: positions,
        bypass: false,
      })
      await pg.query(
        'INSERT INTO jsonb_edit_inputs VALUES($1::jsonb,$2::jsonb,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,false)',
        [
          lhs,
          rhs,
          key,
          index,
          row.combined,
          row.removed_key,
          row.removed_index,
          members,
          positions,
        ],
      )
      const wrong = stored('jsonb_edit_inputs', {
        ...input,
        expected_concat: runtime.makeJsonbValue('"wrong"'),
      }).find((c: { constraint: string }) => c.constraint === 'merged_document')!
      expect(wrong.result).toEqual({ ok: true, value: false })
    }
    const editInput = {
      rhs: constructors.jsonb({}),
      key_name: 'a',
      element_index: 0,
      delete_members: true,
      delete_positions: true,
      bypass: false,
    }
    for (const c of generated.evaluatePublicJsonbEditInputsChecks({ ...editInput, lhs: undefined }))
      expect(c.result).toEqual({ ok: false, error: expect.objectContaining({ kind: 'database' }) })
    for (const c of stored('jsonb_edit_inputs', {
      ...editInput,
      rhs: runtime.makeJsonbValue('{}'),
      lhs: { kind: 'Unknown' },
    }))
      expect(c.result).toEqual({ ok: false, error: expect.objectContaining({ kind: 'database' }) })
    // Any JSON value is a document, even one shaped like an internal value.
    for (const lhs of [
      '{}',
      { kind: 'Unknown' },
      { kind: 'Value', value: { root: 0, nodes: [], characters: [] } },
    ])
      await publicMatchesServer('jsonb_edit_inputs', {
        ...editInput,
        lhs: json(JSON.stringify(lhs)),
        rhs: json('{}'),
        expected_concat: null,
        expected_key: null,
        expected_index: null,
      })
    for (const c of stored('jsonb_edit_inputs', {
      lhs: { kind: 'Error', value: { state: parseInt('22003', 36) } },
      rhs: { kind: 'Error', value: { state: parseInt('22012', 36) } },
      key_name: 'a',
      element_index: 0,
      delete_members: true,
      delete_positions: true,
      bypass: false,
    }))
      expect(c.result).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'sql', code: '22003' }),
      })
    type ScalarResult = CheckResult
    for (const [numericSource, booleanSource] of [
      [null, null],
      ['null', 'null'],
      ['1.5', 'true'],
      ['-1.5', 'false'],
      ['9007199254740993', 'true'],
      ['32767.5', 'true'],
      ['1e39', 'true'],
      ['1e-1000', 'true'],
      ['"1"', 'true'],
      ['[]', 'false'],
      ['1', '1'],
      ['1', '"true"'],
    ] as const) {
      const input: Record<string, unknown> = {
        numeric_document: numericSource === null ? null : runtime.makeJsonbValue(numericSource),
        boolean_document: booleanSource === null ? null : runtime.makeJsonbValue(booleanSource),
        expected_bool: null,
        bypass: false,
      }
      const expected: Record<string, ScalarResult> = {}
      try {
        input.expected_bool = (
          await pg.query<{ value: boolean | null }>('SELECT $1::jsonb::bool value', [booleanSource])
        ).rows[0]!.value
        expected.flag_value = { ok: true, value: true }
      } catch (e) {
        expected.flag_value = {
          ok: false,
          error: expect.objectContaining({ kind: 'sql', code: (e as { code: string }).code }),
        }
      }
      for (const [name, type] of Object.entries(scalarTargets)) {
        try {
          input['expected_' + name] = (
            await pg.query<{ value: string | null }>(
              `SELECT encode(${scalarSend[name]}($1::jsonb::${type}),'hex') value`,
              [numericSource],
            )
          ).rows[0]!.value
          expected['cast_' + name] = { ok: true, value: true }
        } catch (e) {
          input['expected_' + name] = null
          expected['cast_' + name] = {
            ok: false,
            error: expect.objectContaining({ kind: 'sql', code: (e as { code: string }).code }),
          }
        }
      }
      const before = JSON.stringify(input)
      const actual = Object.fromEntries(
        stored('jsonb_scalar_inputs', input).map((c) => [c.constraint, c.result]),
      )
      expect(actual).toEqual(expected)
      expect(JSON.stringify(input)).toBe(before)
      await publicMatchesServer('jsonb_scalar_inputs', {
        ...input,
        numeric_document: json(numericSource),
        boolean_document: json(booleanSource),
      })
      const args = [
        numericSource,
        booleanSource,
        input.expected_bool,
        ...Object.keys(scalarTargets).map((name) => input['expected_' + name]),
        false,
      ]
      const insert = pg.query(
        'INSERT INTO jsonb_scalar_inputs VALUES(' +
          args.map((_, i) => '$' + (i + 1)).join(',') +
          ')',
        args,
      )
      if (Object.values(expected).every((r) => resultValue(r) === true)) await insert
      else
        await expect(insert).rejects.toMatchObject({
          code: expect.stringMatching(/^(22003|22023)$/),
        })
      expect(
        stored('jsonb_scalar_inputs', { ...input, bypass: true }).every(
          (c) => resultValue(c.result) === true,
        ),
      ).toBe(true)
    }
    const scalarInputs = (document: unknown) =>
      generated.evaluatePublicJsonbScalarInputsChecks({
        numeric_document: document,
        boolean_document: document,
        bypass: false,
      })
    for (const c of scalarInputs(undefined))
      expect(c.result).toMatchObject({ ok: false, error: { kind: 'database' } })
    for (const c of stored('jsonb_scalar_inputs', {
      numeric_document: { kind: 'Unknown' },
      boolean_document: { kind: 'Unknown' },
      bypass: false,
    }))
      expect(c.result).toMatchObject({ ok: false, error: { kind: 'database' } })
    // Any JSON value is a document, even one shaped like an internal value.
    for (const document of ['1', { kind: 'Value', value: { root: 0, nodes: [], characters: [] } }])
      await publicMatchesServer('jsonb_scalar_inputs', {
        numeric_document: json(JSON.stringify(document)),
        boolean_document: json(JSON.stringify(document)),
        expected_bool: null,
        ...Object.fromEntries(Object.keys(scalarTargets).map((name) => ['expected_' + name, null])),
        bypass: false,
      })
    for (const c of stored('jsonb_scalar_inputs', {
      numeric_document: { kind: 'Error', value: { state: parseInt('22012', 36) } },
      boolean_document: { kind: 'Error', value: { state: parseInt('22012', 36) } },
      bypass: false,
    }))
      expect(c.result).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'sql', code: '22012' }),
      })
    const deferredGenerated = evaluating(
      await import(pathToFileURL(join(root, 'js/deferred-checks.js')).href),
    )
    for (const c of deferredGenerated.evaluatePublicJsonbRelationInputsChecks({
      lhs: constructors.jsonb(1),
      rhs: constructors.jsonb(2),
      expected_lower: true,
      expected_order: -1,
      bypass: false,
    }))
      if (['ordered_value', 'compared_value'].includes(c.constraint)) {
        expect(c.result).toMatchObject({ ok: false, error: { kind: 'database' } })
        expect(JSON.stringify(c)).toContain(
          'JSONB ordering requires a defaultCollation that orders text by code point, as C does, and serverEncoding: UTF8.',
        )
      }
    // Only the ordering waits on the database; a branch that skips it still decides.
    for (const c of deferredGenerated.evaluatePublicJsonbRelationInputsChecks({
      lhs: constructors.jsonb(1),
      rhs: constructors.jsonb(2),
      expected_lower: true,
      expected_order: -1,
      bypass: true,
    }))
      if (['ordered_value', 'compared_value'].includes(c.constraint))
        expect(c.result).toEqual({ ok: true, value: true })
    type Result = CheckResult
    const relationRow = (
      lhs: unknown,
      rhs: unknown,
      expected: Record<string, unknown> = {},
      bypass = false,
    ) => ({
      lhs,
      rhs,
      expected_equal: true,
      expected_unequal: false,
      expected_contains: true,
      expected_contained: true,
      expected_lower: false,
      expected_order: 0,
      ...expected,
      bypass,
    })
    const evaluateRelations = (...row: Parameters<typeof relationRow>): Record<string, unknown> =>
      Object.fromEntries(
        stored('jsonb_relation_inputs', relationRow(...row)).map((c) => [c.constraint, c.result]),
      )
    const publicRelations = (...row: Parameters<typeof relationRow>): Record<string, unknown> =>
      Object.fromEntries(
        generated
          .evaluatePublicJsonbRelationInputsChecks(
            relationRow(
              ...([publicJson(row[0]), publicJson(row[1]), ...row.slice(2)] as Parameters<
                typeof relationRow
              >),
            ),
          )
          .map((c: { constraint: string; result: Result }) => [c.constraint, c.result]),
      )
    for (const [lhs, rhs] of [
      [null, null],
      [null, '{}'],
      ['1.00', '1e0'],
      ['9007199254740993', '9007199254740992'],
      ['[]', 'null'],
      ['[null]', '[[]]'],
      ['"é"', '"z"'],
      ['{"aa":1,"é":2}', '{"é":2,"aa":1.00}'],
      ['{"a":1,"a":2}', '{"a":2}'],
      ['[2,1,1]', '[1,2]'],
      ['[[1,2]]', '[[1]]'],
      ['[[1,2]]', '[1]'],
      ['[{"a":0},{"a":1}]', '[{"a":1}]'],
      ['{"a":[1,2]}', '{"a":1}'],
    ] as const) {
      const row = (
        await pg.query<{
          lhs: string | null
          rhs: string | null
          expected_equal: boolean | null
          expected_unequal: boolean | null
          expected_contains: boolean | null
          expected_contained: boolean | null
          expected_lower: boolean | null
          expected_order: number | null
        }>(
          `SELECT lhs::text lhs,rhs::text rhs,lhs=rhs expected_equal,lhs<>rhs expected_unequal,lhs @> rhs expected_contains,lhs <@ rhs expected_contained,lhs<rhs expected_lower,jsonb_cmp(lhs,rhs) expected_order FROM (SELECT $1::jsonb lhs,$2::jsonb rhs) q`,
          [lhs, rhs],
        )
      ).rows[0]!
      const { lhs: a, rhs: b, ...expected } = row
      const first = a === null ? null : runtime.makeJsonbValue(a),
        second = b === null ? null : runtime.makeJsonbValue(b)
      const before = JSON.stringify([first, second])
      expect(
        Object.values(evaluateRelations(first, second, expected)).every(
          (r) => resultValue(r) === true,
        ),
      ).toBe(true)
      expect(JSON.stringify([first, second])).toBe(before)
      await publicMatchesServer(
        'jsonb_relation_inputs',
        relationRow(json(lhs), json(rhs), expected),
      )
      await pg.query(
        'INSERT INTO jsonb_relation_inputs VALUES($1::jsonb,$2::jsonb,$3,$4,$5,$6,$7,$8,false)',
        [
          lhs,
          rhs,
          row.expected_equal,
          row.expected_unequal,
          row.expected_contains,
          row.expected_contained,
          row.expected_lower,
          row.expected_order,
        ],
      )
    }
    const relationValue = runtime.makeJsonbValue('{"a":1}')
    expect(
      evaluateRelations(relationValue, relationValue, { expected_equal: false }).same_value,
    ).toEqual({ ok: true, value: false })
    expect(publicRelations({ a: 1 }, { a: 1 }, { expected_equal: false }).same_value).toEqual({
      ok: true,
      value: false,
    })
    // Any JSON value is a document, even one shaped like an internal value.
    for (const lhs of ['{}', { kind: 'Value', value: { root: 0, nodes: [], characters: [] } }])
      await publicMatchesServer(
        'jsonb_relation_inputs',
        relationRow(json(JSON.stringify(lhs)), json('{"a":1}')),
      )
    for (const relations of [
      publicRelations(undefined, { a: 1 }),
      evaluateRelations({ kind: 'Unknown' }, relationValue),
    ])
      expect(Object.values(relations).every((r) => entryOutcome(r).kind === 'Unknown')).toBe(true)
    for (const relations of [
      publicRelations(undefined, { a: 1 }, {}, true),
      evaluateRelations({ kind: 'Unknown' }, relationValue, {}, true),
    ])
      expect(Object.values(relations).every((r) => resultValue(r) === true)).toBe(true)
    for (const result of Object.values(
      evaluateRelations(
        { kind: 'Error', value: { state: parseInt('22003', 36) } },
        { kind: 'Error', value: { state: parseInt('22012', 36) } },
      ),
    ))
      expect(result).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'sql', code: '22003' }),
      })
    const readRow = (
      document: unknown,
      expected: Record<string, unknown> = {},
      bypass = false,
    ) => ({
      document,
      field_name: 'a',
      element_index: 0,
      expected_json: null,
      expected_text: null,
      expected_element_json: null,
      expected_element_text: null,
      expected_count: 0,
      expected_exists: false,
      check_count: true,
      ...expected,
      bypass,
    })
    const evaluateReads = (...row: Parameters<typeof readRow>): Record<string, unknown> =>
      Object.fromEntries(
        stored('jsonb_read_inputs', readRow(...row)).map((c) => [c.constraint, c.result]),
      )
    const publicReads = (...row: Parameters<typeof readRow>): Record<string, unknown> =>
      Object.fromEntries(
        generated
          .evaluatePublicJsonbReadInputsChecks(
            readRow(...([publicJson(row[0]), ...row.slice(1)] as Parameters<typeof readRow>)),
          )
          .map((c: { constraint: string; result: Result }) => [c.constraint, c.result]),
      )
    for (const [source, key, index] of [
      ['{"a":1,"a":2}', 'a', 0],
      ['{"雪":"😊"}', '雪', 0],
      ['{"a":[{"name":"first"},{"name":"last"}]}', 'a', 0],
      ['[null,9007199254740993.00,"a"]', 'a', -1],
      ['["a",null]', 'a', -2147483648],
      ['[]', 'a', 0],
      ['"a"', 'a', -1],
      ['null', 'a', 0],
      ['42.00', 'a', 0],
    ] as const) {
      const row = (
        await pg.query<{
          source: string
          expected_json: string | null
          expected_text: string | null
          expected_element_json: string | null
          expected_element_text: string | null
          expected_count: number | null
          expected_exists: boolean
          check_count: boolean
        }>(
          `SELECT document::text source,(document->$2::text)::text expected_json,document->>$2::text expected_text,(document->$3::int)::text expected_element_json,document->>$3::int expected_element_text,CASE WHEN jsonb_typeof(document)='array' THEN jsonb_array_length(document) ELSE NULL END expected_count,document ? $2::text expected_exists,jsonb_typeof(document)='array' check_count FROM (SELECT $1::jsonb document) q`,
          [source, key, index],
        )
      ).rows[0]!
      const { source: normalized, ...expected } = row
      const value = runtime.makeJsonbValue(normalized),
        before = JSON.stringify(value)
      const inputs = { ...expected, field_name: key, element_index: index }
      expect(
        Object.values(evaluateReads(value, inputs)).every((r) => resultValue(r) === true),
        source,
      ).toBe(true)
      expect(JSON.stringify(value)).toBe(before)
      await publicMatchesServer('jsonb_read_inputs', readRow(json(source), inputs))
      await publicMatchesServer(
        'jsonb_read_inputs',
        readRow(json(source), { ...inputs, expected_text: 'wrong' }),
      )
      await pg.query(
        'INSERT INTO jsonb_read_inputs VALUES($1::jsonb,$2,$3,$4,$5,$6,$7,$8,$9,$10,false)',
        [
          source,
          key,
          index,
          row.expected_json,
          row.expected_text,
          row.expected_element_json,
          row.expected_element_text,
          row.expected_count,
          row.expected_exists,
          row.check_count,
        ],
      )
      expect(evaluateReads(value, { ...inputs, expected_text: 'wrong' }).field_text).toEqual({
        ok: true,
        value: false,
      })
      expect(
        evaluateReads(value, { ...inputs, expected_exists: !row.expected_exists }).key_exists,
      ).toEqual({ ok: true, value: false })
    }
    expect(evaluateReads(runtime.makeJsonbValue('{}')).array_length).toEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'sql', code: '22023' }),
    })
    expect(publicReads({}).array_length).toEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'sql', code: '22023' }),
    })
    const unicodeSource = '{"a":{"aa":1,"é":2},"plain":"known"}',
      unicodeSubtree = runtime.makeJsonbValue(unicodeSource),
      subtreeSource = (
        await pg.query<{ value: string }>("SELECT ($1::jsonb->'a')::text value", [unicodeSource])
      ).rows[0]!.value
    expect(evaluateReads(unicodeSubtree).field_source).toEqual({ ok: true, value: false })
    expect(evaluateReads(unicodeSubtree, { expected_json: subtreeSource }).field_source).toEqual({
      ok: true,
      value: true,
    })
    expect(evaluateReads(unicodeSubtree).field_text).toEqual({ ok: true, value: false })
    expect(evaluateReads(unicodeSubtree, { expected_text: subtreeSource }).field_text).toEqual({
      ok: true,
      value: true,
    })
    expect(
      evaluateReads(unicodeSubtree, { field_name: 'plain', expected_text: 'known' }).field_text,
    ).toEqual({ ok: true, value: true })
    const unicodeDocument = JSON.parse(unicodeSource)
    expect(publicReads(unicodeDocument).field_source).toEqual({ ok: true, value: false })
    expect(publicReads(unicodeDocument, { expected_json: subtreeSource }).field_source).toEqual({
      ok: true,
      value: true,
    })
    expect(publicReads(unicodeDocument, { expected_text: subtreeSource }).field_text).toEqual({
      ok: true,
      value: true,
    })
    for (const expected of [{}, { expected_json: subtreeSource, expected_text: subtreeSource }])
      await publicMatchesServer('jsonb_read_inputs', readRow(json(unicodeSource), expected))
    const evaluateText = (
      source_text: unknown,
      expected_source: unknown = '{}',
      bypass = false,
    ): Result =>
      generated.evaluatePublicJsonbTextInputsChecks({ source_text, expected_source, bypass })[0]
        .result
    for (const input of jsonbInputForms) {
      const source = (await pg.query<{ source: string }>('SELECT $1::jsonb::text source', [input]))
        .rows[0]!.source
      expect(evaluateText(input, source), input).toEqual({ ok: true, value: true })
      await pg.query('INSERT INTO jsonb_text_inputs VALUES($1,$2,false)', [input, source])
    }
    for (const input of invalidJsonbInputForms) {
      const state = await pg.query('SELECT $1::jsonb', [input]).then(
        () => {
          throw new Error('Invalid JSONB accepted')
        },
        (e: { code: string }) => e.code,
      )
      expect(evaluateText(input), input).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'sql', code: state }),
      })
      expect(evaluateText(input, '{}', true), input).toEqual({ ok: true, value: true })
      await expect(
        pg.query('INSERT INTO jsonb_text_inputs VALUES($1,$2,false)', [input, '{}']),
      ).rejects.toMatchObject({ code: state })
      await pg.query('INSERT INTO jsonb_text_inputs VALUES($1,$2,true)', [input, '{}'])
    }
    for (const input of deferredJsonbEncodingForms) {
      const source = (await pg.query<{ source: string }>('SELECT $1::jsonb::text source', [input]))
        .rows[0]!.source
      expect(evaluateText(input, source), input).toEqual({ ok: true, value: true })
      await pg.query('INSERT INTO jsonb_text_inputs VALUES($1,$2,false)', [input, source])
      expect(evaluateText(input, 'wrong'), input).toEqual({ ok: true, value: false })
      await expect(
        pg.query('INSERT INTO jsonb_text_inputs VALUES($1,$2,false)', [input, 'wrong']),
      ).rejects.toMatchObject({ code: '23514' })
    }
    expect(evaluateText('{}', '[]')).toEqual({ ok: true, value: false })
    expect(evaluateText(null)).toEqual({ ok: true, value: null })
    expect(evaluateText(undefined)).toEqual({
      ok: false,
      error: expect.objectContaining({ kind: 'database' }),
    })
    for (const input of [123, {}])
      expect(() => evaluateText(input), String(input)).toThrow(TypeError)
    // UTF-8, which drivers send text in, has no lone surrogate.
    expect(
      module.evaluatePublicJsonbTextInputsChecks({
        source_text: '"\ud800"',
        expected_source: '{}',
        bypass: false,
      }),
    ).toEqual(malformedInput('source_text'))
    // With UTF8 declared for both encodings, a NUL is refused as the server refuses it.
    await expect(pg.query('SELECT $1::jsonb', ['"a\0b"'])).rejects.toMatchObject({
      code: '22021',
    })
    expect(evaluateText('"a\0b"')).toEqual({
      ok: false,
      error: expect.objectContaining({
        kind: 'sql',
        code: '22021',
        message: 'invalid byte sequence for encoding "UTF8": 0x00',
      }),
    })
    const evaluate = (
      document: unknown,
      expected_kind = 'object',
      expected_source = '{"a": 2}',
      bypass = false,
    ): Record<string, unknown> =>
      Object.fromEntries(
        stored('jsonb_payloads', { document, expected_kind, expected_source, bypass }).map((c) => [
          c.constraint,
          c.result,
        ]),
      )
    const publicEvaluate = (
      document: unknown,
      expected_kind = 'object',
      expected_source = '{"a": 2}',
      bypass = false,
    ): Record<string, unknown> =>
      Object.fromEntries(
        generated
          .evaluatePublicJsonbPayloadsChecks({
            document: publicJson(document),
            expected_kind,
            expected_source,
            bypass,
          })
          .map((c: { constraint: string; result: Result }) => [c.constraint, c.result]),
      )
    for (const input of [
      'null',
      'true',
      '-0.00',
      '9007199254740993.00',
      '1.230e-5',
      '"雪😊"',
      '"\\u00e9"',
      '[]',
      '[null,1,"x"]',
      '{"a":1,"a":2}',
      '{"雪":"😊"}',
      '{"a":{"雪":1},"a":2}',
    ]) {
      const row = (
        await pg.query<{ source: string; kind: string }>(
          'SELECT value::text source,jsonb_typeof(value) kind FROM (SELECT $1::jsonb value) q',
          [input],
        )
      ).rows[0]!
      const value = runtime.makeJsonbValue(row.source)
      const results = evaluate(value, row.kind, row.source)
      expect(
        Object.values(results).every((c) => resultValue(c) === true),
        input,
      ).toBe(true)
      await pg.query('INSERT INTO jsonb_payloads VALUES($1::jsonb,$2,$3,false)', [
        input,
        row.kind,
        row.source,
      ])
      expect(evaluate(value, 'wrong', row.source).shape, input).toEqual({ ok: true, value: false })
      for (const kind of [row.kind, 'wrong'])
        await publicMatchesServer('jsonb_payloads', {
          document: json(input),
          expected_kind: kind,
          expected_source: row.source,
          bypass: false,
        })
      await expect(
        pg.query('INSERT INTO jsonb_payloads VALUES($1::jsonb,$2,$3,false)', [
          input,
          'wrong',
          row.source,
        ]),
      ).rejects.toMatchObject({ code: '23514' })
    }
    const ambiguity = runtime.makeJsonbValue('{"aa":1,"é":2}')
    expect(evaluate(ambiguity).shape).toEqual({ ok: true, value: true })
    expect(evaluate(ambiguity).source).toEqual({ ok: true, value: false })
    const unicodeObjectSource = (
      await pg.query<{ source: string }>('SELECT $1::jsonb::text source', ['{"aa":1,"é":2}'])
    ).rows[0]!.source
    expect(evaluate(ambiguity, 'object', unicodeObjectSource).source).toEqual({
      ok: true,
      value: true,
    })
    expect(evaluate(ambiguity).present).toEqual({ ok: true, value: true })
    expect(publicEvaluate({ aa: 1, é: 2 }).source).toEqual({ ok: true, value: false })
    expect(publicEvaluate({ aa: 1, é: 2 }, 'object', unicodeObjectSource).source).toEqual({
      ok: true,
      value: true,
    })
    const bad: unknown[] = [
      undefined,
      '{"a":2}',
      2,
      [],
      {},
      { kind: 'Value' },
      { kind: 'Value', value: {} },
      { kind: 'Error' },
      { kind: 'Error', value: { state: NaN } },
    ]
    const mutations: ((value: ReturnType<typeof runtime.makeJsonbValue>) => void)[] = [
      (v) => {
        v.value.root = 0
      },
      (v) => {
        v.value.root = 999
      },
      (v) => {
        v.value.root = -1
      },
      (v) => {
        v.value.root = 1.5
      },
      (v) => {
        v.value.nodes[1].kind = 7
      },
      (v) => {
        v.value.nodes[1].child = 1
      },
      (v) => {
        v.value.nodes[1].child = 999
      },
      (v) => {
        v.value.nodes[2].next = 2
      },
      (v) => {
        v.value.nodes[2].next = 999
      },
      (v) => {
        v.value.nodes[2].child = 1
      },
      (v) => {
        v.value.nodes[2].textEnd = 999
      },
      (v) => {
        v.value.nodes[2].textStart = v.value.nodes[2].textEnd + 1
      },
      (v) => {
        v.value.nodes[2].keyStart = -1
      },
      (v) => {
        v.value.characters[v.value.nodes[2].keyStart] = '\0'
      },
      (v) => {
        v.value.characters[v.value.nodes[2].textStart] = '\0'
      },
      (v) => {
        v.value.characters[0] = '\ud800'
      },
    ]
    for (const mutate of mutations) {
      const value = structuredClone(runtime.makeJsonbValue('{"a":"x"}'))
      mutate(value)
      bad.push(value)
    }
    for (const text of ['NaN', '1e999999', '{"a":1}', 'null', '1,2']) {
      const value = structuredClone(runtime.makeJsonbValue('1'))
      value.value.characters = Array.from(text)
      value.value.nodes[1].textStart = 0
      value.value.nodes[1].textEnd = Array.from(text).length
      bad.push(value)
    }
    // The public API takes no node graph: each of these is a JSON value like any other, malformed
    // graphs included, and decides as the server does on its JSON text.
    for (const value of bad) {
      if (value === undefined) continue
      // One holding a zero character or half of a surrogate pair makes no jsonb value.
      const text = JSON.stringify(value)
      if (/\\u0000|\\ud800/u.test(text)) {
        await expectRefusedAsServer(pg, 'jsonb', constructors.jsonbText, [text])
        continue
      }
      await publicMatchesServer('jsonb_payloads', {
        document: json(JSON.stringify(value)),
        expected_kind: 'object',
        expected_source: '{"a": 2}',
        bypass: false,
      })
      await publicMatchesServer('jsonb_read_inputs', readRow(json(JSON.stringify(value))))
    }
    for (const result of Object.values(publicEvaluate(undefined)))
      expect(result).toMatchObject({ ok: false, error: { kind: 'database' } })
    for (const result of Object.values(publicReads(undefined)))
      expect(result).toMatchObject({ ok: false, error: { kind: 'database' } })
    expect(Object.values(evaluate({ kind: 'Unknown' }))).toEqual(
      Array.from({ length: 4 }, () => ({
        ok: false,
        error: expect.objectContaining({ kind: 'database' }),
      })),
    )
    // A value no JSON value can express: a document with a JavaScript value JSON has no text for.
    for (const value of [1n, Symbol('jsonb'), () => 1])
      expect(() => publicEvaluate(value)).toThrow(expect.objectContaining({ code: '22023' }))
    expect(evaluate(null).present).toEqual({ ok: true, value: false })
    expect(publicEvaluate(null).present).toEqual({ ok: true, value: false })
    expect(evaluate(runtime.makeJsonbValue('null'), 'null', 'null').present).toEqual({
      ok: true,
      value: true,
    })
    expect(publicEvaluate('null', 'string', '"null"')).toEqual({
      shape: { ok: true, value: true },
      source: { ok: true, value: true },
      present: { ok: true, value: true },
      guarded: { ok: true, value: true },
    })
    for (const result of Object.values(
      evaluate({ kind: 'Error', value: { state: parseInt('22003', 36) } }),
    ))
      expect(result).toEqual({
        ok: false,
        error: expect.objectContaining({ kind: 'sql', code: '22003' }),
      })
    const first = runtime.makeJsonbValue('{"a":1,"a":2}'),
      before = JSON.stringify(first)
    expect(evaluate(first).source).toEqual({ ok: true, value: true })
    expect(JSON.stringify(first)).toBe(before)
    expect(publicEvaluate(JSON.parse('{"a":1,"a":2}')).source).toEqual({ ok: true, value: true })
    const reordered = structuredClone(runtime.makeJsonbValue('{"a":2,"b":3}'))
    const firstNode = reordered.value.nodes[1].child,
      secondNode = reordered.value.nodes[firstNode].next
    reordered.value.nodes[1].child = secondNode
    reordered.value.nodes[secondNode].next = firstNode
    reordered.value.nodes[firstNode].next = 0
    expect(evaluate(reordered, 'object', '{"a": 2, "b": 3}').source).toEqual({
      ok: true,
      value: true,
    })
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 240000)

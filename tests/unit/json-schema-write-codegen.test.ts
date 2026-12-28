import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildProject } from '../support/declared-settings.js'
import { placeGoRuntimeIn } from '../support/go-module.js'
import type * as runtimeIndex from '../../packages/runtime/src/index.js'
import type * as runtimePg from '../../packages/runtime/src/pg/index.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

const fixture = fileURLToPath(new URL('../fixtures/codegen/inputs/project', import.meta.url))
const load = (url: string): Promise<Record<string, unknown>> => import(url)
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown }
type Executor = (
  db: { queryText: (...args: unknown[]) => Promise<unknown> },
  params: unknown,
) => Promise<Outcome>
type Container = { value(): Outcome }

async function files(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true })
  return (
    await Promise.all(
      entries.map(async (entry) =>
        entry.isDirectory() ? files(join(root, entry.name)) : [join(root, entry.name)],
      ),
    )
  ).flat()
}

describe('generated TypeScript JSON write validation', () => {
  let root: string
  // The jsonb of a JavaScript value and of a text, as the runtime package makes them.
  let json: (value: unknown) => Container
  let jsonText: (text: string) => Container
  // The value of a parameter of the type json.
  let plainJson: (value: unknown) => Container
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-json-inputs-'))
    await cp(fixture, root, { recursive: true, filter: (path) => !path.includes('/generated') })
    await placeGoRuntimeIn(root)
    const update = await buildProject({ baseDirectory: root })
    expect(update.state.diagnostics).toEqual([])
    for (const path of await files(join(root, 'generated/typescript/runtime'))) {
      if (!path.endsWith('.ts')) continue
      const output = ts.transpileModule(await readFile(path, 'utf8'), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      })
      await writeFile(path.replace(/\.ts$/u, '.js'), output.outputText)
    }
    const pg = (await load(typescriptRuntimeModule('pg/index'))) as unknown as typeof runtimePg
    const { settings } = (await load(
      typescriptRuntimeModule('index'),
    )) as unknown as typeof runtimeIndex
    const utf8 = { serverEncoding: pg.must(settings.serverEncoding('UTF8')) }
    json = (value) => pg.must(pg.jsonb(utf8, value))
    plainJson = (value) => pg.must(pg.json(utf8, value))
    jsonText = (text) => pg.must(pg.parseJsonb(utf8, text))
  }, 20_000)
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })
  const execute = async (
    name: string,
    params: unknown,
    query: (...args: unknown[]) => Promise<unknown>,
  ) => {
    const module = await load(
      pathToFileURL(join(root, `generated/typescript/runtime/queries/items/${name}.js`)).href,
    )
    const functionName = `${name[0]!.toLowerCase()}${name.slice(1)}`
    return (module[functionName] as Executor)({ queryText: query }, params)
  }
  // A rejected input comes back as a failed result rather than a thrown error.
  const rejection = async (outcome: Promise<Outcome>): Promise<unknown> => {
    const result = await outcome
    expect(result.ok).toBe(false)
    return result.ok ? undefined : result.error
  }
  it.each([
    'InsertPayload',
    'UpdatePayload',
    'ReturningPayload',
    'ReturningMany',
    'InsertFromCte',
    'WriteInCte',
    'CastJSON',
    'MergePayload',
  ])('rejects invalid %s inputs before execution', async (name) => {
    const make = name === 'CastJSON' ? plainJson : json
    let calls = 0
    expect(
      await rejection(
        execute(name, { payload: make({ actor: 0 }), id: 1 }, async () => {
          calls++
          return { rows: [], rowCount: 0 }
        }),
      ),
    ).toMatchObject({
      kind: 'validation',
      query: name,
      column: 'payload',
      issues: expect.arrayContaining([
        expect.objectContaining({ path: ['actor'], keyword: 'minimum' }),
      ]),
    })
    expect(calls).toBe(0)
  })
  it.each(['InsertMany', 'Upsert', 'TupleUpdate'])('checks all %s write bindings', async (name) => {
    let calls = 0
    const invalid =
      name === 'TupleUpdate'
        ? { first: json({ actor: 0 }), second: json({ actor: 1 }) }
        : { first: json({ actor: 1 }), second: json({ actor: 0 }) }
    expect(
      await rejection(
        execute(name, { ...invalid, id: 1 }, async () => {
          calls++
          return { rows: [] }
        }),
      ),
    ).toHaveProperty('issues')
    expect(calls).toBe(0)
  })
  it('serializes valid recursive input, preserves parameter order, and leaves the input untouched', async () => {
    const payload = { actor: 2, next: { actor: 3 } }
    const before = structuredClone(payload)
    const params = { payload: json(payload), id: 7 }
    const calls: unknown[][] = []
    const result = await execute('UpdatePayload', params, async (...args) => {
      calls.push(args)
      return { rows: [], rowCount: 4 }
    })
    expect(result).toEqual({ ok: true, value: 4 })
    expect(calls[0]?.[1]).toEqual(['{"next": {"actor": 3}, "actor": 2}', '7'])
    expect(payload).toEqual(before)
    // Text written by hand is sent in jsonb's own form, after its parsed value is checked.
    const spaced = ' { "actor" : 2 , "next" : { "actor": 3 } } '
    await execute('UpdatePayload', { payload: jsonText(spaced), id: 8 }, async (...args) => {
      calls.push(args)
      return { rows: [], rowCount: 1 }
    })
    expect(calls[1]?.[1]).toEqual(['{"next": {"actor": 3}, "actor": 2}', '8'])
    expect(
      await rejection(
        execute('UpdatePayload', { payload: jsonText(' { "actor" : 0 } '), id: 8 }, async () => {
          calls.push([])
          return { rows: [], rowCount: 1 }
        }),
      ),
    ).toMatchObject({
      column: 'payload',
      issues: expect.arrayContaining([expect.objectContaining({ keyword: 'minimum' })]),
    })
    expect(calls).toHaveLength(2)
  })
  it('distinguishes SQL null and JSON null and serializes JSON arrays', async () => {
    const values: unknown[] = []
    const query = async (_sql: unknown, args: unknown) => {
      values.push(args)
      return { rows: [] }
    }
    // A plain null is SQL NULL; the jsonb of null is a JSON null document.
    await execute('InsertMaybe', { payload: null }, query)
    await execute('InsertJSONNull', { payload: plainJson(null) }, query)
    await execute('InsertArray', { payload: json([1, 2]) }, query)
    expect(values).toEqual([[null], ['null'], ['[1, 2]']])
    expect(await rejection(execute('InsertArray', { payload: json([0]) }, query))).toHaveProperty(
      'issues',
    )
    expect(
      await rejection(execute('InsertArray', { payload: json({ toJSON: () => null }) }, query)),
    ).toMatchObject({
      column: 'payload',
      issues: expect.arrayContaining([expect.objectContaining({ keyword: 'type' })]),
    })
  })
  it('checks the encoded document and calls a custom serializer once', async () => {
    let calls = 0
    let encodings = 0
    const query = async () => {
      calls++
      return { rows: [] }
    }
    const payload = {
      actor: 2,
      toJSON() {
        encodings++
        return { actor: 0 }
      },
    }
    // The constructor serializes once; the query checks the text it sends.
    const container = json(payload)
    expect(encodings).toBe(1)
    expect(String(container)).toBe('{"actor": 0}')
    expect(await rejection(execute('InsertPayload', { payload: container }, query))).toMatchObject({
      column: 'payload',
      issues: expect.arrayContaining([expect.objectContaining({ keyword: 'minimum' })]),
    })
    expect(calls).toBe(0)
    expect(encodings).toBe(1)
    // A value with no JSON representation is no JSON value at all.
    for (const value of [undefined, () => 1, Symbol('payload')])
      expect(() => json(value)).toThrow(expect.objectContaining({ code: '22023' }))
    // A plain value, even a serializable one, is not a JSON parameter.
    await expect(execute('InsertPayload', { payload: { actor: 2 } }, query)).rejects.toThrow(
      new TypeError('Parameter payload holds a malformed jsonb value'),
    )
    expect(calls).toBe(0)
  })
  it('checks nothing of a column without a schema, and every schema bound to a shared parameter', async () => {
    let calls = 0
    const query = async () => {
      calls++
      return { rows: [] }
    }
    await execute('InsertUnchecked', { payload: json({ actor: 0 }) }, query)
    for (const payload of [{ actor: 0, label: 'ok' }, { actor: 11, label: 'ok' }, { actor: 2 }])
      expect(
        await rejection(execute('MultipleSchemas', { payload: json(payload) }, query)),
      ).toHaveProperty('issues')
    expect(calls).toBe(1)
    await execute('MultipleSchemas', { payload: json({ actor: 2, label: 'ok' }) }, query)
    expect(calls).toBe(2)
  })
  it('exposes standalone predicates and detailed validators without a database client', async () => {
    const module = await load(
      pathToFileURL(join(root, 'generated/typescript/runtime/jsonschemas/index.js')).href,
    )
    const isEvent = module['isEvent'] as (value: unknown) => boolean
    const validateEvent = module['validateEvent'] as (value: unknown) => {
      ok: boolean
      error?: { issues: unknown[] }
    }
    expect(isEvent({ actor: 1, next: { actor: 2 } })).toBe(true)
    expect(validateEvent({ actor: 1, next: { actor: 0 } })).toMatchObject({
      ok: false,
      error: {
        issues: expect.arrayContaining([expect.objectContaining({ path: ['next', 'actor'] })]),
      },
    })
  })
  it('reuses scalar checks across direct projections, CTEs, and query choices', async () => {
    const module = await load(
      pathToFileURL(join(root, 'generated/typescript/runtime/jsonschemas/index.js')).href,
    )
    const registry = module['jsonSchemaValidators'] as Record<
      string,
      Record<string, { is(value: unknown): boolean }>
    >
    const actor = registry['Event']!['/properties/actor']!
    const actorOf = async (name: string, text: string) => {
      const result = await execute(name, { id: 1 }, async () => ({ rows: [[text]] }))
      if (!result.ok) throw result.error
      return (result.value as { actor: Container }).actor
    }
    const guard = vi.spyOn(actor, 'is')
    try {
      for (const name of ['SelectActor', 'SelectActorFromCte', 'SelectActorChoice']) {
        const value = await actorOf(name, '2')
        expect(String(value)).toBe('2')
        expect(value.value()).toEqual({ ok: true, value: 2 })
      }
      expect(guard).toHaveBeenCalledTimes(3)
      for (const name of ['SelectActor', 'SelectActorFromCte']) {
        // Reading the row succeeds; the schema is checked when the value is read.
        const before = guard.mock.calls.length
        const value = await actorOf(name, '0')
        expect(guard).toHaveBeenCalledTimes(before)
        expect(String(value)).toBe('0')
        const expected = {
          query: name,
          column: 'actor',
          issues: [expect.objectContaining({ path: [], keyword: 'minimum' })],
        }
        expect(value.value()).toMatchObject({
          ok: false,
          error: { kind: 'validation', ...expected },
        })
        expect(guard).toHaveBeenCalledTimes(before + 1)
      }
    } finally {
      guard.mockRestore()
    }
    const anyOf = await actorOf('SelectActorChoice', 'false')
    expect(anyOf.value()).toMatchObject({
      ok: false,
      error: {
        kind: 'validation',
        query: 'SelectActorChoice',
        column: 'actor',
        issues: expect.arrayContaining([expect.objectContaining({ keyword: 'anyOf' })]),
      },
    })
    expect((await actorOf('SelectActorChoice', '0')).value()).toEqual({ ok: true, value: 0 })
    const choice = await load(
      pathToFileURL(join(root, 'generated/typescript/runtime/queries/items/SelectActorChoice.js'))
        .href,
    )
    expect((choice['validateSelectActorChoiceActor'] as (value: unknown) => unknown)(0)).toEqual({
      valid: true,
      issues: [],
    })
  })
  it('types write parameters with named schemas, including repeated-parameter intersections', async () => {
    const usage = join(root, 'usage.ts')
    await writeFile(
      usage,
      `
import type {InsertPayloadParams} from './generated/typescript/types/queries/items/InsertPayload.js';
import type {MultipleSchemasParams} from './generated/typescript/types/queries/items/MultipleSchemas.js';
import type {Event} from './generated/typescript/types/jsonschemas/Event.js';
import * as pg from '@pgsid/runtime/pg';
import {settings as known} from '@pgsid/runtime';
import {isInsertPayloadParamsPayloadPublicItemsPayload} from './generated/typescript/runtime/queries/items/InsertPayload.js';
import {isSelectActorActor} from './generated/typescript/runtime/queries/items/SelectActor.js';
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
declare const unknownValue: unknown;
const utf8 = {serverEncoding: pg.must(known.serverEncoding('UTF8'))};
const jsonb = <T>(value: T): pg.Jsonb<T> => pg.must(pg.jsonb(utf8, value));
// Validators narrow to the value a container holds, for nullable and non-null fields alike.
if (isInsertPayloadParamsPayloadPublicItemsPayload(unknownValue)) {
  const exact: Exact<typeof unknownValue, Event> = true;
  void exact;
}
if (isSelectActorActor(unknownValue)) {
  const exact: Exact<typeof unknownValue, number> = true;
  void exact;
}
const good: InsertPayloadParams = {payload: jsonb({actor: 2, next: {actor: 3}})};
const read = good.payload.value();
const value: Event | undefined = read.ok ? read.value : undefined;
// @ts-expect-error Invalid JSON field types are rejected.
const wrong: InsertPayloadParams = {payload: jsonb({actor: 'bad'})};
// @ts-expect-error A JSON parameter is a value of its type, not a plain document.
const plain: InsertPayloadParams = {payload: {actor: 2}};
// @ts-expect-error Shared parameters must satisfy all destination schemas.
const missing: MultipleSchemasParams = {payload: jsonb({actor: 2})};
const both: MultipleSchemasParams = {payload: jsonb({actor: 2, label: 'ok'})};
void [value, wrong, plain, missing, both];
`,
    )
    const sources = (await files(join(root, 'generated/typescript'))).filter((path) =>
      path.endsWith('.ts'),
    )
    const program = ts.createProgram([...sources, usage], {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
    })
    expect(
      ts
        .getPreEmitDiagnostics(program)
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
    ).toEqual([])
  })
  it('reports unsupported write transformations and retains their driver input types', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'pgsid-json-unsupported-'))
    try {
      await cp(fixture, scratch, {
        recursive: true,
        filter: (path) => !path.includes('/generated'),
      })
      await writeFile(
        join(scratch, 'queries/unsupported.sql'),
        `
-- name: Fragment :exec
UPDATE items SET payload = jsonb_set(payload, '{actor}', to_jsonb(@actor::integer));
-- name: TextCast :exec
UPDATE items SET payload = @payload::text::jsonb;
-- name: Subscript :exec
UPDATE items SET payload['actor'] = @payload::jsonb;
-- name: Conditional :exec
UPDATE items SET payload = COALESCE(@payload, payload);
`,
      )
      await placeGoRuntimeIn(scratch)
      const update = await buildProject({ baseDirectory: scratch })
      expect(update.state.diagnostics).toHaveLength(8)
      expect(
        update.state.diagnostics.every(
          (item) =>
            item.source === 'codegen' &&
            item.diagnostic.code === 'json-schema-input-unsupported' &&
            item.diagnostic.severity === 'warning',
        ),
      ).toBe(true)
      const types = await readFile(
        join(scratch, 'generated/typescript/types/queries/unsupported/TextCast.ts'),
        'utf8',
      )
      expect(types).toContain('"payload": string')
      const runtime = await readFile(
        join(scratch, 'generated/typescript/runtime/queries/unsupported/TextCast.ts'),
        'utf8',
      )
      expect(runtime).not.toContain('validateTextCastParams')
      expect(runtime).not.toContain('JSON.stringify')
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  })
})

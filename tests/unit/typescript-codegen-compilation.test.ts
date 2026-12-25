import { mkdtemp, mkdir, readdir, rm, writeFile, readFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ProjectRuntime } from '../../src/project-runtime.js'
import { buildProject } from '../support/declared-settings.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('generated TypeScript project', () => {
  it('compiles schema declarations, query runtime, validators, and narrowing together', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-typescript-project-'))
    roots.push(root)
    await Promise.all([
      mkdir(join(root, 'migrations'), { recursive: true }),
      mkdir(join(root, 'queries'), { recursive: true }),
    ])
    await Promise.all([
      writeFile(
        join(root, 'pgsid.yaml'),
        `
          migrations: [{ tool: sql, paths: [migrations/*.sql] }]
          types:
            jsonSchemas:
              EventPayload:
                schema:
                  type: object
                  required: [actor]
                  properties:
                    actor: { type: integer }
                  additionalProperties: false
          sql:
            paths: [queries/*.sql]
            typecheck: { plpgsql: false }
            codegen:
              typescript:
                mappings:
                  column:
                    public.events.payload: { jsonSchema: EventPayload }
                jsonSchemas:
                  runtime: {outDir: generated/validation, validate: true}
                schema: { outDir: generated/schema }
                queries:
                  out:
                    queries:
                      types: generated/types
                      runtime: generated/runtime
        `,
      ),
      writeFile(
        join(root, 'migrations/001.sql'),
        `
          CREATE TABLE events (
            id integer PRIMARY KEY,
            payload jsonb NOT NULL
          );
          CREATE TABLE actors (
            id integer PRIMARY KEY,
            name text NOT NULL
          );
          CREATE VIEW event_actors AS
            SELECT e.id, e.payload->'actor' AS actor, a.id AS actor_id, a.name AS actor_name
            FROM events e
            LEFT JOIN actors a ON a.id = e.id;
        `,
      ),
      writeFile(
        join(root, 'queries/events.sql'),
        `
          -- name: GetEvent :one
          SELECT e.id, e.payload, a.id AS actor_id, a.name AS actor_name
          FROM events e
          LEFT JOIN actors a ON a.id = e.id
          WHERE e.id = @id;
        `,
      ),
    ])

    const update = await buildProject({ baseDirectory: root })
    expect(update.state.diagnostics).toEqual([])

    const usage = join(root, 'generated/usage.ts')
    await writeFile(
      usage,
      `
        import type { InferSelect } from './schema/helpers.js'
        import type { EventActors, Events } from './schema/public/tables.js'
        import { getEvent, isGetEventPayload } from './runtime/events/GetEvent.js'
        import * as pg from '@pgsid/runtime/pg'
        import { settings as known } from '@pgsid/runtime'
        import {
          type GetEventParams,
          type GetEventRow,
        } from './types/events/GetEvent.js'

        declare function expectType<T>(value: T): void
        declare const db: Parameters<typeof getEvent>[0]
        declare const row: GetEventRow

        // An integer is its type's value, which its constructor makes; a bare number is not one.
        const one = pg.must(pg.int4(1)).value
        const params = { id: one } satisfies GetEventParams
        void getEvent(db, params)
        void getEvent(db, { id: pg.must(pg.int4(1)) })
        // @ts-expect-error a bare number is not an int4
        void getEvent(db, { id: 1 })
        expectType<pg.Jsonb<{ actor: number }>>(row.payload)
        const read = row.payload.value()
        if (read.ok) {
          expectType<{ actor: number }>(read.value)
          expectType<boolean>(isGetEventPayload(read.value))
        } else {
          expectType<Error>(read.error)
        }

        if (row.actor_id !== null) {
          expectType<string>(row.actor_name)
        } else {
          expectType<null>(row.actor_name)
        }

        declare const view: InferSelect<EventActors>
        expectType<pg.Int4>(view.id)
        expectType<pg.Jsonb<number> | null>(view.actor)
        if (view.actor_id !== null) {
          expectType<string>(view.actor_name)
        } else {
          expectType<null>(view.actor_name)
        }

        const utf8 = { serverEncoding: pg.must(known.serverEncoding('UTF8')) }
        const event: InferSelect<Events> = { id: one, payload: pg.must(pg.jsonb(utf8, { actor: 2 })) }
        void event
        // @ts-expect-error JSON Schema types reject the wrong property type.
        const invalidEvent: InferSelect<Events> = { id: one, payload: pg.must(pg.jsonb(utf8, { actor: 'two' })) }
        void invalidEvent
        // @ts-expect-error A JSON column holds a value of its type, not a plain document.
        const plainEvent: InferSelect<Events> = { id: one, payload: { actor: 2 } }
        void plainEvent
      `,
    )

    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    expect(strictestDiagnostics(await typescriptFiles(join(root, 'generated')))).toEqual([])
  })
  it('builds into a library whose emitted declarations a consumer compiles against', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-typescript-library-'))
    roots.push(root)
    await mkdir(join(root, 'queries'))
    await Promise.all([
      writeFile(
        join(root, 'pgsid.yaml'),
        `
        migrations: [{ tool: sql, paths: [schema.sql] }]
        types:
          jsonSchemas:
            Document: {schema: {type: object, properties: {id: {type: integer}}}}
        sql:
          paths: [queries/*.sql]
          typecheck: {plpgsql: false}
          codegen:
            typescript:
              mappings:
                column:
                  public.events.payload: {jsonSchema: Document}
              schema: {outDir: src/generated/schema}
              queries:
                out:
                  queries: {types: src/generated/types, runtime: src/generated/queries}
      `,
      ),
      writeFile(
        join(root, 'schema.sql'),
        `
        CREATE TYPE state AS ENUM ('ready', 'done');
        CREATE DOMAIN event_id AS bigint NOT NULL;
        CREATE TABLE events(id event_id PRIMARY KEY, state state NOT NULL, payload jsonb NOT NULL);
      `,
      ),
      writeFile(
        join(root, 'queries/events.sql'),
        `
        -- name: GetEvent :one
        SELECT id, state, payload FROM events WHERE id = @id;
      `,
      ),
      writeFile(join(root, 'package.json'), '{"type":"module"}\n'),
    ])
    const update = await buildProject({ baseDirectory: root })
    expect(update.state.diagnostics).toEqual([])

    const options = {
      strict: true,
      skipLibCheck: false,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      types: [],
    }
    const library = ts.createProgram(await typescriptFiles(join(root, 'src')), {
      ...options,
      declaration: true,
      rootDir: join(root, 'src'),
      outDir: join(root, 'dist'),
    })
    const emitted = library.emit()
    expect(ts.getPreEmitDiagnostics(library).concat(emitted.diagnostics)).toEqual([])

    // The consumer sees only what the build emitted.
    const consumer = join(root, 'consumer.ts')
    await writeFile(
      consumer,
      `
      import { getEvent, type GetEventRow } from './dist/generated/queries/events/GetEvent.js';
      declare const row: GetEventRow;
      export const state: 'ready' | 'done' = row.state;
      export const id: bigint = row.id;
      export const run = getEvent;
    `,
    )
    const consuming = ts.createProgram([consumer], { ...options, noEmit: true })
    expect(
      ts
        .getPreEmitDiagnostics(consuming)
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')),
    ).toEqual([])
  })

  it('compiles catalog types and recursive JSON schemas with query-only output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-typescript-query-only-'))
    roots.push(root)
    await mkdir(join(root, 'queries'))
    await Promise.all([
      writeFile(
        join(root, 'pgsid.yaml'),
        `
        migrations: [{ tool: sql, paths: [schema.sql] }]
        types:
          jsonSchemas:
            Document:
              schema:
                type: object
                required: [id]
                properties:
                  id: {type: integer}
                  next: {$ref: '#'}
                additionalProperties: false
        sql:
          paths: [queries/*.sql]
          typecheck: {plpgsql: false}
          codegen:
            typescript:
              mappings:
                column:
                  public.events.payload: {jsonSchema: Document}
              jsonSchemas: {types: generated/jsonschemas}
              queries:
                out:
                  queries: generated
      `,
      ),
      writeFile(
        join(root, 'schema.sql'),
        `
        CREATE TYPE state AS ENUM ('ready', 'done');
        CREATE DOMAIN event_id AS bigint NOT NULL;
        CREATE DOMAIN child_id AS event_id;
        CREATE TABLE events(id event_id PRIMARY KEY, child child_id, state state NOT NULL, payload jsonb NOT NULL);
      `,
      ),
      writeFile(
        join(root, 'queries/events.sql'),
        `
        -- name: GetEvent :one
        WITH selected AS (SELECT id, child, state, payload FROM events)
        SELECT id, child, state, payload, ARRAY[1, NULL]::int4[] AS numbers FROM selected;
      `,
      ),
    ])
    const update = await buildProject({ baseDirectory: root })
    expect(update.state.diagnostics).toEqual([])
    await writeFile(
      join(root, 'generated/usage.ts'),
      `
      import type {GetEventRow} from './events/GetEvent.js';
      import type {Document} from './jsonschemas/Document.js';
      import * as pg from '@pgsid/runtime/pg';
      declare const row: GetEventRow;
      // A domain over int8 is the runtime's int8 value with the domain's mark.
      export const id: pg.Domain<pg.Int8, 'public.event_id'> = row.id;
      export const child: pg.Domain<pg.Domain<pg.Int8, 'public.event_id'>, 'public.child_id'> | null = row.child;
      export const state: 'ready' | 'done' = row.state;
      export const numbers: GetEventRow['numbers'] = pg.must(pg.array(pg.int4Type, [1, null]));
      // @ts-expect-error An array is made by its constructor, not a list.
      export const bareNumbers: GetEventRow['numbers'] = [1, null];
      export const container: pg.Jsonb<Document> = row.payload;
      export const decoded: {readonly ok: true; readonly value: Document} | {readonly ok: false; readonly error: Error} = row.payload.value();
      export const read = row.payload.value();
      export const payload: Document | undefined = read.ok ? read.value : undefined;
      // @ts-expect-error A JSON column holds a value of its type, not a plain document.
      export const plainPayload: GetEventRow['payload'] = {id: 1};
      export const valid: Document = {id: 1, next: {id: 2, next: {id: 3}}};
      // @ts-expect-error Native domains remain branded in query-only output.
      export const invalidId: GetEventRow['id'] = 1n;
      // @ts-expect-error Enum values remain constrained in query-only output.
      export const invalidState: GetEventRow['state'] = 'missing';
      export const parent: GetEventRow['id'] | null = row.child;
      // @ts-expect-error A domain is not one of a domain over it.
      export const nested: NonNullable<GetEventRow['child']> = row.id;
      // @ts-expect-error Deep recursive schema values remain constrained.
      export const invalidPayload: Document = {id: 1, next: {id: 2, next: {id: 'bad'}}};
    `,
    )
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    expect(strictestDiagnostics(await typescriptFiles(join(root, 'generated')))).toEqual([])
  })
  it('executes separately generated validators and honors checking defaults, overrides, and output removal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-typescript-runtime-layout-'))
    roots.push(root)
    await mkdir(join(root, 'queries'))
    await Promise.all([
      writeFile(join(root, 'package.json'), '{"type":"module"}'),
      writeFile(
        join(root, 'schema.sql'),
        'CREATE TABLE events(id integer PRIMARY KEY, payload jsonb NOT NULL, audit jsonb NOT NULL);',
      ),
      writeFile(
        join(root, 'queries/events.sql'),
        '-- name: GetEvent :one\nSELECT id, payload, audit FROM events;\n-- name: ListEvents :many\nSELECT id, payload, audit FROM events;',
      ),
      writeFile(
        join(root, 'queries/reports.sql'),
        '-- name: GetReport :one\nSELECT id, payload, audit FROM events;',
      ),
    ])
    const configPath = join(root, 'pgsid.yaml')
    const configure = async (automatic: boolean, override: boolean) =>
      writeFile(
        configPath,
        `
      migrations: [{ tool: sql, paths: [schema.sql] }]
      types:
        jsonSchemas:
          Document:
            schema:
              type: object
              required: [actor]
              properties:
                actor:
                  type: object
                  required: [id]
                  properties:
                    id: {type: integer}
                  additionalProperties: false
                next: {$ref: '#'}
              additionalProperties: false
      sql:
        paths: [queries/*.sql]
        typecheck: {plpgsql: false}
        codegen:
          typescript:
            jsonSchemas:
              types: packages/types/jsonschemas
              runtime: ${automatic ? 'packages/validation' : '{outDir: packages/validation, validate: false}'}
            mappings:
              column:
                public.events.payload: {jsonSchema: Document, runtime: {validate: ${override}}}
                public.events.audit: {jsonSchema: Document}
            queries:
              out:
                queries: {types: packages/types/queries, runtime: backend/queries}
    `,
      )
    await configure(false, false)
    const runtime = new ProjectRuntime({ baseDirectory: root })
    try {
      for (const [automatic, override] of [
        [false, false],
        [true, false],
        [false, true],
      ]) {
        await configure(automatic!, override!)
        const update = await runtime.build()
        expect(update.state.diagnostics).toEqual([])
        const declarations = await typescriptFiles(join(root, 'packages/types'))
        // The shared types package declares types only: none of its modules runs any code.
        for (const path of declarations) {
          const emitted = ts.transpileModule(await readFile(path, 'utf8'), {
            compilerOptions: {
              module: ts.ModuleKind.ESNext,
              target: ts.ScriptTarget.ES2022,
              verbatimModuleSyntax: true,
              removeComments: true,
            },
          }).outputText
          expect([path, emitted.trim()]).toEqual([path, 'export {};'])
        }
        expect(strictestDiagnostics(declarations)).toEqual([])
        for (const path of [
          ...(await typescriptFiles(join(root, 'backend'))),
          ...(await typescriptFiles(join(root, 'packages/validation'))),
        ]) {
          const result = ts.transpileModule(await readFile(path, 'utf8'), {
            compilerOptions: {
              module: ts.ModuleKind.ESNext,
              target: ts.ScriptTarget.ES2022,
              verbatimModuleSyntax: true,
            },
          })
          await writeFile(path.replace(/\.ts$/u, '.js'), result.outputText)
        }
        const queryFile = await readFile(join(root, 'backend/queries/events/GetEvent.ts'), 'utf8')
        expect(queryFile).toContain('export const getEventSql')
        expect(queryFile).toContain('import type')
        if (automatic || override) {
          expect(queryFile).toContain('_jsonSchemas.isDocument(value)')
          expect(queryFile).toContain(
            '_jsonSchemas.jsonSchemaValidators["Document"][""].validate(value)',
          )
        }
        const runtimeFiles = [
          ...declarations,
          ...(await typescriptFiles(join(root, 'backend'))),
          ...(await typescriptFiles(join(root, 'packages/validation'))),
        ]
        expect(strictestDiagnostics(runtimeFiles)).toEqual([])
        const script = `
          import assert from 'node:assert/strict';
          import * as query from './backend/queries/events/GetEvent.js';
          import {listEvents} from './backend/queries/events/ListEvents.js';
          import * as reports from './backend/queries/reports/GetReport.js';
          import {QueryValidationError} from '@pgsid/runtime/queryable';
          import {isDocument, isDocumentActor, validateDocument, validateDocumentActor} from './packages/validation/Document.js';
          const {getEvent} = query;
          if (${automatic || override}) {
            assert.equal(query.QueryValidationError, QueryValidationError);
            assert.equal(reports.QueryValidationError, QueryValidationError);
          }
          const valid = {actor: {id: 1}, next: {actor: {id: 2}, next: {actor: {id: 3}}}};
          const invalid = {actor: {id: 1}, next: {actor: {id: 2}, next: {actor: {id: 'bad'}}}};
          assert.equal(isDocument(valid), true);
          assert.equal(isDocument(invalid), false);
          assert.equal(isDocumentActor({id: 1}), true);
          assert.equal(isDocumentActor({id: 'bad'}), false);
          assert.deepEqual(validateDocument(valid), {ok: true, value: valid});
          assert.deepEqual(validateDocument(invalid).error.issues.map(({path, keyword, expected, received}) => ({path, keyword, expected, received})), [{path: ['next', 'next', 'actor', 'id'], keyword: 'type', expected: 'integer', received: 'string'}]);
          assert.equal(validateDocumentActor({id: 'bad'}).ok, false);
          const check = async (payload, audit, rejectedColumn) => {
            const values = {payload, audit};
            const db = {queryText: async () => ({rows: [['1', JSON.stringify(payload), JSON.stringify(audit)]], rowCount: 1})};
            for (const [execute, name, many] of [[getEvent, 'GetEvent', false], [listEvents, 'ListEvents', true], [reports.getReport, 'GetReport', false]]) {
              // Reading the row never fails on a schema; reading the rejected column's value does.
              const result = await execute(db);
              assert.equal(result.ok, true);
              const row = many ? result.value[0] : result.value;
              assert.equal(row.id, 1);
              for (const column of ['payload', 'audit']) {
                assert.equal(row[column].toString(), JSON.stringify(values[column]));
                if (column !== rejectedColumn) {
                  assert.deepEqual(row[column].value(), {ok: true, value: values[column]});
                  continue;
                }
                const expectRejection = error => {
                  assert.ok(error instanceof QueryValidationError);
                  assert.equal(error.kind, 'validation');
                  assert.equal(error.name, 'QueryValidationError');
                  assert.equal(error.query, name);
                  assert.equal(error.column, rejectedColumn);
                  assert.deepEqual(error.issues[0].path, ['next', 'next', 'actor', 'id']);
                  assert.equal(error.issues[0].keyword, 'type');
                  assert.equal(error.issues[0].expected, 'integer');
                  assert.equal(error.issues[0].received, 'string');
                  assert.match(error.message, /next.next.actor.id/);
                  return true;
                };
                const read = row[column].value();
                assert.equal(read.ok, false);
                expectRejection(read.error);
              }
            }
          };
          await check(valid, valid, false);
          // A row of other columns than the query's is output its decoders cannot read.
          await assert.rejects(getEvent({queryText: async () => ({rows: [['1', '{}']], rowCount: 1})}), /The server returned 2 columns where the query returns 3/);
          await check(invalid, valid, ${override ? "'payload'" : 'false'});
          await check(valid, invalid, ${automatic ? "'audit'" : 'false'});
        `
        await writeFile(join(root, 'check.mjs'), script)
        const result = await promisify(execFile)(process.execPath, ['check.mjs'], { cwd: root })
        expect(result.stderr).toBe('')
      }
      const original = await readFile(configPath, 'utf8')
      await writeFile(
        configPath,
        original
          .replace('runtime: {outDir: packages/validation, validate: false}', '')
          .replace('runtime: {validate: true}', 'runtime: {validate: false}')
          .replace(', runtime: backend/queries', ''),
      )
      const removed = await runtime.build()
      expect(removed.state.diagnostics).toEqual([])
      expect(
        removed.events.some(
          (event) => event.kind === 'artifact-removed' && event.artifact.kind === 'runtime',
        ),
      ).toBe(true)
      // The runtime directories are no output directories any more, so nothing in them is removed.
      expect(removed.outputs).toEqual({ removed: [] })
      await expect(
        access(join(root, 'backend/queries/events/GetEvent.ts')),
      ).resolves.toBeUndefined()
      await expect(access(join(root, 'packages/validation/Document.ts'))).resolves.toBeUndefined()
      await expect(
        access(join(root, 'packages/types/queries/events/GetEvent.ts')),
      ).resolves.toBeUndefined()
    } finally {
      await runtime.close()
    }
  })
})

const typescriptFiles = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = join(directory, entry.name)
      return entry.isDirectory()
        ? typescriptFiles(path)
        : Promise.resolve(entry.name.endsWith('.ts') ? [path] : [])
    }),
  )
  return nested.flat().sort()
}

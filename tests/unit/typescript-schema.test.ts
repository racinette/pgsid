import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { loadJsonSchemaDocuments } from '../../src/codegen/shared/json-schema-loader.js'
import { renderTypescriptSchemaArtifacts } from '../../src/codegen/typescript/schema.js'
import { parseConfigString } from '../../src/config/loader.js'
import { buildNullabilityCatalog } from '../../src/query/catalog-adapter.js'
import { analyzeSchemaRelations } from '../../src/schema-analysis.js'

describe('renderTypescriptSchemaArtifacts', () => {
  let pg: PGlite

  beforeAll(async () => {
    pg = await PGlite.create()
    await pg.exec(`
      CREATE SCHEMA billing;
      CREATE TYPE public.event_state AS ENUM ('ready', 'in-progress');
      CREATE DOMAIN public.event_id AS bigint NOT NULL CHECK (VALUE > 0);
      CREATE DOMAIN public.default_event_id AS public.event_id DEFAULT 1;
      CREATE DOMAIN billing.invoice_id AS uuid;
      CREATE TABLE public.events (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        external_id public.event_id,
        default_id public.default_event_id,
        state public.event_state NOT NULL DEFAULT 'ready',
        payload jsonb,
        label text NOT NULL,
        normalized text GENERATED ALWAYS AS (lower(label)) STORED,
        invoice_ids billing.invoice_id[]
      );
      CREATE VIEW public.event_labels AS SELECT id, label FROM public.events;
      CREATE VIEW public.event_kinds AS SELECT payload->'kind' AS kind FROM public.events;
      CREATE VIEW public.event_nothings AS SELECT NULL::text AS nothing;
      CREATE MATERIALIZED VIEW public.event_snapshot AS SELECT label FROM public.events;
    `)
  })

  afterAll(async () => {
    if (!pg.closed) await pg.close()
  })

  it('reports a PostgreSQL schema whose directory is the JSON Schema types directory', async () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [migrations/*.sql] }]
      types:
        jsonSchemas:
          EventPayload: { schema: { type: object } }
      sql:
        codegen:
          typescript:
            mappings:
              column:
                public.events.payload: { jsonSchema: EventPayload }
            schema: { outDir: generated }
    `)
    const catalog = await snapshotCatalog(pg)
    const colliding = {
      ...catalog,
      enums: [...catalog.enums, { schema: 'jsonschemas', name: 'mood', values: ['ok'] }],
    }
    const schemas = await loadJsonSchemaDocuments(config)
    expect(renderTypescriptSchemaArtifacts(catalog, config, schemas, '/generated')).toMatchObject({
      diagnostics: [],
    })
    expect(renderTypescriptSchemaArtifacts(colliding, config, schemas, '/generated')).toEqual({
      artifacts: [],
      diagnostics: [
        {
          code: 'generated-name-collision',
          severity: 'error',
          message:
            'Database schema "jsonschemas" and the JSON Schema types both generate /generated/jsonschemas; set sql.codegen.typescript.jsonSchemas.types',
        },
      ],
    })
    expect(
      renderTypescriptSchemaArtifacts(colliding, config, schemas, '/generated', {
        jsonSchemasDirectory: '/types',
      }).diagnostics,
    ).toEqual([])
  })

  it('emits helpers, relation operations, enums, domains, and barrels from the catalog', async () => {
    const config = parseConfigString(`
      migrations: [{ tool: sql, paths: [migrations/*.sql] }]
      types:
        jsonSchemas:
          EventPayload:
            schema:
              type: object
              required: [kind]
              properties:
                kind: { type: string }
              additionalProperties: false
      sql:
        analysis:
          nullability:
            materializedViews:
              default: conservative
        codegen:
          typescript:
            brands: [__brand, __pgType]
            mappings:
              column:
                public.events.payload:
                  jsonSchema: EventPayload
            schema:
              outDir: generated
    `)
    const catalog = await snapshotCatalog(pg)
    const schemas = await loadJsonSchemaDocuments(config)
    const analysisCatalog = await buildNullabilityCatalog(catalog)
    const relations = await analyzeSchemaRelations(catalog, analysisCatalog, {
      materializedViews: config.sql.analysis.nullability.materializedViews,
    })
    const result = renderTypescriptSchemaArtifacts(catalog, config, schemas, '/generated', {
      relations,
    })

    expect(result.diagnostics).toEqual([])
    const artifacts = Object.fromEntries(
      result.artifacts.map((artifact) => [artifact.path, artifact.content]),
    )
    // The int8 domain CHECK compiles through the Rust evaluator every schema shares, so its
    // translated modules ship once, in the support directory.
    expect(Object.keys(artifacts)).toEqual([
      '/generated/helpers.ts',
      '/generated/jsonschemas/EventPayload.ts',
      '/generated/jsonschemas/index.ts',
      '/generated/billing/domains.ts',
      '/generated/billing/index.ts',
      '/generated/public/tables.ts',
      '/generated/public/enums.ts',
      '/generated/public/domains.ts',
      '/generated/public/checks.ts',
      '/generated/public/index.ts',
      '/generated/pgsid/check-runtime.ts',
      '/generated/pgsid/evaluator/checks.ts',
      '/generated/pgsid/evaluator/pg_catalog/operations.ts',
      '/generated/pgsid/evaluator/checkruntime/runtime.ts',
      '/generated/pgsid/evaluator/langruntime/runtime.ts',
    ])
    expect(artifacts['/generated/helpers.ts']).toContain('export type InferInsert')
    expect(artifacts['/generated/public/enums.ts']).toContain(
      'export type EventState = "ready" | "in-progress";',
    )
    expect(artifacts['/generated/public/domains.ts']).toContain(
      'readonly "__brand": "public.event_id";',
    )
    expect(artifacts['/generated/public/domains.ts']).toContain(
      'readonly "__pgType": "public.event_id";',
    )
    expect(artifacts['/generated/public/domains.ts']).toContain(
      'export type DefaultEventId = bigint &',
    )
    const checks = artifacts['/generated/public/checks.ts']!
    expect(checks).toContain('evaluatePublicEventIdDomainChecks')
    // The input helpers the checks read through are the support directory's, those they reach
    // alone.
    const helpers = artifacts['/generated/pgsid/check-runtime.ts']!
    expect(checks).not.toContain('function checkInput')
    expect(helpers).toContain('function checkInputInt8(')
    expect(helpers).not.toContain('function checkInputBoolean(')
    expect(helpers).not.toContain('function checkInputFloat(')
    const tables = artifacts['/generated/public/tables.ts']!
    expect(tables).toContain('export type Events = helpers.TableTypes<')
    // The JSON helper types are the helpers module's, exported once, which the index's wholesale
    // re-exports of the schema's types modules then never export twice.
    expect(tables).toContain('import type { _PgsidJsonValue, _PgsidJson } from "../helpers.js";')
    expect(tables).not.toContain('interface _PgsidJson')
    expect(artifacts['/generated/helpers.ts']).toContain(
      'export interface _PgsidJson<T = _PgsidJsonValue> { readonly text: string; value(): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: globalThis.Error } }',
    )
    expect(tables).toContain(
      '"payload"?: _PgsidJson<import("../jsonschemas/index.js").EventPayload> | null;',
    )
    expect(tables).toContain('"label": string;')
    expect(tables.match(/"external_id": import\("\.\/domains\.js"\)\.EventId;/gu)).toHaveLength(2)
    expect(tables).toContain('"default_id"?: import("./domains.js").DefaultEventId;')
    expect(tables).toContain('"state"?: import("./enums.js").EventState;')
    expect(tables).toContain(
      '"invoice_ids"?: (import("../billing/domains.js").InvoiceId | null)[] | null;',
    )
    expect(tables.match(/"normalized"/gu)).toHaveLength(1)
    expect(tables.match(/"id"/gu)).toHaveLength(2)
    expect(tables).toContain('export type EventLabels = helpers.TableTypes<')
    expect(tables.replace(/\s+/gu, ' ')).toContain(
      'export type EventLabels = helpers.TableTypes<{ "id": bigint; "label": string; }, never, never>;',
    )
    expect(tables.replace(/\s+/gu, ' ')).toContain(
      'export type EventKinds = helpers.TableTypes<{ "kind": _PgsidJson<string> | null; }, never, never>;',
    )
    expect(tables.replace(/\s+/gu, ' ')).toContain(
      'export type EventSnapshot = helpers.TableTypes<{ "label": string | null; }, never, never>;',
    )
    expect(tables.replace(/\s+/gu, ' ')).toContain(
      'export type EventNothings = helpers.TableTypes<{ "nothing": null; }, never, never>;',
    )
    expect(tables.replace(/\s+/gu, ' ')).toContain('}, never, never>;')
    for (const source of Object.values(artifacts)) expectSyntax(source)
  })
})

const expectSyntax = (source: string): void => {
  const result = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  })
  expect(result.diagnostics).toEqual([])
}

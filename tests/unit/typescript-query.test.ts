import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { renderTypescriptQueryArtifacts } from '../../src/codegen/typescript/query.js'
import { parseConfigString } from '../../src/config/loader.js'
import type { JsonSchemaDocument } from '../../src/config/schema.js'
import type { QueryAnalysisItem } from '../../src/query-analysis.js'
import type { QueryCommand, QueryParameter } from '../../src/query-file.js'
import type { OutputValueLineage } from '../../src/query/value-lineage.js'

const parameter = (name: string, index: number): QueryParameter => ({
  name,
  index,
  occurrences: [],
})

const analysis = (options: {
  name?: string
  command?: QueryCommand
  sql?: string
  columns: string[]
  columnTypes: string[]
  parameterTypes?: string[]
  parameters?: QueryParameter[]
  notNull?: boolean[]
  paramNotNull?: boolean[]
  rejectionSets?: number[][]
  presenceGroups?: { columns: number[]; discriminants: number[] }[]
  lineage?: OutputValueLineage[]
}): QueryAnalysisItem => {
  const name = options.name ?? 'GetEvent'
  const parameters = options.parameters ?? []
  return {
    query: {
      id: `queries.sql#${name}`,
      path: 'queries.sql',
      name,
      routes: [],
      analysisHash: name,
      semanticHash: name,
      definition: {
        name,
        command: options.command ?? 'one',
        hash: name,
        sql: options.sql ?? 'SELECT 1',
        stmt: {} as never,
        parameters,
        replacements: [],
        dimensions: { parameters: new Map(), columns: new Map() },
        annotationStart: 0,
        annotationEnd: 0,
        sourceStart: 0,
        sourceEnd: 1,
      },
    },
    description: {
      columns: options.columns,
      columnTypes: options.columnTypes,
      params: options.parameterTypes?.length ?? 0,
      parameterTypes: options.parameterTypes ?? [],
    },
    contract: {
      outputs: options.columns.map((name, index) => ({
        name,
        notNull: options.notNull?.[index] ?? false,
      })),
      params: (options.parameterTypes ?? []).map((_, index) => ({
        number: index + 1,
        notNull: options.paramNotNull?.[index] ?? false,
      })),
      paramRejectionSets: options.rejectionSets ?? [],
      outputPresenceGroups: options.presenceGroups ?? [],
      alwaysRaises: false,
    },
    contractGate: { kind: 'agreed' },
    rawLineage: options.lineage ?? null,
    lineageGate: options.lineage ? { kind: 'agreed' } : null,
    dependencies: [],
    diagnostics: [],
    cacheKey: name,
    resultHash: name,
  }
}

const config = parseConfigString(`
  migrations: [{ tool: sql, paths: [migrations/*.sql] }]
  types:
    jsonSchemas:
      EventPayload:
        schema:
          type: object
          required: [actor]
          properties:
            actor: { type: integer, minimum: 1 }
          additionalProperties: false
  sql:
    codegen:
      typescript:
        mappings:
          column:
            public.events.payload:
              jsonSchema: EventPayload
        jsonSchemas:
          runtime: {outDir: generated/validation, validate: true}
`)

const eventPayloadSchema: JsonSchemaDocument = {
  type: 'object',
  required: ['actor'],
  properties: { actor: { type: 'integer', minimum: 1 } },
  additionalProperties: false,
}

const column = (name: string, type: string) => ({
  kind: 'column' as const,
  column: { schema: 'public', relation: 'events', column: name },
  resolvedType: type,
})

describe('renderTypescriptQueryArtifacts', () => {
  it('takes readonly array parameters and types a row without columns as an empty record', () => {
    const rendered = renderTypescriptQueryArtifacts(
      [
        analysis({
          name: 'Touch',
          command: 'exec',
          sql: 'UPDATE events SET id = id WHERE id = any($1)',
          columns: [],
          columnTypes: [],
          parameterTypes: ['bigint[]'],
          parameters: [parameter('ids', 1)],
        }),
      ],
      config,
      {},
      { typesModuleSpecifier: './queries.js' },
    )
    expect(rendered.diagnostics).toEqual([])
    const types = compact(rendered.types!)
    expect(types).toContain(
      'export type TouchParams = { "ids": readonly (_PgsidPg.Int8 | null)[] | null; };',
    )
    expect(types).toContain('export type TouchRow = Record<string, never>;')
  })

  it('renders mappings, JSON Schema paths, validators, named parameters, and a one-row wrapper', () => {
    const payload = column('payload', 'jsonb')
    const lineage: OutputValueLineage[] = [
      { name: 'id', value: column('id', 'bigint') },
      {
        name: 'actor',
        value: {
          kind: 'transform',
          operation: {
            kind: 'operator',
            operator: { name: '->' },
            resolution: {
              schema: 'pg_catalog',
              name: '->',
              leftType: 'jsonb',
              rightType: 'text',
              resultType: 'jsonb',
            },
          },
          inputs: [payload, { kind: 'literal', value: 'actor', resolvedType: 'text' }],
          resolvedType: 'jsonb',
        },
      },
    ]
    const rendered = renderTypescriptQueryArtifacts(
      [
        analysis({
          sql: "SELECT id, payload->'actor' AS actor FROM events WHERE id = $1",
          columns: ['id', 'actor'],
          columnTypes: ['bigint', 'jsonb'],
          parameterTypes: ['bigint'],
          parameters: [parameter('id', 1)],
          notNull: [true, false],
          paramNotNull: [true],
          lineage,
        }),
      ],
      config,
      { EventPayload: eventPayloadSchema },
      { typesModuleSpecifier: './queries.js' },
    )

    expect(rendered.diagnostics).toEqual([])
    const types = compact(rendered.types!)
    const runtime = compact(rendered.runtime!)
    expect(types).toContain(
      'export type GetEventParams = { "id": _PgsidPg.Int8 | _PgsidPg.Typed<"int8", _PgsidPg.Int8>; };',
    )
    expect(types).toContain(
      'import type { PgsidJson as _PgsidJson } from "@pgsid/runtime/queryable";',
    )
    expect(types).toContain(
      'export type GetEventRow = { "id": _PgsidPg.Int8; "actor": _PgsidJson<number> | null; };',
    )
    expect(runtime).toContain('export function isGetEventActor(value: unknown): value is ')
    expect(runtime).toContain('export function validateGetEventActor(value: unknown)')
    expect(types).not.toContain('SELECT')
    expect(types).not.toContain('export function')
    expect(types).not.toContain('export const')
    expect(runtime).toContain(
      'export async function getEvent(db: pgsid.Connection, params: GetEventParams)',
    )
    expect(runtime).toContain(
      'pgsid.queryRows<readonly [ string | null, string | null ]>(db, getEventSql, [_pgsidCodecs.encodeInt8(_pgsidCodecs.plainValue(params["id"]), "id")], 2)',
    )
    expect(runtime).toContain(
      'const row = { "id": _pgsidCodecs.decodeInt8(values[0]), "actor": _pgsidCodecs.decodeJson(values[1]) };',
    )
    // The schema is checked when the column's value is read, not when the row is.
    expect(runtime).toContain(
      'row["actor"] = _pgsidCodecs.checkedJson(row["actor"], (value: unknown) => isGetEventActor(value) ? null : new pgsid.QueryValidationError("GetEvent", "actor", validateGetEventActor(value).issues));',
    )
    expect(runtime).not.toContain('if (!isGetEventActor(')
    // The codecs are the runtime package's, which the module declares none of.
    expect(runtime).not.toContain('function checkedJson(')

    for (const source of [rendered.types!, rendered.runtime!]) {
      expect(
        ts.transpileModule(source, {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
          reportDiagnostics: true,
        }).diagnostics,
      ).toEqual([])
    }
  })

  it('disambiguates actual normalized-column and cross-query validator collisions', () => {
    const columns = ['actor_id', 'actorId', 'actorId2']
    const rendered = renderTypescriptQueryArtifacts(
      [
        analysis({
          columns,
          columnTypes: columns.map(() => 'jsonb'),
          lineage: columns.map((name) => ({ name, value: column('payload', 'jsonb') })),
        }),
        analysis({
          name: 'GetEventActor',
          columns: ['id'],
          columnTypes: ['jsonb'],
          lineage: [{ name: 'id', value: column('payload', 'jsonb') }],
        }),
        analysis({ name: 'ValidateGetEventActorId', columns: ['id'], columnTypes: ['integer'] }),
      ],
      config,
      { EventPayload: eventPayloadSchema },
    )
    expect(rendered.diagnostics).toEqual([])
    const file = ts.createSourceFile(
      'queries.ts',
      rendered.runtime!,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    )
    const names = file.statements
      .filter(ts.isFunctionDeclaration)
      .map((declaration) => declaration.name!.text)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toContain('isGetEventActorId2')
    expect(names).toContain('validateGetEventActorId2')
    const reordered = renderTypescriptQueryArtifacts(
      [
        analysis({
          columns: ['state', 'payload'],
          columnTypes: ['text', 'jsonb'],
          lineage: [
            { name: 'state', value: column('state', 'text') },
            { name: 'payload', value: column('payload', 'jsonb') },
          ],
        }),
        analysis({
          name: 'Other',
          columns: ['payload', 'state'],
          columnTypes: ['jsonb', 'text'],
          lineage: [
            { name: 'payload', value: column('payload', 'jsonb') },
            { name: 'state', value: column('state', 'text') },
          ],
        }),
      ],
      config,
      { EventPayload: eventPayloadSchema },
    )
    expect(reordered.runtime).toContain('function isGetEventPayload(')
    expect(reordered.runtime).toContain('function isOtherPayload(')
  })

  it('factors parameter rejection sets and optional output groups', () => {
    const rendered = renderTypescriptQueryArtifacts(
      [
        analysis({
          name: 'Grouped',
          command: 'many',
          columns: ['root', 'child_id', 'child_note'],
          columnTypes: ['int4', 'int4', 'text'],
          parameterTypes: ['text', 'text'],
          parameters: [parameter('left', 1), parameter('right', 2)],
          notNull: [true, false, false],
          rejectionSets: [[1, 2]],
          presenceGroups: [{ columns: [1, 2], discriminants: [1] }],
        }),
      ],
      config,
      { EventPayload: eventPayloadSchema },
    )

    const types = compact(rendered.types!)
    expect(types).toContain('export type GroupedParams =')
    expect(types).toContain(
      `"left": string | _PgsidPg.Typed<"text", string>; "right": string | _PgsidPg.Typed<"text", string> | null | _PgsidPg.Typed<"text", null>;`,
    )
    expect(types).toContain(
      `"left": string | _PgsidPg.Typed<"text", string> | null | _PgsidPg.Typed<"text", null>; "right": string | _PgsidPg.Typed<"text", string>;`,
    )
    expect(types).toContain('export type GroupedRow =')
    expect(types).toContain('"child_id": _PgsidPg.Int4; "child_note": string | null;')
    expect(types).toContain('"child_id": null; "child_note": null;')
    expect(compact(rendered.runtime!)).toContain(
      'Promise<pgsid.Result<GroupedRow[], pgsid.QueryError>>',
    )
  })

  it('refuses duplicate result names and generated identifier collisions', () => {
    const duplicate = renderTypescriptQueryArtifacts(
      [analysis({ columns: ['id', 'id'], columnTypes: ['int4', 'int4'] })],
      config,
      {},
    )
    expect(duplicate.types).toBeNull()
    expect(duplicate.diagnostics[0]?.code).toBe('duplicate-output-name')

    const collision = renderTypescriptQueryArtifacts(
      [
        analysis({ name: 'Get_Event', columns: ['id'], columnTypes: ['int4'] }),
        analysis({ name: 'GetEvent', columns: ['id'], columnTypes: ['int4'] }),
      ],
      config,
      {},
    )
    expect(collision.runtime).toBeNull()
    expect(collision.diagnostics[0]?.code).toBe('generated-name-collision')
  })

  it('renders positional parameters and execution result commands', () => {
    const rendered = renderTypescriptQueryArtifacts(
      [
        analysis({
          name: 'DeleteOld',
          command: 'execrows',
          columns: [],
          columnTypes: [],
          parameterTypes: ['timestamp', 'text'],
          paramNotNull: [false, false],
          rejectionSets: [[1, 2]],
        }),
      ],
      config,
      {},
    )

    const types = compact(rendered.types!)
    const runtime = compact(rendered.runtime!)
    expect(types).toContain(
      'readonly [ { readonly localMicroseconds: bigint; } | { readonly infinity: 1 | -1; }, string | _PgsidPg.Typed<"text", string> | null | _PgsidPg.Typed<"text", null> ]',
    )
    expect(types).toContain(
      'readonly [ { readonly localMicroseconds: bigint; } | { readonly infinity: 1 | -1; } | null, string | _PgsidPg.Typed<"text", string> ]',
    )
    expect(runtime).toContain('db: pgsid.Connection, ...params: DeleteOldParams')
    expect(runtime).toContain('return { ok: true, value: result.value.rowCount ?? 0 }')
  })
})

const compact = (source: string): string => source.replace(/\s+/gu, ' ').trim()

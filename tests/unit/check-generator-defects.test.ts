import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { checkTypescriptArtifacts } from '../../src/codegen/shared/check-rust-transpile.js'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot, TableInfo } from '../../src/catalog/types.js'
import { parseConfigString } from '../../src/config/loader.js'
import { renderGoSchemaCheckArtifacts } from '../../src/codegen/go/sql/catalog-checks.js'
import { createGoTypeContext } from '../../src/codegen/go/type-mapping.js'
import { renderRustSchemaArtifacts } from '../../src/codegen/rust/schema.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'

// The CHECK generators ask which runtime value type holds a type's values, and the Rust and Go
// ones which public type a value has. A type without one is a value the generated code does not
// read; any other failure on the way is a defect, which fails the generation instead of leaving
// the check unsupported. A defect is injected for one spelled type at a time.
const injected = vi.hoisted(() => ({
  defect: new Error('defect while finding a type'),
  valueType: new Set<string>(),
  rustType: new Set<string>(),
  goType: new Set<string>(),
}))

vi.mock('../../src/codegen/shared/check-rust-value-types.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../src/codegen/shared/check-rust-value-types.js')>()
  return {
    ...original,
    checkRustValueTypeOrNull: (type: string) => {
      if (injected.valueType.has(type)) throw injected.defect
      return original.checkRustValueTypeOrNull(type)
    },
  }
})
vi.mock('../../src/codegen/rust/type-mapping.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/rust/type-mapping.js')>()
  return {
    ...original,
    resolveRustType: (type: string, ...rest: unknown[]) => {
      if (injected.rustType.has(type)) throw injected.defect
      return (original.resolveRustType as (...args: unknown[]) => unknown)(type, ...rest)
    },
  }
})
vi.mock('../../src/codegen/go/type-mapping.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/codegen/go/type-mapping.js')>()
  return {
    ...original,
    resolveGoPgType: (type: string, ...rest: unknown[]) => {
      if (injected.goType.has(type)) throw injected.defect
      return (original.resolveGoPgType as (...args: unknown[]) => unknown)(type, ...rest)
    },
  }
})

let pg: PGlite
let catalog: CatalogSnapshot

beforeAll(async () => {
  pg = await PGlite.create()
  await pg.exec(`
    CREATE TYPE floatrange AS RANGE (subtype = float8);
    CREATE TABLE shapes (pts point[] CONSTRAINT few CHECK (cardinality(pts) < 3));
    CREATE TABLE blobs (bytes bytea CONSTRAINT given CHECK (bytes IS NOT NULL));
    CREATE TABLE spans (span floatrange CONSTRAINT filled CHECK (NOT isempty(span)));
  `)
  catalog = await snapshotCatalog(pg)
}, 60_000)

afterAll(async () => {
  await pg.close()
})

const table = (name: string): TableInfo => catalog.tables.find((item) => item.name === name)!
const config = parseConfigString(
  'migrations: [{ tool: sql, paths: [schema.sql] }]\nsql:\n  codegen:\n    go: { schema: { outDir: go } }\n    rust: { schema: { outDir: src/db } }\n',
)
const typescript = (name: string) =>
  renderTypescriptSchemaCheckArtifacts([table(name)], catalog.domains, catalog.domains, {
    typedInputs: true,
    compositeTypeGraph: catalog.compositeTypeGraph,
    rangeTypes: catalog.rangeTypes,
    enums: catalog.enums,
  }).checks
const go = (name: string, typed: boolean) =>
  renderGoSchemaCheckArtifacts(
    [table(name)],
    'public',
    catalog.domains,
    [],
    catalog,
    config,
    typed ? createGoTypeContext('example.com/defects', config, catalog, 'public') : undefined,
    'example.com/defects/public',
  ).checks
const rust = () =>
  renderRustSchemaArtifacts(catalog, 'src/db', config)
    .map((artifact) => artifact.content)
    .join('\n')

const withDefect = (set: Set<string>, type: string, generate: () => unknown) => () => {
  set.add(type)
  try {
    return generate()
  } finally {
    set.delete(type)
  }
}

describe('the CHECK generators', () => {
  it('read the values the defects are injected into', () => {
    expect(typescript('shapes')).toContain('checkRustPublicArray(')
    expect(typescript('blobs')).toContain('checkRustNullnessOf(')
    expect(go('shapes', true)).toContain('checkPublicArray(')
    expect(go('blobs', true)).toContain('checkRustNullnessRead(')
    expect(rust()).not.toContain('Rust CHECK evaluation does not read values')
  })

  it('fail on a defect met finding the runtime type of a part or a NULL test', () => {
    for (const [type, generate] of [
      ['pg_catalog.point', () => typescript('shapes')],
      ['pg_catalog.bytea', () => typescript('blobs')],
      ['pg_catalog.point', () => go('shapes', true)],
      ['pg_catalog.bytea', () => go('blobs', true)],
      ['pg_catalog.point', rust],
    ] as const)
      expect(withDefect(injected.valueType, type, generate), type).toThrow(injected.defect)
  })

  it('fail on a defect met finding the public type of a part in Rust', () => {
    expect(withDefect(injected.rustType, 'public.floatrange', rust)).toThrow(injected.defect)
  })

  it('leave a range in the runtime value a Go file without the value package cannot name, and fail on any other failure naming it', () => {
    // Without a type context the public range type names the value package.
    expect(go('spans', false)).toContain('pgsid.CheckValue[checkruntime.RangeValue]')
    expect(withDefect(injected.goType, 'public.floatrange', () => go('spans', false))).toThrow(
      injected.defect,
    )
  })

  it('leave bytes past the engine’s longest string to the database in TypeScript, and fail on any other failure reading them', async () => {
    const bundle = renderTypescriptSchemaCheckArtifacts([table('blobs')], [], [], {
      typedInputs: true,
    })
    const root = await mkdtemp(join(tmpdir(), 'pgsid-check-defects-'))
    try {
      await writeFile(join(root, 'checks.ts'), bundle.checks)
      for (const artifact of checkTypescriptArtifacts(bundle.rustFiles!)) {
        const path = join(root, 'checks-rust', artifact.path)
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, artifact.content)
      }
      const checks = (await import(join(root, 'checks.ts'))) as {
        evaluatePublicBlobsChecks(row: object): unknown
      }
      // The bytes' hex digits are joined into one string, which the engine may refuse to hold.
      const joinStrings = Array.prototype.join
      const evaluate = (failure: Error) => {
        Array.prototype.join = function (this: unknown[], separator?: string) {
          if (separator === '' && this.every((item) => typeof item === 'string')) throw failure
          return joinStrings.call(this, separator)
        }
        try {
          return checks.evaluatePublicBlobsChecks({ bytes: new Uint8Array([1]) })
        } finally {
          Array.prototype.join = joinStrings
        }
      }
      expect(evaluate(new RangeError('Invalid string length'))).toMatchObject({
        ok: true,
        value: [{ constraint: 'given', result: { ok: false, error: { kind: 'database' } } }],
      })
      expect(() => evaluate(injected.defect)).toThrow(injected.defect)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

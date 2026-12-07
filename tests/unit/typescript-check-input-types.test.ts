import { afterAll, beforeAll, expect, it } from 'vitest'
import ts from 'typescript'
import { PGlite } from '@electric-sql/pglite'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot } from '../../src/catalog/types.js'
import { renderTypescriptSchemaCheckArtifacts } from '../../src/codegen/typescript/sql/catalog-checks.js'

// The TypeScript CHECK API takes every input as its public value: no input's declared type is the
// evaluator's own value form, so a value of that form is one its type rules out, a type error
// rather than an input to read. Checked for every built-in type a column can have, as a column,
// as a domain's base and inside an array.
let pg: PGlite
let catalog: CatalogSnapshot
let types: string[]

beforeAll(async () => {
  pg = await PGlite.create()
  types = (
    await pg.query<{ name: string }>(
      `SELECT format_type(oid, NULL) AS name FROM pg_type
       WHERE typnamespace = 'pg_catalog'::regnamespace AND typtype IN ('b', 'r', 'm')
         AND typcategory <> 'A' AND typarray <> 0 AND typisdefined
       ORDER BY oid`,
    )
  ).rows.map((row) => row.name)
  const columns = types.flatMap((type, index) => [`c${index} ${type}`, `a${index} ${type}[]`])
  const checks = types.flatMap((_, index) => [
    `CONSTRAINT k${index} CHECK (c${index} IS NULL OR c${index}::text <> '')`,
    `CONSTRAINT l${index} CHECK (cardinality(a${index}) < 3)`,
  ])
  await pg.exec(`
    CREATE TYPE pair AS (n integer, label text);
    ${types.map((type, index) => `CREATE DOMAIN d${index} AS ${type} CHECK (VALUE IS NOT NULL);`).join('\n')}
    CREATE TABLE every_type (${[...columns, 'p pair', ...checks, 'CONSTRAINT pk CHECK ((p).n > 0)'].join(', ')});
    CREATE TABLE every_domain (${[
      ...types.map((_, index) => `e${index} d${index}`),
      ...types.map(
        (_, index) => `CONSTRAINT m${index} CHECK (e${index} IS NULL OR e${index}::text <> '')`,
      ),
    ].join(', ')});
  `)
  catalog = await snapshotCatalog(pg)
}, 120_000)

afterAll(async () => {
  await pg.close()
})

it("declares no CHECK input in the evaluator's own value form", () => {
  const { checks } = renderTypescriptSchemaCheckArtifacts(
    catalog.tables,
    catalog.domains,
    catalog.domains,
    {
      typedInputs: true,
      compositeTypeGraph: catalog.compositeTypeGraph,
      rangeTypes: catalog.rangeTypes,
      enums: catalog.enums,
    },
  )
  const file = ts.createSourceFile('checks.ts', checks, ts.ScriptTarget.ES2022, true)
  const inputs: string[] = []
  const evaluatorForms: string[] = []
  const visit = (node: ts.Node, input: string | undefined): void => {
    if (
      input &&
      ts.isTypeReferenceNode(node) &&
      ts.isQualifiedName(node.typeName) &&
      ts.isIdentifier(node.typeName.left) &&
      node.typeName.left.text === '_checkRust'
    )
      evaluatorForms.push(`${input}: ${node.getText(file)}`)
    ts.forEachChild(node, (child) => visit(child, input))
  }
  for (const statement of file.statements)
    if (ts.isTypeAliasDeclaration(statement) && statement.name.text.endsWith('CheckInput')) {
      inputs.push(statement.name.text)
      visit(statement.type, statement.name.text)
    }
  // Both tables and every domain have an input type.
  expect(inputs).toContain('PublicEveryTypeCheckInput')
  expect(inputs).toContain('PublicEveryDomainCheckInput')
  expect(inputs.length).toBeGreaterThan(types.length)
  expect(evaluatorForms).toEqual([])
})

import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { checkRustAsset } from '../../src/codegen/shared/check-rust-assets.js'
import {
  assembleCheckRust,
  prepareCheckRust,
  prepareCheckRustGroupParts,
} from '../../src/codegen/shared/check-rust-source.js'
import { checkValueOptions } from '../../src/codegen/shared/check-rust-transpile.js'
import { combineCheckRustParts } from '../../src/codegen/typescript/sql/check-rust-parts.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import {
  transpileGo,
  transpileGoDocument,
} from '../../tools/check-transpiler/typescript/go-wasm.js'
import { parseRust } from '../../tools/check-transpiler/typescript/rust-wasm.js'

it('assembles a group from the evaluators it printed as from its items printed anew', async () => {
  const pg = await PGlite.create()
  try {
    await pg.exec(`CREATE TABLE gate (
      amount int4,
      note text,
      CONSTRAINT positive CHECK (amount > 0),
      CONSTRAINT path CHECK (note::jsonb @? '$.a'),
      CONSTRAINT short CHECK (length(note) < amount)
    )`)
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'gate')!
    const checks = table.constraints
      .filter((constraint) => constraint.type === 'check')
      .map((constraint) => ({
        identity: {
          schema: table.schema,
          kind: 'table' as const,
          owner: table.name,
          constraint: constraint.name,
        },
        expression: lowerTableCheck(table, constraint, catalog.enums, catalog.domains)!.expression,
      }))
    expect(checks).toHaveLength(3)
    const { group, parts } = prepareCheckRustGroupParts(checks)
    expect(group.checks.map((check) => check.kind)).toEqual(['supported', 'supported', 'supported'])
    expect(group.requiresRegex).toBe(true)
    const assembled = assembleCheckRust({
      items: parts!.evaluatorItems,
      sharedDeclarations: parts!.sharedDeclarations,
      callables: parts!.callables,
      requiresRegex: parts!.requiresRegex,
    })
    expect(group.source).toEqual(assembled)
    const { evaluatorSource: _printed, ...unprinted } = parts!
    expect(combineCheckRustParts([parts!])).toEqual(assembled)
    expect(combineCheckRustParts([unprinted])).toEqual(assembled)
    // A check assembled alone holds the regular expression engine exactly where its evaluator says
    // it needs it.
    const alone = checks.map((check) => prepareCheckRust(check.expression, check.identity))
    for (const prepared of alone) {
      if (prepared.kind !== 'supported') throw new Error(prepared.reason)
      expect(prepared.evaluator.requiresRegex).toBe(
        prepared.source.modules.some((module) => module.name === 'regex_engine'),
      )
    }
    expect(
      Object.fromEntries(
        alone.map((prepared, index) => [
          checks[index]!.identity.constraint,
          prepared.kind === 'supported' && prepared.evaluator.requiresRegex,
        ]),
      ),
    ).toEqual({ positive: false, path: true, short: false })
  } finally {
    await pg.close()
  }
}, 120_000)

it('translates a document embedded as written as it does one decoded and written again', () => {
  const ast = parseRust(
    `#[derive(Clone)] pub enum Sign { Unknown, Value(i64) }
pub fn evaluate_check_sign(input: Sign) -> bool { if let Sign::Value(value) = input { return value > 0i64; } false }`,
    checkRustAsset('check-rust-parser.wasm'),
  )
  const document = JSON.parse(ast) as { items: Parameters<typeof checkValueOptions>[0] }
  const options = checkValueOptions(document.items)
  const wasm = checkRustAsset('check-go-transpiler.wasm')
  const translated = transpileGo(Buffer.from(ast), wasm, options)
  expect(translated).toContain('func ')
  expect(transpileGoDocument(JSON.stringify(document), wasm, options)).toBe(translated)
})

import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Row } from '../../tools/check-rust/parity.js'
import { parseSql } from '../../src/ast.js'
import { bindCatalogValue } from '../../src/sql-semantics/catalog-check-binder.js'
import { evaluateBound, evaluatorError } from '../../src/query/expression-evaluation.js'

// typenameTypeMod reads a cast's type modifiers while the server parses, before it computes
// anything: a type that takes none (42601), a modifier that is no constant or bare identifier
// (42601), one its modifier input does not read as an integer (22P02, 22003), and one the input
// refuses (22023) fail the whole expression, whichever row is written.
it('fails as the server parses type modifiers it does not take, in Rust and both targets', async () => {
  const pg = await PGlite.create(),
    directory = await mkdtemp(join(tmpdir(), 'pgsid-modifier-parse-'))
  try {
    await pg.exec(`
      CREATE DOMAIN positive_int AS int4 CHECK (VALUE > 0);
      CREATE TYPE mood AS ENUM ('calm');
      CREATE TABLE modifier_parse(width int4, source text)`)
    const forms = [
      // The fields or the precision of an interval.
      'source::pg_catalog."interval"(32767, -1)',
      'source::"interval"(1000)',
      'source::pg_catalog."interval"(4, 2, 3)',
      'ARRAY[source]::"interval"(5)[]',
      'source::pg_catalog."interval"(32767, 7)',
      // A type that takes no modifier.
      'width::int4(3)',
      'source::text(5)',
      'source::pg_catalog.text(1)',
      'source::jsonb(1)',
      'ARRAY[width]::int4(2)[]',
      'width::positive_int(3)',
      'source::public.mood(1)',
      'width::int4(x)',
      // A modifier that is no constant or bare identifier.
      'width::numeric(1+1)',
      'width::numeric(+5)',
      'width::numeric(a.b)',
      'width::numeric(NULL)',
      'width::numeric(true)',
      "width::numeric(B'1')",
      "width::numeric(1+1, 'x')",
      // One the modifier input does not read as an integer, before it checks any.
      'width::numeric(x)',
      'width::numeric(1.5)',
      "source::pg_catalog.varchar('a')",
      "source::pg_catalog.varchar('')",
      "width::numeric(' 5x')",
      'width::numeric(x, 1001)',
      "width::numeric('1__0')",
      "width::numeric('_10')",
      'width::numeric(99999999999)',
      "width::numeric('99999999999x')",
      "width::numeric('0x80000000')",
      // Read as integers, then refused.
      'width::numeric(-2147483648)',
      "width::numeric('0x7FFFFFFF')",
      // Read and taken.
      "source::pg_catalog.varchar(' 1_0 ')",
      "width::numeric('0x10')",
      "width::numeric('0o17', '-0b1')",
    ]
      .map((sql) => `(${sql}) IS NULL`)
      .concat([
        // The outer cast's target is resolved before its operand is read.
        '((source::text(1))::"interval"(1000)) IS NULL',
        'CASE WHEN true THEN true ELSE width::int4(1) IS NULL END',
      ])
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'modifier_parse')!
    const lower = (name: string, sql: string) =>
      lowerTableCheck(
        table,
        { name, type: 'check', definition: `CHECK (${sql})` },
        catalog.enums,
        catalog.domains,
        'source',
        catalog.rangeTypes,
        catalog.compositeTypeGraph,
      )!.expression
    const failing: { name: string; sql: string; state: string; message: string }[] = []
    const states = new Set<string>()
    for (const [index, sql] of forms.entries()) {
      let failure: { code: string; message: string } | null = null
      try {
        await pg.query(`PREPARE modifier_form AS SELECT (${sql}) FROM modifier_parse`)
        await pg.exec('DEALLOCATE modifier_form')
      } catch (cause) {
        failure = cause as { code: string; message: string }
      }
      const expression = lower(`modifier_${index}`, sql)
      if (failure === null) {
        expect([sql, expression.kind]).not.toEqual([sql, 'uncertain'])
        expect([sql, expression.kind]).not.toEqual([sql, 'parse-error'])
        continue
      }
      expect([sql, expression]).toEqual([
        sql,
        { kind: 'parse-error', state: failure.code, message: failure.message },
      ])
      states.add(failure.code)
      failing.push({
        name: `modifier_${index}`,
        sql,
        state: failure.code,
        message: failure.message,
      })
    }
    expect([...states].sort()).toEqual(['22003', '22023', '22P02', '42601'])
    expect(failing.length).toBe(forms.length - 4)
    const group = prepareCheckRustGroup(
      failing.map(({ name, sql }) => ({
        expression: lower(name, sql),
        identity: { schema: 'public', kind: 'table' as const, owner: table.name, constraint: name },
      })),
    )
    for (const [index, check] of group.checks.entries())
      expect(
        check.kind,
        failing[index]!.sql + (check.kind === 'unsupported' ? ': ' + check.reason : ''),
      ).toBe('supported')
    const row: Row = {
      width: { kind: 'Value', value: 3 },
      source: { kind: 'Value', value: '1' },
    }
    await runCheckParity(
      directory,
      'modifierparse',
      group,
      failing.map(({ name }) => name),
      // Each fails with the server's message.
      failing.map(({ name, state, message }) => ({
        name,
        row,
        expected: { kind: 'Error', value: { state: parseInt(state, 36), message } },
      })),
    )
  } finally {
    await pg.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 300_000)

// transformExpr reads a decimal or bit string where it meets it, and a string literal where the
// node it is an operand of is built, once all its operands are analysed, so a literal can fail
// before a failing modifier that stands after it or inside a later operand, and not before one in
// an operand of the same node. A literal the parser reads without failing leaves the modifier's
// error.
it('reads the literals before a failing modifier in the order the parser reads them', async () => {
  const pg = await PGlite.create(),
    directory = await mkdtemp(join(tmpdir(), 'pgsid-modifier-parse-order-'))
  try {
    await pg.exec('CREATE TABLE modifier_order(width int4, source text)')
    const forms = [
      "'1x'::int4 + (width::numeric(2000))::int4 IS NULL",
      "(width::numeric(2000))::int4 + '1x'::int4 IS NULL",
      "(width = '1x') OR (width::numeric(2000) IS NULL)",
      "int4pl('1x', (width::numeric(2000))::int4) IS NULL",
      "CASE WHEN true THEN 1 ELSE '1x' END + (width::numeric(2000))::int4 IS NULL",
      "CASE width WHEN '1x' THEN true END OR width::numeric(2000) IS NULL",
      "CASE WHEN width > 0 THEN '1x' ELSE 2 END + (width::numeric(2000))::int4 IS NULL",
      '1e2000000 + width::numeric(2000) IS NULL',
      "B'12' || (width::numeric(2000))::text::bit IS NULL",
      "width BETWEEN '1x' AND width::numeric(2000)",
      "width BETWEEN width::numeric(2000) AND '1x'",
      "width NOT BETWEEN SYMMETRIC '1x' AND width::numeric(2000)",
      "coalesce('1x', width::numeric(2000)::int4) IS NULL",
      "coalesce(width, '1x') + width::numeric(2000) IS NULL",
      "ARRAY['1x']::int4[] || (width::numeric(2000))::int4 IS NULL",
      "'5' = width AND width::numeric(2000) IS NULL",
      "'2y' = '1x'::int4 OR width::numeric(2000) IS NULL",
      "'99999999999'::int4 = '1x' OR width::numeric(2000) IS NULL",
      "'1x' IS NULL OR width::numeric(2000) IS NULL",
      "width IS DISTINCT FROM '1x' OR width::numeric(2000) IS NULL",
      "width = ANY('{1,x}') OR width::numeric(2000) IS NULL",
      "source LIKE 'a%' OR width::numeric(2000) IS NULL",
      // Failures of differing messages: the first the parser meets.
      'width::int4(1) IS NULL OR width::numeric(2000) IS NULL',
      'width::numeric(2000) IS NULL OR width::int4(1) IS NULL',
      'CASE WHEN width > 0 THEN width::numeric(2000) ELSE width::numeric(1, 1001) END IS NULL',
    ]
    const catalog = await snapshotCatalog(pg)
    const table = catalog.tables.find((item) => item.name === 'modifier_order')!
    const lower = (name: string, sql: string) =>
      lowerTableCheck(
        table,
        { name, type: 'check', definition: `CHECK (${sql})` },
        catalog.enums,
        catalog.domains,
        'source',
        catalog.rangeTypes,
        catalog.compositeTypeGraph,
      )!.expression
    // Each form's error: the modifier's with the server's message, or a literal's, whose message
    // is its SQLSTATE's.
    const errors: { state: number; message?: string }[] = []
    for (const [index, sql] of forms.entries()) {
      let failure: { code: string; message: string } | null = null
      try {
        await pg.query(`PREPARE order_form AS SELECT (${sql}) FROM modifier_order`)
        await pg.exec('DEALLOCATE order_form')
      } catch (cause) {
        failure = cause as { code: string; message: string }
      }
      expect([sql, failure]).not.toEqual([sql, null])
      const expression = lower(`order_${index}`, sql)
      expect([sql, expression.kind]).toEqual([sql, 'parse-error'])
      if (expression.kind !== 'parse-error') continue
      // A failure other than the modifier's is a literal's the parser reads before it.
      const parsed = expression.state === failure!.code && expression.message === failure!.message
      if (!parsed) expect([sql, (expression.literals?.length ?? 0) > 0]).toEqual([sql, true])
      errors.push({
        state: parseInt(failure!.code, 36),
        ...(parsed ? { message: failure!.message } : {}),
      })
    }
    const group = prepareCheckRustGroup(
      forms.map((sql, index) => ({
        expression: lower(`order_${index}`, sql),
        identity: {
          schema: 'public',
          kind: 'table' as const,
          owner: table.name,
          constraint: `order_${index}`,
        },
      })),
    )
    for (const [index, check] of group.checks.entries())
      expect(
        check.kind,
        forms[index]! + (check.kind === 'unsupported' ? ': ' + check.reason : ''),
      ).toBe('supported')
    const row: Row = {
      width: { kind: 'Value', value: 3 },
      source: { kind: 'Value', value: '1' },
    }
    await runCheckParity(
      directory,
      'modifierorder',
      group,
      forms.map((_, index) => `order_${index}`),
      forms.map((_, index) => ({
        name: `order_${index}`,
        row,
        expected: { kind: 'Error', value: errors[index]! },
      })),
    )
  } finally {
    await pg.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 300_000)

// A closed value the server fails to parse computes to that failure, after the literals the
// parser reads before it, whatever its type.
it('evaluates a closed value the server fails to parse to its error', async () => {
  const forms = [
    { sql: "(1::numeric(2000))::int4 + '1x'::int4", code: '22023' },
    { sql: "'1x'::int4 + (1::numeric(2000))::int4", code: '22P02' },
    { sql: "'1'::int4 + (1::numeric(2000))::int4", code: '22023' },
    { sql: "(1::int4(3))::text || 'a'", code: '42601' },
  ]
  const values = []
  for (const { sql } of forms) {
    const parsed = await parseSql(`SELECT ${sql}`)
    const root = (
      parsed.stmts![0]!.stmt as { SelectStmt: { targetList: { ResTarget: { val: unknown } }[] } }
    ).SelectStmt.targetList[0]!.ResTarget.val
    const bound = bindCatalogValue(root)
    expect([sql, bound.expression.kind]).toEqual([sql, 'parse-error'])
    values.push({ expression: bound.expression, type: bound.type! })
  }
  const results = evaluateBound(values)!
  forms.forEach(({ sql, code }, index) => {
    const result = results[index]
    expect([sql, result?.kind, evaluatorError(result?.value)?.code]).toEqual([sql, 'Error', code])
  })
}, 300_000)

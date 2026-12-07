import { expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { runCheckParity, type Row } from '../../tools/check-rust/parity.js'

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
    const failing: { name: string; sql: string; state: string }[] = []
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
      failing.push({ name: `modifier_${index}`, sql, state: failure.code })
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
      failing.map(({ name, state }) => ({
        name,
        row,
        expected: { kind: 'Error', value: { state: parseInt(state, 36) } },
      })),
    )
  } finally {
    await pg.close()
    await rm(directory, { recursive: true, force: true })
  }
}, 300_000)

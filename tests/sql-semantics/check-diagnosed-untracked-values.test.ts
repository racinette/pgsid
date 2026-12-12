import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import { lowerTableCheck } from '../../src/sql-semantics/catalog-checks.js'
import { prepareCheckRustGroup } from '../../src/codegen/shared/check-rust-source.js'
import { portableCheckAtoms } from '../../src/codegen/shared/check-atom-support.js'
import {
  runCheckParity,
  type Input,
  type Outcome,
  type Row,
} from '../../tools/check-rust/parity.js'

// A CHECK whose evaluator reports why a value is unknown (here because it runs XPath) tracks the
// reason through CASE and COALESCE results of a type whose reason it does not follow, such as
// numeric, and through a CASE whose branches are such values.
const checks: Readonly<Record<string, string>> = {
  scalar_case: "(CASE WHEN b THEN n ELSE 2.5 END) > 1 AND xpath_exists('/r', XMLPARSE(CONTENT s))",
  scalar_coalesce: "COALESCE(n, 2.5) > 1 AND xpath_exists('/r', XMLPARSE(CONTENT s))",
  boolean_case: "CASE WHEN b THEN n > 1 ELSE xpath_exists('/r', XMLPARSE(CONTENT s)) END",
}

const rows: readonly (readonly [string | null, string | null, boolean])[] = [
  [null, '<r/>', true],
  ['0.5', '<r/>', true],
  ['3', '<r/>', false],
  ['3', 'plain', false],
  ['3', '<r>', true],
  ['3', '<r>', false],
  [null, null, false],
]

it('reports the reason of untracked CASE and COALESCE values in all targets', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-diagnosed-untracked-'))
  try {
    await pg.exec('SET xmloption=CONTENT')
    await pg.exec(
      `CREATE TABLE diagnosed(n numeric, s text, b boolean, ${Object.entries(checks)
        .map(([name, check]) => `CONSTRAINT ${name} CHECK (${check})`)
        .join(', ')})`,
    )
    const catalog = await snapshotCatalog(pg),
      table = catalog.tables[0]!
    const names = Object.keys(checks)
    const group = prepareCheckRustGroup(
      names.map((name) => ({
        identity: { schema: 'public', kind: 'table' as const, owner: table.name, constraint: name },
        expression: portableCheckAtoms(
          lowerTableCheck(
            table,
            table.constraints.find((c) => c.name === name)!,
            [],
            [],
            'source',
          )!.expression,
        ),
      })),
      {
        defaultCollation: 'C',
        serverEncoding: 'UTF8',
        clientEncoding: 'UTF8',
        xmlOption: 'content',
      },
    )
    expect(group.checks.map((check) => check.kind)).toEqual(names.map(() => 'supported'))
    const known = (value: string | boolean | null): Input =>
      value === null ? { kind: 'Null' } : { kind: 'Value', value }
    const fixtures: { name: string; row: Row; expected: Outcome }[] = []
    for (const name of names)
      for (const [n, s, b] of rows) {
        let expected: Outcome
        try {
          const result = (
            await pg.query<{ result: boolean | null }>(
              `SELECT (${checks[name]}) result FROM (SELECT $1::numeric n, $2::text s, $3::boolean b) candidate`,
              [n, s, b],
            )
          ).rows[0]!.result
          expected = { kind: result === null ? 'Null' : result ? 'True' : 'False' }
        } catch (error) {
          expected = {
            kind: 'Error',
            value: { state: parseInt((error as { code: string }).code, 36) },
          }
        }
        fixtures.push({ name, row: { n: known(n), s: known(s), b: known(b) }, expected })
      }
    // Every outcome the server gives is among them.
    expect(new Set(fixtures.map((fixture) => fixture.expected.kind))).toEqual(
      new Set(['True', 'False', 'Null', 'Error']),
    )
    await runCheckParity(root, 'diagnoseduntracked', group, names, fixtures)
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)

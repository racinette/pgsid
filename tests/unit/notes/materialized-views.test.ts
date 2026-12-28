import { describe, expect, it } from 'vitest'
import { buildNotes } from '../../support/note-project.js'

const build = (views: string, mode?: string, stub?: string) =>
  buildNotes({
    'pgsid.yaml': `migrations: [{ tool: sql, paths: [migrations/*.sql] }]
${stub === undefined ? '' : 'stubs: { schema: [stubs/*.sql] }\n'}sql:
  paths: [queries/*.sql]
${mode ? `  analysis: { nullability: { materializedViews: { default: ${mode} } } }\n` : ''}`,
    ...(stub === undefined ? {} : { 'stubs/1.sql': stub }),
    'migrations/1.sql': `CREATE TABLE t (id integer PRIMARY KEY, n integer);\n${views}`,
    'queries/q.sql': `-- name: One :many
SELECT id, n FROM one;
-- name: Two :many
SELECT id, n FROM two;`,
  })
const view = (name: string) => `CREATE MATERIALIZED VIEW ${name} AS SELECT id, n FROM t;`

describe('the mode a note chooses for a materialized view', () => {
  it('holds of that view, and the default of the project of the others', async () => {
    const distrusted = await build(
      `-- @conservative refreshed by hand\n${view('one')}\n${view('two')}`,
    )
    expect(distrusted.diagnostics).toEqual([])
    expect(distrusted.notNull).toEqual({ One: [], Two: ['id'] })
    const trusted = await build(`-- @definition\n${view('one')}\n${view('two')}`, 'conservative')
    expect(trusted.diagnostics).toEqual([])
    expect(trusted.notNull).toEqual({ One: ['id'], Two: [] })
  })

  it('goes with what other notes say of the rows', async () => {
    const built = await build(`-- @conservative
-- @notnull n
${view('one')}
-- @definition
-- @notnull n
${view('two')}`)
    expect(built.diagnostics).toEqual([])
    expect(built.notNull).toEqual({ One: ['n'], Two: ['id', 'n'] })
  })

  it('has a claim the definition refutes stand only where the definition is not trusted', async () => {
    const never = (name: string) =>
      `CREATE MATERIALIZED VIEW ${name} AS SELECT id, NULL::integer AS n FROM t;`
    const { diagnostics } = await build(
      `-- @conservative\n-- @notnull n\n${never('one')}\n-- @notnull n\n${never('two')}`,
    )
    expect(diagnostics).toEqual([
      expect.stringMatching(/^error migrations\/1\.sql "@notnull n": .*public\.two is false/u),
    ])
  })

  it('is one of the two, and of a materialized view', async () => {
    const both = await build(`-- @conservative\n-- @definition\n${view('one')}\n${view('two')}`)
    expect(both.diagnostics).toEqual([
      'error migrations/1.sql "@definition": @definition and @conservative of one statement: one of them holds',
    ])
    const plain = await build(
      `-- @conservative\nCREATE VIEW one AS SELECT id, n FROM t;\n${view('two')}`,
    )
    expect(plain.diagnostics).toEqual([
      expect.stringMatching(/"@conservative": @conservative does not stand above this statement/u),
    ])
    const apart = await build(
      `-- @conservative\n${view('one')}\n${view('two')}`,
      undefined,
      `-- @definition\nCREATE MATERIALIZED VIEW one AS SELECT;
-- @conservative\nCREATE MATERIALIZED VIEW two AS SELECT;`,
    )
    expect(apart.diagnostics).toEqual([
      'error stubs/1.sql "@definition": @definition: the object has @conservative already, at migrations/1.sql:2',
    ])
  })
})

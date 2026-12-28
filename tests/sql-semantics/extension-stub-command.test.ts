import type { PGlite } from '@electric-sql/pglite'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runCli } from '../../src/cli.js'
import { installExtensionStubs, readExtensionStub } from '../../src/extensions/stub-file.js'
import { createFreshDatabase } from '../../src/postgres/fresh-database.js'
import { shippedExtensions } from '../../src/postgres/shipped-extensions.js'

// The stub command against extensions a server has: each stub it writes is applied with no change, and declares what
// the extension itself does.

const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const database = `pgsid_enc_probe_stub_command_${process.pid}`
const extensions = [
  'citext',
  'ltree',
  'hstore',
  'cube',
  'seg',
  'isn',
  'pg_trgm',
  'intarray',
  'btree_gist',
  'earthdistance',
  'unaccent',
  'bloom',
  'tsm_system_rows',
  'uuid-ossp',
]

const quoted = (name: string): string => `"${name}"`
const over = async <T>(work: (client: Client) => Promise<T>, name?: string): Promise<T> => {
  const url = new URL(serverUrl!)
  if (name) url.pathname = `/${name}`
  const client = new Client({ connectionString: url.href })
  await client.connect()
  try {
    return await work(client)
  } finally {
    await client.end()
  }
}

// What of an extension a query can turn on. The support functions of an index method that only make it faster are
// left out of a stub, as are the handlers of subscripts.
const symbols = async (pg: PGlite, name: string): Promise<Readonly<Record<string, unknown[]>>> => {
  const members = `(SELECT d.classid, d.objid FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid
    WHERE d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e' AND e.extname = '${name}')`
  const of = (catalog: string, row: string): string =>
    `SELECT ${row} AS row FROM ${catalog} o JOIN ${members} m ON m.classid = '${catalog}'::regclass AND m.objid = o.oid ORDER BY 1`
  const queries = {
    members: `SELECT pg_describe_object(classid, objid, 0) AS row FROM ${members} m ORDER BY 1`,
    types: of(
      'pg_type',
      `(oid::regtype, typtype, typcategory, typispreferred, typdelim, typsend <> 0, typreceive <> 0, typmodin <> 0, typmodout <> 0, typcollation, typdefault, typelem::regtype, typbasetype::regtype, typnotnull)::text`,
    ),
    functions: of(
      'pg_proc',
      `(oid::regprocedure, pg_get_function_arguments(oid), pg_get_function_result(oid), prokind, proisstrict, provolatile, proretset, procost, prosupport)::text`,
    ),
    aggregates: `SELECT (aggfnoid, aggkind, aggtransfn, aggfinalfn, aggtranstype::regtype, agginitval)::text AS row
      FROM pg_aggregate a JOIN ${members} m ON m.classid = 'pg_proc'::regclass AND m.objid = a.aggfnoid ORDER BY 1`,
    operators: of(
      'pg_operator',
      `(oid::regoperator, oprcode, oprresult::regtype, oprcom::regoperator, oprnegate::regoperator, oprcanhash, oprcanmerge)::text`,
    ),
    casts: of(
      'pg_cast',
      `(castsource::regtype, casttarget::regtype, castfunc::regprocedure, castcontext, castmethod)::text`,
    ),
    classes: of(
      'pg_opclass',
      `(opcname, opcintype::regtype, opcdefault, (SELECT amname FROM pg_am WHERE oid = opcmethod), (SELECT opfname FROM pg_opfamily WHERE oid = opcfamily))::text`,
    ),
    entries: `SELECT (f.opfname, a.amname, x.amopopr::regoperator, x.amopstrategy, x.amoppurpose)::text AS row
      FROM pg_amop x JOIN pg_opfamily f ON f.oid = x.amopfamily JOIN pg_am a ON a.oid = f.opfmethod
      WHERE a.amname <> 'bloom' AND (f.oid IN (SELECT objid FROM ${members} m) OR x.amopopr IN (SELECT objid FROM ${members} m)) ORDER BY 1`,
  }
  const found: Record<string, unknown[]> = {}
  for (const [kind, sql] of Object.entries(queries))
    found[kind] = (await pg.query<{ row: string }>(sql)).rows.map(({ row }) => row)
  return found
}

describe.skipIf(!serverUrl)('pgsid stub', () => {
  let root: string
  let url: string
  const run = async (...args: string[]) => {
    let output = ''
    const write = (content: string): void => void (output += content)
    const code = await runCli(['stub', ...args], {
      cwd: root,
      writeOutput: write,
      writeError: write,
    })
    return { code, output }
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-stub-command-'))
    const target = new URL(serverUrl!)
    target.pathname = `/${database}`
    url = target.href
    await over((client) => client.query(`CREATE DATABASE ${database} TEMPLATE template0`))
    await over(async (client) => {
      for (const name of extensions) await client.query(`CREATE EXTENSION ${quoted(name)}`)
      // An extension's schema is not the first of the database's search path.
      await client.query('CREATE SCHEMA apart; ALTER EXTENSION seg SET SCHEMA apart')
    }, database)
  }, 120_000)
  afterAll(async () => {
    await over((client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  it.each(extensions)(
    'declares what extension %s does',
    async (name) => {
      expect(await run(name, '--from', url)).toMatchObject({ code: 0 })
      const content = await readFile(join(root, 'stubs', `${name}.sql`))
      expect(content.includes(new URL(url).password)).toBe(false)
      const stub = await readExtensionStub({ name, path: name, content })
      const created = Buffer.from(`CREATE EXTENSION ${quoted(name)} CASCADE`)
      const known: Readonly<Record<string, unknown[]>>[] = []
      for (const stubs of [[], [stub]]) {
        const pg = await createFreshDatabase('plain', await shippedExtensions([created], stubs))
        try {
          await installExtensionStubs(pg, stubs, [created])
          await pg.exec(created.toString())
          known.push(await symbols(pg, name))
        } finally {
          await pg.close()
        }
      }
      expect(known[1]).toEqual(known[0])
    },
    60_000,
  )

  it('writes values, indexes and rows of a migration through', async () => {
    const stubs = await Promise.all(
      ['citext', 'hstore', 'cube', 'seg', 'pg_trgm', 'btree_gist', 'ltree', 'intarray', 'bloom'].map(async (name) => {
        await run(name, '--from', url, '--force')
        return readExtensionStub({ name, path: name, content: await readFile(join(root, 'stubs', `${name}.sql`)) })
      }),
    ) // prettier-ignore
    const pg = await createFreshDatabase('plain')
    try {
      await installExtensionStubs(pg, stubs, [])
      await pg.exec(stubs.map(({ name }) => `CREATE EXTENSION ${name};`).join('\n'))
      await pg.exec(`CREATE TABLE t (id int PRIMARY KEY, c citext UNIQUE, h hstore, k cube, s seg, w text, p ltree, a int[], EXCLUDE USING gist (id WITH =));
        INSERT INTO t VALUES (1, 'Ab', 'a=>1', '(1,2)', '1..2', 'word', 'a.b', '{1,2}');
        CREATE INDEX ON t USING gin (h); CREATE INDEX ON t USING gist (h); CREATE INDEX ON t USING gist (k);
        CREATE INDEX ON t USING gist (s); CREATE INDEX ON t USING gin (w gin_trgm_ops);
        CREATE INDEX ON t USING gist (w gist_trgm_ops); CREATE INDEX ON t USING gist (p);
        CREATE INDEX ON t USING gin (a gin__int_ops); CREATE INDEX ON t USING hash (c); CREATE INDEX ON t USING bloom (id, w);
        CREATE INDEX ON t (p)`)
      expect((await pg.query('SELECT c::text, k::text FROM t')).rows).toEqual([
        { c: 'Ab', k: '(1,2)' },
      ])
    } finally {
      await pg.close()
    }
  }, 120_000)

  it('writes over no file unless told, and tells no password', async () => {
    const path = join(root, 'stubs/citext.sql')
    await run('citext', '--from', url, '--force')
    await writeFile(path, 'mine')
    expect(await run('citext', '--from', url)).toEqual({
      code: 1,
      output:
        'pgsid: stubs/citext.sql is there already, and may hold changes made by hand; --force replaces it\n',
    })
    expect(await readFile(path, 'utf8')).toBe('mine')
    expect(await run('citext', '--from', url, '--force')).toEqual({
      code: 0,
      output:
        'pgsid: wrote stubs/citext.sql\nTo use it, add to the configuration:\nstubs:\n  extensions:\n    citext: stubs/citext.sql\n',
    })
    const config = `migrations: [{ tool: sql, paths: [m.sql] }]\nstubs: { extensions: { citext: ./stubs/citext.sql } }\n`
    await writeFile(join(root, 'pgsid.yaml'), config)
    expect(await run('citext', '--from', url, '--force')).toEqual({
      code: 0,
      output: 'pgsid: wrote stubs/citext.sql\n',
    })
    expect(await readFile(join(root, 'pgsid.yaml'), 'utf8')).toBe(config)
    expect(await run('nope', '--from', url)).toEqual({
      code: 1,
      output: 'pgsid: The database has no extension "nope"; run CREATE EXTENSION in it first\n',
    })
    for (const args of [
      ['citext', '--force', '--from', url.replace(/:[^:@/]+@/u, ':s3cret%40x@')],
      ['citext', '--force', '--from', 'postgres://user:s3cret%40x@127.0.0.1:1/x'],
      ['citext', '--from', 'host=127.0.0.1 password=s3cret'],
      ['citext', 'postgres://user:s3cret@h/x'],
      ['citext', '--form=postgres://user:s3cret@h/x'],
      ['citext', 'postgres://user@h/x?password=s3cret'],
    ]) {
      const { code, output } = await run(...args)
      expect([args, code > 0, output.includes('s3cret')]).toEqual([args, true, false])
    }
  }, 60_000)
})

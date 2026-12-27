import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ElementType } from '../../packages/runtime/src/element-type.js'
import type { External as ExternalValue } from '../../packages/runtime/src/external.js'
import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import { buildProject } from '../../src/project-runtime.js'
import { connected } from '../support/connected.js'
import {
  externalColumns,
  externalDatabase,
  externalFixture,
  externalTexts,
  keepExternalText,
  reportedExternalTypes,
  storedExternalText,
  unreadableFixture,
} from '../support/external-cases.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The types pgsid knows nothing of, those of extensions among them: what a query reads of one is sent back as it
// was, alone and in every container, and no program makes one.

const pg = (await import(
  typescriptRuntimeModule('pg/index')
)) as typeof import('../../packages/runtime/src/pg/index.js')
const { fromPg } = (await import(
  typescriptRuntimeModule('queryable')
)) as typeof import('../../packages/runtime/src/queryable.js')
const serverUrl = process.env['PGSID_TEST_SERVER_URL']
const database = externalDatabase('ts')

const schema = `${externalFixture}${unreadableFixture}`
const pascal = (name: string): string => `${name[0]!.toUpperCase()}${name.slice(1)}`
const queries = `${externalColumns
  .map(
    (column) => `-- name: Get${pascal(column)} :one
${column === 'grid' ? '-- dimensions: v 2\n' : ''}SELECT ${column} AS v FROM app.items WHERE id = @id;
-- name: Put${pascal(column)} :one
${column === 'grid' ? '-- dimensions: @v 2\n-- dimensions: v 2\n' : ''}INSERT INTO app.items (id, ${column}) VALUES (@id, @v) RETURNING ${column} AS v;
`,
  )
  .join('')}-- name: CastC :one
SELECT @v::text::citext AS v;
-- name: CastP :one
SELECT @v::text::ext.ltree AS v;
-- name: CastPs :one
SELECT @v::text[]::ext.ltree[] AS v;
-- name: CastNote :one
SELECT ROW(1, @c::text::citext, @p::text::ext.ltree)::app.tagged AS v;
-- name: CastSeg :one
SELECT @v::text::seg AS v;
-- name: PutSeg :one
INSERT INTO app.segs (id, s) VALUES (@id, @v) RETURNING s AS v;
-- name: PutWant :one
INSERT INTO app.wants (w, c) VALUES (@w, @c) RETURNING w AS v;
-- name: Trees :many
SELECT adbin AS v FROM pg_attrdef;
-- name: PutTree :one
SELECT @v::pg_node_tree AS v;
`

type Answer = Result<{ v: unknown }, SqlError>
type Query = (...args: unknown[]) => Promise<Answer>
type Values = Readonly<Record<string, unknown>>
type Printed = { toString(): string; isIdentical?(other: unknown): boolean }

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

const config = (output: string) => `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
${output}`

describe.skipIf(!serverUrl)('types pgsid knows nothing of in TypeScript', () => {
  let root: string
  let modules: Readonly<Record<'app' | 'ext' | 'public', Values>>
  const loaded: Record<string, Query> = {}
  let reported: readonly { code: string; severity: string; message: string }[]

  const project = async (name: string, output: string): Promise<string> => {
    const directory = join(root, name)
    await mkdir(join(directory, 'queries'), { recursive: true })
    await writeFile(join(directory, 'schema.sql'), schema)
    await writeFile(join(directory, 'queries/held.sql'), queries)
    await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
    await writeFile(join(directory, 'pgsid.yaml'), config(output))
    return directory
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-ts-external-'))
    await over((client) =>
      client.query(`CREATE DATABASE ${database} ENCODING 'UTF8' LOCALE 'C' TEMPLATE template0`),
    )
    await over((client) => client.query(schema), database)
    const directory = await project(
      'whole',
      `      schema: { outDir: generated/schema }
      queries:
        out:
          queries: { types: generated/types, runtime: generated/runtime }
`,
    )
    const built = await buildProject({ baseDirectory: directory })
    reported = built.state.diagnostics.map(({ diagnostic }) => diagnostic as never)
    const module = async (name: string) =>
      (await import(join(directory, `generated/schema/${name}/index.ts`))) as Values
    modules = {
      app: await module('app'),
      ext: await module('ext'),
      public: await module('public'),
    }
    for (const [, name] of queries.matchAll(/-- name: (\w+)/gu))
      Object.assign(loaded, await import(join(directory, `generated/runtime/held/${name}.ts`)))
  }, 300_000)
  afterAll(async () => {
    await over((client) => client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`))
    if (root) await rm(root, { recursive: true, force: true })
  })

  const value = async (answer: Promise<Answer>): Promise<unknown> => {
    const result = await answer
    if (!result.ok) throw result.error
    return result.value.v
  }
  const refusal = async (answer: Promise<Answer>) => {
    const result = await answer
    return result.ok
      ? { value: String(result.value.v) }
      : { code: result.error.code, message: result.error.message }
  }
  const query = (name: string): Query => loaded[`${name[0]!.toLowerCase()}${name.slice(1)}`]!

  it('reports each type once, with the cast that makes a value of it', () => {
    const types = reported.filter(({ code }) => code === 'external-type')
    expect(types.map(({ message }) => /^Type (\S+)/u.exec(message)![1])).toEqual([
      ...reportedExternalTypes,
      'public.isbn13',
      'public.seg',
      'pg_node_tree',
    ])
    expect(new Set(types.map(({ severity }) => severity))).toEqual(new Set(['info']))
    expect(types[1]!.message).toBe(
      'Type ext.ltree is one pgsid knows nothing of: its values are read from the server and sent back as they are, and none is made in the program. A query makes one of a text by a cast, such as $1::text::ext.ltree',
    )
    expect(types.at(-1)!.message).toMatch(/The server takes no text for one either$/u)
    expect(reported.filter(({ severity }) => severity === 'error')).toEqual([])
    expect(
      reported.filter(({ code }) => code === 'unchecked-domain').map(({ message }) => message),
    ).toEqual([
      'Domain app.coded has no constructor, since its type modifier is one of app.code, which the server alone applies. A query can make its value by a cast, such as $1::text::app.code::app.coded',
      'Domain app.email has no constructor, since its check "email_check" is left to the server: the evaluator does not support what it calls or reads. A query can make its value by a cast, such as $1::text::public.citext::app.email',
    ])
  })

  it('reads what the server holds and sends it back unchanged', async () => {
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      let id = 0
      for (const column of externalColumns)
        for (const text of [...externalTexts[column], null]) {
          const kept = ++id
          await client.query(keepExternalText(column), [kept, text])
          const stored = await storedExternalText(client, column, kept)
          const read = (await value(
            query(`Get${pascal(column)}`)(session, { id: kept }),
          )) as Printed | null
          const again = ++id
          const returned = (await value(
            query(`Put${pascal(column)}`)(session, { id: again, v: read }),
          )) as Printed | null
          expect([column, text, await storedExternalText(client, column, again)]).toEqual([
            column,
            text,
            stored,
          ])
          expect([column, text, returned === null]).toEqual([column, text, text === null])
          if (read === null) continue
          // A composite has no methods of its own, since a field may have any name.
          const own = { note: ['tagged', 'app'] }[column as string]
          const identical = own
            ? (modules.app['taggedIsIdentical'] as (a: unknown, b: unknown) => boolean)(
                read,
                returned,
              )
            : read.isIdentical!(returned)
          expect([column, text, identical]).toEqual([column, text, true])
        }
    }, database)
  })

  it('holds the text of a value, its type and nothing else', async () => {
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      const of = async (text: string) =>
        (await value(query('CastC')(session, { v: text }))) as ExternalValue<'public.citext'>
      const [upper, same, lower] = [await of('Ab'), await of('Ab'), await of('aB')]
      const tree = (await value(
        query('CastP')(session, { v: 'a.b' }),
      )) as ExternalValue<'ext.ltree'>
      expect(upper).toBeInstanceOf(pg.External)
      expect([upper.type, upper.text, String(upper), JSON.stringify({ upper })]).toEqual([
        'public.citext',
        'Ab',
        'Ab',
        '{"upper":"Ab"}',
      ])
      expect(Object.isFrozen(upper)).toBe(true)
      expect(upper.isIdentical(same)).toBe(true)
      // The server's own equality of the type holds of the two.
      expect(upper.isIdentical(lower)).toBe(false)
      expect(() => upper.isIdentical(tree as never)).toThrow(TypeError)
      expect(() => (upper as never) < (lower as never)).toThrow(
        'A value of public.citext has no operators',
      )
      expect(() => new (pg.External as never as new (...args: unknown[]) => unknown)()).toThrow(
        TypeError,
      )
      // One of another type, and a text, are none of the parameter's.
      for (const wrong of [tree, 'Ab', { type: 'public.citext', text: 'Ab' }])
        await expect(query('PutC')(session, { id: 900, v: wrong })).rejects.toThrow(
          'Parameter v holds a malformed public.citext value',
        )
    }, database)
  })

  it('takes a text by a cast in the query, which the server alone refuses', async () => {
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      expect(await refusal(query('CastP')(session, { v: 'a.b' }))).toEqual({ value: 'a.b' })
      expect(await refusal(query('CastP')(session, { v: 'a..b' }))).toMatchObject({
        code: '42601',
      })
      const texts = pg.must(pg.array(session.settings, pg.textType, ['a.b', null]))
      expect(await refusal(query('CastPs')(session, { v: texts }))).toEqual({
        value: '{a.b,NULL}',
      })
      const note = (await value(query('CastNote')(session, { c: 'Ab', p: 'a.b' }))) as Record<
        string,
        unknown
      >
      expect([note['n'], String(note['c']), String(note['p'])]).toEqual([1, 'Ab', 'a.b'])
      // A type with no binary form is read and sent as any other.
      const seg = await value(query('CastSeg')(session, { v: '1 .. 2' }))
      expect(String(seg)).toBe('1 .. 2')
      expect(await refusal(query('PutSeg')(session, { id: 1, v: seg }))).toEqual({
        value: '1 .. 2',
      })
    }, database)
  })

  it('makes a container of values the server made', async () => {
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      const c = (text: string) => value(query('CastC')(session, { v: text }))
      const p = await value(query('CastP')(session, { v: 'a.b' }))
      const citextType = modules.public['citextType'] as ElementType<unknown>
      const list = pg.must(pg.array(citextType, [await c('a,"b"'), null, await c('NULL')]))
      expect(await refusal(query('PutCs')(session, { id: 950, v: list }))).toEqual({
        value: '{"a,\\"b\\"",NULL,"NULL"}',
      })
      const { tagged, taggedToString, span, route, wanted, email, coded, routes } =
        modules.app as Record<string, (...args: unknown[]) => unknown>
      const note = tagged!({ n: 7, c: await c('x y'), p })
      const kept = await value(query('PutNote')(session, { id: 951, v: note }))
      expect(taggedToString!(kept)).toBe('(7,"x y",a.b)')
      const range = span!(await c('a'), await c('C'), '[]')
      expect(await refusal(query('PutSpan')(session, { id: 952, v: range }))).toEqual({
        value: '[a,C]',
      })
      // A domain that can refuse nothing takes a value the server made, and one that the server alone checks
      // has no constructor.
      expect(await refusal(query('PutRoute')(session, { id: 953, v: route!(p) }))).toEqual({
        value: 'a.b',
      })
      const paths = pg.must(pg.array(modules.ext['ltreeType'] as ElementType<unknown>, [p]))
      expect(await refusal(query('PutRoutes')(session, { id: 954, v: routes!(paths) }))).toEqual({
        value: '{a.b}',
      })
      expect(
        await refusal(query('PutWant')(session, { w: wanted!(await c('w')), c: await c('z') })),
      ).toEqual({ value: 'w' })
      expect([email, coded]).toEqual([undefined, undefined])
      // The text of a container of such a type is read by the server alone.
      expect(() => pg.parseArray(session.settings, citextType, '{a}')).toThrow(
        'pgsid: public.citext is unanswered: The server alone reads the text of a value of the type',
      )
      for (const name of ['parseTagged', 'parseSpan', 'parseSpans'])
        expect([name, name in modules.app]).toEqual([name, false])
      expect(() => pg.array(citextType, ['a'])).toThrow(TypeError)
      expect(() => pg.array(citextType, [p])).toThrow(TypeError)
    }, database)
  })

  it("leaves what the server's own operators and inputs decide to the server", async () => {
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      // The table's check reads the column, which nothing here evaluates.
      const x = await value(query('CastC')(session, { v: 'X' }))
      expect(await refusal(query('PutC')(session, { id: 960, v: x }))).toMatchObject({
        code: '23514',
      })
      // The type's own check of the row's other column is evaluated all the same.
      expect(await refusal(query('PutC')(session, { id: 1000, v: null }))).toMatchObject({
        code: '23514',
        message: 'new row for relation "items" violates check constraint "low"',
      })
      await client.query('CREATE TEMP TABLE filled (a int4 DEFAULT 1 + 1)')
      const trees = (await (
        query('Trees') as unknown as (db: unknown) => Promise<Result<{ v: unknown }[], SqlError>>
      )(session)) as { ok: true; value: { v: ExternalValue<'pg_node_tree'> }[] }
      expect(trees.value[0]!.v.type).toBe('pg_node_tree')
      expect(trees.value[0]!.v.text).toMatch(/^\{/u)
      expect(await refusal(query('PutTree')(session, { v: trees.value[0]!.v }))).toEqual({
        code: '0A000',
        message: 'cannot accept a value of type pg_node_tree',
      })
    }, database)
  })

  it('names the types where no schema output declares them', async () => {
    const directory = await project(
      'alone',
      `      queries:
        out:
          queries: { types: generated/types, runtime: generated/runtime }
`,
    )
    const built = await buildProject({ baseDirectory: directory })
    expect(
      Object.values(built.state.artifacts).find(({ path }) =>
        path.endsWith('types/held/PutNote.ts'),
      )!.content,
    ).toContain('_PgsidPg.External<"ext.ltree">')
    // Each type the queries use is reported, and no other.
    const reports = built.state.diagnostics.filter(
      ({ diagnostic }) => diagnostic.code === 'external-type',
    )
    expect(reports).toHaveLength(7)
  })

  it('refuses a text, another type and an operator at compile time', async () => {
    const directory = join(root, 'whole')
    const compiled = async (body: string) => {
      const file = join(directory, 'program.ts')
      await writeFile(
        file,
        `import { UnansweredError, type Connection } from '@pgsid/runtime'
import * as pg from '@pgsid/runtime/pg'
import { castC } from './generated/runtime/held/CastC.js'
import { castP } from './generated/runtime/held/CastP.js'
import { putC } from './generated/runtime/held/PutC.js'
import { putCs } from './generated/runtime/held/PutCs.js'
import { putRoute } from './generated/runtime/held/PutRoute.js'
import * as app from './generated/schema/app/index.js'
import * as ext from './generated/schema/ext/index.js'
import * as shared from './generated/schema/public/index.js'
export const used = [UnansweredError, pg, putC, putCs, putRoute, app, ext, shared]
export async function program(db: Connection): Promise<void> {
  const id = pg.must(pg.int4(1))
  const c = pg.must(await castC(db, { v: 'Ab' }))!.v!
  const p = pg.must(await castP(db, { v: 'a.b' }))!.v!
  ${body}
  void [c, p]
}
`,
      )
      return strictestDiagnostics([file]).map((line) => line.replace(/^\S+ \S+ /u, ''))
    }
    expect(
      await compiled(`const held: shared.Citext = c
  await putC(db, { id, v: held })
  await putCs(db, { id, v: pg.must(pg.array(shared.citextType, [c, null])) })
  await putRoute(db, { id, v: app.route(p) })
  const text: string = c.text
  const same: boolean = c.isIdentical(held)
  void [text, same]`),
    ).toEqual([])
    for (const [body, said] of [
      [
        `await putC(db, { id, v: 'Ab' })`,
        "Type 'string' is not assignable to type 'External<\"public.citext\">'",
      ],
      [
        `await putC(db, { id, v: p })`,
        "Type 'Ltree' is not assignable to type 'External<\"public.citext\">'",
      ],
      [
        `const made = { type: 'public.citext', text: 'Ab' } as const
  await putC(db, { id, v: made })`,
        'is missing the following properties',
      ],
      [
        `await putCs(db, { id, v: pg.must(pg.array(ext.ltreeType, [p])) })`,
        "Type 'PgArray<Ltree, 1>' is not assignable",
      ],
      [`pg.array(shared.citextType, [p])`, 'No overload matches'],
      [`pg.array(shared.citextType, ['Ab'])`, 'No overload matches'],
      [`await putRoute(db, { id, v: p })`, "Type 'Ltree' is not assignable to type 'Route'"],
      [`void c.isIdentical(p)`, "Argument of type 'Ltree' is not assignable"],
      [`void new pg.External()`, 'is private'],
      [`void app.email`, "Property 'email' does not exist"],
      [
        `const list = pg.must(pg.array(shared.citextType, [c]))
  void pg.arrayEquals(shared.citextType, list, list)`,
        'is not assignable to parameter of type',
      ],
    ] as const)
      expect([body, (await compiled(body)).join('\n')]).toEqual([
        body,
        expect.stringContaining(said),
      ])
    const generated = (await readdir(join(directory, 'generated'), { recursive: true }))
      .filter((path) => path.endsWith('.ts') && !path.includes('evaluator'))
      .map((path) => join(directory, 'generated', path))
    expect(strictestDiagnostics(generated)).toEqual([])
  }, 300_000)
})

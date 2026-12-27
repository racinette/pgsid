import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  DomainType,
  OrderedElementType,
  TextElementType,
} from '../../packages/runtime/src/element-type.js'
import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import type { Settings } from '../../packages/runtime/src/settings.js'
import { buildProject } from '../../src/project-runtime.js'
import { connected } from '../support/connected.js'
import {
  directDomains,
  domainAnswer,
  domainCases,
  domainFixture,
  domainNames,
  domainNumbers,
  domainRefusal,
  untranslatedDomains,
  type DomainName,
} from '../support/domain-cases.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

// The constructors of a project's domains, held against what the server makes of the same text given for a
// parameter of the domain, and the queries that take and give their values.

const pg = (await import(
  typescriptRuntimeModule('pg/index')
)) as typeof import('../../packages/runtime/src/pg/index.js')
const { decodeExternal } = (await import(
  typescriptRuntimeModule('external-codec')
)) as typeof import('../../packages/runtime/src/external-codec.js')
const { fromPg } = (await import(
  typescriptRuntimeModule('queryable')
)) as typeof import('../../packages/runtime/src/queryable.js')
const serverUrl = process.env['PGSID_TEST_SERVER_URL']

const encodings = ['UTF8', 'LATIN1', 'SQL_ASCII'] as const
type Encoding = (typeof encodings)[number]
const database = (encoding: Encoding) =>
  `pgsid_enc_probe_domains_ts_${process.pid}_${encoding.toLowerCase()}`

const pascal = (name: string): string =>
  name.replace(/(?:^|_)([a-z0-9])/gu, (_, letter: string) => letter.toUpperCase())
const camel = (name: string): string => {
  const alias = pascal(name)
  return alias[0]!.toLowerCase() + alias.slice(1)
}
const bare = (name: string): string => name.slice(name.indexOf('.') + 1)
const column = (name: string): string => name.replace('.', '_')

const schema = `${domainFixture}${domainNames
  .map((name) => `CREATE TABLE app.t_${column(name)} (id int4 PRIMARY KEY, v ${name});\n`)
  .join('')}CREATE TABLE app.lists (id int4 PRIMARY KEY, list app.email[], emails app.emails);
CREATE TYPE app.contact AS (id int4, e app.email);
CREATE TABLE app.guarded (e app.email, a app.asked, CONSTRAINT e_short CHECK (length(e) < 20), CONSTRAINT a_not_ok CHECK (a <> 'ok'));
CREATE TABLE app.strict (e app.email NOT NULL, g app.given, CONSTRAINT e_or_g CHECK (length(e) < 20 OR g = 'x'));
`
const queries = `${domainNames
  .map(
    (name) => `-- name: Echo${pascal(column(name))} :one
SELECT @v::${name} AS v;
-- name: Put${pascal(column(name))} :one
INSERT INTO app.t_${column(name)} (id, v) VALUES (1, @v)
  ON CONFLICT (id) DO UPDATE SET v = excluded.v RETURNING v;
`,
  )
  .join('')}-- name: PutList :one
INSERT INTO app.lists (id, list) VALUES (1, @v)
  ON CONFLICT (id) DO UPDATE SET list = excluded.list RETURNING list AS v;
-- name: PutEmails :one
INSERT INTO app.lists (id, emails) VALUES (2, @v)
  ON CONFLICT (id) DO UPDATE SET emails = excluded.emails RETURNING emails AS v;
-- name: PutText :exec
INSERT INTO app.t_app_email (id, v) VALUES (3, @v::text);
-- name: PutEither :exec
INSERT INTO app.t_app_email (id, v) VALUES (3, coalesce(@v::text, 'none'));
-- name: CastEmail :one
SELECT @v::text::app.email AS v;
-- name: CastAsked :one
SELECT @v::text::app.asked AS v;
-- name: CastList :one
SELECT @v::text[]::app.email[] AS v;
-- name: CastContact :one
SELECT ROW(1, @v::text::app.email)::app.contact AS v;
-- name: PutGuarded :one
INSERT INTO app.guarded (e, a) VALUES (@e::text::app.email, @a::text::app.asked) RETURNING e AS v;
-- name: PutStrict :exec
INSERT INTO app.strict (e, g) VALUES (@e, @g);
-- name: OfEmail :many
SELECT id FROM app.t_app_email WHERE v = @v;
`

const expressions = `-- name: LengthOfEmail
SELECT length(@v::app.email) AS v;
-- name: LengthOfAsked
SELECT length(@v::app.asked) AS v;
`

type Values = Readonly<Record<string, unknown>>
type Made = Result<unknown, SqlError>
type Query = (...args: unknown[]) => Promise<Result<{ v: unknown }, SqlError>>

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

describe.skipIf(!serverUrl)('domains in TypeScript', () => {
  let root: string
  let schemas: Readonly<Record<string, Values>>
  let query: (name: string) => Query
  let reported: readonly string[]

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pgsid-ts-domains-'))
    await mkdir(join(root, 'queries'), { recursive: true })
    await writeFile(join(root, 'schema.sql'), schema)
    await writeFile(join(root, 'queries/held.sql'), queries)
    await mkdir(join(root, 'expressions'))
    await writeFile(join(root, 'expressions/held.sql'), expressions)
    await writeFile(join(root, 'package.json'), '{"type":"module"}\n')
    await writeFile(
      join(root, 'pgsid.yaml'),
      `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      schema: { outDir: generated/schema }
      queries:
        out:
          queries: { types: generated/types, runtime: generated/runtime }
      expressions:
        out:
          expressions: { types: generated/expression-types, runtime: generated/expression-runtime }
`,
    )
    for (const encoding of encodings) {
      await over((client) =>
        client.query(
          `CREATE DATABASE ${database(encoding)} ENCODING '${encoding}' LOCALE 'C' TEMPLATE template0`,
        ),
      )
      await over((client) => client.query(schema), database(encoding))
    }
    const built = await buildProject({ baseDirectory: root })
    reported = built.state.diagnostics.map(({ diagnostic }) => diagnostic.message)
    schemas = {
      app: (await import(join(root, 'generated/schema/app/index.ts'))) as Values,
      other: (await import(join(root, 'generated/schema/other/index.ts'))) as Values,
    }
    const loaded: Record<string, Query> = {}
    for (const [, name] of queries.matchAll(/-- name: (\w+)/gu))
      Object.assign(loaded, await import(join(root, `generated/runtime/held/${name}.ts`)))
    query = (name) => loaded[name]!
  }, 300_000)
  afterAll(async () => {
    for (const encoding of encodings)
      await over((client) =>
        client.query(`DROP DATABASE IF EXISTS ${database(encoding)} WITH (FORCE)`),
      )
    if (root) await rm(root, { recursive: true, force: true })
  })

  const module = (name: DomainName): Values => schemas[name.slice(0, name.indexOf('.'))]!
  const own = (name: DomainName, from = module(name)) => {
    const key = camel(bare(name))
    return {
      type: from[`${key}Type`] as DomainType<unknown, unknown> & OrderedElementType<unknown>,
      // One that is a list of values is read of a text.
      strict: (typeof from[key] === 'object' ? from[`parse${pascal(bare(name))}`] : from[key]) as
        ((...args: unknown[]) => unknown) | undefined,
    }
  }
  const bottomType = (name: string): { parse(text: string, settings: Settings): Made } => {
    const types: Values = {
      text: pg.textType,
      varchar: pg.varcharType,
      bpchar: pg.bpcharType,
      // A name's own reader cuts it, which the constructor is to do.
      name: pg.textType,
      numeric: pg.numericType,
      int4: pg.int4Type,
      int8: pg.int8Type,
      float4: pg.float4Type,
      oid: pg.oidType,
      timestamptz: pg.timestamptzType,
      jsonb: pg.jsonbType,
      int4range: pg.int4rangeType,
      'int4[]': pg.arrayType(pg.int4Type),
      'varchar[]': pg.arrayType(pg.varcharType),
      'app.level': schemas['app']!['levelType'],
      'app.pair': schemas['app']!['pairType'],
      'app.ext': {
        parse: (text: string) => ({ ok: true, value: decodeExternal(text, 'app.ext') }),
      },
    }
    return types[name] as never
  }
  // What a constructor gives of a text, as the server answers it; what it throws where it is not decided.
  const constructed = (
    name: DomainName,
    make: ((...args: unknown[]) => unknown) | undefined,
    text: string,
    settings: Settings,
  ): unknown => {
    const base = pg.must(bottomType(domainCases[name].bottom).parse(text, settings) as never)
    if (directDomains.includes(name)) return { value: make!(base) }
    let result: Made
    try {
      result = (make!.length === 1 ? make!(base) : make!(settings, base)) as Made
    } catch (error) {
      return { thrown: (error as Error).message, name: (error as Error).name }
    }
    return result.ok ? { value: result.value } : domainRefusal(result.error)
  }
  // An answer with its value as text, which that of the server's is read again for.
  const shown = (name: DomainName, answer: unknown, settings: Settings): unknown => {
    if (typeof answer !== 'object' || !answer) return answer
    const { print = String } = own(name).type
    if ('value' in answer) return { text: answer.value === null ? null : print(answer.value) }
    if (!('text' in answer) || answer.text === null) return answer
    const { bottom } = domainCases[name]
    const text =
      bottom === 'timestamptz'
        ? (answer.text as string).replace(/^(\S+) (\S+)([+-]\d\d)$/u, '$1T$2$3:00')
        : (answer.text as string)
    const read = bottomType(bottom).parse(text, settings)
    return { text: print(pg.must(read as never)) }
  }

  it.each(encodings)('answers as the server does in %s', async (encoding) => {
    const undecided: string[] = []
    await over(async (client) => {
      await client.query("SET TIME ZONE 'Europe/Rome'")
      const session = await connected(fromPg(client as never))
      const { settings } = session
      for (const name of domainNames)
        for (const text of domainCases[name].texts) {
          const answer = shown(name, await domainAnswer(client, name, text), settings)
          const { strict } = own(name)
          const base = bottomType(domainCases[name].bottom).parse(text, settings)
          expect([name, text, base.ok]).toEqual([name, text, true])
          expect([name, strict === undefined]).toEqual([name, untranslatedDomains.includes(name)])
          if (!strict) continue
          const given = constructed(name, strict, text, settings) as object
          if ('thrown' in given) {
            undecided.push([name, text, given.thrown].join(' | '))
            continue
          }
          expect([name, text, shown(name, given, settings)]).toEqual([name, text, answer])
          if (!('value' in given)) continue
          const sent = await query(`echo${pascal(column(name))}`)(session, { v: given.value })
          expect([
            name,
            text,
            sent.ok ? shown(name, { value: sent.value.v }, settings) : domainRefusal(sent.error),
          ]).toEqual([name, text, answer])
        }
    }, database(encoding))
    // Nothing but a text whose encoding the checks do not read is undecided under a session's settings.
    if (encoding === 'UTF8') expect(undecided).toEqual([])
    else {
      expect(undecided).toContain(
        `app.short | é | pgsid: the check "a_ck" of app.short is unanswered: The evaluator does not evaluate non-ASCII text under server encoding ${encoding}.`,
      )
      for (const item of undecided)
        expect(item).toMatch(/\| [^|]*é[^|]* \| pgsid: .* is unanswered: /u)
    }
  })

  // A connection that tells what reached the server.
  const watched = async (client: Client) => {
    const sent: string[] = []
    const session = await connected(
      fromPg({
        query: (...args: unknown[]) => {
          const [first] = args as [string | { text: string }]
          sent.push(typeof first === 'string' ? first : first.text)
          return (client.query as (...args: unknown[]) => unknown)(...args)
        },
      } as never),
    )
    sent.length = 0
    return { session, sent }
  }
  const answered = async (made: Promise<Result<unknown, SqlError>>): Promise<unknown> => {
    const result = await made
    return result.ok ? 'read' : domainRefusal(result.error)
  }
  const refusal = (promise: Promise<unknown>): Promise<unknown> =>
    promise.then(
      () => 'read',
      (error: SqlError) => domainRefusal(error),
    )

  it('answers a NULL as the server does, which one written to a table is not sent for', async () => {
    const reached: string[] = []
    await over(async (client) => {
      const { session, sent } = await watched(client)
      for (const name of domainNames) {
        const answer = await domainAnswer(client, name, null)
        for (const args of [
          ['echo', { v: null }],
          ['put', { v: null }],
        ] as const) {
          sent.length = 0
          const result = await answered(
            query(`${args[0]}${pascal(column(name))}`)(session, args[1]),
          )
          expect([name, args[0], result]).toEqual([
            name,
            args[0],
            'text' in answer ? 'read' : answer,
          ])
          if (args[0] === 'put' && !('text' in answer) && sent.length) reached.push(name)
        }
      }
    }, database('UTF8'))
    // The server is left a NULL its NOT NULL alone refuses, where the statement may update a row instead, and one
    // whose checks, planned first, are not decided for it here.
    expect(reached).toEqual(['app.given', 'app.given_again', 'app.planned'])
  })

  it('does not check again a value that is one of the domain', async () => {
    await over(async (client) => {
      const { session, sent } = await watched(client)
      const { settings } = session
      const email = own('app.email')
      const bad = 'nope'
      const list = pg.must(pg.array(settings, email.type as never, [bad] as never) as never)
      const refused = {
        code: '23514',
        message: 'value for domain app.email violates check constraint "base_ck"',
        constraint: 'base_ck',
      }
      for (const [name, args] of [
        ['echoAppEmail', { v: bad }],
        ['putAppEmail', { v: bad }],
        ['putList', { v: list }],
        ['putEmails', { v: list }],
        ['putStrict', { e: bad, g: 'x' }],
      ] as const) {
        sent.length = 0
        expect([name, await answered(query(name)(session, args))]).toEqual([name, refused])
        expect([name, sent.length]).toEqual([name, 1])
      }
      // A value that is not of the domain has its column's domain for the server to ask.
      expect(await answered(query('putText')(session, { v: bad }))).toEqual(refused)
      expect(await answered(query('putEither')(session, { v: null }))).toEqual(refused)
      // The row's own checks are evaluated over it.
      sent.length = 0
      const long = `${'x'.repeat(30)}@`
      expect(await answered(query('putStrict')(session, { e: long, g: 'y' }))).toMatchObject({
        constraint: 'e_or_g',
      })
      expect(await answered(query('putStrict')(session, { e: null, g: 'x' }))).toMatchObject({
        code: '23502',
        message: 'null value in column "e" of relation "strict" violates not-null constraint',
      })
      expect(await answered(query('putStrict')(session, { e: 'a@', g: null }))).toEqual(
        await refusal(client.query('SELECT NULL::app.given')),
      )
      expect(sent).toEqual([])
    }, database('UTF8'))
  })

  it('leaves a value cast to the domain to the server', async () => {
    await over(async (client) => {
      const { session, sent } = await watched(client)
      const { settings } = session
      const list = (...texts: string[]) => pg.must(pg.array(settings, pg.textType, texts))
      const contact = schemas['app']!['contact'] as (settings: Settings, fields: object) => Made
      const email = own('app.email')
      const refused = (constraint: string, domain = 'app.email') => ({
        code: '23514',
        message: `value for domain ${domain} violates check constraint "${constraint}"`,
        constraint,
      })
      const held = pg.must(email.strict!(settings, 'a@x') as never)
      const long = `${'x'.repeat(30)}@`
      for (const [name, args, answer] of [
        ['castEmail', { v: 'a@x' }, 'a@x'],
        ['castEmail', { v: 'nope' }, refused('base_ck')],
        ['castAsked', { v: 'ok' }, 'ok'],
        ['castAsked', { v: 'bad' }, refused('a_ck', 'app.asked')],
        // The server meets the check that calls the function first, and it takes this value.
        ['castAsked', { v: 'no' }, refused('b_ck', 'app.asked')],
        ['castList', { v: list('a@x', 'b@x') }, list('a@x', 'b@x')],
        ['castList', { v: list('a@x', 'nope') }, refused('base_ck')],
        ['castContact', { v: 'a@x' }, pg.must(contact(settings, { id: 1, e: held }) as never)],
        ['castContact', { v: 'nope' }, refused('base_ck')],
        ['putGuarded', { e: 'a@x', a: 'fine' }, held],
        ['putGuarded', { e: 'nope', a: 'fine' }, refused('base_ck')],
        ['putGuarded', { e: 'a@x', a: 'bad' }, refused('a_ck', 'app.asked')],
        [
          'putGuarded',
          { e: long, a: 'fine' },
          {
            code: '23514',
            message: 'new row for relation "guarded" violates check constraint "e_short"',
            constraint: 'e_short',
          },
        ],
        // The server answers for the domain before the table's checks, of which this row fails one.
        ['putGuarded', { e: long, a: 'bad' }, refused('a_ck', 'app.asked')],
      ] as const) {
        sent.length = 0
        const result = await query(name)(session, args)
        const given = result.ok ? String(result.value.v) : domainRefusal(result.error)
        const expected =
          typeof answer === 'object' && 'code' in (answer as object) ? answer : String(answer)
        expect([name, args, given]).toEqual([name, args, expected])
        expect([name, args, sent.length]).toEqual([name, args, 1])
      }
    }, database('UTF8'))
  })

  it('checks the parameter of an expression before it answers, as the server does', async () => {
    const functions = `generated/expression-runtime/held`
    const lengthOf = async (name: string) =>
      Reflect.get(await import(join(root, functions, `${name}.ts`)), camel(name)) as (
        settings: Settings,
        params: object,
      ) => Made
    const [ofEmail, ofAsked] = [await lengthOf('LengthOfEmail'), await lengthOf('LengthOfAsked')]
    await over(async (client) => {
      const { settings } = await connected(fromPg(client as never))
      const server = (type: string, v: string) =>
        client.query(`SELECT length($1::${type}) AS v`, [v]).then(
          ({ rows }) => ({ ok: true, value: rows[0].v as number }),
          ({ code, message }: SqlError) => ({ ok: false, error: { code, message } }),
        )
      for (const v of ['a@b.c', 'nope'])
        expect(ofEmail(settings, { v }), v).toMatchObject(await server('app.email', v))
      // One of its checks is the server's to decide, so nothing is answered, whatever the others tell.
      for (const v of ['ab', 'no']) expect(() => ofAsked(settings, { v }), v).toThrow('unanswered')
    }, database('UTF8'))
  })

  it('keeps a value in a container of its domain', async () => {
    await over(async (client) => {
      const session = await connected(fromPg(client as never))
      const { settings } = session
      const email = own('app.email')
      const of = (text: string) => pg.must(email.strict!(settings, text) as never)
      const list = pg.must(
        pg.array(settings, email.type as never, [of('b@x'), null, of('a@x')] as never) as never,
      )
      const back = pg.must((await query('putList')(session, { v: list })) as never) as {
        v: unknown
      }
      expect(String(back.v)).toBe('{b@x,NULL,a@x}')
      const emails = own('app.emails' as DomainName)
      const few = pg.must(pg.array(settings, email.type as never, [of('b@x')] as never) as never)
      expect(
        String(
          (
            pg.must(
              (await query('putEmails')(session, {
                v: pg.must(emails.strict!(settings, few) as never),
              })) as never,
            ) as { v: unknown }
          ).v,
        ),
      ).toBe('{b@x}')
      expect(emails.strict!(settings, list)).toMatchObject({
        ok: false,
        error: { code: '23514', constraint: 'emails_check' },
      })
      // Text is read through the whole constructor, of an element too.
      expect(pg.parseArray(settings, email.type as never, '{a@x,nope}')).toMatchObject({
        ok: false,
        error: { code: '23514', constraint: 'base_ck' },
      })
      expect(
        pg.array(settings, own('app.present_last').type as never, [null] as never),
      ).toMatchObject({ ok: false, error: { code: '23502' } })
    }, database('UTF8'))
  })

  it('takes a plain number, which it refuses as the server refuses its text', async () => {
    await over(async (client) => {
      for (const [name, values] of domainNumbers)
        for (const value of values) {
          const made = (own(name).strict! as (value: unknown) => Made)(value)
          const given = made.ok ? { value: made.value } : domainRefusal(made.error)
          const answer = await domainAnswer(client, name, String(value))
          expect([name, value, shown(name, given, {})]).toEqual([
            name,
            value,
            shown(name, answer, {}),
          ])
        }
    }, database('UTF8'))
    const count = own('app.count').strict! as (value: unknown) => Made
    expect(() => count('5')).toThrow(TypeError)
    expect(() => count(5n)).toThrow(TypeError)
    expect(count(1.5)).toEqual(pg.int4(1.5))
    // A container of the domain takes the values its constructor makes.
    expect(own('app.positive').type.construct(1, {})).toEqual({ ok: true, value: 1 })
  })

  it('compares two values as the type beneath the domain does', () => {
    const { type } = own('app.amt')
    const [one, same, two] = ['1.0', '1.00', '2'].map((text) =>
      pg.must(
        (own('app.amt').strict! as (value: unknown) => never)(
          pg.must(pg.numericType.parse(text, {})),
        ),
      ),
    )
    expect(type.equals(one, same)).toBe(true)
    expect(type.key(one)).toBe(type.key(same))
    expect(type.compare(one, two, undefined)).toBe(-1)
    const level = own('app.hi').type
    expect(level.compare('mid', 'high', undefined)).toBe(-1)
    expect(level.equals('mid', 'mid')).toBe(true)
    const slug = own('app.slug').type as unknown as TextElementType
    expect(slug.collation).toBe(pg.collationC)
    expect(slug.compare('B', 'a', slug.collation)).toBeLessThan(0)
  })

  it('tells by the order of the server what it refuses and what is not decided', () => {
    const at = (text: string) => pg.must(pg.timestamptzType.parse(text, {}))
    const [ten, old, late, always] = [
      '2020-01-01T10:10:00Z',
      '1990-01-01T10:10:00Z',
      '2040-01-01T10:10:00Z',
      'infinity',
    ].map(at)
    const last = own('app.early_last')
    const first = own('app.finite')
    const refused = (constraint: string) => ({ ok: false, error: { code: '23514', constraint } })
    // The hour of a time needs the session's zone.
    for (const value of [ten, old, late])
      expect(() => last.strict!({}, value)).toThrow(
        /the check "a_ck" of app\.early_last .*timeZone\)/su,
      )
    // A refusal the server meets before what is not decided is its answer.
    expect(first.strict!({}, always)).toMatchObject(refused('a_ck'))
    expect(() => first.strict!({}, ten)).toThrow(/b_ck/u)
    // Nor is a modifier always decided.
    for (const name of ['app.code', 'app.sub_code'] as const)
      expect(() => own(name).strict!({}, 'ééé')).toThrow(/is unanswered/u)
    // A text read as a value of the domain passes the same.
    expect(() => last.type.parse('2040-01-01T10:10:00Z', {})).toThrow(/a_ck/u)
    for (const name of ['app.asked', 'app.only_asked', 'app.external_checked'] as const)
      expect(() => own(name).type.parse('no', {})).toThrow(/is unanswered/u)
  })

  it('has a constructor for each domain but one with a check left out, which it reports', () => {
    for (const name of domainNames) {
      const { type, strict } = own(name)
      expect([name, type.type, strict !== undefined]).toEqual([
        name,
        name,
        !untranslatedDomains.includes(name),
      ])
    }
    // Those a setting decides take the settings.
    for (const [name, count] of [
      ['app.positive', 1],
      ['app.amt', 1],
      ['app.count', 1],
      ['app.weight', 1],
      ['app.hi', 1],
      ['app.few', 1],
      ['app.username', 1],
      ['app.code', 2],
      ['app.early', 2],
      ['app.email', 2],
    ] as const)
      expect([name, own(name).strict!.length]).toEqual([name, count])
    expect(reported).toEqual([
      'Domain app.asked has no constructor, since its check "a_ck" is left to the server: only the database or the session decides it. A query can make its value by a cast, such as $1::text::app.asked',
      'Domain app.external_checked has no constructor, since its check "external_checked_check" is left to the server: the evaluator does not support what it calls or reads. A query can make its value by a cast, such as $1::text::app.ext::app.external_checked',
      'Domain app.only_asked has no constructor, since its check "only_asked_check" is left to the server: only the database or the session decides it. A query can make its value by a cast, such as $1::text::app.only_asked',
      'Type app.ext is one pgsid knows nothing of: its values are read from the server and sent back as they are, and none is made in the program. A query makes one of a text by a cast, such as $1::text::app.ext',
    ])
  })

  it("lists the checks of a column of the domain with its table's", async () => {
    const { evaluateAppStrictChecks } = (await import(
      join(root, 'generated/schema/app/checks.ts')
    )) as Record<string, (settings: Settings, row: object) => { value: { constraint: string }[] }>
    const { settings } = await over(
      async (client) => connected(fromPg(client as never)),
      database('UTF8'),
    )
    expect(
      evaluateAppStrictChecks!(settings, { e: 'nope', g: 'x' }).value.map(
        ({ constraint }) => constraint,
      ),
    ).toEqual(['base_ck', 'e_or_g'])
  })

  it('has a type of its own, which is one of the type beneath it', async () => {
    await writeFile(
      join(root, 'usage.ts'),
      `import * as app from './generated/schema/app/index.js'
import * as other from './generated/schema/other/index.js'
import * as pg from '@pgsid/runtime/pg'
declare const settings: Parameters<typeof app.email>[0]
declare const plainInt: pg.Int4
declare const takesText: (value: string) => void
declare const takesEmail: (value: app.Email) => void
declare const takesWork: (value: app.WorkEmail) => void
const work: app.WorkEmail = pg.must(app.workEmail(settings, 'a@corp.example'))
const lead: app.LeadEmail = pg.must(app.leadEmail(settings, work))
const near: other.Near = pg.must(other.near(settings, work))
takesWork(work)
takesWork(lead)
takesWork(near)
takesEmail(work)
takesEmail(lead)
takesText(work)
const user: app.Username = app.username('x')
const positive: app.Positive = pg.must(app.positive(1))
const again: app.Positive = pg.must(app.positive(positive))
const count: app.Count = pg.must(app.count(plainInt))
const counts = pg.must(pg.array(settings, app.countType, [count, null]))
const big: app.Big = pg.must(app.big(5n))
const weight: app.Weight = pg.must(app.weight(0.1))
const plain: pg.Int4 = positive
const number: number = positive
const hi: app.Hi = app.hi.mid
const level: app.Level = app.level[hi]
const few: app.Few = pg.must(app.few(pg.must(pg.array(settings, pg.int4Type, [1]))))
const size: number = few.dimensions.length
const emails = pg.must(pg.array(settings, app.emailType, [work, null]))
const inhabited: [app.LeadEmail] extends [never] ? never : true = true
const sorted: app.Hi[] = [hi].sort((l, r) => app.hiType.compare(l, r, undefined))
// @ts-expect-error a domain beneath is not the one over it
takesWork(pg.must(app.email(settings, 'a@b.c')))
// @ts-expect-error a text
takesEmail('a@b.c')
// @ts-expect-error a domain beside it
takesEmail(user)
// @ts-expect-error a domain of one name in another schema
takesEmail(pg.must(other.email(settings, 'a@b.c')))
// @ts-expect-error a value of the type beneath
const none: app.Positive = plain
// @ts-expect-error a value of the enum beneath
const low: app.Hi = level
// @ts-expect-error an element that no constructor made
pg.array(settings, app.emailType, ['a@b.c'])
// @ts-expect-error a number that no constructor made
pg.array(settings, app.countType, [5])
// @ts-expect-error a text for a number
app.count('5')
// @ts-expect-error a bigint for a number
app.count(5n)
// @ts-expect-error a number for a bigint
app.big(5)
// @ts-expect-error a result, which it may refuse
const direct: app.Count = app.count(5)
// @ts-expect-error the settings are not given
app.email('a@b.c')
// @ts-expect-error the check of it is the server's
app.asked('ok')
void [again, counts, big, weight, direct, near, number, size, emails, inhabited, sorted, none, low]
`,
    )
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)
})

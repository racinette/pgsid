import { describe, expect, it } from 'vitest'
import {
  mapRewrittenOffset,
  parseQueryFile,
  rewriteNamedParameters,
  tokenAtCharacter,
} from '../../src/query-file.js'

const parsedFile = async (...args: Parameters<typeof parseQueryFile>) => {
  const result = await parseQueryFile(...args)
  if (!('file' in result)) throw new Error(`The file does not parse: ${result.failure.message}`)
  return result.file
}

const parseFailure = async (...args: Parameters<typeof parseQueryFile>) => {
  const result = await parseQueryFile(...args)
  if (!('failure' in result)) throw new Error('The file parses')
  return result.failure
}

const rewritten = async (sql: string) => {
  const result = await rewriteNamedParameters(sql)
  if (!('rewrite' in result)) throw new Error(`The text is refused: ${result.failure.message}`)
  return result.rewrite
}

describe('rewriteNamedParameters', () => {
  it('numbers first appearances and reuses repeated names', async () => {
    const rewrite = await rewritten('SELECT @account_id, @label, @account_id, @"Case Sensitive"')
    expect(rewrite.sql).toBe('SELECT $1, $2, $1, $3')
    expect(rewrite.parameters.map(({ name, index }) => ({ name, index }))).toEqual([
      { name: 'account_id', index: 1 },
      { name: 'label', index: 2 },
      { name: 'Case Sensitive', index: 3 },
    ])
    expect(rewrite.parameters[0]!.occurrences).toHaveLength(2)
  })

  it('uses PostgreSQL tokens around strings, comments, dollar quoting, and operators', async () => {
    const rewrite = await rewritten(`
      SELECT '@string', $$@dollar$$, value @> @filter,
             value @ spaced, value@tight,
             /* outer /* @nested */ still */ @actual
      -- @comment
    `)
    expect(rewrite.sql).toContain("'@string', $$@dollar$$")
    expect(rewrite.sql).toContain('value @> $1')
    expect(rewrite.sql).toContain('value @ spaced')
    expect(rewrite.sql).toContain('value$2')
    expect(rewrite.sql).toContain('*/ $3')
    expect(rewrite.parameters.map((parameter) => parameter.name)).toEqual([
      'filter',
      'tight',
      'actual',
    ])
  })

  it('rejects mixing named and positional parameters', async () => {
    expect(await rewriteNamedParameters('SELECT $1, @account_id')).toMatchObject({
      failure: { code: 'mixed-parameters', start: 7, end: 9 },
    })
  })

  it('maps rewritten byte offsets back through changing replacement lengths', async () => {
    const rewrite = await rewritten("SELECT 'é', @long_name, @x")
    expect(rewrite.sql).toBe("SELECT 'é', $1, $2")
    expect(mapRewrittenOffset(rewrite, Buffer.byteLength("SELECT 'é', "))).toBe(
      Buffer.byteLength("SELECT 'é', "),
    )
    expect(mapRewrittenOffset(rewrite, Buffer.byteLength("SELECT 'é', $1, "))).toBe(
      Buffer.byteLength("SELECT 'é', @long_name, "),
    )
  })
})

describe('tokenAtCharacter', () => {
  it('finds the bytes of the token a count of code points reaches', async () => {
    const sql = 'SELECT \'\u{1F642}é\' AS "naïve",  x'
    const quoted = Buffer.byteLength("SELECT '\u{1F642}é' AS ")
    expect(await tokenAtCharacter(sql, 0)).toEqual({ start: 0, end: 6 })
    // Inside a token, as well as at its start.
    expect(await tokenAtCharacter(sql, 8)).toEqual({ start: 7, end: quoted - 4 })
    expect(await tokenAtCharacter(sql, 15)).toEqual({ start: quoted, end: quoted + 8 })
    // Whitespace is its one character; past the end is the empty range there.
    expect(await tokenAtCharacter(sql, 23)).toEqual({ start: quoted + 9, end: quoted + 10 })
    expect(await tokenAtCharacter(sql, 30)).toEqual({ start: quoted + 12, end: quoted + 12 })
  })
})

describe('parseQueryFile', () => {
  it('extracts every command and parses nested statements after rewriting', async () => {
    const parsed = await parsedFile(`
      -- name: FindAccount :one
      WITH matching AS (
        SELECT id FROM accounts WHERE tenant_id = @tenant
      )
      SELECT id FROM matching WHERE id = @id;

      -- name: ListAccounts :many
      SELECT id FROM accounts WHERE tenant_id = @tenant;

      -- name: RenameAccount :exec
      UPDATE accounts SET name = @name WHERE id = @id;

      -- name: DeleteAccounts :execrows
      DELETE FROM accounts WHERE tenant_id = @tenant;
    `)

    expect(parsed.queries.map(({ name, command }) => ({ name, command }))).toEqual([
      { name: 'FindAccount', command: 'one' },
      { name: 'ListAccounts', command: 'many' },
      { name: 'RenameAccount', command: 'exec' },
      { name: 'DeleteAccounts', command: 'execrows' },
    ])
    expect(parsed.queries[0]!.sql).toContain('tenant_id = $1')
    expect(parsed.queries[0]!.sql).toContain('id = $2')
    expect(parsed.queries[0]!.stmt).toHaveProperty('SelectStmt')
    expect(parsed.queries[2]!.stmt).toHaveProperty('UpdateStmt')
  })

  it.each([{}, { expressions: true }])(
    'reads an empty file as no entries (%j)',
    async (options) => {
      expect(await parsedFile('', options)).toEqual({ queries: [] })
    },
  )

  it('recognizes annotations only when the comment owns its line', async () => {
    const parsed = await parsedFile(`
      -- name: Literal :one
      SELECT '-- name: Fake :many' AS value; -- name: AlsoFake :exec
    `)
    expect(parsed.queries.map((query) => query.name)).toEqual(['Literal'])
  })

  it('ends a statement at its last token, leaving comments after it to no query', async () => {
    const parsed = await parsedFile(
      [
        '-- name: First :many',
        'SELECT 1 -- kept, the statement goes on',
        '  AS one;',
        '',
        '-- About Second.',
        '/* Also about Second. */',
        '-- name: Second :many',
        'SELECT 2',
        '-- After Second.',
      ].join('\n'),
    )
    expect(parsed.queries.map((query) => query.sql)).toEqual([
      'SELECT 1 -- kept, the statement goes on\n  AS one;',
      'SELECT 2',
    ])
    expect(await parseFailure('-- name: Comment :one\n-- Only a comment.\n')).toMatchObject({
      code: 'empty-query',
    })
  })

  it('rejects duplicate names, empty blocks, multiple statements, and bare SQL', async () => {
    const cases = [
      {
        source: '-- name: Same :one\nSELECT 1;\n-- name: Same :many\nSELECT 2;',
        code: 'duplicate-name',
      },
      { source: '-- name: Empty :one\n', code: 'empty-query' },
      { source: '-- name: Two :many\nSELECT 1; SELECT 2;', code: 'multiple-statements' },
      { source: 'SELECT 0;\n-- name: One :one\nSELECT 1;', code: 'unnamed-statement' },
    ]
    for (const fixture of cases) {
      expect(await parseFailure(fixture.source)).toMatchObject({ code: fixture.code })
    }
  })

  it.each([
    [
      '-- name: List :manyy',
      'unsupported-command',
      'Query "List" has the command ":manyy", which pgsid does not support; the commands are :one, :many, :exec and :execrows',
    ],
    [
      '-- name: Load :copyfrom',
      'unsupported-command',
      'Query "Load" has the command ":copyfrom", which pgsid does not support; the commands are :one, :many, :exec and :execrows',
    ],
    [
      '-- name: List',
      'invalid-name-line',
      'Query "List" has no command: a name line is `-- name: <Name> :one|:many|:exec|:execrows`',
    ],
    [
      '-- name: List many',
      'invalid-name-line',
      'A name line is `-- name: <Name> :one|:many|:exec|:execrows`',
    ],
    [
      '-- name: 1List :many',
      'invalid-name-line',
      'A name line is `-- name: <Name> :one|:many|:exec|:execrows`',
    ],
    [
      '-- name: List :many extra',
      'invalid-name-line',
      'A name line is `-- name: <Name> :one|:many|:exec|:execrows`',
    ],
  ])('reports the name line %s for what is wrong with it', async (line, code, message) => {
    const prefix = '-- name: Valid :one\nSELECT 1;\n'
    expect(await parseFailure(`${prefix}${line}\nSELECT 2;`)).toMatchObject({
      code,
      message,
      start: Buffer.byteLength(prefix),
      end: Buffer.byteLength(prefix + line),
    })
  })

  it('reports a malformed name line of an expression file', async () => {
    expect(
      await parseFailure('-- name: Total :one2\nSELECT 1;', { expressions: true }),
    ).toMatchObject({ code: 'expression-command' })
    expect(
      await parseFailure('-- name: Total extra\nSELECT 1;', { expressions: true }),
    ).toMatchObject({
      code: 'invalid-name-line',
      message: 'An expression name line is `-- name: <Name>`',
    })
  })

  it.each([
    ['get_users1', 'GetUsers1', 'getusers1'],
    ['GetUsers', 'getusers', 'getusers'],
    ['get__users', '_get_users_', 'getusers'],
    ['Get_Users1', 'GetUsers_1', 'getusers1'],
  ])('rejects names %s and %s with the same normalized name', async (first, second, normalized) => {
    const prefix = `-- name: ${first} :one\nSELECT 'é';\n`
    const annotation = `-- name: ${second} :many`
    expect(await parseFailure(`${prefix}${annotation}\nSELECT 2;`)).toMatchObject({
      code: 'duplicate-name',
      message: `Query names ${JSON.stringify(first)} and ${JSON.stringify(second)} are not unique after removing symbols and lowercasing (${JSON.stringify(normalized)})`,
      start: Buffer.byteLength(prefix),
      end: Buffer.byteLength(prefix + annotation),
    })
  })

  it.each(['queries', 'Queries', '_quer_ies_', 'pgsid', 'PgSid', '_pg_sid_'])(
    'rejects reserved normalized query name %s with annotation byte coordinates',
    async (name) => {
      const prefix = "-- name: Valid :one\nSELECT 'é';\n"
      const annotation = `-- name: ${name} :one`
      expect(await parseFailure(`${prefix}${annotation}\nSELECT 1;`)).toMatchObject({
        code: 'reserved-name',
        start: Buffer.byteLength(prefix),
        end: Buffer.byteLength(prefix + annotation),
      })
    },
  )

  it.each(['_', '__'])('rejects query name %s that normalizes to empty', async (name) => {
    expect(await parseFailure(`-- name: ${name} :one\nSELECT 1;`)).toMatchObject({
      code: 'invalid-name',
    })
  })

  it('preserves original names and distinguishes digits', async () => {
    const parsed = await parsedFile(
      '-- name: get_users1 :one\nSELECT 1;\n-- name: GetUsers2 :many\nSELECT 2;',
    )
    expect(parsed.queries.map((query) => query.name)).toEqual(['get_users1', 'GetUsers2'])
  })

  it('scopes normalized name uniqueness to each source file', async () => {
    const first = await parsedFile('-- name: get_users1 :one\nSELECT 1;')
    const second = await parsedFile('-- name: GetUsers1 :many\nSELECT 2;')
    expect(first.queries[0]!.name).toBe('get_users1')
    expect(second.queries[0]!.name).toBe('GetUsers1')
  })

  it('reports parse errors in original byte coordinates', async () => {
    const source = "-- name: Broken :one\nSELECT 'é \u{1F642}', @long_parameter +;"
    const failure = await parseFailure(source)
    expect(failure).toMatchObject({ code: 'parse-error' })
    expect(Buffer.from(source).subarray(failure.start, failure.end).toString('utf8')).toBe(';')
  })

  it('reports the token a parse error is at', async () => {
    const source = "-- name: Broken :many\nSELECT 'é \u{1F642}', @limit::int FROM WHERE;"
    expect(await parseFailure(source)).toMatchObject({
      code: 'parse-error',
      start: Buffer.byteLength("-- name: Broken :many\nSELECT 'é \u{1F642}', @limit::int FROM "),
      end: Buffer.byteLength("-- name: Broken :many\nSELECT 'é \u{1F642}', @limit::int FROM WHERE"),
    })
  })

  // PostgreSQL's scanner reports a construct left open at its start, naming the text from there to
  // the end, and a token it cannot read at that token; also where a syntax error PostgreSQL's
  // parser would meet first precedes it, such as a parameter where the grammar takes no
  // expression, and where the token's text appears earlier inside a comment.
  it.each([
    [
      'a quoted string',
      "-- name: Broken :one\nSELECT 'é \u{1F642}', ",
      "'abc",
      'unterminated quoted string at or near "\'abc"',
      {},
    ],
    [
      'a quoted identifier',
      "-- name: Broken :one\nSELECT 'é \u{1F642}', ",
      '"abc',
      'unterminated quoted identifier at or near ""abc"',
      {},
    ],
    [
      'a dollar-quoted string',
      "-- name: Broken :one\nSELECT 'é \u{1F642}', ",
      '$q$abc',
      'unterminated dollar-quoted string at or near "$q$abc"',
      {},
    ],
    [
      'a block comment',
      "-- name: Broken :one\nSELECT 'é \u{1F642}', 1 ",
      '/* a /* b */',
      'unterminated /* comment at or near "/* a /* b */"',
      {},
    ],
    [
      'a string after a syntax error',
      '-- name: Page :many\nSELECT 1 FETCH FIRST @n ROWS ONLY;\n\n-- name: Broken :one\nSELECT ',
      "'abc",
      'unterminated quoted string at or near "\'abc"',
      {},
    ],
    [
      'a numeric literal after a syntax error and a comment naming it',
      '-- name: Page :many\nSELECT 1 FETCH FIRST @n ROWS ONLY; -- 123abc\n\n-- name: Broken :one\nSELECT ',
      '123abc;',
      'trailing junk after numeric literal at or near "123abc"',
      {},
    ],
    [
      'a string in an expression file',
      "-- name: Label\nSELECT 'é \u{1F642}' || ",
      "'abc",
      'unterminated quoted string at or near "\'abc"',
      { expressions: true },
    ],
  ])('reports where the scanner stops in %s', async (_, before, rest, message, options) => {
    const start = Buffer.byteLength(before)
    expect(await parseFailure(`${before}${rest}`, options)).toMatchObject({
      code: 'parse-error',
      message,
      start,
      end: start + 1,
    })
  })

  // PostgreSQL's scanner names no text for these; the parser reaches them past the syntax errors
  // before them.
  it.each([
    ['an invalid Unicode escape', "E'\\u12x'", 2, 'invalid Unicode escape', 1],
    [
      'a surrogate pair cut off by the end',
      "E'\\uD800",
      8,
      'invalid Unicode surrogate pair at end of input',
      0,
    ],
  ])(
    'reports where the scanner stops in %s after syntax errors',
    async (_, text, offset, message, length) => {
      const before =
        "-- name: Page :many\nSELECT 1 FETCH FIRST @n ROWS ONLY OFFSET @m ROWS;\n\n-- name: Broken :one\nSELECT 'é \u{1F642}', "
      const start = Buffer.byteLength(before) + offset
      expect(await parseFailure(`${before}${text}`)).toEqual({
        code: 'parse-error',
        message,
        start,
        end: start + length,
      })
    },
  )

  it('reports parameter errors in file coordinates', async () => {
    const source = '-- name: Mixed :one\nSELECT $1, @named;'
    expect(await parseFailure(source)).toMatchObject({
      code: 'mixed-parameters',
      start: Buffer.byteLength('-- name: Mixed :one\nSELECT '),
      end: Buffer.byteLength('-- name: Mixed :one\nSELECT $1'),
    })
  })
})

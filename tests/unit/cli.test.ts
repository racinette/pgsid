import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeGoModule } from '../support/go-module.js'
import { writeRuntimeDependency } from '../support/rust-crate.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runCli, type CliEnvironment } from '../../src/cli.js'
import {
  EMPTY_PROJECT_BUILD_STATE,
  type ProjectBuildUpdate,
  type ProjectDiagnostic,
} from '../../src/project-build.js'
import { ProjectSchemaError, type ProjectRuntime } from '../../src/project-runtime.js'
import type { QueryAnalysisItem } from '../../src/query-analysis.js'
import { reconcileQueryBatch, type QueryBatchFileState } from '../../src/query-batch.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const update = (...diagnostics: ProjectDiagnostic[]): ProjectBuildUpdate => ({
  state: { ...EMPTY_PROJECT_BUILD_STATE, diagnostics },
  events: [],
  stats: {
    parseCacheHits: 0,
    parseCacheMisses: 0,
    analysisCacheHits: 0,
    analysisCacheMisses: 0,
    renderCacheHits: 0,
    renderCacheMisses: 0,
  },
})

const batchFile = (content: string): QueryBatchFileState => ({
  path: 'queries/account.sql',
  content,
  contentHash: 'snapshot',
  routes: [],
  queries: [],
  diagnostics: [],
})

const output = (cwd = '/workspace') => {
  let stdout = ''
  let stderr = ''
  const environment: CliEnvironment = {
    cwd,
    writeOutput: (content) => {
      stdout += content
    },
    writeError: (content) => {
      stderr += content
    },
  }
  return {
    environment,
    stdout: () => stdout,
    stderr: () => stderr,
  }
}

describe('runCli', () => {
  it('prints help without starting a build', async () => {
    const io = output()
    const build = vi.fn()

    const exitCode = await runCli(['--help'], { ...io.environment, build })

    expect(exitCode).toBe(0)
    expect(io.stdout()).toContain('Usage: pgsid [generate|check|watch]')
    expect(build).not.toHaveBeenCalled()
  })

  const packageVersion = async (): Promise<string> =>
    (
      JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as {
        version: string
      }
    ).version

  it.each([['--version'], ['-v']])('prints the version for %s', async (flag) => {
    const io = output()

    expect(await runCli([flag], io.environment)).toBe(0)
    expect(io.stdout()).toBe(`pgsid ${await packageVersion()}\n`)
    expect(io.stderr()).toBe('')
  })

  it('prints the version instead of running a command, as it prints help', async () => {
    const io = output()
    const build = vi.fn()
    const watch = vi.fn()

    expect(
      await runCli(['check', '--strict', '-v', '--config', 'pgsid.yaml'], {
        ...io.environment,
        build,
      }),
    ).toBe(0)
    expect(await runCli(['watch', '--version'], { ...io.environment, watch })).toBe(0)
    expect(io.stdout()).toBe(`pgsid ${await packageVersion()}\n`.repeat(2))
    expect(build).not.toHaveBeenCalled()
    expect(watch).not.toHaveBeenCalled()
  })

  it('prints help, not the version, when asked for both', async () => {
    const io = output()

    expect(await runCli(['--version', '--help'], io.environment)).toBe(0)
    expect(io.stdout()).toContain('Usage: pgsid [generate|check|watch]')
    expect(io.stdout()).toContain('-v, --version')
    expect(io.stdout()).not.toContain(`pgsid ${await packageVersion()}`)
  })

  it('rejects an unknown argument beside --version', async () => {
    const io = output()

    expect(await runCli(['--version', '--wat'], io.environment)).toBe(2)
    expect(io.stdout()).toBe('')
    expect(io.stderr()).toContain('Unknown argument "--wat"')
  })

  it('checks a selected config and exits nonzero for errors', async () => {
    const io = output()
    const content = 'SELECT 1;\n\t\u{1F642} SELECT ,;\n'
    const start = Buffer.byteLength('SELECT 1;\n\t\u{1F642} SELECT ')
    const built = update({
      source: 'query',
      path: 'queries/account.sql',
      diagnostic: { code: 'parse-error', message: 'syntax error', start, end: start + 1 },
    })
    const build = vi.fn(async () => ({
      ...built,
      state: {
        ...built.state,
        queryBatch: { parseCache: {}, files: { 'queries/account.sql': batchFile(content) } },
      },
    }))

    const exitCode = await runCli(['check', '--config', 'config/pgsid.yaml'], {
      ...io.environment,
      build,
    })

    expect(exitCode).toBe(1)
    expect(build).toHaveBeenCalledWith({
      configPath: '/workspace/config/pgsid.yaml',
      write: false,
      strict: false,
    })
    // The tab and the emoji count one column each.
    expect(io.stdout()).toBe(
      'queries/account.sql:2:11: error parse-error: syntax error\n' +
        'pgsid: 1 error(s), 0 warning(s), 0 info\n',
    )
  })

  it('prints where a schema diagnostic points by line and column', async () => {
    const io = output()
    const content = Buffer.from(
      'CREATE TABLE a (id int);\r\nCREATE VIEW v AS SELECT nope FROM a;\n',
    )
    const start = content.indexOf('nope')
    const diagnostic = (range: { start: number; end: number } | null) => ({
      message: 'column "nope" does not exist',
      code: '42703',
      severity: 'warning' as const,
      hint: undefined,
      detail: undefined,
      range,
      original: { source: 'internal' as const, error: new Error('nope') },
    })
    const build = async () =>
      update(
        {
          source: 'schema',
          path: 'migrations/001.sql',
          content,
          diagnostic: diagnostic({ start, end: start + 4 }),
        },
        { source: 'schema', path: 'migrations/001.sql', content, diagnostic: diagnostic(null) },
        { source: 'schema', path: null, diagnostic: diagnostic({ start: 0, end: 1 }) },
      )

    expect(await runCli(['check'], { ...io.environment, build })).toBe(0)
    expect(io.stdout()).toBe(
      'migrations/001.sql:2:25: warning 42703: column "nope" does not exist\n' +
        'migrations/001.sql: warning 42703: column "nope" does not exist\n' +
        '<schema>: warning 42703: column "nope" does not exist\n' +
        'pgsid: 0 error(s), 3 warning(s), 0 info\n',
    )
  })

  it("prints a query's analysis diagnostic at the line and column of its statement", async () => {
    const io = output()
    const content = '-- name: First :one\nSELECT 1;\n\n-- name: GetAccount :many\n  SELECT 2;\n'
    const batch = (await reconcileQueryBatch([{ path: 'queries/account.sql', content }])).state
    const query = batch.files['queries/account.sql']!.queries[1]!
    const build = async () => ({
      ...update(),
      state: {
        ...update().state,
        queryBatch: batch,
        queryAnalysis: {
          cache: {},
          analyses: { [query.id]: { query } as unknown as QueryAnalysisItem },
        },
        diagnostics: [
          {
            source: 'analysis' as const,
            queryId: query.id,
            diagnostic: {
              code: 'nullability-unsupported' as const,
              severity: 'warning' as const,
              message: 'unsupported expression',
            },
          },
          {
            source: 'codegen' as const,
            target: 'go',
            queryId: query.id,
            diagnostic: {
              code: 'unsupported-type',
              severity: 'error' as const,
              queryId: query.id,
              message: 'no Go type',
            },
          },
          {
            source: 'analysis' as const,
            queryId: 'queries/gone.sql#Gone',
            diagnostic: {
              code: 'nullability-unsupported' as const,
              severity: 'warning' as const,
              message: 'unsupported expression',
            },
          },
        ],
      },
    })

    expect(await runCli(['check'], { ...io.environment, build })).toBe(1)
    expect(io.stdout()).toBe(
      'queries/account.sql:5:3: warning nullability-unsupported: query GetAccount: unsupported expression\n' +
        'queries/account.sql:5:3: error unsupported-type: query GetAccount: no Go type\n' +
        'queries/gone.sql#Gone: warning nullability-unsupported: unsupported expression\n' +
        'pgsid: 1 error(s), 2 warning(s), 0 info\n',
    )
  })

  it('ends the report of a migration that fails with the summary line', async () => {
    const io = output()
    const content = Buffer.from('CREATE TABLE a (id int);\nCREATE TABLE b (id nope);\n')
    const start = content.indexOf('nope')
    const failure = new ProjectSchemaError(
      'migrations/001.sql',
      [
        {
          message: 'type "nope" does not exist',
          code: '42704',
          severity: 'error',
          hint: undefined,
          detail: undefined,
          range: { start, end: start + 4 },
          original: { source: 'internal', error: new Error('nope') },
        },
      ],
      content,
    )

    expect(
      await runCli(['check'], {
        ...io.environment,
        build: async () => {
          throw failure
        },
      }),
    ).toBe(1)
    expect(io.stderr()).toBe('')
    expect(io.stdout()).toBe(
      'migrations/001.sql:2:20: error 42704: type "nope" does not exist\n' +
        'pgsid: 1 error(s), 0 warning(s), 0 info\n',
    )
  })

  it('promotes analysis warnings only in strict mode', async () => {
    const diagnostic: ProjectDiagnostic = {
      source: 'analysis',
      queryId: 'queries/account.sql#GetAccount',
      diagnostic: {
        code: 'nullability-unsupported',
        severity: 'warning',
        message: 'unsupported expression',
      },
    }
    const normal = output()
    const strict = output()

    expect(await runCli([], { ...normal.environment, build: async () => update(diagnostic) })).toBe(
      0,
    )
    expect(
      await runCli(['--strict'], {
        ...strict.environment,
        build: async () => update(diagnostic),
      }),
    ).toBe(1)
    expect(normal.stdout()).toContain('warning nullability-unsupported')
    expect(strict.stdout()).toContain('error nullability-unsupported')
  })

  it('generates by default and reports the files it removes', async () => {
    const io = output()
    const build = vi.fn(async () => ({
      ...update(),
      outputs: { removed: ['gen/old.ts', 'gen/older.ts'] },
    }))

    expect(await runCli([], { ...io.environment, build })).toBe(0)
    expect(await runCli(['generate'], { ...io.environment, build })).toBe(0)

    expect(build).toHaveBeenNthCalledWith(1, { baseDirectory: '/workspace', strict: false })
    expect(build).toHaveBeenNthCalledWith(2, { baseDirectory: '/workspace', strict: false })
    expect(io.stdout()).toBe(
      'pgsid: removed gen/old.ts\npgsid: removed gen/older.ts\npgsid: check passed\n'.repeat(2),
    )
  })

  it('runs the one-shot project build from the command boundary', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
    roots.push(root)
    await Promise.all([
      mkdir(join(root, 'migrations')),
      mkdir(join(root, 'queries')),
      writeFile(
        join(root, 'pgsid.yaml'),
        `migrations: [{ tool: sql, paths: [migrations/*.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      queries:
        out:
          queries: generated
`,
      ),
    ])
    await Promise.all([
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE account (id bigint);'),
      writeFile(
        join(root, 'queries/account.sql'),
        '-- name: ListAccounts :many\nSELECT id FROM account;',
      ),
    ])
    // A module an earlier build generated for a query file since removed.
    const stale = join(root, 'generated/old/Gone.ts')
    await mkdir(join(root, 'generated/old'), { recursive: true })
    await writeFile(stale, '// Code generated by pgsid. DO NOT EDIT.\nexport {}\n')
    const io = output(root)

    expect(await runCli(['check'], io.environment)).toBe(0)
    expect(await readdir(join(root, 'generated'))).toEqual(['old'])
    await expect(access(stale)).resolves.toBeUndefined()

    const exitCode = await runCli([], io.environment)

    expect(exitCode).toBe(0)
    expect(io.stdout()).toBe(
      'pgsid: check passed\npgsid: removed generated/old/Gone.ts\npgsid: removed generated/old/\npgsid: check passed\n',
    )
    expect(await readdir(join(root, 'generated'))).toEqual(['account'])
    await expect(
      readFile(join(root, 'generated/account/ListAccounts.ts'), 'utf8'),
    ).resolves.toContain('"id": _PgsidPg.Int8 | null;')
  })

  it('writes nothing for a build with an error, and says so after the summary', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
    roots.push(root)
    await Promise.all([
      mkdir(join(root, 'migrations')),
      mkdir(join(root, 'queries')),
      writeFile(
        join(root, 'pgsid.yaml'),
        `migrations: [{ tool: sql, paths: [migrations/*.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      queries:
        out:
          queries: generated
`,
      ),
    ])
    await Promise.all([
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE account (id bigint);'),
      writeFile(
        join(root, 'queries/account.sql'),
        '-- name: ListAccounts :many\nSELECT id FROM account;',
      ),
      writeFile(
        join(root, 'queries/broken.sql'),
        '-- name: Broken :many\nSELECT nope FROM account;',
      ),
    ])
    const stale = join(root, 'generated/old/Gone.ts')
    await mkdir(join(root, 'generated/old'), { recursive: true })
    await writeFile(stale, '// Code generated by pgsid. DO NOT EDIT.\nexport {}\n')
    const io = output(root)

    expect(await runCli(['generate'], io.environment)).toBe(1)
    expect(io.stdout()).toBe(
      'queries/broken.sql:2:8: error describe-error: query Broken: column "nope" does not exist\n' +
        'pgsid: 1 error(s), 0 warning(s), 0 info\n' +
        'pgsid: no files were written\n',
    )
    expect(io.stderr()).toBe('')
    expect(await readdir(join(root, 'generated'), { recursive: true })).toEqual([
      'old',
      'old/Gone.ts',
    ])

    // `check` writes nothing anyway, so it does not say so.
    const checked = output(root)
    expect(await runCli(['check'], checked.environment)).toBe(1)
    expect(checked.stdout()).not.toContain('no files were written')
  })

  it('writes nothing in strict mode for a warning, which counts as an error', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
    roots.push(root)
    await Promise.all([
      mkdir(join(root, 'migrations')),
      mkdir(join(root, 'queries')),
      writeFile(
        join(root, 'pgsid.yaml'),
        `migrations: [{ tool: sql, paths: [migrations/*.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
      queries:
        out:
          queries: generated
`,
      ),
    ])
    await Promise.all([
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE events (id integer);'),
      writeFile(
        join(root, 'queries/events.sql'),
        "-- name: Fails :many\nSELECT CASE WHEN id > 0 THEN 'a' ELSE (SELECT 'b' || 1 / 0 WHERE false) END AS v FROM events;\n",
      ),
    ])
    const strict = output(root)
    expect(await runCli(['generate', '--strict'], strict.environment)).toBe(1)
    expect(strict.stdout()).toMatch(
      /error planning-fails: .*\npgsid: 1 error\(s\), 0 warning\(s\), 0 info\npgsid: no files were written\n$/u,
    )
    await expect(access(join(root, 'generated'))).rejects.toThrow()

    const normal = output(root)
    expect(await runCli(['generate'], normal.environment)).toBe(0)
    expect(normal.stdout()).toMatch(
      /warning planning-fails: .*\npgsid: 0 error\(s\), 1 warning\(s\), 0 info\n$/u,
    )
    await expect(access(join(root, 'generated/events/Fails.ts'))).resolves.toBeUndefined()
  })

  // A record parameter's text or bytes are read as no record type the value binds over, so the
  // evaluator plans no function that could return anything but Unsupported; each target refuses
  // it at generation, and the build writes nothing, the other file's function included.
  it.each([
    [
      'TypeScript',
      `typescript:
      expressions:
        out:
          expressions: { types: generated/types, runtime: generated/runtime }`,
    ],
    [
      'Go',
      `go:
      expressions:
        out:
          expressions: { outDir: generated/go, importPath: example.com/app/generated/go }`,
    ],
    [
      'Rust',
      `rust:
      schema: { outDir: generated/rust/db, module: crate::db }
      expressions:
        out:
          expressions: generated/rust/expressions`,
    ],
  ])(
    'refuses in %s an expression that could only be Unsupported, and writes nothing',
    async (_, target) => {
      const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
      roots.push(root)
      await Promise.all(['migrations', 'expressions'].map((dir) => mkdir(join(root, dir))))
      await writeRuntimeDependency(root)
      await writeGoModule(root, 'example.com/app')
      await Promise.all([
        writeFile(
          join(root, 'pgsid.yaml'),
          `migrations: [{ tool: sql, paths: [migrations/*.sql] }]
sql:
  expressions: [expressions/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    ${target}
`,
        ),
        writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE t (id int);\n'),
        writeFile(
          join(root, 'expressions/sum.sql'),
          '-- name: Sum\nSELECT @a::integer + @b::integer AS value;\n',
        ),
        writeFile(
          join(root, 'expressions/anonymous.sql'),
          '-- name: Anonymous\nSELECT @r::record IS NULL AND @n::integer > 0 AS value;\n',
        ),
      ])
      const io = output(root)

      expect(await runCli(['generate'], io.environment)).toBe(1)
      expect(io.stderr()).toBe('')
      expect(io.stdout()).toBe(
        'expressions/anonymous.sql:2:1: error expression-unsupported: query Anonymous: ' +
          'Expression "Anonymous" cannot be evaluated outside the database: parameter $1 is ' +
          'not read as the type it binds to\n' +
          'pgsid: 1 error(s), 0 warning(s), 0 info\n' +
          'pgsid: no files were written\n',
      )
      await expect(access(join(root, 'generated'))).rejects.toThrow()

      await rm(join(root, 'expressions/anonymous.sql'))
      expect(await runCli(['generate'], output(root).environment)).toBe(0)
      await expect(access(join(root, 'generated'))).resolves.toBeUndefined()
    },
    60_000,
  )

  it('prints the line and column of the token PostgreSQL reports for a query it refuses', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
    roots.push(root)
    await Promise.all([mkdir(join(root, 'migrations')), mkdir(join(root, 'queries'))])
    await Promise.all([
      writeFile(
        join(root, 'pgsid.yaml'),
        'migrations: [{ tool: sql, paths: [migrations/*.sql] }]\nsql:\n  paths: [queries/*.sql]\n  typecheck: { plpgsql: false }\n',
      ),
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE account (id bigint);'),
      // Not at the start of its file, with a parameter rewritten to a shorter `$1` and characters
      // of two and four UTF-8 bytes before the token PostgreSQL reports.
      writeFile(
        join(root, 'queries/account.sql'),
        '-- name: First :one\nSELECT 1 AS one;\n\n-- name: Broken :many\n' +
          "SELECT 'naïve \u{1F642}' AS label, @limit::int AS lim, nope FROM account WHERE id = @id;\n",
      ),
    ])
    const io = output(root)

    expect(await runCli(['check'], io.environment)).toBe(1)
    expect(io.stdout()).toBe(
      'queries/account.sql:5:48: error describe-error: query Broken: column "nope" does not exist\n' +
        'pgsid: 1 error(s), 0 warning(s), 0 info\n',
    )
  })

  // Each migration fails at a token after characters of two and four UTF-8 bytes, on its second
  // line: when it is sent, when it is parsed, and when a SQL function's body is checked, which
  // PostgreSQL reports in the definition it prints, whose header holds such characters too.
  it.each([
    [
      'a statement it refuses',
      "CREATE TABLE account (id bigint);\nCREATE TABLE note (body text DEFAULT 'naïve \u{1F642}', kind nope_type);\n",
      'migrations/001.sql:2:54: error 42704: type "nope_type" does not exist',
    ],
    [
      'a statement that does not parse',
      "CREATE TABLE account (id bigint);\nCREATE TABLE note (body text DEFAULT 'naïve \u{1F642}', kind int,,);\n",
      'migrations/001.sql:2:58: error schema: syntax error at or near ","',
    ],
    [
      "a SQL function's body",
      'CREATE TABLE account (id bigint);\n' +
        `CREATE FUNCTION "étiquette\u{1F642}"() RETURNS text LANGUAGE sql AS $$ SELECT 'naïve \u{1F642}' || nope FROM account $$;\n`,
      'migrations/001.sql:2:84: error 42703: column "nope" does not exist',
    ],
  ])(
    'prints the line and column of the token PostgreSQL reports in %s of a migration',
    async (_, migration, expected) => {
      const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
      roots.push(root)
      await Promise.all([mkdir(join(root, 'migrations')), mkdir(join(root, 'queries'))])
      await Promise.all([
        writeFile(
          join(root, 'pgsid.yaml'),
          'migrations: [{ tool: sql, paths: [migrations/*.sql] }]\nsql:\n  paths: [queries/*.sql]\n  typecheck: { plpgsql: false }\n',
        ),
        writeFile(join(root, 'migrations/001.sql'), migration),
        writeFile(join(root, 'queries/account.sql'), '-- name: One :one\nSELECT 1 AS one;\n'),
      ])
      const io = output(root)

      // A statement that fails to apply stops the build, which reports it as its failure; a checked
      // function body is a diagnostic of the build. Both are diagnostics, on standard output.
      expect(await runCli(['check'], io.environment)).toBe(1)
      expect(io.stderr()).toBe('')
      expect(io.stdout()).toBe(`${expected}\npgsid: 1 error(s), 0 warning(s), 0 info\n`)
    },
  )

  // Text PostgreSQL's scanner cannot finish, reported as it reports it: where the construct left
  // open starts, after characters of two and four UTF-8 bytes, in a query file and a migration.
  describe.each([
    ['a quoted string', "'abc", 'unterminated quoted string at or near "\'abc"'],
    ['a quoted identifier', '"abc', 'unterminated quoted identifier at or near ""abc"'],
    ['a dollar-quoted string', '$$abc', 'unterminated dollar-quoted string at or near "$$abc"'],
    ['a block comment', '/* abc', 'unterminated /* comment at or near "/* abc"'],
  ])('prints where the scanner stops in %s', (_, open, message) => {
    const run = async (migration: string, query: string) => {
      const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
      roots.push(root)
      await Promise.all([mkdir(join(root, 'migrations')), mkdir(join(root, 'queries'))])
      await Promise.all([
        writeFile(
          join(root, 'pgsid.yaml'),
          'migrations: [{ tool: sql, paths: [migrations/*.sql] }]\nsql:\n  paths: [queries/*.sql]\n  typecheck: { plpgsql: false }\n',
        ),
        writeFile(join(root, 'migrations/001.sql'), migration),
        writeFile(join(root, 'queries/account.sql'), query),
      ])
      const io = output(root)
      expect(await runCli(['check'], io.environment)).toBe(1)
      expect(io.stderr()).toBe('')
      return io.stdout()
    }

    it('of a query file', async () => {
      expect(
        await run(
          'CREATE TABLE account (id bigint);',
          `-- name: First :one\nSELECT 1 AS one;\n\n-- name: Broken :one\nSELECT 'é\u{1F642}', ${open}`,
        ),
      ).toBe(
        `queries/account.sql:5:14: error parse-error: ${message}\n` +
          'pgsid: 1 error(s), 0 warning(s), 0 info\n',
      )
    })

    it('of a migration', async () => {
      expect(
        await run(
          `CREATE TABLE account (id bigint);\nSELECT 'é\u{1F642}', ${open}`,
          '-- name: One :one\nSELECT 1 AS one;\n',
        ),
      ).toBe(
        `migrations/001.sql:2:14: error schema: ${message}\n` +
          'pgsid: 1 error(s), 0 warning(s), 0 info\n',
      )
    })
  })

  // A scanner error whose message names no text, after a syntax error PostgreSQL's parser meets
  // first: at the escape it refuses, or at the end of the input.
  it.each([
    ['an invalid Unicode escape', "E'\\u12x'", '5:16', 'invalid Unicode escape'],
    [
      'a surrogate pair cut off by the end',
      "E'\\uD800",
      '5:22',
      'invalid Unicode surrogate pair at end of input',
    ],
  ])('prints where the scanner stops in %s after a syntax error', async (_, text, at, message) => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
    roots.push(root)
    await Promise.all([mkdir(join(root, 'migrations')), mkdir(join(root, 'queries'))])
    await Promise.all([
      writeFile(
        join(root, 'pgsid.yaml'),
        'migrations: [{ tool: sql, paths: [migrations/*.sql] }]\nsql:\n  paths: [queries/*.sql]\n  typecheck: { plpgsql: false }\n',
      ),
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE account (id bigint);'),
      writeFile(
        join(root, 'queries/account.sql'),
        `-- name: Page :many\nSELECT 1 FETCH FIRST @n ROWS ONLY;\n\n-- name: Broken :one\nSELECT 'é\u{1F642}', ${text}`,
      ),
    ])
    const io = output(root)
    expect(await runCli(['check'], io.environment)).toBe(1)
    expect(io.stderr()).toBe('')
    expect(io.stdout()).toBe(
      `queries/account.sql:${at}: error parse-error: ${message}\n` +
        'pgsid: 1 error(s), 0 warning(s), 0 info\n',
    )
  })

  // plpgsql_check reports a query as PL/pgSQL's grammar stored it, which for these statements is
  // not the text of the body: PERFORM's with SELECT over the keyword, a SELECT's INTO target as
  // spaces, a simple CASE's WHEN expression inside an IN. The diagnostic points at the token in
  // the body, in a function and in a DO block, and past a comment holding the same text.
  it.each([
    [
      'PERFORM in a function',
      'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$\nBEGIN\n  perform  nope FROM t;\nEND $$;\n',
      '4:12',
    ],
    ['PERFORM in a DO block', 'DO $$\nBEGIN\n  PERFORM nope FROM t;\nEND $$;\n', '4:11'],
    [
      'PERFORM after a comment holding it',
      'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$\nBEGIN\n  -- PERFORM nope FROM t;\n  PERFORM nope FROM t;\nEND $$;\n',
      '5:11',
    ],
    [
      'SELECT INTO a variable of multibyte characters',
      'CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$\nDECLARE "xé\u{1F642}" int;\nBEGIN\n  SELECT v INTO "xé\u{1F642}" FROM t WHERE nope = 1;\nEND $$;\n',
      '5:36',
    ],
    [
      'SELECT INTO in a DO block on one line',
      'DO $$ DECLARE x int; BEGIN SELECT v INTO x FROM t WHERE nope = 1; END $$;\n',
      '2:57',
    ],
    [
      "a simple CASE's WHEN",
      'CREATE FUNCTION f(a int) RETURNS int LANGUAGE plpgsql AS $$\nBEGIN\n  CASE a WHEN 1, nope THEN RETURN 1; ELSE RETURN 2; END CASE;\nEND $$;\n',
      '4:18',
    ],
    [
      'an OPEN of a cursor with arguments by name',
      "CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$\nDECLARE cur CURSOR (a int, b text) FOR SELECT id FROM t WHERE id = a;\nBEGIN\n  OPEN cur(b := 'é\u{1F642}', a := nope);\nEND $$;\n",
      '5:28',
    ],
    [
      'an OPEN of a cursor with an argument by name holding a comma',
      "CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$\nDECLARE cur CURSOR (a int, b text) FOR SELECT id FROM t WHERE id = a;\nBEGIN\n  OPEN cur(a => coalesce(1, nope), b => 'x');\nEND $$;\n",
      '5:29',
    ],
    [
      'an OPEN of a cursor with arguments by position',
      "CREATE FUNCTION f() RETURNS void LANGUAGE plpgsql AS $$\nDECLARE cur CURSOR (a int, b text) FOR SELECT id FROM t WHERE id = a;\nBEGIN\n  OPEN cur('x'::text::int,nope);\nEND $$;\n",
      '5:27',
    ],
    [
      'an OPEN of a cursor with arguments by name in a DO block',
      "DO $$\nDECLARE cur CURSOR (a int, b text) FOR SELECT id FROM t WHERE id = a;\nBEGIN\n  OPEN cur(b := 'x', a := nope);\nEND $$;\n",
      '5:27',
    ],
  ])('prints where plpgsql_check points in %s', async (_, body, position) => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
    roots.push(root)
    await Promise.all([mkdir(join(root, 'migrations')), mkdir(join(root, 'queries'))])
    await Promise.all([
      writeFile(
        join(root, 'pgsid.yaml'),
        'migrations: [{ tool: sql, paths: [migrations/*.sql] }]\nsql:\n  paths: [queries/*.sql]\n',
      ),
      writeFile(join(root, 'migrations/001.sql'), `CREATE TABLE t (id int, v int);\n${body}`),
      writeFile(join(root, 'queries/account.sql'), '-- name: One :one\nSELECT 1 AS one;\n'),
    ])
    const io = output(root)

    expect(await runCli(['check'], io.environment)).toBe(1)
    expect(io.stderr()).toBe('')
    expect(io.stdout()).toBe(
      `migrations/001.sql:${position}: error 42703: column "nope" does not exist\n` +
        'pgsid: 1 error(s), 0 warning(s), 0 info\n',
    )
  })

  it('checks a project whose query and expression files are empty', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
    roots.push(root)
    await Promise.all(['migrations', 'queries', 'expressions'].map((dir) => mkdir(join(root, dir))))
    await Promise.all([
      writeFile(
        join(root, 'pgsid.yaml'),
        'migrations: [{ tool: sql, paths: [migrations/*.sql] }]\nsql:\n  paths: [queries/*.sql]\n  expressions: [expressions/*.sql]\n',
      ),
      writeFile(join(root, 'migrations/001.sql'), 'CREATE TABLE t (id int);\n'),
      writeFile(join(root, 'queries/empty.sql'), ''),
      writeFile(join(root, 'expressions/empty.sql'), ''),
      writeFile(join(root, 'queries/one.sql'), '-- name: One :one\nSELECT 1 AS one;\n'),
    ])
    const io = output(root)

    expect(await runCli(['check'], io.environment)).toBe(0)
    expect(io.stderr()).toBe('')
    expect(io.stdout()).toBe('pgsid: check passed\n')
  })

  it('runs watch updates until shutdown and closes the runtime', async () => {
    const io = output()
    const close = vi.fn(async () => undefined)
    const runtime = { close } as unknown as ProjectRuntime
    const watch: NonNullable<CliEnvironment['watch']> = vi.fn(async (options) => {
      options.onUpdate?.(update())
      return runtime
    })

    const exitCode = await runCli(['watch'], {
      ...io.environment,
      watch,
      waitForShutdown: async () => undefined,
    })

    expect(exitCode).toBe(0)
    expect(watch).toHaveBeenCalledWith(expect.objectContaining({ baseDirectory: '/workspace' }))
    expect(io.stdout()).toBe('pgsid: check passed\n')
    expect(close).toHaveBeenCalledOnce()
  })

  it('says in watch that a build with an error wrote nothing, and not of the next one', async () => {
    const io = output()
    const diagnostic: ProjectDiagnostic = {
      source: 'query',
      path: 'queries/account.sql',
      diagnostic: { code: 'parse-error', message: 'syntax error', start: 0, end: 1 },
    }
    const failed = update(diagnostic)
    const watch: NonNullable<CliEnvironment['watch']> = async (options) => {
      options.onUpdate?.({ ...failed, state: { ...failed.state, blocked: true } })
      options.onUpdate?.(update())
      return { close: async () => undefined } as unknown as ProjectRuntime
    }

    expect(
      await runCli(['watch'], { ...io.environment, watch, waitForShutdown: async () => undefined }),
    ).toBe(0)
    expect(io.stdout()).toBe(
      'queries/account.sql: error parse-error: syntax error\n' +
        'pgsid: 1 error(s), 0 warning(s), 0 info\n' +
        'pgsid: no files were written\n' +
        'pgsid: check passed\n',
    )
  })

  it('reports a watch startup failure once', async () => {
    const io = output()
    const failure = new Error('migration failed')
    const watch: NonNullable<CliEnvironment['watch']> = async (options) => {
      options.onError?.(failure)
      throw failure
    }

    const exitCode = await runCli(['watch'], { ...io.environment, watch })

    expect(exitCode).toBe(1)
    expect(io.stderr()).toBe('pgsid: migration failed\n')
  })

  it("prints a watched migration's failure as diagnostics, and another failure as one", async () => {
    const io = output()
    const content = Buffer.from('CREATE TABLE b (id nope);\n')
    const schema = new ProjectSchemaError(
      'migrations/001.sql',
      [
        {
          message: 'type "nope" does not exist',
          code: '42704',
          severity: 'error',
          hint: undefined,
          detail: undefined,
          range: { start: content.indexOf('nope'), end: content.indexOf('nope') + 4 },
          original: { source: 'internal', error: new Error('nope') },
        },
      ],
      content,
    )
    const close = vi.fn(async () => undefined)
    const watch: NonNullable<CliEnvironment['watch']> = async (options) => {
      options.onError?.(schema)
      options.onError?.(new Error('disk full'))
      return { close } as unknown as ProjectRuntime
    }

    expect(
      await runCli(['watch'], { ...io.environment, watch, waitForShutdown: async () => undefined }),
    ).toBe(1)
    expect(io.stdout()).toBe(
      'migrations/001.sql:1:20: error 42704: type "nope" does not exist\n' +
        'pgsid: 1 error(s), 0 warning(s), 0 info\n' +
        'pgsid: no files were written\n',
    )
    expect(io.stderr()).toBe('pgsid: disk full\n')
  })

  it('prints a config it cannot load to standard error, with no diagnostic', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-cli-'))
    roots.push(root)
    await writeFile(
      join(root, 'pgsid.yaml'),
      'migrations: [{ tool: sql, paths: [migrations/*.sql] }]\nsql: { paths: 3 }\n',
    )
    const io = output(root)

    expect(await runCli(['check'], io.environment)).toBe(1)
    expect(io.stdout()).toBe('')
    expect(io.stderr()).toMatch(/^pgsid: Invalid config in /u)
  })

  it('gives the stub command its arguments and prints what it says', async () => {
    const io = output()
    const stub = vi.fn(() => Promise.resolve('written\n'))
    const environment = { ...io.environment, stub }

    expect(await runCli(['stub', 'check', '--from', 'postgres://h/x'], environment)).toBe(0)
    expect(await runCli(['stub', '--from=postgres://h/x', '--force', 'v'], environment)).toBe(0)
    expect(stub.mock.calls).toEqual([
      [{ name: 'check', from: 'postgres://h/x', force: false, cwd: '/workspace' }],
      [{ name: 'v', from: 'postgres://h/x', force: true, cwd: '/workspace' }],
    ])
    expect(io.stdout()).toBe('written\nwritten\n')
  })

  it.each([
    [['stub', '--from', 'postgres://h/x'], 'stub requires the name of an extension'],
    [['stub', 'v'], 'stub requires --from, the URL of a database'],
    [['stub', 'v', '--from'], '--from requires a URL'],
    [['stub', 'v', '--from', 'a', '--from', 'b'], '--from was specified more than once'],
    [['stub', 'v', '--from', 'a', '--strict'], '--strict is no option of the stub command'],
    [['stub', 'v', '--from', 'a', '-c', 'x'], '--config is no option of the stub command'],
    [['check', '--force'], '--force is an option of the stub command'],
    [['--from', 'a'], '--from is an option of the stub command'],
  ])('refuses the arguments %j', async (argv, message) => {
    const io = output()

    expect(await runCli(argv, { ...io.environment, stub: vi.fn(), build: vi.fn() })).toBe(2)
    expect(io.stderr()).toContain(`${message}\n\nUsage: `)
  })

  it('rejects unknown arguments before starting the runtime', async () => {
    const io = output()

    const exitCode = await runCli(['--wat'], io.environment)

    expect(exitCode).toBe(2)
    expect(io.stderr()).toContain('Unknown argument "--wat"')
    expect(io.stderr()).toContain('Usage: pgsid [generate|check|watch]')
  })
})

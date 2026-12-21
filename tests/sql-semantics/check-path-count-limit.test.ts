import { PGlite } from '@electric-sql/pglite'
import { expect, it } from 'vitest'
import { writeGoModule } from '../support/go-module.js'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import { transpileCheckRust } from '../../src/codegen/shared/check-rust-transpile.js'

it('checks path concatenation count limits before allocation and avoids unsigned subtraction on oversized inputs', async () => {
  const pg = await PGlite.create(),
    root = await mkdtemp(join(tmpdir(), 'pgsid-path-limit-'))
  try {
    const sizes = (
      await pg.query<{ one: number; two: number }>(
        "SELECT pg_column_size('[(0,0)]'::path) one,pg_column_size('[(0,0),(1,1)]'::path) two",
      )
    ).rows[0]!
    const stride = sizes.two - sizes.one,
      header = sizes.one - stride
    expect({ stride, header }).toEqual({ stride: 16, header: 16 })
    const maximum = Math.floor((2147483647 - header) / stride),
      allocationMaximum = Math.floor((1073741823 - header) / stride)
    expect(maximum).toBe(134217726)
    expect(allocationMaximum).toBe(67108862)
    const rows: [number, number, boolean, boolean][] = [
      [0, 0, true, true],
      [allocationMaximum, 0, true, true],
      [0, allocationMaximum, true, true],
      [allocationMaximum - 1, 1, true, true],
      [1, allocationMaximum - 1, true, true],
      [allocationMaximum, 1, true, false],
      [1, allocationMaximum, true, false],
      [allocationMaximum + 1, 0, true, false],
      [maximum, 0, true, false],
      [0, maximum, true, false],
      [maximum - 1, 1, true, false],
      [1, maximum - 1, true, false],
      [maximum, 1, false, false],
      [1, maximum, false, false],
      [maximum + 1, 0, false, false],
      [0, maximum + 1, false, false],
      [2147483647, 2147483647, false, false],
    ]
    const maintained = await readFile(
      'crates/check-evaluator/src/operations/pg_catalog/path_operations.rs',
      'utf8',
    )
    const prefix = maintained.slice(0, maintained.indexOf('fn path_point_transform('))
    expect(prefix).toContain('fn path_concat_fits(')
    expect(prefix).toContain('fn path_concat_allocates(')
    const source =
      prefix +
      '\npub fn concat_limit_probe(left:usize,right:usize)->bool {path_concat_fits(left,right)}\n' +
      'pub fn concat_allocation_probe(left:usize,right:usize)->bool {path_concat_allocates(left,right)}\n'
    const generated = transpileCheckRust(source),
      context = createContext({ exports: {} })
    runInContext(
      ts.transpileModule(generated.typescript, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
      }).outputText,
      context,
    )
    const api = context.exports as {
      concatLimitProbe(left: number, right: number): boolean
      concatAllocationProbe(left: number, right: number): boolean
    }
    for (const [left, right, fits, allocates] of rows) {
      expect(api.concatLimitProbe(left, right), `fits ${left}+${right}`).toBe(fits)
      expect(api.concatAllocationProbe(left, right), `allocates ${left}+${right}`).toBe(allocates)
    }
    await mkdir(join(root, 'go'))
    await writeGoModule(join(root, 'go'), 'concatlimit')
    await writeFile(join(root, 'go/runtime.go'), generated.go)
    await writeFile(
      join(root, 'go/runtime_test.go'),
      `package generated\nimport "testing"\nfunc TestConcatLimit(t *testing.T){${rows.map(([left, right, fits, allocates]) => `if ConcatLimitProbe(${left},${right})!=${fits}{t.Fatal("fits ${left}+${right}")};if ConcatAllocationProbe(${left},${right})!=${allocates}{t.Fatal("allocates ${left}+${right}")}`).join(';')}}\n`,
    )
    await writeFile(
      join(root, 'probe.rs'),
      source +
        `\nfn main(){${rows.map(([left, right, fits, allocates]) => `assert_eq!(concat_limit_probe(${left},${right}),${fits});assert_eq!(concat_allocation_probe(${left},${right}),${allocates});`).join('')}}\n`,
    )
    const run = promisify(execFile)
    await run('rustc', ['--edition=2024', join(root, 'probe.rs'), '-o', join(root, 'probe')])
    await run(join(root, 'probe'), [])
    await run('go', ['test', './...'], { cwd: join(root, 'go') })
  } finally {
    await pg.close()
    await rm(root, { recursive: true, force: true })
  }
}, 300_000)

import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sharedTempDirectory } from '../../tools/test-run-temp.js'
import {
  buildTypescriptRuntime,
  placeTypescriptRuntime,
  typescriptRuntimeModule,
} from '../support/typescript-runtime.js'

// What the modules of the values export, and what a bundle of a program that names a few of them
// carries.

buildTypescriptRuntime()
type Exports = Record<string, unknown>
const load = async (path: string): Promise<Exports> => import(typescriptRuntimeModule(path))
const pg = await load('pg/index')
const settings = await load('settings')
const root = await load('index')

const isClass = (value: object): boolean =>
  /^class\b/u.test(Function.prototype.toString.call(value))

describe('the exports of the value side', () => {
  it.each([
    ['pg', pg],
    ['settings', settings],
  ])('of %s are functions that carry nothing', (_, module) => {
    const functions = Object.entries(module).filter(
      (entry): entry is [string, () => unknown] =>
        typeof entry[1] === 'function' && !isClass(entry[1]),
    )
    expect(functions.length).toBeGreaterThan(10)
    for (const [name, made] of functions)
      expect(Reflect.ownKeys(made).sort(), name).toEqual(['length', 'name'])
  })

  it('are no part of the root of the package', () => {
    expect(Object.keys(root)).not.toContain('pg')
    for (const name of Object.keys(pg)) expect(Object.keys(root), name).not.toContain(name)
  })

  it('throw the error of a refused result, whatever it is, and give the value of any other', () => {
    const must = pg['must'] as (result: unknown) => unknown
    expect(must({ ok: true, value: undefined })).toBe(undefined)
    for (const error of [new RangeError('x'), 'x', null, { code: '22003' }]) {
      let thrown: unknown = 'nothing'
      try {
        must({ ok: false, error })
      } catch (caught) {
        thrown = caught
      }
      expect(thrown).toBe(error)
    }
  })
})

describe('a bundle of a program', () => {
  // The modules of the package that a bundle of a program naming one export keeps code of, by their
  // path in it, for each of the names.
  const carried = async (names: readonly string[]): Promise<Record<string, string[]>> => {
    for (const name of names)
      await writeFile(
        join(scratch, `${name}.js`),
        `import * as pg from '@pgsid/runtime/pg'\nglobalThis.used = pg.${name}\n`,
      )
    await promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../../node_modules/tsup/dist/cli-default.js', import.meta.url)),
        ...names.map((name) => `${name}.js`),
        ...['--format', 'esm', '--target', 'es2022', '--metafile', '--no-splitting', '--no-config'],
        ...['--out-dir', 'bundled'],
      ],
      { cwd: scratch },
    )
    const { outputs } = JSON.parse(
      await readFile(join(scratch, 'bundled/metafile-esm.json'), 'utf8'),
    ) as { outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }> }
    return Object.fromEntries(
      Object.entries(outputs).map(([output, { inputs }]) => [
        basename(output, extname(output)),
        Object.entries(inputs)
          .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
          .flatMap(([path]) => path.split('packages/runtime/dist/')[1] ?? [])
          .sort(),
      ]),
    )
  }

  let scratch: string
  beforeAll(async () => {
    scratch = await mkdtemp(join(sharedTempDirectory, 'pgsid-value-exports-'))
    placeTypescriptRuntime(scratch)
  }, 120_000)
  afterAll(() => rm(scratch, { recursive: true, force: true }))

  it('carries the code of what the program names alone', async () => {
    const nulls = Object.keys(pg).filter((name) => /^null[A-Z]/u.test(name))
    expect(nulls.length).toBeGreaterThan(20)
    const named = ['must', 'int4', 'dateInfinity', 'inet', 'parseTimestamptz', 'timestamptz']
    const modules = await carried([...named, ...nulls])
    expect(modules['must']).toEqual(['pg/must.js'])
    for (const name of nulls) {
      expect(modules[name], name).toContain('pg/typed.js')
      expect(modules[name]!.length, name).toBe(2)
      expect(modules[name], name).toEqual(modules[name]!.filter((path) => path.startsWith('pg/')))
    }
    const evaluated = (name: string, part: RegExp): string[] =>
      modules[name]!.filter((path) => path.startsWith('evaluator/pg_catalog/') && part.test(path))
    expect(evaluated('int4', /date|time|network/u)).toEqual([])
    expect(evaluated('inet', /date|time|numeric/u)).toEqual([])
    expect(evaluated('dateInfinity', /zone|timestamp|numeric/u)).toEqual([])
    // The zones' tables come with the constructor that reads a text by the settings.
    expect(evaluated('parseTimestamptz', /zone/u)).toEqual([])
    expect(evaluated('timestamptz', /zone/u)).toContain('evaluator/pg_catalog/timezone_tables.js')
  }, 120_000)
})

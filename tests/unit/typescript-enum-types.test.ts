import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'
import type { EnumInfo } from '../../src/catalog/types.js'
import { printFile } from '../../src/codegen/typescript/ast.js'
import { enumDeclaration, typescriptEnumName } from '../../src/codegen/typescript/enum-types.js'
import { strictestDiagnostics } from '../support/strictest-typescript.js'

const type = (schema: string, name: string, values: readonly string[]) =>
  ({ schema, name, values }) as EnumInfo

it('declares each enum under a name of its own, an identifier with its schema', () => {
  expect(typescriptEnumName(type('app', 'pay_kind', []))).toBe('app_pay_kind')
  expect(typescriptEnumName(type('my_app', 'kind', []))).toBe('my_app$_kind')
  const parts = [
    'a',
    'b',
    '_',
    'a_b',
    '_b',
    'a_',
    'b_c',
    'a__b',
    '$',
    '$_b',
    'a$',
    '24',
    '$24$',
    'a.b',
    'a b',
    '1a',
    '31a',
    'é',
    'e\u0301',
    '😀',
    'enum',
  ]
  const names = new Map<string, string>()
  for (const schema of parts)
    for (const name of parts) {
      const own = typescriptEnumName(type(schema, name, []))
      expect([schema, name, names.get(own)]).toEqual([schema, name, undefined])
      names.set(own, `${schema}.${name}`)
    }
  const root = mkdtempSync(join(tmpdir(), 'pgsid-enum-types-'))
  try {
    const file = join(root, 'names.ts')
    writeFileSync(
      file,
      [...names.keys()]
        .map((name) => `declare enum ${name} { a = 'a' }\nexport type { ${name} }\n`)
        .join(''),
    )
    expect(strictestDiagnostics([file])).toEqual([])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

it('has a member for each label, whatever its text, and emits nothing', () => {
  const labels = [
    '1',
    '_1',
    '-1',
    '01',
    '1.50',
    '1e+21',
    'NaN',
    'Infinity',
    '-Infinity',
    '__Infinity',
    '',
    ' ',
    '__proto__',
    'constructor',
    'toString',
    'class',
    'low',
    'Low',
    'with space',
    'a "quote"',
    "it's",
    'back\\slash',
    'line\nbreak',
    'é',
  ]
  const source = printFile([
    ...enumDeclaration(type('app', 'odd', labels), 'Odd'),
    ...enumDeclaration(type('other', 'odd', labels), 'OtherOdd'),
    ...enumDeclaration(type('app', 'none', []), 'None'),
  ])
  expect(source).toContain('_1 = "_1"')
  expect(source).toContain('__1 = "1"')
  const emitted = ts.transpile(source, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    removeComments: true,
  })
  expect(emitted.trim()).toBe('export {};')
  const root = mkdtempSync(join(tmpdir(), 'pgsid-enum-types-'))
  try {
    writeFileSync(join(root, 'package.json'), '{"type":"module"}\n')
    writeFileSync(join(root, 'enums.ts'), source)
    writeFileSync(
      join(root, 'usage.ts'),
      `import type { None, Odd, OtherOdd } from './enums.js'
import type * as enums from './enums.js'
type Text = ${labels.map((label) => JSON.stringify(label)).join(' | ')}
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export const texts: Same<\`\${Odd}\`, Text> = true
export const none: Same<None, never> = true
export const each = (odd: { readonly [Label in Odd as \`\${Label}\`]: Label }): Odd[] => [
${labels.map((label) => `  odd[${JSON.stringify(label)}],\n  odd[${JSON.stringify(label)}] satisfies Extract<Odd, ${JSON.stringify(label)}>,`).join('\n')}
]
export const low = (label: Odd.low): enums.Odd.low => label
// @ts-expect-error a label of an enum of one name and the same labels in another schema
export const other = (label: OtherOdd): Odd => label
// @ts-expect-error a text
export const text: Odd = 'low'
`,
    )
    writeFileSync(
      join(root, 'value.ts'),
      `import * as enums from './enums.js'\nexport const low = enums.Odd.low\n`,
    )
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
    expect(strictestDiagnostics([join(root, 'value.ts')])).toEqual([
      expect.stringContaining("value.ts:2: Property 'Odd' does not exist"),
      expect.stringContaining("value.ts:2: Property 'Odd' does not exist"),
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

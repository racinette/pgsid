import { expect, it } from 'vitest'
import {
  goEvaluatorLocation,
  pruneGoEvaluator,
  type GoValuePackage,
} from '../../src/codegen/go/evaluator.js'
import { goEvaluatorReferences } from '../../src/codegen/shared/check-rust-transpile.js'
import { postgresqlNotice } from '../../src/codegen/shared/source-notices.js'

const declaration = (
  owner: string,
  names: string[],
  references: string[] = [],
  imports: string[] = [],
  file?: string,
) => ({
  package: owner,
  names,
  references,
  imports,
  source: `const ${names[0]!} = 1`,
  ...(file ? { file } : {}),
})

it('keeps what the roots reach, with the imports and notices it needs', () => {
  const translation = {
    evaluator: [
      declaration('langruntime', ['Checked'], [], ['math/big', 'strings']),
      declaration('langruntime', ['Unused'], [], ['strconv']),
      declaration('checkruntime', ['KindA', 'KindB'], [], [], 'values.rs'),
      declaration('checkruntime', ['Value'], ['KindA', 'Checked'], [], 'values.rs'),
      declaration('regexengine', ['Match'], ['Checked'], [], 'regex.rs'),
      declaration('pg_catalog', ['Equal'], ['Value', 'Equal2'], [], 'equal.rs'),
      declaration('pg_catalog', ['Equal2'], ['Equal'], [], 'helper.rs'),
      declaration('pg_catalog', ['Like'], ['Match'], [], 'like.rs'),
    ],
    notices: {
      'equal.rs': '/* Copyright equal */',
      'helper.rs': '/* Copyright equal */',
      'like.rs': '/* Copyright like */',
    },
  }
  expect(pruneGoEvaluator(translation, ['Equal'], 'example.com/evaluator')).toEqual([
    {
      path: 'langruntime/runtime.go',
      content:
        'package langruntime\n\nimport (\n\t"math/big"\n\t"strings"\n)\n\nconst Checked = 1\n',
    },
    {
      path: 'checkruntime/runtime.go',
      content: `${postgresqlNotice}\n\npackage checkruntime\n\nimport langruntime "example.com/evaluator/langruntime"\n\nconst KindA = 1\n\nconst Value = 1\n`,
    },
    {
      path: 'pg_catalog/operations.go',
      content: `${postgresqlNotice}\n\n/* Copyright equal */\n\npackage pg_catalog\n\nimport checkruntime "example.com/evaluator/checkruntime"\n\nconst Equal = 1\n\nconst Equal2 = 1\n`,
    },
  ])
  expect(pruneGoEvaluator(translation, ['Like', 'Equal'], 'e').map((file) => file.path)).toContain(
    'regexengine/regex.go',
  )
  expect(() => pruneGoEvaluator(translation, ['Missing'], 'e')).toThrow(/does not declare Missing/u)
})

it('reads what Go files select from the evaluator from their syntax', () => {
  const source = `package p
import (
	runtime "example.com/evaluator/checkruntime"
	"example.com/evaluator/pg_catalog"
	other "example.com/other/checkruntime"
)
// runtime.Commented
const text = "runtime.Quoted"
func use(v runtime.Value) any {
	other.Elsewhere()
	if runtime := local(); runtime.Shadowed { return nil }
	return pg_catalog.Equal(v, runtime.Value{Kind: runtime.KindA})
}
`
  expect(goEvaluatorReferences([source, source], 'example.com/evaluator')).toEqual([
    { package: 'checkruntime', name: 'KindA' },
    { package: 'checkruntime', name: 'Value' },
    { package: 'pg_catalog', name: 'Equal' },
  ])
  expect(() =>
    goEvaluatorReferences(['package p\nimport . "example.com/evaluator/checkruntime"\n'], 'e'),
  ).toThrow(/hides which names/u)
})

const output = (directory: string, importPath: string, module?: string): GoValuePackage => ({
  directory: `${directory}/pgsid`,
  importPath: `${importPath}/pgsid`,
  module,
})
const locations = (packages: GoValuePackage[]) =>
  packages.map((item) => goEvaluatorLocation(item.directory, packages).directory)

it('shares an evaluator among the outputs that can import each other', () => {
  // One module, whichever output is configured first.
  const a = output('/app/a', 'example.com/app/a', '/app')
  const b = output('/app/b', 'example.com/app/b', '/app')
  expect(locations([a, b])).toEqual(['/app/a/pgsid/checkrust', '/app/a/pgsid/checkrust'])
  expect(locations([b, a])).toEqual(['/app/a/pgsid/checkrust', '/app/a/pgsid/checkrust'])
  expect(goEvaluatorLocation(b.directory, [a, b]).importPath).toBe(
    'example.com/app/a/pgsid/checkrust',
  )
  // Another module, or outputs no go.mod is known to enclose.
  const apart = [
    [a, output('/lib/b', 'example.com/lib/b', '/lib')],
    [output('/app/a', 'example.com/app/a'), output('/app/b', 'example.com/app/b')],
    // An import path that does not follow the directory tells nothing about the module.
    [a, output('/app/b', 'example.com/elsewhere', '/app')],
  ]
  for (const packages of apart)
    expect(locations(packages)).toEqual(packages.map((item) => `${item.directory}/checkrust`))
  // An internal directory hides the evaluator from outputs outside its parent, so a visible one
  // serves them all, and outputs each hidden from the other keep their own.
  const hidden = output('/app/a/internal/q', 'example.com/app/a/internal/q', '/app')
  const other = output('/app/c/internal/q', 'example.com/app/c/internal/q', '/app')
  expect(locations([hidden, b])).toEqual(['/app/b/pgsid/checkrust', '/app/b/pgsid/checkrust'])
  expect(locations([hidden, other])).toEqual([
    '/app/a/internal/q/pgsid/checkrust',
    '/app/c/internal/q/pgsid/checkrust',
  ])
  const sibling = output('/app/a/x', 'example.com/app/a/x', '/app')
  expect(locations([hidden, sibling])).toEqual([
    '/app/a/internal/q/pgsid/checkrust',
    '/app/a/internal/q/pgsid/checkrust',
  ])
})

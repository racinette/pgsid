import { posix } from 'node:path'
import ts from 'typescript'

export const description = 'the direction of imports between the parts of the repository'
export const guidance = `
\`layers\` lists the parts from the lowest up. A module imports its own part and those before it,
whether it takes a value or a type. Parts beside each other in one entry do not import each other.

\`against\` names each import that goes the other way. It is a list of debts: an entry that no longer
matches an import is reported too, so remove it with the import. Do not add one for new code.
`
export const aggregate = true
export const targets = [
  'src/**/*.ts',
  'packages/runtime/src/**/*.ts',
  'scripts/**/*.ts',
  'tools/**/*.ts',
  'tests/*/*.ts',
  'tests/{support,sql-semantics,unit}/**/*.ts',
  'tests/fixtures/sql-semantics/**/*.ts',
]

// Each part with the paths it holds. An entry with several parts holds parts beside each other.
const layers = [
  [
    {
      name: 'text and configuration',
      holds:
        /^src\/((ast|errors|libpg-query-scanner-module\.d|logger|query-file|sql-parser|sql-scanner)\.ts$|config\/)/,
    },
  ],
  // Part of the shipped compiler, although it lies among the tools.
  [{ name: 'the transpiler', holds: /^tools\/check-transpiler\/typescript\// }],
  [{ name: 'src/postgres', holds: /^src\/postgres\// }],
  [{ name: 'src/catalog', holds: /^src\/catalog\// }],
  [{ name: 'src/sql-semantics', holds: /^src\/sql-semantics\// }],
  [{ name: 'src/query', holds: /^src\/query\// }],
  [
    {
      name: 'analysis',
      holds:
        /^src\/((contract-gate|query-analysis|query-batch|schema-analysis|schema-builder)\.ts$|codegen\/(target|generated-header)\.ts$)/,
    },
  ],
  [{ name: 'src/codegen/shared', holds: /^src\/codegen\/shared\// }],
  [
    { name: 'src/codegen/go', holds: /^src\/codegen\/go\// },
    { name: 'src/codegen/rust', holds: /^src\/codegen\/rust\// },
    { name: 'src/codegen/typescript', holds: /^src\/codegen\/typescript\// },
  ],
  [{ name: 'the target registry', holds: /^src\/codegen\/(registry|runtime-version)\.ts$/ }],
  [
    {
      name: 'project',
      holds:
        /^src\/(artifact-writer|diagnostic-location|migration-discovery|project-[a-z]+|query-discovery|query-source-loader)\.ts$/,
    },
  ],
  [{ name: 'src/language-server', holds: /^src\/language-server\// }],
  [{ name: 'the entry points', holds: /^src\/(bin|cli|language-server-bin)\.ts$/ }],
  [{ name: 'the runtime package', holds: /^packages\/runtime\// }],
  [{ name: 'tools', holds: /^tools\// }],
  [
    {
      name: 'test support',
      holds: /^tests\/((support|helpers|fixtures)\/|sql-semantics\/[a-z0-9-]+-input-forms\.ts$)/,
    },
  ],
  [{ name: 'scripts', holds: /^scripts\// }],
  [{ name: 'suites', holds: /^tests\/(unit|sql-semantics|probe)\// }],
]

const against = {
  'src/catalog/literal-fields.ts': ['src/codegen/shared/check-rust-assets.ts'],
  'src/catalog/snapshot.ts': ['src/query/nullability-walk.ts', 'src/query/operators.ts'],
  'src/codegen/go/evaluator.ts': ['src/codegen/typescript/sql/check-rust-parts.ts'],
  'src/codegen/go/sql/catalog-checks.ts': ['src/codegen/typescript/sql/check-rust-parts.ts'],
  'src/codegen/shared/check-rust-block.ts': ['src/codegen/rust/ast.ts'],
  'src/codegen/shared/check-rust-evaluator.ts': ['src/codegen/rust/ast.ts'],
  'src/codegen/shared/check-rust-source.ts': ['src/codegen/rust/ast.ts'],
  'src/codegen/shared/check-settings.ts': ['src/codegen/rust/ast.ts'],
  'src/codegen/shared/expression-outcomes.ts': ['src/codegen/rust/ast.ts'],
  'src/codegen/typescript/sql/check-rust-parts.ts': ['src/codegen/rust/ast.ts'],
  'src/config/schema.ts': ['src/codegen/go/names.ts'],
  'src/postgres/builtins/catalog.ts': ['src/catalog/types.ts'],
  'src/postgres/builtins/taxonomy.ts': ['src/catalog/qualified-name.ts'],
  'src/postgres/composite-types.ts': ['src/catalog/types.ts'],
  'src/postgres/constant-storage-types.ts': ['src/catalog/container-constant-storage.ts'],
  'src/postgres/range-types.ts': [
    'src/catalog/tsquery-container-constants.ts',
    'src/catalog/tsquery-constant-storage.ts',
    'src/catalog/array-constant-storage.ts',
    'src/catalog/composite-dependencies.ts',
    'src/catalog/coercion-context.ts',
    'src/catalog/container-constant-storage.ts',
    'src/catalog/tsvector-container-constants.ts',
    'src/catalog/types.ts',
  ],
  'src/query/constant-engine.ts': [
    'src/codegen/shared/check-settings.ts',
    'src/codegen/shared/check-rust-validity.ts',
  ],
  'src/query/expression-evaluation.ts': [
    'src/codegen/shared/check-settings.ts',
    'src/codegen/shared/check-atom-support.ts',
    'src/codegen/shared/check-evaluator-assets.ts',
    'src/codegen/shared/check-rust-assets.ts',
    'src/codegen/shared/check-rust-validity.ts',
    'src/codegen/shared/check-rust-names.ts',
    'src/codegen/shared/check-rust-source.ts',
    'src/codegen/shared/check-rust-evaluator.ts',
    'src/codegen/shared/check-rust-transpile.ts',
  ],
  'src/query/planned-expression.ts': ['src/codegen/shared/check-rust-validity.ts'],
  'src/query/expression-functions.ts': ['src/contract-gate.ts'],
  'src/sql-semantics/catalog-check-binder.ts': ['src/query/column-names.ts'],
  'src/sql-semantics/catalog-checks.ts': [
    'src/query/constant-engine.ts',
    'src/query/expression-evaluation.ts',
    'src/query/planned-expression.ts',
    'src/codegen/shared/check-settings.ts',
    'src/codegen/shared/check-rust-evaluator.ts',
  ],
  'src/sql-semantics/nullability.ts': [
    'src/query/builtin-totality-tables.ts',
    'src/query/operators.ts',
  ],
  'src/sql-semantics/sql-function-bodies.ts': ['src/codegen/shared/check-rust-evaluator.ts'],
  'tools/check-combinations/nodes.ts': ['tests/unit/query/pg-regress/split.ts'],
  'tools/check-transpiler/typescript/evaluator-dialect.ts': [
    'src/codegen/shared/check-rust-assets.ts',
    'tools/check-transpiler/dialects/addons.mjs',
    'tools/check-transpiler/dialects/evaluator-dialect.mjs',
  ],
  'tools/check-transpiler/typescript/transpile-file.ts': [
    'src/codegen/shared/check-rust-transpile.ts',
  ],
}

const place = (path) => {
  for (const [level, parts] of layers.entries()) {
    const part = parts.find(({ holds }) => holds.test(path))
    if (part) return { level, name: part.name }
  }
}

const allowed = (from, to) =>
  from.name === to.name ||
  (to.level < from.level &&
    // The runtime package is a package of its own: it takes nothing of the compiler.
    from.name !== 'the runtime package')

export async function lint({ matches, read, emit }) {
  const listed = new Map(
    Object.entries(against).flatMap(([from, targets]) =>
      targets.map((to) => [`${from} -> ${to}`, { from, to, met: false }]),
    ),
  )
  for (const { path } of matches) {
    const from = place(path)
    if (!from) {
      emit({
        code: 'unplaced_module',
        path,
        message: `${path} is in no layer: give its directory a place in the module-directions rule`,
      })
      continue
    }
    const source = await read(path)
    const seen = new Set()
    for (const { fileName, pos } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith('.')) continue
      const to = posix.normalize(posix.join(posix.dirname(path), fileName)).replace(/\.js$/, '.ts')
      const target = place(to)
      if (!target || seen.has(to) || allowed(from, target)) continue
      seen.add(to)
      const known = listed.get(`${path} -> ${to}`)
      if (known) known.met = true
      else
        emit({
          code: 'import_against_direction',
          path,
          line: source.slice(0, pos).split('\n').length,
          message: `${from.name} imports ${to}, of ${target.name}, which is above or beside it`,
        })
    }
  }
  for (const [edge, { from, met }] of listed)
    if (!met)
      emit({
        code: 'stale_direction_exception',
        ...(matches.some(({ path }) => path === from) && { path: from }),
        message: `the module-directions rule still excuses ${edge}, which is no longer imported`,
      })
}

import { posix } from 'node:path'
import ts from 'typescript'

export const description = 'the direction of imports between the parts of the repository'
export const guidance = `
\`layers\` lists the parts from the lowest up. A module imports its own part and those before it,
whether it takes a value or a type. Parts beside each other in one entry do not import each other.

An \`espalier-debt\` comment at the end of an import records one that goes the other way, and what
would pay it. Remove the comment with the import. Do not add one for new code: adding needs a
person's approval, which CI asks for.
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
        /^src\/((ast|errors|extensions\/extension-name|libpg-query-scanner-module\.d|logger|query-file|sql-parser|sql-scanner)\.ts$|config\/)/,
    },
  ],
  [{ name: 'src/extensions', holds: /^src\/extensions\// }],
  // Part of the shipped compiler, although it lies among the tools.
  [{ name: 'the transpiler', holds: /^tools\/check-transpiler\/typescript\// }],
  [{ name: 'src/postgres', holds: /^src\/postgres\// }],
  [{ name: 'src/catalog', holds: /^src\/catalog\// }],
  [{ name: 'src/notes', holds: /^src\/notes\// }],
  [{ name: 'src/sql-semantics', holds: /^src\/sql-semantics\// }],
  // What a body concludes is a form the queries read; how it is concluded takes the queries' analysis.
  [
    {
      name: 'the conclusions of a PL/pgSQL body',
      holds: /^src\/plpgsql\/(conclusions|values)\.ts$/,
    },
  ],
  [{ name: 'src/query', holds: /^src\/query\// }],
  [{ name: 'src/plpgsql', holds: /^src\/plpgsql\// }],
  [
    {
      name: 'analysis',
      holds:
        /^src\/((contract-gate|note-contradictions|query-analysis|query-batch|schema-analysis|schema-builder|stub-declarations)\.ts$|codegen\/(target|generated-header)\.ts$)/,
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
    for (const { fileName, pos } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith('.')) continue
      const to = posix.normalize(posix.join(posix.dirname(path), fileName)).replace(/\.js$/, '.ts')
      const target = place(to)
      if (!target || allowed(from, target)) continue
      emit({
        code: 'import_against_direction',
        path,
        line: source.slice(0, pos).split('\n').length,
        message: `${from.name} imports ${to}, of ${target.name}, which is above or beside it`,
      })
    }
  }
}

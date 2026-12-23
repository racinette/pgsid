import { join } from 'node:path'
import {
  printRustFile,
  rust,
  rustItemPaths,
  type RustExpression,
  type RustItem,
  type RustPattern,
  type RustType,
} from './ast.js'
import { rustChecksAllowed, rustChecksSource, type RustSourceItem } from './evaluator.js'
import { rustDimensionCounts, rustRuntime } from './type-mapping.js'

/**
 * The project's own module over the runtime crate: the crate's values, which it gives whole, and
 * what is generated for the project beside them. Those are the arrays of several dimension counts
 * and the checks the generated items name, and the readers of the types query parameters have.
 * Code rendered apart from `items`, such as queries, names what `needs` adds.
 */
export const rustValueArtifacts = (
  directory: string,
  items: readonly RustItem[],
  needs: {
    unions?: readonly string[]
    checks?: readonly RustSourceItem[]
    // The readers of the types query parameters have, a module of their own.
    parameters?: readonly RustItem[]
  } = {},
): { path: string; content: string }[] => {
  // What the items' paths name in the project's module, and in a module of it.
  const paths = [...items, ...(needs.parameters ?? [])].flatMap(rustItemPaths)
  const after = (...segments: string[]): string[] =>
    paths.flatMap((path) =>
      path.flatMap((_, index) =>
        path[index - 1] !== '' &&
        segments.every((segment, at) => path[index + at] === segment) &&
        index + segments.length < path.length
          ? [path[index + segments.length]!]
          : [],
      ),
    )
  // Each set of dimension counts a generated type names, as its own enum.
  const unions = [
    ...new Set([
      ...(needs.unions ?? []),
      ...after('pgsid').filter((name) => rustDimensionCounts(name)),
    ]),
  ].sort()
  const checks = needs.checks
    ? rustChecksSource(needs.checks, [...new Set(after('pgsid', 'checks'))])
    : null
  return [
    {
      path: join(directory, 'mod.rs'),
      content: printRustFile([
        { kind: 'use', visibility: 'pub', path: `${rustRuntime.join('::')}::*` },
        ...unions.flatMap((name): RustItem[] => [
          { kind: 'mod', name: name.toLowerCase() },
          { kind: 'use', visibility: 'pub', path: `${name.toLowerCase()}::${name}` },
        ]),
        ...(needs.parameters?.length
          ? [{ kind: 'mod' as const, name: 'parameters', visibility: 'pub' as const }]
          : []),
        ...(checks === null
          ? []
          : [
              {
                kind: 'mod' as const,
                name: 'checks',
                visibility: 'pub(super)' as const,
                attributes: [{ path: 'allow', arguments: [...rustChecksAllowed] }],
              },
            ]),
      ]),
    },
    ...(needs.parameters?.length
      ? [{ path: join(directory, 'parameters.rs'), content: printRustFile(needs.parameters) }]
      : []),
    ...unions.map((name) => ({
      path: join(directory, `${name.toLowerCase()}.rs`),
      content: printRustFile(dimensionUnion(name)),
    })),
    ...(checks === null ? [] : [{ path: join(directory, 'checks.rs'), content: checks }]),
  ]
}

// An array of one of several dimension counts: an enum with a variant of nested vectors for each
// count. An array of another count is a dimension error, and the empty array reads as the variant
// of the lowest count.
function dimensionUnion(name: string): RustItem[] {
  const counts = rustDimensionCounts(name)!
  const t = rust.path('T')
  const nested = (depth: number): RustType => (depth === 0 ? t : rust.vec(nested(depth - 1)))
  const self = rust.generic(name, t)
  const boxError: RustType = rust.generic('Box', {
    kind: 'dyn',
    bounds: [rust.path('std', 'error', 'Error'), rust.path('Sync'), rust.path('Send')],
  })
  const declared: RustExpression = {
    kind: 'unary',
    operator: '&',
    operand: { kind: 'array', items: counts.map((count) => rust.number(count)) },
  }
  const shape = (count: number): RustExpression =>
    rust.call(
      rust.expressionPath('Ok'),
      rust.call(
        rust.expressionPath('Self', `D${count}`),
        rust.try(
          rust.call(
            { kind: 'path', path: [...rustRuntime, 'dims', 'shape'], generics: [t, nested(count)] },
            rust.ident('lengths'),
            rust.ident('values'),
            declared,
          ),
        ),
      ),
    )
  const typeParameter = {
    pattern: rust.binding('ty'),
    type: rust.ref(rust.path('postgres_types', 'Type')),
  }
  const accepts = (trait: RustType) => ({
    kind: 'fn' as const,
    name: 'accepts',
    parameters: [typeParameter],
    result: rust.path('bool'),
    body: [
      rust.return(
        rust.call({ kind: 'path', path: [...rustRuntime, 'dims', 'accepts'] }, rust.ident('ty'), {
          kind: 'qualified',
          type: t,
          trait,
          name: 'accepts',
        }),
      ),
    ],
  })
  const fromSql: RustType = {
    kind: 'path',
    path: ['postgres_types', 'FromSql'],
    generics: [{ kind: 'lifetime', name: 'a' }],
  }
  const toSql = rust.path('postgres_types', 'ToSql')
  return [
    {
      kind: 'enum',
      name,
      visibility: 'pub',
      generics: [{ name: 'T' }],
      attributes: [rust.derive('Debug', 'Clone', 'PartialEq')],
      doc: `An array of ${counts.join(' or ')} dimensions.`,
      variants: counts.map((count) => ({
        name: `D${count}`,
        fields: { kind: 'tuple', items: [{ type: nested(count) }] },
      })),
    },
    {
      kind: 'impl',
      generics: [
        { name: 'a', lifetime: true },
        { name: 'T', bounds: [fromSql] },
      ],
      trait: fromSql,
      type: self,
      items: [
        {
          kind: 'fn',
          name: 'from_sql',
          parameters: [
            typeParameter,
            {
              pattern: rust.binding('raw'),
              type: rust.ref({ kind: 'slice', type: rust.path('u8') }, 'a'),
            },
          ],
          result: rust.generic('Result', rust.path('Self'), boxError),
          body: [
            {
              kind: 'let',
              pattern: { kind: 'tuple', items: [rust.binding('lengths'), rust.binding('values')] },
              value: rust.try(
                rust.call(
                  { kind: 'path', path: [...rustRuntime, 'dims', 'read'], generics: [t] },
                  rust.ident('ty'),
                  rust.ident('raw'),
                ),
              ),
            },
            rust.return({
              kind: 'match',
              value: rust.method(rust.ident('lengths'), 'len'),
              arms: [
                ...counts.map((count, index): { pattern: RustPattern; body: RustExpression } => ({
                  pattern:
                    index === 0
                      ? {
                          kind: 'or',
                          items: [
                            { kind: 'literal', value: rust.number(0) },
                            { kind: 'literal', value: rust.number(count) },
                          ],
                        }
                      : { kind: 'literal', value: rust.number(count) },
                  body: shape(count),
                })),
                {
                  pattern: rust.binding('found'),
                  body: rust.call(
                    rust.expressionPath('Err'),
                    rust.call(rust.expressionPath('Box', 'new'), {
                      kind: 'struct',
                      path: [...rustRuntime, 'dims', 'DimensionError'],
                      fields: [{ name: 'found' }, { name: 'declared', value: declared }],
                    }),
                  ),
                },
              ],
            }),
          ],
        },
        accepts(fromSql),
      ],
    },
    {
      kind: 'impl',
      generics: [{ name: 'T', bounds: [toSql] }],
      trait: toSql,
      type: self,
      items: [
        {
          kind: 'fn',
          name: 'to_sql',
          receiver: '&self',
          parameters: [
            typeParameter,
            {
              pattern: rust.binding('out'),
              type: { kind: 'reference', mutable: true, type: rust.path('bytes', 'BytesMut') },
            },
          ],
          result: rust.generic('Result', rust.path('postgres_types', 'IsNull'), boxError),
          body: [
            rust.return({
              kind: 'match',
              value: rust.ident('self'),
              arms: counts.map((count) => ({
                pattern: {
                  kind: 'tuple-struct',
                  path: ['Self', `D${count}`],
                  items: [rust.binding('value')],
                },
                body: rust.call(
                  {
                    kind: 'path',
                    path: [...rustRuntime, 'dims', 'unshape'],
                    generics: [t, nested(count)],
                  },
                  rust.ident('ty'),
                  rust.ident('value'),
                  rust.ident('out'),
                ),
              })),
            }),
          ],
        },
        accepts(toSql),
        { kind: 'macro', path: ['postgres_types', 'to_sql_checked'] },
      ],
    },
    {
      kind: 'impl',
      generics: [{ name: 'T', bounds: [rust.path(...rustRuntime, 'CarriesSettings')] }],
      trait: rust.path(...rustRuntime, 'CarriesSettings'),
      type: self,
      items: [
        {
          kind: 'fn',
          name: 'carry_settings',
          receiver: '&mut self',
          parameters: [
            {
              pattern: rust.binding('settings'),
              type: rust.ref(rust.path(...rustRuntime, 'Settings')),
            },
          ],
          body: [
            rust.return({
              kind: 'match',
              value: rust.ident('self'),
              arms: counts.map((count) => ({
                pattern: {
                  kind: 'tuple-struct',
                  path: ['Self', `D${count}`],
                  items: [rust.binding('value')],
                },
                body: rust.method(rust.ident('value'), 'carry_settings', rust.ident('settings')),
              })),
            }),
          ],
        },
      ],
    },
  ]
}

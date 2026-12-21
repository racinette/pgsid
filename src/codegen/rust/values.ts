import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  printRustFile,
  printRustSource,
  printRustItems,
  rust,
  rustItemPaths,
  type RustExpression,
  type RustItem,
  type RustPattern,
  type RustType,
} from './ast.js'
import { rustEvaluatorArtifacts, type RustSourceModule } from './evaluator.js'

// The values module's files: fixed source, the same for every project.
const files = [
  'bits.rs',
  'check.rs',
  'client.rs',
  'dims.rs',
  'error.rs',
  'expression.rs',
  'clock.rs',
  'geometry.rs',
  'identifiers.rs',
  'json.rs',
  'network.rs',
  'range.rs',
  'settings.rs',
  'temporal.rs',
  'version.rs',
] as const

// The evaluator callables the values call: numeric arithmetic, order and input, and text search
// input and output.
export const rustNumericRoots = [
  'pg_catalog::tsvector_to_text',
  'pg_catalog::tsquery_to_text',
  'pg_catalog::tsvector_from_text_context',
  'pg_catalog::tsquery_from_text_context',
  'pg_catalog::sql__pg_catalog__tsvectorsend__37x7',
  'pg_catalog::sql__pg_catalog__tsquerysend__0660',
  'pg_catalog::sql__pg_catalog__numeric_add__o3d7',
  'pg_catalog::sql__pg_catalog__numeric_sub__ys09',
  'pg_catalog::sql__pg_catalog__numeric_mul__bj4l',
  'pg_catalog::sql__pg_catalog__numeric_div__pnzm',
  'pg_catalog::sql__pg_catalog__numeric_mod__8ywz',
  'pg_catalog::sql__pg_catalog__numeric_uminus__wcmy',
  'pg_catalog::sql__pg_catalog__numeric_abs__6g5e',
  'pg_catalog::sql__pg_catalog__round__otcq',
  'pg_catalog::sql__pg_catalog__trunc__hay3',
  'pg_catalog::sql__pg_catalog__numeric_cmp__6h4s',
  'pg_catalog::sql__pg_catalog__numeric_eq__fw7r',
  'pg_catalog::sql__pg_catalog__sign__2rsu',
  'pg_catalog::scalar_numeric_from_text',
  'checkruntime::make_numeric_value',
  'checkruntime::numeric_text',
  'checkruntime::make_text_value',
  'checkruntime::make_int4_value',
  'checkruntime::sql_error_message',
] as const

// The values module's types that call the evaluator, and the evaluator's modules generated code
// calls.
const evaluatorValues = new Set(['Numeric', 'Tsvector', 'Tsquery', 'Xml', 'Jsonpath', 'Aclitem'])
const evaluatorModules = new Set(['checkruntime', 'pg_catalog', 'checks'])

// The dimension counts a union of arrays is named by, `Array1Or2` for one or two; none for a name
// of another type.
const dimensionCounts = (name: string): number[] | null => {
  const counts = name.startsWith('Array') ? name.slice('Array'.length).split('Or') : []
  return counts.length > 1 && counts.every((count) => /^\d$/u.test(count))
    ? counts.map(Number)
    : null
}

// A fixed source: beside the bundle where there is one; in a checkout, in the runtime crate, or
// beside these sources for the declaration of a project's own copy of the evaluator.
const source = (name: string): string => {
  const bundled = new URL(`./values/${name}`, import.meta.url)
  return readFileSync(
    existsSync(bundled)
      ? bundled
      : name === 'evaluator-mod.rs'
        ? new URL(`./assets/${name}`, import.meta.url)
        : new URL(`../../../crates/pgsid/src/${name}`, import.meta.url),
    'utf8',
  )
}

// The values module's root as a project gets it: what the runtime crate's root says of itself, and
// the declarations that root includes.
const moduleRoot = (): string => {
  const root = source('lib.rs')
  return root.slice(0, root.indexOf('\n\n') + 2) + source('values.rs')
}

// A file of the values module as the project gets it.
const copied = (name: string): string => printRustSource(source(name))

/**
 * The values module, with the values that call the CHECK evaluator, and the evaluator itself, only
 * where generated items name one of them. Code rendered apart from `items`, such as queries, names
 * what `needs` adds.
 */
export const rustValueArtifacts = (
  directory: string,
  items: readonly RustItem[],
  needs: {
    evaluator?: boolean
    unions?: readonly string[]
    checks?: RustSourceModule
    // The readers of the types query parameters have, a module of their own.
    parameters?: readonly RustItem[]
  } = {},
): { path: string; content: string }[] => {
  // What the items' paths name after a segment, such as the values module's or the evaluator's.
  const paths = [...items, ...(needs.parameters ?? [])].flatMap(rustItemPaths)
  const after = (segment: string): string[][] =>
    paths.flatMap((path) =>
      path.flatMap((name, index) =>
        name === segment && index + 1 < path.length ? [path.slice(index + 1)] : [],
      ),
    )
  const named = after('pgsid').map((rest) => rest[0]!)
  // Each set of dimension counts a generated type names, as its own enum.
  const unions = [
    ...new Set([...(needs.unions ?? []), ...named.filter((name) => dimensionCounts(name))]),
  ].sort()
  const values = needs.evaluator === true || named.some((name) => evaluatorValues.has(name))
  // What generated code calls in the evaluator, besides the values.
  const called = [
    ...new Set(
      after('evaluator').flatMap(([module, name]) =>
        name && evaluatorModules.has(module!) ? [`${module}::${name}`] : [],
      ),
    ),
  ]
  const evaluator = values || called.length > 0
  return [
    {
      path: join(directory, 'mod.rs'),
      content: printRustSource(
        moduleRoot() +
          (evaluator ? source('evaluator-mod.rs') : '') +
          (values ? source('evaluator-values.rs') : '') +
          (unions.length || needs.parameters?.length
            ? `\n${printRustItems([
                ...unions.flatMap((name): RustItem[] => [
                  { kind: 'mod', name: name.toLowerCase() },
                  { kind: 'use', visibility: 'pub', path: `${name.toLowerCase()}::${name}` },
                ]),
                ...(needs.parameters?.length
                  ? [{ kind: 'mod' as const, name: 'parameters', visibility: 'pub' as const }]
                  : []),
              ])}`
            : ''),
      ),
    },
    ...(needs.parameters?.length
      ? [{ path: join(directory, 'parameters.rs'), content: printRustFile(needs.parameters) }]
      : []),
    ...unions.map((name) => ({
      path: join(directory, `${name.toLowerCase()}.rs`),
      content: printRustFile(dimensionUnion(name)),
    })),
    ...files.map((name) => ({ path: join(directory, name), content: copied(name) })),
    ...(evaluator
      ? [
          ...(values
            ? [
                { path: join(directory, 'numeric.rs'), content: copied('numeric.rs') },
                { path: join(directory, 'text.rs'), content: copied('text.rs') },
              ]
            : []),
          ...rustEvaluatorArtifacts(
            join(directory, 'evaluator'),
            [...new Set([...(values ? rustNumericRoots : []), ...called])],
            needs.checks ? [needs.checks] : [],
          ),
        ]
      : []),
  ]
}

// An array of one of several dimension counts: an enum with a variant of nested vectors for each
// count. An array of another count is a dimension error, and the empty array reads as the variant
// of the lowest count.
function dimensionUnion(name: string): RustItem[] {
  const counts = dimensionCounts(name)!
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
            { kind: 'path', path: ['super', 'dims', 'shape'], generics: [t, nested(count)] },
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
        rust.call({ kind: 'path', path: ['super', 'dims', 'accepts'] }, rust.ident('ty'), {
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
                  { kind: 'path', path: ['super', 'dims', 'read'], generics: [t] },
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
                      path: ['super', 'dims', 'DimensionError'],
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
                    path: ['super', 'dims', 'unshape'],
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
  ]
}

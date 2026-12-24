import { join } from 'node:path'
import { printRustFile, rust, rustItemPaths, type RustExpression, type RustItem } from './ast.js'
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

// An array of one of several dimension counts: an enum with a variant of the array type of each
// count. An array of another count is a dimension error, and the empty array reads as the variant
// of the lowest count.
function dimensionUnion(name: string): RustItem[] {
  const counts = rustDimensionCounts(name)!
  const variants = counts.map((count) => ({ name: `D${count}`, count }))
  return [
    {
      kind: 'enum',
      name,
      visibility: 'pub',
      generics: [{ name: 'T' }],
      doc: `An array of ${counts.join(' or ')} dimensions.`,
      variants: variants.map((variant) => ({
        name: variant.name,
        fields: {
          kind: 'tuple',
          items: [
            {
              type: rust.generic([...rustRuntime, 'PgArray'], rust.path('T'), {
                kind: 'number',
                value: variant.count,
              }),
            },
          ],
        },
      })),
    },
    {
      kind: 'macro',
      path: [...rustRuntime, 'array_union'],
      arguments: [
        rust.ident(name),
        ...variants.map((variant): RustExpression => ({
          kind: 'binary',
          operator: '=',
          left: rust.ident(variant.name),
          right: rust.number(variant.count),
        })),
      ],
    },
  ]
}

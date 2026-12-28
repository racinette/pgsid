import type { Node } from 'libpg-query'
import type { CatalogSnapshot, FunctionInfo } from './catalog/types.js'
import type { SqlDiagnostic } from './errors.js'
import type { PlacedClaim } from './notes/note-book.js'
import type { FunctionConclusions, Outcome } from './plpgsql/conclusions.js'
import type { QueryAnalysisCatalog } from './query-analysis.js'
import { claimedOfFunction, claimedOfView, together, type Contradiction } from './query/claims.js'
import { inferQueryContract, type WalkOptions } from './query/nullability-walk.js'
import type { CheckCaseCatalog } from './query/types.js'

type Catalog = QueryAnalysisCatalog & CheckCaseCatalog

const functionKey = (fn: FunctionInfo) => `${fn.schema}.${fn.name}(${fn.argTypes})`

/**
 * The notes that the body of their function, or the definition of their view, proves false.
 * `ofBodies` are those of PL/pgSQL bodies, which reading a body finds.
 */
export async function noteContradictions(
  snapshot: CatalogSnapshot,
  catalog: Catalog,
  claims: readonly PlacedClaim[],
  ofBodies: ReadonlyMap<FunctionInfo, readonly Contradiction[]>,
  options: Pick<WalkOptions, 'evaluate' | 'materializedViews' | 'resolveColumnTypes'>,
): Promise<readonly SqlDiagnostic[]> {
  const found: SqlDiagnostic[] = []
  const report = (
    of: string,
    what: string,
    contradictions: readonly Contradiction[],
    names: readonly string[],
    args: readonly string[],
  ) => {
    for (const { claims: against, outcome } of contradictions)
      for (const { claim, written, at } of claims.filter((item) => item.of === of))
        if (against.includes(claim)) {
          const message = `${written} of ${what} is false: it returns a row ${described(outcome, claim, names, args)}`
          if (!found.some((item) => item.message === message && item.range === at.range))
            found.push({
              ...at,
              message,
              code: 'note',
              severity: 'error',
              hint: undefined,
              detail: undefined,
              original: { source: 'internal', error: new Error(message) },
            })
        }
  }
  const byDefinition = async (
    definition: Node | undefined,
    said: FunctionConclusions,
    claims: readonly string[],
    alone: (claim: string) => FunctionConclusions,
  ): Promise<readonly Contradiction[]> => {
    const row = definition ? await rowOf(definition, catalog, options) : null
    if (!row || row.columns.length !== said.columns.length) return []
    const body = { columns: said.columns, outcomes: [row], conditions: [] }
    return together(
      body,
      false,
      claims.map((claim) => ({ claim, conclusions: alone(claim) })),
      said,
    ).contradictions
  }

  for (const fn of snapshot.functions) {
    if (!fn.claims) continue
    const said = claimedOfFunction(snapshot, catalog, fn)!
    const of = functionKey(fn)
    catalog.resolveFunctionConclusions(fn)
    const contradictions =
      fn.language === 'sql' && !fn.isAggregate
        ? await byDefinition(catalog.fnBodyAsts.get(of), said, fn.claims, (claim) =>
            claimedOfFunction(snapshot, catalog, fn, [claim])!,
          )
        : (ofBodies.get(fn) ?? [])
    report(
      of,
      `function ${of}`,
      contradictions,
      said.columns.map((column) => column.name),
      fn.args.map((arg, index) => arg.name ?? `$${index + 1}`),
    )
  }
  for (const [kind, views] of [
    ['view', snapshot.views],
    ['materialized view', snapshot.materializedViews],
  ] as const)
    for (const view of views) {
      // The rows of a snapshot that is not trusted come of its definition as of some other time.
      const mode = view.mode ?? options.materializedViews?.default
      if (!view.claims || (kind === 'materialized view' && mode === 'conservative')) continue
      const said = claimedOfView(snapshot, catalog, view)!
      const of = `${view.schema}.${view.name}`
      const contradictions = await byDefinition(
        catalog.viewAsts.get(of),
        said,
        view.claims,
        (claim) => claimedOfView(snapshot, catalog, view, [claim])!,
      )
      report(
        of,
        `${kind} ${of}`,
        contradictions,
        view.columns.map((column) => column.name),
        [],
      )
    }
  return found
}

// What every row of a statement has in common, or null where it is not read.
async function rowOf(
  statement: Node,
  catalog: Catalog,
  options: Pick<WalkOptions, 'evaluate' | 'resolveColumnTypes'>,
): Promise<Outcome | null> {
  try {
    const { outputs } = await inferQueryContract(statement, catalog, options)
    return {
      arguments: [],
      columns: outputs.map(({ notNull, alwaysNull }) =>
        alwaysNull
          ? { null: { kind: 'always' }, literals: [] }
          : { null: { kind: notNull ? 'never' : 'unknown' }, literals: null },
      ),
    }
  } catch {
    return null
  }
}

const described = (
  { columns, arguments: facts }: Outcome,
  claim: string,
  names: readonly string[],
  args: readonly string[],
): string => {
  const single = names.length === 1 && /\bVALUE\b/u.test(claim)
  const told = columns.flatMap(({ null: nullness, literals }, index) => {
    const name = names[index]!
    if (!single && !claim.includes(name)) return []
    const value = single ? 'its value' : name
    if (nullness.kind === 'always') return [`${value} is NULL`]
    if (literals) return [`${value} is ${literals.map((literal) => `'${literal}'`).join(' or ')}`]
    return nullness.kind === 'never' ? [`${value} is not NULL`] : []
  })
  const when = facts.map(
    ({ argument, is }) => `${args[argument]} is ${is === 'null' ? 'NULL' : 'not NULL'}`,
  )
  return `where ${told.join(' and ')}${when.length ? `, in a call where ${when.join(' and ')}` : ''}`
}

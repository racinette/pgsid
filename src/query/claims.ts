import type { Node } from 'libpg-query'
import type { CatalogSnapshot, FunctionInfo, ViewInfo } from '../catalog/types.js'
import { splitQualifiedName } from '../catalog/qualified-name.js'
import type { FunctionConclusions, Outcome, ReturnedColumn } from '../plpgsql/conclusions.js'
import { ALWAYS, NEVER, UNKNOWN, type ArgumentFact, type Nullness } from '../plpgsql/values.js'
import { quotedIdentifier } from '../catalog/type-lookup.js'
import { parseSync } from '../sql-parser.js'
import { domainFacts, readCheckRows, type CaseColumnFacts } from './check-cases.js'
import { functionOutputColumns } from './function-columns.js'
import type { CheckCaseCatalog, NullabilityCatalog } from './types.js'

// What conditions that notes claim of a result's rows let one say of them, in the form of what a
// body concludes, and what the two say together.

type ClaimCatalog = NullabilityCatalog & CheckCaseCatalog

/** The ways a result's rows may be, past which they are told by each column alone. */
const MAXIMUM_OUTCOMES = 64

/** A note's condition that a body returns a row against. */
export interface Contradiction {
  readonly claims: readonly string[]
  readonly outcome: Outcome
}

/** One note's condition, and what it alone says. */
export interface Claim {
  readonly claim: string
  readonly conclusions: FunctionConclusions
}

const outputColumns = (catalog: ClaimCatalog, fn: FunctionInfo): readonly ReturnedColumn[] =>
  functionOutputColumns(catalog, fn, fn.name)

/** What the notes of a function claim, or null for one without. */
export function claimedOfFunction(
  snapshot: CatalogSnapshot,
  catalog: ClaimCatalog,
  fn: FunctionInfo,
  claims: readonly string[] | undefined = fn.claims,
): FunctionConclusions | null {
  if (!claims) return null
  const columns = outputColumns(catalog, fn)
  const out = fn.args.some((arg) => ['out', 'table', 'inout'].includes(arg.mode))
  const single = !out && columns.length === 1 && columns[0]!.name === fn.name
  const names = columns.map((column) => (single ? 'value' : column.name))
  const args = fn.args.map(({ name, typeName }, index) => ({
    name:
      name && !names.includes(name) && fn.args.findIndex((arg) => arg.name === name) === index
        ? name
        : `$${index + 1}`,
    type: typeName,
  }))
  const ran = claimed(snapshot, catalog, columns, names, args, claims)
  if (!fn.strict || fn.returnsSet) return ran
  // A note says what a function returns whenever it runs, which a STRICT one does not on a NULL.
  const inputs = fn.args.flatMap(({ mode }, index) =>
    ['out', 'table'].includes(mode) ? [] : index,
  )
  const notRun = inputs.map((argument): Outcome => ({
    notRun: true,
    // Of a row, that it IS NULL does not say that the call finds it so.
    arguments:
      catalog.nullTestKind(args[argument]!.type) === 'value' ? [{ argument, is: 'null' }] : [],
    columns: columns.map(() => ({ null: ALWAYS, literals: [] })),
  }))
  const unless = inputs.map((argument) => {
    const { name } = args[argument]!
    return ` OR ${name === `$${argument + 1}` ? name : quotedIdentifier(name)} IS NULL`
  })
  return {
    ...ran,
    outcomes: [...ran.outcomes, ...notRun],
    conditions: ran.conditions.map((condition) => `(${condition})${unless.join('')}`),
  }
}

/** What the notes of a view claim, or null for one without. */
export function claimedOfView(
  snapshot: CatalogSnapshot,
  catalog: ClaimCatalog,
  view: ViewInfo,
  claims: readonly string[] | undefined = view.claims,
): FunctionConclusions | null {
  if (!claims) return null
  const columns = view.columns.map(({ name, typeName }) => ({ name, type: typeName }))
  const names = columns.map((column) => column.name)
  return claimed(snapshot, catalog, columns, names, [], claims)
}

function claimed(
  snapshot: CatalogSnapshot,
  catalog: ClaimCatalog,
  columns: readonly ReturnedColumn[],
  names: readonly string[],
  args: readonly { readonly name: string; readonly type: string }[],
  claims: readonly string[],
): FunctionConclusions {
  const types = new Map([
    ...columns.map((column, index) => [names[index]!, column.type] as const),
    ...args.map((arg) => [arg.name, arg.type] as const),
  ])
  const facts = (name: string): CaseColumnFacts | null => {
    const type = types.get(name)
    return type === undefined || type === null ? null : typeFacts(snapshot, catalog, type)
  }
  const rows = readCheckRows(claims.map(conditionOf), facts)
  let outcomes: Outcome[] = [
    { arguments: [], columns: columns.map(() => ({ null: UNKNOWN, literals: null })) },
  ]
  for (const component of rows) {
    const ways = new Map<string, { nulls: readonly boolean[]; literals: (Set<string> | null)[] }>()
    for (const tuple of component.tuples) {
      const nulls = tuple.map((state) => component.isNull(state))
      const key = nulls.join()
      const way = ways.get(key) ?? { nulls, literals: tuple.map(() => new Set<string>()) }
      tuple.forEach((state, index) => {
        if (nulls[index]) return
        const literal = component.literal(index, state)
        if (literal === null) way.literals[index] = null
        else way.literals[index]?.add(literal)
      })
      ways.set(key, way)
    }
    const told = [...ways.values()].map((way): Outcome => {
      const said = (name: string) => component.columns.indexOf(name)
      return {
        arguments: args.flatMap((arg, argument) => {
          const at = said(arg.name)
          const is: ArgumentFact = way.nulls[at] ? 'null' : 'not-null'
          return at < 0 ? [] : [{ argument, is }]
        }),
        columns: names.map((name) => {
          const at = said(name)
          if (at < 0) return { null: UNKNOWN, literals: null }
          if (way.nulls[at]) return { null: ALWAYS, literals: [] }
          const literals = way.literals[at]
          return { null: NEVER, literals: literals ? [...literals].sort() : null }
        }),
      }
    })
    outcomes = product(outcomes, told)
  }
  return { columns, outcomes, conditions: claims }
}

/** A claim as its parse, `$n` as a column of that name. */
function conditionOf(claim: string): Node {
  const select = parseSync(`SELECT ${claim}`).stmts![0]!.stmt as {
    SelectStmt: { targetList: { ResTarget: { val: Node } }[] }
  }
  const named = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(named)
    if (value === null || typeof value !== 'object') return value
    const { ParamRef: parameter } = value as { ParamRef?: { number?: number } }
    if (parameter)
      return { ColumnRef: { fields: [{ String: { sval: `$${parameter.number ?? 0}` } }] } }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, named(item)]))
  }
  return named(select.SelectStmt.targetList[0]!.ResTarget.val) as Node
}

const TEXT = new Set(['text', 'character varying', 'character', 'name'])

/** What the reading of conditions needs of a type, without a column that holds it. */
function typeFacts(
  snapshot: CatalogSnapshot,
  catalog: ClaimCatalog,
  typeName: string,
): CaseColumnFacts {
  const { schema, name } = splitQualifiedName(typeName)
  const domain = schema === undefined ? null : catalog.resolveDomainCheckFacts(schema, name)
  // A value of a domain that is NULL already is returned under it unchecked.
  if (domain) return { ...domainFacts(catalog, typeName, domain), notNull: false }
  const labels = snapshot.enums.find((item) => item.schema === schema && item.name === name)?.values
  return {
    typeName,
    labels: labels ?? null,
    distinctText: TEXT.has(typeName.replace(/\(.*$/u, '')),
    nullTest: catalog.nullTestKind(typeName),
    notNull: false,
  }
}

const both = (left: Nullness, right: Nullness): Nullness | null => {
  if (left.kind === 'unknown') return right
  if (right.kind === 'unknown') return left
  if (left.kind === right.kind) return left.kind === 'arguments' && !left.exact ? right : left
  if (left.kind === 'never' && right.kind === 'always') return null
  if (left.kind === 'always' && right.kind === 'never') return null
  // NULL where an argument is, and never NULL or always.
  return left.kind === 'arguments' ? right : left
}

// The rows that are of both ways, or null where none is.
function meet(left: Outcome, right: Outcome): Outcome | null {
  const facts = new Map(left.arguments.map(({ argument, is }) => [argument, is]))
  for (const { argument, is } of right.arguments) {
    if (facts.has(argument) && facts.get(argument) !== is) return null
    facts.set(argument, is)
  }
  const columns: Outcome['columns'][number][] = []
  for (const [index, one] of left.columns.entries()) {
    const other = right.columns[index]!
    const nullness = both(one.null, other.null)
    if (nullness === null) return null
    const literals =
      one.literals && other.literals
        ? one.literals.filter((literal) => other.literals!.includes(literal))
        : (one.literals ?? other.literals)
    if (literals?.length === 0 && nullness.kind === 'never') return null
    columns.push({ null: literals?.length === 0 ? ALWAYS : nullness, literals })
  }
  return {
    arguments: [...facts].sort(([a], [b]) => a - b).map(([argument, is]) => ({ argument, is })),
    columns,
  }
}

function product(left: readonly Outcome[], right: readonly Outcome[]): Outcome[] {
  const met = new Map<string, Outcome>()
  for (const one of left)
    for (const other of right) {
      const outcome = meet(one, other)
      if (outcome) met.set(JSON.stringify(outcome), outcome)
      if (met.size > MAXIMUM_OUTCOMES)
        return left.flatMap((item) => meet(item, summary(right)) ?? [])
    }
  return [...met.values()]
}

/** What is true of every way, as one. */
function summary(outcomes: readonly Outcome[]): Outcome {
  return {
    arguments: [],
    columns: outcomes[0]!.columns.map((_, index) => {
      const all = outcomes.map((outcome) => outcome.columns[index]!)
      const kind = all[0]!.null.kind
      const certain =
        ['never', 'always'].includes(kind) && all.every((item) => item.null.kind === kind)
      return {
        null: certain ? all[0]!.null : UNKNOWN,
        literals: all.every((item) => item.literals)
          ? [...new Set(all.flatMap((item) => item.literals!))].sort()
          : null,
      }
    }),
  }
}

/**
 * What a body and the notes above it say together, with the notes the body proves false: one is
 * where a way of returning is against it whatever the call.
 */
export function together(
  body: FunctionConclusions,
  strict: boolean,
  claimsAlone: readonly Claim[],
  claims: FunctionConclusions,
): { conclusions: FunctionConclusions; contradictions: readonly Contradiction[] } {
  const contradictions: Contradiction[] = []
  const ran = (of: FunctionConclusions) => of.outcomes.filter((outcome) => !outcome.notRun)
  const allows = (of: FunctionConclusions, outcome: Outcome) =>
    ran(of).some((way) => meet(outcome, way))
  for (const outcome of ran(body).flatMap((item) => certain(item, strict))) {
    const against = claimsAlone.filter(({ conclusions }) => !allows(conclusions, outcome))
    if (against.length || !allows(claims, outcome))
      contradictions.push({
        claims: (against.length ? against : claimsAlone).map(({ claim }) => claim),
        outcome,
      })
  }
  return {
    conclusions: {
      columns: body.columns,
      outcomes: [
        ...product(ran(body), ran(claims)),
        ...body.outcomes.filter((outcome) => outcome.notRun),
      ],
      conditions: [...new Set([...body.conditions, ...claims.conditions])],
    },
    contradictions,
  }
}

/** A way of returning as those of which each column is NULL or not for certain, where it can be. */
function certain(outcome: Outcome, strict: boolean): readonly Outcome[] {
  const decided = [
    ...new Set(
      outcome.columns.flatMap(({ null: nullness }) =>
        nullness.kind === 'arguments' && nullness.exact ? nullness.of : [],
      ),
    ),
  ]
  // A STRICT function runs only where no argument is NULL.
  const nulls = strict ? [] : decided
  const facts = (argument: number, is: ArgumentFact): Outcome => ({
    arguments: [{ argument, is }],
    columns: outcome.columns.map(() => ({ null: UNKNOWN, literals: null })),
  })
  const under = (known: (argument: number) => ArgumentFact | undefined): Outcome => ({
    ...outcome,
    columns: outcome.columns.map((column) => {
      const { null: nullness } = column
      if (nullness.kind !== 'arguments' || !nullness.exact) return column
      if (nullness.of.some((argument) => known(argument) === 'null'))
        return { null: ALWAYS, literals: [] }
      return nullness.of.every((argument) => known(argument) === 'not-null')
        ? { ...column, null: NEVER }
        : { ...column, null: UNKNOWN }
    }),
  })
  const present = decided.reduce<Outcome | null>(
    (left, argument) => left && meet(left, facts(argument, 'not-null')),
    under(() => 'not-null'),
  )
  return [
    ...(present ? [present] : []),
    ...nulls.flatMap(
      (argument) =>
        meet(
          under((other) => (other === argument ? 'null' : undefined)),
          facts(argument, 'null'),
        ) ?? [],
    ),
  ]
}

import type { CatalogSnapshot, ColumnInfo, DomainInfo, TableInfo } from '../../catalog/types.js'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import {
  domainCheckLiterals,
  tableColumnCases,
  type OutputCheckCases,
  type CheckLiterals,
  type OutputLiterals,
} from '../../query/check-cases.js'
import { domainCheckFacts, parsedDomainCheck } from '../../query/domain-check-facts.js'
import type { CheckCaseCatalog, OutputNullability } from '../../query/types.js'
import { evaluateBound, type EvaluatedResult } from '../../query/expression-evaluation.js'
import { typedNull } from '../../query/planned-expression.js'
import type { EvalBoolExpression } from '../../sql-semantics/check-expressions.js'
import type { EvalExpression } from '../../sql-semantics/eval-expressions.js'
import type { CheckInputPlan } from './check-inputs.js'
import {
  checkGiven,
  domainPlans,
  domainPlanningMayFail,
  type RenderedDomainChecks,
} from './domain-constructors.js'
import { builtinTypeName, domainChain } from './type-operators.js'

// The literal sets: which domains and columns hold one of a fixed list of values, decided once for every language.
//
// A column's list is what its table's validated CHECKs admit. A domain's is what its CHECKs and those of the domains
// it is over admit, each value of the list read as the server reads one for the domain: one that a validated check
// refuses is no member, whatever the check is, and the labels of an enum are such a list from the start. A member
// has a constant where nothing the server does with it is left open here.

export type LiteralKind = 'string' | 'number' | 'bigint'

export interface LiteralMember {
  /** The value: a text or a label as it is, an integer in decimal digits. */
  readonly value: string
  /** Whether the server is certain to take it, so that it can be had without asking. */
  readonly constant: boolean
}

export interface LiteralSet {
  readonly kind: LiteralKind
  /** In the order of the type beneath: a number's, an enum's labels', and a text's by its characters. */
  readonly members: readonly LiteralMember[]
  /**
   * Whether a value's text is judged alike under every encoding, so that nothing has to be told of the server to read
   * one: the checks of the domain only compare it with others for equality, or compare numbers or labels.
   */
  readonly alone: boolean
  /** The values in the order their CHECKs write them, or the enum has them, by which they are named. */
  readonly written: readonly string[]
  /** What refuses each other value, where that is known of every one without evaluating a check. */
  readonly refusals: ListRefusals | null
}

/** A check that refuses a value, with the domain it is of. */
export interface RefusingCheck {
  readonly owner: string
  readonly constraint: string
}

/** The first check the server meets that refuses a value which is none of a domain's list. */
export interface ListRefusals {
  readonly usual: RefusingCheck
  /** The values another check refuses first. */
  readonly named: readonly { readonly value: string; readonly check: RefusingCheck }[]
  /** That which refuses a NULL, or null where none does. */
  readonly null: RefusingCheck | null
}

const sets = new WeakMap<CatalogSnapshot, ReadonlyMap<number, LiteralSet>>()

/** The literal set of each domain that is one, by the domain's OID. */
export function domainSets(catalog: CatalogSnapshot): ReadonlyMap<number, LiteralSet> {
  let known = sets.get(catalog)
  if (!known) sets.set(catalog, (known = decidedSets(catalog)))
  return known
}

export const domainSet = (domain: DomainInfo, catalog: CatalogSnapshot): LiteralSet | null =>
  domainSets(catalog).get(domain.oid) ?? null

/** The literals a domain's values are, those of a domain over boolean too, which is no set. */
export function domainLiterals(
  domain: DomainInfo,
  catalog: CatalogSnapshot,
): OutputLiterals | null {
  const set = domainSet(domain, catalog)
  if (set)
    return {
      kind: set.kind,
      values: set.members.map(({ value }) => value),
      written: set.written,
    }
  const literals = domainCheckLiterals(domainCheckFacts(catalog).get(domain.oid)!)
  return literals?.kind === 'boolean' ? literals : null
}

/** The literals of a value that is of a domain too: those the domain has. */
export function literalsWithin(
  literals: CheckLiterals | null | undefined,
  domain: DomainInfo | undefined,
  catalog: CatalogSnapshot,
): CheckLiterals | null {
  const own = domain ? domainLiterals(domain, catalog) : null
  if (!literals || !own) return literals ?? own
  return {
    kind: literals.kind,
    values: own.values.filter((value) => literals.values.includes(value)),
  }
}

const integers: Readonly<Record<string, Exclude<LiteralKind, 'string'>>> = {
  int2: 'number',
  int4: 'number',
  int8: 'bigint',
}

/**
 * The literal set of a column, of the literals the CHECKs of its table's stored rows admit; null for a column of a
 * domain or an enum, which has that type.
 */
export function columnSet(
  column: Pick<ColumnInfo, 'typeName' | 'typeOid'>,
  literals: OutputLiterals | null | undefined,
  catalog: Pick<CatalogSnapshot, 'domains'>,
): LiteralSet | null {
  if (!literals || literals.kind === 'boolean') return null
  if (catalog.domains.some(({ oid }) => oid === column.typeOid)) return null
  const type = builtinTypeName(column.typeName)
  const kind = type === 'text' || type === 'varchar' ? 'string' : integers[type]
  return kind === literals.kind
    ? {
        kind,
        members: ordered(kind, literals.values).map((value) => ({ value, constant: true })),
        alone: true,
        written: literals.written,
        refusals: null,
      }
    : null
}

/** The literal sets of a table's columns, by the column's name. */
export function tableSets(
  table: Pick<TableInfo, 'columns'>,
  cases: Pick<OutputCheckCases, 'literals'> | undefined,
  catalog: Pick<CatalogSnapshot, 'domains'>,
): ReadonlyMap<string, LiteralSet> {
  return new Map(
    table.columns.flatMap((column, index) => {
      const set = columnSet(column, cases?.literals[index], catalog)
      return set ? [[column.name, set] as const] : []
    }),
  )
}

/** Whether two sets are of the same values. */
export const sameMembers = (set: LiteralSet, values: readonly string[]): boolean =>
  set.members.length === new Set(values).size &&
  set.members.every(({ value }) => values.includes(value))

const byCharacters = (left: string, right: string): number =>
  Buffer.compare(Buffer.from(left), Buffer.from(right))
const ordered = (
  kind: LiteralKind,
  values: readonly string[],
  labels?: readonly string[] | null,
): readonly string[] =>
  labels
    ? labels.filter((label) => values.includes(label))
    : [...new Set(values)].sort(
        kind === 'string'
          ? byCharacters
          : (left, right) => (BigInt(left) < BigInt(right) ? -1 : left === right ? 0 : 1),
      )

function decidedSets(catalog: CatalogSnapshot): ReadonlyMap<number, LiteralSet> {
  const facts = domainCheckFacts(catalog)
  const result = new Map<number, LiteralSet>()
  const asked: {
    readonly domain: DomainInfo
    readonly kind: LiteralKind
    readonly labels: readonly string[] | null
    readonly values: readonly string[]
    readonly written: readonly string[]
    /** Values that are none of the list, one of them as any that no check names is, where all are told alike. */
    readonly others: readonly string[] | null
    readonly checks: readonly {
      readonly check: RefusingCheck
      readonly validated: boolean
      readonly expression: EvalBoolExpression
    }[]
    /** Whether every check of the domain is among those, and its planning succeeds. */
    readonly whole: boolean
    /** The bytes a varchar's length counts under an encoding of single bytes, or null. */
    readonly length: number | null
  }[] = []
  for (const domain of catalog.domains) {
    const { checks, labels, baseTypeName, baseTypeMod } = facts.get(domain.oid)!
    if (!checks.length) continue
    const literals = domainCheckLiterals(facts.get(domain.oid)!)
    const values = literals?.values ?? labels
    const kind = literals?.kind ?? 'string'
    if (!values || kind === 'boolean') continue
    const chain = domainChain(domain, catalog)
    const plans = domainPlans([domain], catalog).flatMap((group) => group.checks)
    const held = ordered(kind, values, labels)
    asked.push({
      domain,
      kind,
      labels,
      values: held,
      written: labels ? held : literals!.written,
      others: labels
        ? labels.filter((label) => !held.includes(label))
        : otherValues(
            kind,
            baseTypeName,
            held,
            plans.map(({ plan }) => plan.expression),
          ),
      checks: plans.map(({ source, plan }) => {
        const declared = catalog.domains
          .find((item) => item.schema === source.schema && item.name === source.name)
          ?.checks.find(({ name }) => name === plan.name)
        return {
          check: { owner: `${source.schema}.${source.name}`, constraint: plan.name },
          validated: !!declared && parsedDomainCheck(declared.definition)?.validated === true,
          expression: plan.expression,
        }
      }),
      whole:
        plans.length === chain.reduce((count, layer) => count + layer.checks.length, 0) &&
        !domainPlanningMayFail(domain, catalog),
      length:
        builtinTypeName(baseTypeName) === 'varchar' && baseTypeMod !== null && baseTypeMod >= 4
          ? baseTypeMod - 4
          : null,
    })
  }
  if (!asked.length) return result
  const questions = asked.flatMap(({ checks, values, others, domain }) => [
    ...[...values, ...(others ?? [])].flatMap((value) =>
      checks.map(({ expression }) => checkGiven(expression, constant(value, domain, catalog))),
    ),
    ...checks.map(({ expression }) => checkGiven(expression, typedNull)),
  ])
  const bound = questions.flatMap((expression) =>
    expression === null ? [] : [{ expression, type: 'pg_catalog.bool' }],
  )
  const computed = bound.length ? evaluateBound(bound) : []
  let next = 0
  const answers = questions.map((expression) =>
    expression === null ? undefined : computed?.[next++],
  )
  let at = 0
  for (const { domain, kind, labels, values, written, others, checks, whole, length } of asked) {
    const given = [...values, ...(others ?? []), null].map((value) => ({
      value,
      answers: checks.map(({ validated, check }) => ({ validated, check, answer: answers[at++] })),
    }))
    const members = given
      .slice(0, values.length)
      .flatMap(({ value, answers: given }): LiteralMember[] => {
        const refused = given.filter(
          ({ answer }) =>
            answer?.kind === 'Error' || (answer?.kind === 'Value' && answer.value === false),
        )
        // A check that is NOT VALID refuses a new value, and a stored one may predate it.
        if (refused.some(({ validated }) => validated)) return []
        return [
          {
            value: value!,
            constant:
              whole &&
              !refused.length &&
              given.every(({ answer }) => answer?.kind === 'Null' || answer?.kind === 'Value') &&
              (length === null || Buffer.byteLength(value!) <= length),
          },
        ]
      })
    // A domain that has every label of an enum has the enum's.
    if (labels && members.length === labels.length) continue
    const alone =
      whole && length === null && checks.every(({ expression }) => comparesAlone(expression))
    result.set(domain.oid, {
      kind,
      members,
      alone,
      written: written.filter((value) => members.some((member) => member.value === value)),
      refusals: alone && others ? refusalsOf(given, labels === null, members) : null,
    })
  }
  return result
}

// What refuses each value a domain's checks were asked, NULL the last, of which where the type holds more than was
// asked the one before stands for any other; null where one of them is not decided.
function refusalsOf(
  given: readonly {
    readonly value: string | null
    readonly answers: readonly {
      readonly check: RefusingCheck
      readonly answer: EvaluatedResult | undefined
    }[]
  }[],
  open: boolean,
  members: readonly LiteralMember[],
): ListRefusals | null {
  const refused: { readonly value: string | null; readonly check: RefusingCheck | null }[] = []
  for (const { value, answers } of given) {
    let check: RefusingCheck | null = null
    for (const { check: asked, answer } of answers) {
      if (answer?.kind === 'Null') continue
      if (answer?.kind !== 'Value') return null
      if (answer.value !== false) continue
      check = asked
      break
    }
    refused.push({ value, check })
  }
  const ofNull = refused.pop()!.check
  const named = refused.flatMap(({ value, check }) => (check ? [{ value: value!, check }] : []))
  const usual = (open ? refused : named).at(-1)?.check
  if (!usual) return null
  // A stored value of the list may be one that a check refuses, which is told whatever the check is.
  const listed = new Set(members.map(({ value }) => value))
  return {
    usual,
    named: named.filter(({ value, check }) => check !== usual || listed.has(value)),
    null: ofNull,
  }
}

/**
 * The values a domain's checks name that are none of its list, and last one they do not name; null where the checks
 * do more than compare a value with constants for equality, so that two values they do not name may differ.
 */
function otherValues(
  kind: LiteralKind,
  typeName: string,
  values: readonly string[],
  expressions: readonly EvalBoolExpression[],
): readonly string[] | null {
  const constant = kind === 'string' ? 'text' : 'integer'
  const named = new Set<string>()
  const read = (value: unknown): boolean => {
    if (value === null || typeof value !== 'object') return true
    if (Array.isArray(value)) return value.every(read)
    const node = value as Readonly<Record<string, unknown>>
    if (node['kind'] === 'text' || node['kind'] === 'integer') {
      if (node['kind'] !== constant || typeof node['value'] !== 'string') return false
      named.add(node['value'])
      return true
    }
    if (typeof node['signature'] === 'string' && !equality.test(node['signature'])) return false
    // A cast to text is of a text; one of a number may fail, or tell two numbers alike.
    if (node['kind'] === 'cast' && node['type'] !== 'pg_catalog.text') return false
    return Object.values(node).every(read)
  }
  if (!expressions.every((expression) => comparesAlone(expression) && read(expression))) return null
  const bits = { int2: 16, int4: 32, int8: 64 }[builtinTypeName(typeName)]
  const others = [...named].filter(
    (value) =>
      !values.includes(value) &&
      (bits === undefined || BigInt.asIntN(bits, BigInt(value)) === BigInt(value)),
  )
  let unnamed = kind === 'string' ? 'x' : '0'
  while (named.has(unnamed))
    unnamed = kind === 'string' ? `${unnamed}x` : String(BigInt(unnamed) + 1n)
  return [...others, unnamed]
}

// The parts of a check that read a text for what it equals alone.
const comparing = new Set([
  'eval-scalar',
  'eval-boolean-logic',
  'eval-case',
  'eval-test',
  'array-coerce',
  'array-constructor',
  'array-quantifier',
  'boolean-logic',
  'call',
  'cast',
  'certain',
  'check',
  'coalesce',
  'distinct',
  'enum',
  'input',
  'input-null-test',
  'integer',
  'membership',
  'null-test',
  'nullif',
  'operator',
  'text',
])
const equality = /^operator:\["pg_catalog","(?:=|<>)"\]/u
const textless = /^operator:.*\]\((?:pg_catalog\.(?:int2|int4|int8|bool|anyenum)[,)])+$/u

function comparesAlone(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return true
  if (Array.isArray(value)) return value.every(comparesAlone)
  const { kind, signature } = value as { readonly kind?: unknown; readonly signature?: unknown }
  if (typeof kind === 'string' && !comparing.has(kind)) return false
  if (typeof signature === 'string' && !equality.test(signature) && !textless.test(signature))
    return false
  return Object.entries(value).every(([key, item]) => key === 'enum' || comparesAlone(item))
}

/** What rendering a domain's checks tells, without the settings where a set's are judged alike under all of them. */
export const setChecks = (
  domain: DomainInfo,
  catalog: CatalogSnapshot,
  rendered: RenderedDomainChecks,
): RenderedDomainChecks =>
  domainSet(domain, catalog)?.alone ? { ...rendered, settings: [] } : rendered

// The constant of a member as a value of each type a check reads it as.
const constant =
  (value: string, domain: DomainInfo, catalog: CatalogSnapshot) =>
  (type: string): EvalExpression | null => {
    if (type === 'pg_catalog.text' || type === 'pg_catalog."varchar"')
      return { kind: 'certain', expression: { kind: 'text', type, value } }
    if (type === 'pg_catalog.int2' || type === 'pg_catalog.int4' || type === 'pg_catalog.int8')
      return { kind: 'certain', expression: { kind: 'integer', type, value } }
    const base = splitQualifiedName(domainChain(domain, catalog).at(-1)!.baseTypeName)
    const enumeration = catalog.enums.find(
      (item) => item.schema === base.schema && item.name === base.name,
    )
    return enumeration && type.startsWith('enum:')
      ? {
          kind: 'certain',
          expression: {
            kind: 'enum',
            type: type as `enum:${string}`,
            enum: enumeration,
            value,
          },
        }
      : null
  }

/** A list of values that is no domain's and no column's, of the kind its type holds. */
export const listedSet = (kind: LiteralKind, written: readonly string[]): LiteralSet => ({
  kind,
  members: ordered(kind, written).map((value) => ({ value, constant: true })),
  alone: true,
  written,
  refusals: null,
})

/**
 * The names of a type's values, of those their words make: a value whose name one before it has is numbered, with the
 * least number from 2 that no value before it has the name of. So a value added after the others renames none.
 */
export function valueNames(names: readonly string[]): string[] {
  const taken = new Set<string>()
  return names.map((name) => {
    let free = name
    for (let number = 2; taken.has(free); number++) free = `${name}${number}`
    taken.add(free)
    return free
  })
}

/** The names of a list's values, by the value, told what a text's words make. A number is named after its digits. */
export function setNames(
  { kind, written }: LiteralSet,
  textNames: (values: readonly string[]) => readonly string[],
): ReadonlyMap<string, string> {
  const names =
    kind === 'string'
      ? textNames(written)
      : written.map((value) => `N${value.replace('-', 'Minus')}`)
  return new Map(written.map((value, index) => [value, names[index]!]))
}

/** A column of a table that holds one of a list of values. */
export interface SetColumn {
  readonly schema: string
  readonly table: string
  readonly column: string
  readonly set: LiteralSet
}

/** The columns of a catalog that hold one of a list, by table and then by name, told what each table's CHECKs admit. */
export function setColumns(
  catalog: CatalogSnapshot,
  casesOf: (table: TableInfo) => Pick<OutputCheckCases, 'literals'> | undefined,
): readonly SetColumn[] {
  const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0
  return [...catalog.tables.filter(({ relkind }) => relkind !== 'S')]
    .sort(byName)
    .flatMap((table) => {
      const sets = tableSets(table, casesOf(table), catalog)
      return [...table.columns].sort(byName).flatMap(({ name }) => {
        const set = sets.get(name)
        return set ? [{ schema: table.schema, table: table.name, column: name, set }] : []
      })
    })
}

/** What CHECKs admit of the columns of a table's stored rows, as the analysis of a project's queries has them. */
export const storedCases =
  (cases: CheckCaseCatalog) =>
  (table: TableInfo): OutputCheckCases | undefined =>
    tableColumnCases(
      cases,
      table.schema,
      table.name,
      table.columns.map(({ name }) => name),
      'stored',
    )

/** What a result column of a list is of: a column or a domain that has that very list, or neither. */
export type SetOwner =
  | { readonly kind: 'column'; readonly column: SetColumn }
  | { readonly kind: 'domain'; readonly domain: DomainInfo }

/**
 * What the list of a query's result column is of: the first column it passes through that has that very list, as a
 * column of a set operation passes one through for each of its branches.
 */
export function outputSetOwner(
  origins: OutputNullability['origins'],
  literals: OutputLiterals,
  catalog: CatalogSnapshot,
  columns: readonly SetColumn[],
): SetOwner | null {
  for (const origin of origins ?? []) {
    if (!origin) continue
    const table = catalog.tables.find(
      (item) => item.schema === origin.schema && item.name === origin.table,
    )
    const type = table?.columns.find((item) => item.name === origin.column)
    const domain = catalog.domains.find((item) => item.oid === type?.typeOid)
    const set = domain && domainSet(domain, catalog)
    if (set && sameMembers(set, literals.values)) return { kind: 'domain', domain }
    const column = columns.find(
      (item) =>
        item.schema === origin.schema &&
        item.table === origin.table &&
        item.column === origin.column,
    )
    if (column && sameMembers(column.set, literals.values)) return { kind: 'column', column }
  }
  return null
}

/**
 * The column each parameter has the type of, by its index: the one a statement writes it to as it is, where that holds
 * one of a list and the statement writes it to no other. A value of the list may still be refused by a CHECK that
 * stored rows were not asked.
 */
export function parameterSetColumns(
  plans: readonly CheckInputPlan[],
  cases: CheckCaseCatalog,
  count: number,
  columns: readonly SetColumn[],
): readonly (SetColumn | null)[] {
  const written = new Map<number, Map<string, SetColumn | null>>()
  for (const { table, columns: given } of plans) {
    const admitted = tableColumnCases(
      cases,
      table.schema,
      table.name,
      table.columns.map(({ name }) => name),
      'written',
    )
    for (const { name, parameter } of given) {
      const literals = admitted?.literals[table.columns.findIndex((item) => item.name === name)]
      const column = columns.find(
        (item) => item.schema === table.schema && item.table === table.name && item.column === name,
      )
      const held = column?.set.members.map(({ value }) => value)
      const destinations = written.get(parameter) ?? new Map<string, SetColumn | null>()
      written.set(parameter, destinations)
      destinations.set(
        JSON.stringify([table.schema, table.name, name]),
        column && literals?.values.every((value) => held!.includes(value)) ? column : null,
      )
    }
  }
  return Array.from({ length: count }, (_, index) => {
    const destinations = [...(written.get(index + 1)?.values() ?? [])]
    return destinations.length === 1 ? destinations[0]! : null
  })
}

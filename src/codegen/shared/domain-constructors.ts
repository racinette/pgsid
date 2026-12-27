import type { CatalogSnapshot, DomainInfo } from '../../catalog/types.js'
import { quotedIdentifier } from '../../catalog/type-lookup.js'
import { evaluateBound } from '../../query/expression-evaluation.js'
import { typedNull } from '../../query/planned-expression.js'
import type { EvalBoolExpression } from '../../sql-semantics/check-expressions.js'
import type { EvalExpression } from '../../sql-semantics/eval-expressions.js'
import {
  domainChecked,
  hasRuntimePlanning,
  plannedFirst,
  serverCheckGroups,
} from './check-inputs.js'
import { domainChainTypeMod } from './check-type-modifiers.js'
import { externalType } from './external-types.js'
import { builtinTypeName, domainChain, typeModifiers, type TypeRules } from './type-operators.js'

// What a domain's constructor is, decided once for every language. A language renders the domain's checks first,
// which tells it the settings they read and those it has no translation of, and asks here whether the domain has a
// constructor, whether that may refuse a value and whether it takes the settings. In Rust and Go a constructor
// that refuses returns a result or an error, and one that does not returns the domain, as in TypeScript; where that
// one throws, on a check that is not decided, theirs panics.
//
// A query that is given a value of the domain checks it no more, and asks the domain of a NULL alone: `domainNull`
// tells whether anything has to be evaluated for it.

/** A check of a domain, or of one it is over, that the target has no translation of, with the reason. */
export interface UntranslatedDomainCheck {
  readonly constraint: string
  readonly reason: string
}

/** What a target learned of a domain rendering its checks. */
export interface RenderedDomainChecks {
  /** How many checks of the domain and of those it is over the target evaluates. */
  readonly translated: number
  readonly untranslated: readonly UntranslatedDomainCheck[]
  /** The settings the checks and the reading of their value turn on. */
  readonly settings: readonly string[]
}

export interface DomainConstructor {
  /**
   * Whether there is one: a domain with a check that has no translation, or with a type modifier of an external
   * type, has values from the server alone. One over an external type is given a value the server made.
   */
  readonly constructed: boolean
  /** Whether it may refuse a present value, and so gives a result. */
  readonly refuses: boolean
  /** Whether it takes the settings first. */
  readonly settings: boolean
}

// The setting a violation's message alone turns on: whether the server quotes every name. A constructor does not
// take the settings for it, and writes the name as a server that has it off, as by default.
const messageSetting = 'quoteAllIdentifiers'

type DomainCatalog = Pick<CatalogSnapshot, 'domains' | 'externalTypes'>

/** The type modifier a domain's values are read under and the built-in type it is of; null where there is none. */
export const domainModifier = (
  domain: DomainInfo,
  catalog: Pick<CatalogSnapshot, 'domains'>,
): { readonly type: string; readonly typeMod: number } | null => {
  const chain = domainChain(domain, catalog)
  const typeMod = domainChainTypeMod(chain) ?? -1
  // An array's modifier is its elements'.
  const type = builtinTypeName(chain.at(-1)!.baseTypeName.replace(/(?:\[\])+$/u, ''))
  return typeMod >= 0 && typeModifiers.has(type) ? { type, typeMod } : null
}

// The external type at the bottom of a domain that has a type modifier, which the server alone applies.
const externalModifier = (domain: DomainInfo, catalog: DomainCatalog): string | null => {
  const chain = domainChain(domain, catalog)
  const bottom = chain.at(-1)!.baseTypeName
  return (domainChainTypeMod(chain) ?? -1) >= 0 &&
    externalType(bottom.replace(/(?:\[\])+$/u, ''), catalog)
    ? bottom
    : null
}

/** The constructor of a domain, `textArrays` as the target's type rules have it. */
export function domainConstructor(
  domain: DomainInfo,
  catalog: DomainCatalog,
  checks: RenderedDomainChecks,
  textArrays: TypeRules['textArrays'] = 'own',
): DomainConstructor {
  const modifier = domainModifier(domain, catalog)
  const bottom = domainChain(domain, catalog).at(-1)!.baseTypeName
  // The server cuts a name to its limit on an identifier's bytes, and so the elements of an array given as one of
  // another text type.
  const cuts =
    builtinTypeName(textArrays === 'any' ? bottom.replace(/(?:\[\])+$/u, '') : bottom) === 'name'
  return {
    constructed: checks.untranslated.length === 0 && externalModifier(domain, catalog) === null,
    refuses: modifier !== null || cuts || checks.translated > 0,
    settings:
      cuts ||
      modifier?.type === 'varchar' ||
      modifier?.type === 'bpchar' ||
      (checks.translated > 0 && checks.settings.some((name) => name !== messageSetting)),
  }
}

/** Whether the server may fail as it plans a domain's checks, which it does before it reads a value of it. */
export const domainPlanningMayFail = (domain: DomainInfo, catalog: CatalogSnapshot): boolean => {
  const declared = domainChain(domain, catalog).reduce(
    (count, layer) => count + layer.checks.length,
    0,
  )
  if (!declared) return false
  const checks = domainPlans([domain], catalog).flatMap((group) => group.checks)
  return (
    checks.length !== declared ||
    checks.some((check) => plannedFirst(check.plan) || hasRuntimePlanning(check.plan))
  )
}

/** The checks of domains as the server meets them, by the domain. */
export const domainPlans = (domains: readonly DomainInfo[], catalog: CatalogSnapshot) =>
  serverCheckGroups(
    [],
    catalog.domains,
    domains,
    catalog.enums,
    catalog.rangeTypes,
    catalog.compositeTypeGraph,
    {},
    catalog.functions,
    catalog.tables,
  )

/**
 * What a domain answers for a NULL: that it takes one, whatever the settings; that it refuses one as NOT NULL, which
 * the server tests first; or what its checks give, which are then evaluated.
 */
export type DomainNull = 'accepts' | 'refuses' | 'evaluated'

const answers = new WeakMap<CatalogSnapshot, ReadonlyMap<number, DomainNull>>()

/** What each domain of a catalog answers for a NULL, by its OID. */
export function domainNulls(catalog: CatalogSnapshot): ReadonlyMap<number, DomainNull> {
  let known = answers.get(catalog)
  if (!known) answers.set(catalog, (known = nullAnswers(catalog)))
  return known
}

/** What one domain answers for a NULL. */
export const domainNull = (domain: DomainInfo, catalog: CatalogSnapshot): DomainNull =>
  domainNulls(catalog).get(domain.oid) ?? 'evaluated'

function nullAnswers(catalog: CatalogSnapshot): ReadonlyMap<number, DomainNull> {
  const result = new Map<number, DomainNull>()
  const asked: { readonly domain: DomainInfo; readonly checks: readonly EvalBoolExpression[] }[] =
    []
  for (const domain of catalog.domains) {
    const notNull = domainChain(domain, catalog).some((layer) => layer.notNull)
    if (!domainChecked(domain, catalog.domains)) {
      result.set(domain.oid, notNull ? 'refuses' : 'accepts')
      continue
    }
    result.set(domain.oid, 'evaluated')
    if (domainPlanningMayFail(domain, catalog)) continue
    if (notNull) {
      result.set(domain.oid, 'refuses')
      continue
    }
    const checks = domainPlans([domain], catalog)
      .flatMap((group) => group.checks)
      .map(({ plan }) => checkGiven(plan.expression, typedNull))
    if (checks.every((check) => check !== null)) asked.push({ domain, checks })
  }
  if (!asked.length) return result
  const computed = evaluateBound(
    asked.flatMap(({ checks }) =>
      checks.map((expression) => ({ expression, type: 'pg_catalog.bool' })),
    ),
  )
  let next = 0
  for (const { domain, checks } of asked) {
    const given = checks.map(() => computed?.[next++])
    // A check that is NULL passes.
    if (
      given.every(
        (value) => value?.kind === 'Null' || (value?.kind === 'Value' && value.value === true),
      )
    )
      result.set(domain.oid, 'accepts')
  }
  return result
}

/** A check with a constant in place of the domain's value, or a NULL; null where there is none of its type. */
export function checkGiven(
  expression: EvalBoolExpression,
  given: (type: string) => EvalExpression | null,
): EvalBoolExpression | null {
  let missing = false
  const typed = (type: string) => {
    const value = given(type)
    if (value === null) missing = true
    return value
  }
  const replace = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(replace)
    const node = value as { readonly kind?: unknown; readonly type?: unknown }
    if (node.kind === 'input') return typed(node.type as string)
    if (node.kind === 'input-null-test')
      return {
        kind: 'null-test',
        type: 'pg_catalog.bool',
        negated: (node as { readonly negated?: boolean }).negated === true,
        operand: typed('pg_catalog.text'),
      }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replace(item)]))
  }
  const replaced = replace(expression) as EvalBoolExpression
  return missing ? null : replaced
}

/** Why a check has no translation: what the target found translating it, or else what its binding tells. */
export const untranslatedReason = (expression: EvalBoolExpression, found?: string): string => {
  if (expression.kind !== 'uncertain')
    return found ?? 'the evaluator does not support what it calls or reads'
  return expression.reason === 'context'
    ? 'only the database or the session decides it'
    : (expression.refused ?? 'the evaluator does not support what it calls or reads')
}

/**
 * The checks of a domain, and of those it is over, that a target gave no result of at all: those not listed, each as
 * the JSON of its owner and its name.
 */
export const unlistedDomainChecks = (
  chain: readonly DomainInfo[],
  listed: ReadonlySet<string> = new Set(),
): readonly UntranslatedDomainCheck[] =>
  chain.flatMap(({ schema, name: domain, checks }) =>
    checks.flatMap(({ name }) =>
      listed.has(JSON.stringify([`${schema}.${domain}`, name]))
        ? []
        : [
            {
              constraint: name,
              reason: 'the evaluator does not support what it calls or reads',
            },
          ],
    ),
  )

const lengthModifiers = new Set(['varchar', 'bpchar', 'bit', 'varbit'])

/**
 * The reports that a domain has no constructor, one for each of its checks that is left to the server, with the
 * way to have the server make its values: a parameter of the type beneath every domain it is over, cast to the
 * domain, or of text where that type is one no value is made of here.
 */
export const uncheckedDomainMessages = (
  domain: DomainInfo,
  catalog: DomainCatalog,
  untranslated: readonly UntranslatedDomainCheck[],
  // Whether it has a list of values, which are read of their texts and not constructed.
  listed: boolean,
  // Whether the application chose the type the domain is over, whose modifier it leaves to the server.
  mapped = false,
): readonly string[] => {
  const bottom = domainChain(domain, catalog).at(-1)!.baseTypeName
  const element = bottom.replace(/(?:\[\])+$/u, '')
  const text = externalType(element, catalog) ? `text${bottom.slice(element.length)}::` : ''
  // An explicit cast applies the domain's type modifier as one, which cuts what the domain's input refuses.
  const cuts = lengthModifiers.has(domainModifier(domain, catalog)?.type ?? '')
  const cast = `${quotedIdentifier(domain.schema)}.${quotedIdentifier(domain.name)}`
  const modifier = mapped ? null : externalModifier(domain, catalog)
  return [
    ...untranslated.map(
      ({ constraint, reason }) =>
        `its check ${JSON.stringify(constraint)} is left to the server: ${reason}`,
    ),
    ...(modifier
      ? [`its type modifier is one of ${modifier}, which the server alone applies`]
      : []),
  ].map(
    (reason) =>
      `Domain ${domain.schema}.${domain.name} has no ${listed ? 'parser' : 'constructor'}, since ${reason}. ` +
      `A query can make its value by a cast, such as $1::${text}${bottom}::${cast}${cuts ? ", which cuts the value to the domain's length" : ''}`,
  )
}

import {
  isExpandedRowComparison,
  alignExpandedBooleanArguments,
  type ExpandedBooleanPair,
} from './row-comparison-sites.js'
import { restoreStoredTsqueryConstants } from './tsquery-constant-sites.js'
import { restoreStoredArrayConstants } from './array-constant-sites.js'
import type { Node } from 'libpg-query'
import { parseIfSql, parseSync } from '../sql-parser.js'
import type {
  CheckExecution,
  ConstraintInfo,
  DomainInfo,
  EnumInfo,
  FunctionInfo,
  TableInfo,
  RangeTypeInfo,
  CompositeTypeGraph,
} from '../catalog/types.js'
import type { EvalBoolExpression, Wait } from './check-expressions.js'
import type { EvalExpression } from './eval-expressions.js'
import { builtinCallable } from '../postgres/builtins/inventory.js'
import { isIdentifierQuote } from './identifier-quote.js'
import { bindCatalogCheck, type CheckColumn, type RowFieldBinding } from './catalog-check-binder.js'
import {
  alignStoredRowCoercions,
  alignStoredRowConstructors,
  alignStoredRowScalars,
  alignStoredRowCalls,
  type RowCoercionSites,
  type RowConstructorBindings,
  type RowConstructorBinding,
} from './row-coercion-sites.js'
import { restoreStoredTsvectorConstants } from './tsvector-constant-sites.js'
import { alignStoredXmlConstants, restoreStoredXmlNames } from './xml-constant-sites.js'
import { alignStoredArrayConstructors } from './array-constructor-sites.js'
import { createEvaluatorEngine, type EvaluatorEngine } from '../query/constant-engine.js'
import { computedResult, planBound } from '../query/expression-evaluation.js'
import {
  plannerSupportHandling,
  type PlanningCatalog,
  type PlanningError,
  type Simplification,
  type Simplified,
} from './expression-simplification.js'
import { executableByEveryone, snapshotRoutineResolver } from './sql-function-bodies.js'
import { evaluatedExpression, type PlannedExpression } from '../query/planned-expression.js'
import type { CheckExecutionContext } from '../codegen/shared/check-rust-evaluator.js'
import { partitionRoute, type RouteNode } from './partition-routing.js'
import {
  planningParts,
  type PlanningAnalysis,
  type PlanningPart,
  type PlanningRoutine,
} from './check-planning-parts.js'

export interface CatalogCheckPlan {
  name: string
  expression: EvalBoolExpression
  inputs: readonly string[]
  // How the server's planning of this CHECK ends, before it reaches any CHECK's verdict: it
  // fails; or, for a CHECK the evaluator leaves wholly undecided, no part the planner computes
  // can fail.
  planning?: 'fails' | 'total'
  // Closed constant parts the server computes while planning this CHECK that are only computed
  // at run time: evaluates to true when every part succeeds and raises or defers as planning does.
  planningExpression?: EvalBoolExpression
  // Verdict expression without re-computing the parts already computed by planningExpression.
  verdictExpression?: EvalBoolExpression
  // A validated, immutable table CHECK that reads at least one column and cannot fail at plan
  // time: when an UPDATE leaves every column it reads unchanged, the stored row already satisfies
  // it.
  keptPass?: boolean
}

// Built-in pg_catalog functions marked IMMUTABLE in pg_proc that nevertheless read a session GUC
// (bytea_output, extra_float_digits, quote_all_identifiers) or invoke libxml2 number formatting.
const sessionReadingImmutableCallables = new Set([
  'byteaout',
  'float4out',
  'float8out',
  'point_out',
  'line_out',
  'lseg_out',
  'box_out',
  'path_out',
  'polygon_out',
  'circle_out',
  'xpath',
  'xpath_exists',
  'xml_is_well_formed',
  'xml_is_well_formed_document',
  'xml_is_well_formed_content',
])

const isImmutableSignature = (signature: string | null | undefined): boolean => {
  if (!signature) return false
  const callable = builtinCallable(signature)
  return (
    callable !== null &&
    callable.schema === 'pg_catalog' &&
    callable.volatility === 'i' &&
    !isIdentifierQuote(callable) &&
    !sessionReadingImmutableCallables.has(callable.name)
  )
}

const isImmutableEvalExpression = (node: EvalExpression): boolean => {
  switch (node.kind) {
    case 'input':
    case 'composite-null':
      return true
    case 'certain':
      return node.executed !== true
    case 'check':
      return isImmutableCheck(node.expression)
    case 'boolean-logic':
    case 'coalesce':
    case 'range-constant':
    case 'multirange-constant':
    case 'array-constructor':
      return node.operands.every(isImmutableEvalExpression)
    case 'composite-constructor':
      return node.operands.every(isImmutableEvalExpression)
    case 'composite-field':
    case 'array-typmod':
    case 'null-test':
    case 'text-to-boolean':
    case 'text-to-integer':
    case 'text-to-float':
    case 'text-to-numeric':
    case 'text-to-uuid':
    case 'text-to-bit':
    case 'text-to-network':
    case 'text-to-mac':
    case 'text-to-point':
    case 'text-to-line':
    case 'text-to-lseg':
    case 'text-to-box':
    case 'text-to-path':
    case 'text-to-polygon':
    case 'text-to-circle':
    case 'text-to-json':
    case 'uuid-to-text':
    case 'bit-to-text':
    case 'mac-to-text':
      return isImmutableEvalExpression(node.operand)
    case 'input-null-test':
      return true
    case 'array-coerce':
      return (
        isImmutableSignature(node.conversion.signature) && isImmutableEvalExpression(node.operand)
      )
    case 'array-subscript':
      return (
        isImmutableEvalExpression(node.operand) &&
        node.upper.every((item) => item === null || isImmutableEvalExpression(item)) &&
        node.lower.every((item) => item === null || isImmutableEvalExpression(item))
      )
    case 'distinct':
    case 'nullif':
    case 'array-quantifier':
    case 'minmax':
      return (
        isImmutableSignature(node.comparison.signature) &&
        node.operands.every(isImmutableEvalExpression)
      )
    case 'membership':
      return (
        isImmutableSignature(node.comparison.signature) &&
        (node.groupComparisons ?? []).every((item) => isImmutableSignature(item.signature)) &&
        isImmutableEvalExpression(node.subject) &&
        node.groups.every((group) => group.every(isImmutableEvalExpression))
      )
    case 'row-compare':
      return node.pairs.every(
        (pair) =>
          isImmutableSignature(pair.comparison.signature) &&
          pair.operands.every(isImmutableEvalExpression),
      )
    case 'case':
      return (
        (node.scrutinee === undefined || isImmutableEvalExpression(node.scrutinee.expression)) &&
        node.branches.every(
          (branch) =>
            (branch.equality === undefined || isImmutableSignature(branch.equality.signature)) &&
            isImmutableEvalExpression(branch.when) &&
            isImmutableEvalExpression(branch.then),
        ) &&
        isImmutableEvalExpression(node.otherwise)
      )
    case 'call':
      return (
        isImmutableSignature(node.call.signature) &&
        (node.inputConversion === undefined || isImmutableEvalExpression(node.inputConversion)) &&
        node.operands.every(isImmutableEvalExpression)
      )
    default:
      return false
  }
}

export const isImmutableCheck = (expression: EvalBoolExpression): boolean => {
  if (
    'literals' in expression &&
    expression.literals?.some((item) => !isImmutableEvalExpression(item))
  )
    return false
  switch (expression.kind) {
    case 'eval-scalar':
      return isImmutableEvalExpression(expression.expression)
    case 'eval-boolean-logic':
      return expression.operands.every(isImmutableCheck)
    case 'eval-case':
      return (
        expression.branches.every(
          (branch) => isImmutableCheck(branch.when) && isImmutableCheck(branch.then),
        ) && isImmutableCheck(expression.otherwise)
      )
    case 'eval-test':
      return isImmutableCheck(expression.operand)
    default:
      return false
  }
}

// A closed part of a stored CHECK the planner may compute, bound alone as a boolean expression,
// and bound again with parse facts.
type BoundPart = Pick<PlanningPart, 'computed' | 'expanded'> & {
  readonly expression: EvalBoolExpression
  readonly withFacts: EvalBoolExpression
}

// A CHECK as bound, and bound again with the parse facts the planner's simplification reads.
// `parsed`: bound from the definition as written, which the server parses, not from the tree the
// catalog stores.
type BoundCheck = CatalogCheckPlan & {
  // What preparing the CHECK asks of the role that runs it.
  readonly execution?: CheckExecution
  // Whether PostgreSQL caches the post-planning expression in relcache across SET ROLE
  // (RelationBuildPartitionKey caches eval_const_expressions(partexprs)).
  readonly relcachePlanned?: boolean
  readonly withFacts?: EvalBoolExpression
  // The columns the binding with parse facts reads, where it binds what the other does not.
  readonly withFactsInputs?: readonly string[]
  readonly parsed?: boolean
  readonly validated?: boolean
  // For a CHECK the binding leaves wholly to the database: the parts of its stored tree the
  // planner may compute, each bound alone; null where such a part is not told alone.
  readonly planningParts?: {
    readonly parts: readonly BoundPart[]
    readonly folds: PlanningAnalysis['folds']
    readonly reanalyze?: (constantExpanded: ReadonlySet<unknown>) => {
      readonly parts: readonly BoundPart[]
      readonly folds: PlanningAnalysis['folds']
    } | null
    // The domains the CHECK coerces to, each of whose CHECKs, and those of the domains beneath it,
    // the server plans as it prepares the coercion.
    readonly domains: readonly DomainInfo[]
  } | null
}

// Whether the server plans a CHECK before it reaches any CHECK's verdict and may fail there: one
// whose planning fails, or one the evaluator leaves wholly undecided where a part the planner
// computes may fail.
export const planningFirst = (plan: CatalogCheckPlan): boolean =>
  plan.planning === 'fails' || (plan.expression.kind === 'uncertain' && plan.planning !== 'total')

// The error each plan whose planning fails raises.
const planningErrors = new WeakMap<CatalogCheckPlan, PlanningError>()
// The post-planning tree produced by simplifyExpression for each planned CHECK.
const plannedSimplifications = new WeakMap<CatalogCheckPlan, Simplification>()

function functionIdentityName(identity: string): string | null {
  const match = /^function:(\["(?:\\.|[^"\\])*","(?:\\.|[^"\\])*"\])\(/u.exec(identity)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[1]!) as unknown
    return Array.isArray(parsed) && typeof parsed[1] === 'string' ? parsed[1] : null
  } catch {
    return null
  }
}

const callFunctionIdentity = (signature: string): string | null => {
  const builtin = builtinCallable(signature)
  if (builtin?.kind === 'operator') return builtin.implementation
  if (builtin?.kind === 'function') return signature
  return signature.startsWith('function:') ? signature : null
}

// The engines CHECK constants are computed with, one per declared context: what one learns of a
// closed expression holds for every later one.
const checkEngines = new Map<string, EvaluatorEngine>()

// What the server runs for each CHECK. The server plans a CHECK before it reads any value: a
// table's when it first checks a row, a domain's when it first loads the domain's constraints.
// So a CHECK whose planning fails fails for every row and every value, NULL included.
export function checkEngine(context: CheckExecutionContext): EvaluatorEngine {
  const key = JSON.stringify(context)
  let engine = checkEngines.get(key)
  if (engine === undefined) checkEngines.set(key, (engine = createEvaluatorEngine(context)))
  return engine
}

// Whether a role holds EXECUTE on a routine PUBLIC may not execute, as the catalog's roles tell
// it for the CHECKs that may call it: the role the writes run as for the session's current user,
// or the owner a body runs as; undefined where those do not agree or do not tell it, as for a
// routine of a name another routine shares.
function executableBy(
  checks: readonly BoundCheck[],
  role: string | undefined,
  functions: readonly FunctionInfo[],
): PlanningCatalog['executable'] {
  const requirements = checks.flatMap((check) => check.execution?.functions ?? [])
  return (identity, user) => {
    const byIdentity = requirements.filter((item) => item.identity === identity)
    const name =
      functionIdentityName(identity) ??
      functions.find((routine) => routine.identity === identity)?.name
    const matched =
      byIdentity.length > 0
        ? byIdentity
        : name === undefined
          ? []
          : requirements.filter((item) => item.identity === undefined && item.function === name)
    if (matched.length === 0) {
      const routine = functions.find((item) => item.identity === identity)
      if (routine && !executableByEveryone(routine.acl)) return undefined
      return true
    }
    const runner = user ?? role
    if (runner === undefined) return undefined
    if (matched.every((item) => item.granted.includes(runner))) return true
    if (matched.every((item) => item.refused.includes(runner) && !item.databaseOwner)) return false
    return undefined
  }
}

// Whether planning the CHECKs of a domain and of every domain beneath it cannot fail, as
// preparing a coercion to the domain plans them (load_domaintype_info); `visiting` are the domains
// whose planning plans this one's, which a coercion back to one of them would never end.
const domainTotals = new WeakMap<DomainInfo, Map<string, boolean>>()
function domainPlanningTotal(
  domain: DomainInfo,
  domains: readonly DomainInfo[],
  context: CheckExecutionContext,
  catalog: Omit<PlanningCatalog, 'domains'>,
  visiting: ReadonlySet<DomainInfo>,
): boolean {
  if (visiting.has(domain)) return false
  const key = JSON.stringify(context)
  const known = domainTotals.get(domain)?.get(key)
  if (known !== undefined) return known
  const chain: DomainInfo[] = []
  for (
    let layer: DomainInfo | undefined = domain;
    layer && !chain.includes(layer);
    layer = domains.find((item) => item.oid === layer!.baseTypeOid)
  )
    chain.push(layer)
  const bound = chain.flatMap((layer) =>
    layer.checks.map((check) =>
      boundDomainCheck(
        {
          ...layer,
          collationIsC: domain.collationIsC,
          collationDeterministic: domain.collationDeterministic,
          collationIsDefault: domain.collationIsDefault,
          collationOid: domain.collationOid,
        },
        check,
        catalog.enums,
        domains,
        catalog.rangeTypes,
        catalog.compositeGraph,
        catalog.functions,
      ),
    ),
  )
  const total =
    bound.every((check) => check !== null) &&
    plannedChecks(
      bound as BoundCheck[],
      domains,
      context,
      catalog,
      new Set([...visiting, domain]),
    ).every((plan) => !planningFirst(plan) && plan.planningExpression === undefined)
  let totals = domainTotals.get(domain)
  if (!totals) domainTotals.set(domain, (totals = new Map()))
  totals.set(key, total)
  return total
}

function plannedChecks(
  checks: readonly BoundCheck[],
  domains: readonly DomainInfo[],
  context: CheckExecutionContext,
  catalog: Omit<PlanningCatalog, 'domains'>,
  visiting: ReadonlySet<DomainInfo> = new Set(),
): CatalogCheckPlan[] {
  const engine = checkEngine(context)
  catalog = {
    ...catalog,
    executable: executableBy(checks, context.role, catalog.functions ?? []),
  }
  // A CHECK the binding leaves to the database is planned where the binding with parse facts
  // resolves more of it, such as a call of a routine of the deployment's.
  const planning = checks.flatMap((check, index) =>
    check.expression.kind === 'uncertain' &&
    (check.withFacts === undefined || check.withFacts.kind === 'uncertain')
      ? []
      : [
          {
            index,
            expression: check.expression,
            // A CHECK the binding with parse facts does not take is left to the simplification
            // to refuse.
            withFacts: check.withFacts ?? { kind: 'uncertain' as const },
            parsed: check.parsed === true,
          },
        ],
  )
  // Planned together where they are parsed alike, so that the evaluator runs once for each.
  const planned: ReturnType<typeof planBound> = []
  for (const parsed of [false, true]) {
    const items = planning.filter((item) => item.parsed === parsed)
    planBound(engine, items, domains, 'qual', parsed, catalog).forEach((result, at) => {
      planned[planning.indexOf(items[at]!)] = result
    })
  }
  // The parts of the stored trees, each planned alone. A part's planning is told not to fail
  // where the server's pass over it is told whole and computes every constant without failing.
  const total = new Set<BoundPart>()
  // The computed parts told not NULL.
  const present = new Set<unknown>()
  // The expanded calls whose planning leaves them other than a constant.
  const variable = new Set<unknown>()
  const evaluateParts = (items: readonly BoundPart[]): void => {
    const bindable = items.filter(
      (part) => part.expression.kind !== 'uncertain' || part.withFacts.kind !== 'uncertain',
    )
    if (bindable.length === 0) return
    planBound(engine, bindable, domains, 'qual', false, catalog).forEach((result, at) => {
      if (
        result.planned.kind === 'run' &&
        result.simplification?.outcome === 'simplified' &&
        result.simplification.evaluations.every(
          ({ answer }) =>
            answer.kind === 'value' ||
            (answer.kind === 'not-computed' &&
              (answer.present === true || answer.noFailure === true)),
        )
      ) {
        total.add(bindable[at]!)
        const tested = computedResult(engine, result.simplification)
        if (
          bindable[at]!.computed !== undefined &&
          tested?.kind === 'Value' &&
          tested.value === false
        )
          present.add(bindable[at]!.computed)
        const simplified = result.simplification
        if (
          bindable[at]!.expanded !== undefined &&
          'tree' in simplified &&
          simplified.tree.kind !== 'constant'
        )
          variable.add(bindable[at]!.expanded)
      }
    })
  }
  const parts = [...new Set(checks.flatMap((check) => check.planningParts?.parts ?? []))]
  evaluateParts(parts)
  // Where an expanded SQL FuncCall folded to a constant, re-analyze the CHECK treating those calls
  // as closed so enclosing computations (e.g. 10 / two(n)) are planned and checked for totality.
  const isFuncCallNode = (node: unknown): boolean =>
    node !== null && typeof node === 'object' && 'FuncCall' in node
  const round2 = new Map<
    BoundCheck,
    { readonly parts: readonly BoundPart[]; readonly folds: PlanningAnalysis['folds'] } | null
  >()
  const round2Parts: BoundPart[] = []
  for (const check of checks) {
    const info = check.planningParts
    if (!info?.reanalyze || !info.parts.every((part) => total.has(part))) continue
    const constCalls = new Set<unknown>(
      info.parts.flatMap((part) =>
        part.expanded !== undefined && !variable.has(part.expanded) && isFuncCallNode(part.expanded)
          ? [part.expanded]
          : [],
      ),
    )
    if (constCalls.size === 0) continue
    const next = info.reanalyze(constCalls)
    round2.set(check, next)
    if (next !== null) round2Parts.push(...next.parts)
  }
  if (round2Parts.length > 0) evaluateParts([...new Set(round2Parts)])
  const result: CatalogCheckPlan[] = checks.map(({ name, expression, inputs }) => ({
    name,
    expression,
    inputs,
  }))
  // A CHECK left wholly undecided keeps its place among the verdicts where no part the planner
  // computes can fail.
  const totally = (check: BoundCheck, plan: CatalogCheckPlan): CatalogCheckPlan => {
    if (plan.expression.kind !== 'uncertain' || plan.planning !== undefined || !check.planningParts)
      return plan
    const active = round2.has(check) ? round2.get(check) : check.planningParts
    if (!active) return plan
    return active.parts.every((part) => total.has(part)) &&
      !active.folds(
        (computed) => !present.has(computed),
        (expanded) => !variable.has(expanded),
      ) &&
      check.planningParts.domains.every((domain) =>
        domainPlanningTotal(domain, domains, context, catalog, visiting),
      )
      ? { ...plan, planning: 'total' }
      : plan
  }
  planning.forEach(({ index }, at) => {
    const plan = planned[at]!.planned
    const simplification = planned[at]!.simplification
    const check = checks[index]!
    const resolved = check.expression.kind === 'uncertain'
    // What planning does not tell of a CHECK the binding leaves to the database, naming what
    // decides it, stays so; where the binding names nothing, planning tells why.
    if (
      resolved &&
      plan.kind === 'undecided' &&
      check.expression.kind === 'uncertain' &&
      (check.expression.reason !== 'context' ||
        check.expression.requirement !== undefined ||
        check.expression.waits !== undefined)
    ) {
      if (simplification !== null) plannedSimplifications.set(result[index]!, simplification)
      return
    }
    const expression = evaluatedExpression(plan, 'pg_catalog.bool', engine.requirement)
    result[index] = {
      ...result[index]!,
      expression,
      ...(resolved && check.withFactsInputs ? { inputs: check.withFactsInputs } : {}),
      ...(plan.kind === 'raises' ? { planning: 'fails' as const } : {}),
      ...(plan.kind === 'run' && plan.planningExpression
        ? {
            planningExpression: plan.planningExpression,
            ...(plan.verdictExpression ? { verdictExpression: plan.verdictExpression } : {}),
          }
        : {}),
    }
    if (simplification !== null) plannedSimplifications.set(result[index]!, simplification)
    if (plan.kind === 'raises') planningErrors.set(result[index]!, plan.error)
  })
  return result.map((plan, index) => {
    const final = totally(checks[index]!, plan)
    if (final !== plan) {
      const simplification = plannedSimplifications.get(plan)
      if (simplification) plannedSimplifications.set(final, simplification)
    }
    return final
  })
}

// Whether the role that runs a CHECK's calls holds EXECUTE on each that PUBLIC may not execute:
// granted where it holds every one; denied, naming the function, where the calls are met in a
// told order and the first it does not hold is one the catalog refuses it; undecided where the
// role is not declared, the catalog does not tell it (a role it does not hold, or one that may own
// the database, which pg_database_owner's privileges then reach) or the order is not told.
export function executeDecision(
  execution: CheckExecution | undefined,
  role: string | undefined,
): 'granted' | 'undecided' | { readonly denied: string } {
  for (const requirement of execution?.functions ?? []) {
    const runner = requirement.runsAs ?? role
    if (runner !== undefined && requirement.granted.includes(runner)) continue
    const refused =
      runner !== undefined && requirement.refused.includes(runner) && !requirement.databaseOwner
    return refused && execution!.ordered ? { denied: requirement.function } : 'undecided'
  }
  return 'granted'
}

const executePrivilege: Wait = { kind: 'session-state', state: 'execute-privilege' }

// A CHECK whose calls' privileges are undecided: the server checks them as it prepares the CHECK,
// before any verdict, and fails every row with 42501 where the role lacks one.
const privilegeUndecided = (plan: CatalogCheckPlan): CatalogCheckPlan => ({
  name: plan.name,
  inputs: plan.inputs,
  expression: { kind: 'uncertain', reason: 'context', waits: [executePrivilege] },
})

const storedOrder: Wait = { kind: 'session-state', state: 'constraint-order' }

// A domain CHECK whose planning fails where another of its level fails otherwise, which of the
// two the server plans first being the order their rows are stored in.
const storedOrderUndecided = (plan: CatalogCheckPlan): CatalogCheckPlan => ({
  name: plan.name,
  inputs: plan.inputs,
  expression: { kind: 'uncertain', reason: 'context', waits: [storedOrder] },
})

// The plans that fail on a privilege the role lacks, each with the plan that leaves it undecided.
const deniedPlans = new WeakMap<CatalogCheckPlan, CatalogCheckPlan>()

type ExecDecision = 'granted' | 'undecided' | { readonly denied: string }

// Walks a planned Simplified tree in PostgreSQL's ExecInitExprRec order (each callable checked
// via ExecInitFunc before its arguments) to decide EXECUTE privileges on calls remaining after
// planning rewrites (e.g. inlined/un-inlined SQL functions, NOT->negator, constant folding).
function plannedExecuteDecision(
  tree: Simplified,
  execution: CheckExecution,
  role: string | undefined,
): ExecDecision {
  const checkIdentity = (identity: string | null): ExecDecision => {
    if (identity === null) return 'undecided'
    const callerReqs = execution.functions.filter((item) => item.runsAs === null)
    const byIdentity = callerReqs.filter((item) => item.identity === identity)
    const name = functionIdentityName(identity)
    const matched =
      byIdentity.length > 0
        ? byIdentity
        : name === null
          ? []
          : callerReqs.filter((item) => item.identity === undefined && item.function === name)
    if (matched.length === 0) return 'granted'
    if (role === undefined) return 'undecided'
    if (matched.every((item) => item.granted.includes(role))) return 'granted'
    if (matched.every((item) => item.refused.includes(role) && !item.databaseOwner))
      return { denied: matched[0]!.function }
    return 'undecided'
  }
  let sawKeptBody = false
  const walkAll = (items: readonly (Simplified | null)[]): ExecDecision => {
    for (const item of items) {
      if (item === null) continue
      const decision = walk(item)
      if (decision !== 'granted') return decision
    }
    return 'granted'
  }
  const walk = (node: Simplified): ExecDecision => {
    switch (node.kind) {
      case 'constant':
      case 'var':
      case 'param':
      case 'case-test':
        return 'granted'
      case 'call': {
        if (node.nullOrKept) return 'undecided'
        const self = checkIdentity(callFunctionIdentity(node.call.signature))
        if (self !== 'granted') return self
        const args = walkAll(node.operands)
        if (args !== 'granted') return args
        if (node.called !== undefined) sawKeptBody = true
        return 'granted'
      }
      case 'distinct':
      case 'nullif':
      case 'scalar-array-op': {
        const self = checkIdentity(callFunctionIdentity(node.comparison.signature))
        if (self !== 'granted') return self
        return walkAll(node.operands)
      }
      case 'relabel':
      case 'coerce-io':
      case 'convert-row':
      case 'null-test':
      case 'boolean-test':
      case 'field':
        return walk(node.operand)
      case 'array-coerce': {
        const operand = walk(node.operand)
        return operand !== 'granted' ? operand : walk(node.element)
      }
      case 'bool':
      case 'coalesce':
      case 'minmax':
      case 'array':
      case 'row':
      case 'xml':
        return walkAll(node.operands)
      case 'case': {
        const arg = node.arg === null ? 'granted' : walk(node.arg)
        if (arg !== 'granted') return arg
        for (const branch of node.branches) {
          const cond = walk(branch.condition)
          if (cond !== 'granted') return cond
          const res = walk(branch.result)
          if (res !== 'granted') return res
        }
        return walk(node.otherwise)
      }
      case 'subscript': {
        const operand = walk(node.operand)
        if (operand !== 'granted') return operand
        const upper = walkAll(node.upper)
        return upper !== 'granted' ? upper : walkAll(node.lower)
      }
      case 'row-compare': {
        const left = walkAll(node.left)
        return left !== 'granted' ? left : walkAll(node.right)
      }
      case 'coerce-domain': {
        const operand = walk(node.operand)
        return operand !== 'granted' ? operand : 'undecided'
      }
      case 'sublink':
      case 'unknown':
        return 'undecided'
    }
  }
  const decision = walk(tree)
  if (decision !== 'granted') return decision
  return sawKeptBody ? 'undecided' : 'granted'
}

// A CHECK as the privileges of its calls leave it: ExecInitFunc fails the first call the role may
// not execute (aclcheck_error) once planning, which then computes nothing, is done.
function privileged(
  execution: CheckExecution | undefined,
  plan: CatalogCheckPlan,
  role: string | undefined,
  relcachePlanned = false,
): CatalogCheckPlan {
  if (!execution || execution.functions.length === 0) return plan
  const baseDecision = executeDecision(execution, role)
  if (baseDecision === 'granted') return plan
  // Planning runs before ExecInitExpr: a failure raised during planning (including 42501 on a
  // constant-folded restricted call) already determines the CHECK's error.
  if (plan.planning === 'fails') return plan
  let decision: ExecDecision = baseDecision
  if (!execution.ordered && !relcachePlanned) {
    const simplification = plannedSimplifications.get(plan)
    if (simplification?.outcome === 'simplified')
      decision = plannedExecuteDecision(simplification.tree, execution, role)
  }
  if (decision === 'granted') return plan
  if (decision === 'undecided') return privilegeUndecided(plan)
  const denied: CatalogCheckPlan = {
    name: plan.name,
    inputs: plan.inputs,
    expression: {
      kind: 'parse-error',
      state: '42501',
      message: `permission denied for function ${decision.denied}`,
    },
    planning: 'fails',
  }
  deniedPlans.set(denied, privilegeUndecided(plan))
  planningErrors.set(denied, {
    code: '42501',
    message: `permission denied for function ${decision.denied}`,
  })
  return denied
}

// PostgreSQL orders a relation's CHECKs by strcmp of their names, the bytes of their encoding.
const byName = (left: { name: string }, right: { name: string }): number =>
  Buffer.compare(Buffer.from(left.name), Buffer.from(right.name))

export interface CatalogCheckGroup {
  name: string
  kind: 'table' | 'domain'
  source: { schema: string; name: string }
  checks: readonly {
    owner: string
    source: { schema: string; name: string }
    plan: CatalogCheckPlan
  }[]
  // A partitioned table's: the partition a row written through it lands in, whose checks it meets
  // in place of the table's own.
  routing?: CatalogRoute
}

// A partition's test of its bound at its level, null where the evaluator does not read the key.
export type CatalogPartitionTest = {
  partition: { schema: string; name: string }
  plan: CatalogCheckPlan | null
}
// The checks a relation in a partition tree runs, in the order the server runs them.
export type CatalogRoutedChecks = {
  relation: { schema: string; name: string }
  checks: CatalogCheckGroup['checks']
}
export type CatalogRoute = RouteNode<CatalogPartitionTest, CatalogRoutedChecks>

type Fields = Record<string, unknown>

const fields = (value: unknown): Fields | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : null

type CheckTable = {
  columns: readonly CheckColumn[]
  schema?: string
  name?: string
}
type CheckConstraint = Pick<
  ConstraintInfo,
  | 'name'
  | 'type'
  | 'definition'
  | 'moneyLiterals'
  | 'coercionContext'
  | 'rowCoercionContext'
  | 'arrayConstructorContext'
  | 'arrayConstants'
  | 'tsvectorConstants'
  | 'tsqueryConstants'
  | 'xmlConstants'
> &
  Partial<Pick<ConstraintInfo, 'enforced' | 'validated' | 'execution' | 'planningFacts'>>

const names = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null
  const result = value.map((n) => fields(fields(n)?.['String'])?.['sval'])
  return result.every((n): n is string => typeof n === 'string') ? result : null
}

function alignRowFieldBindings(
  source: unknown,
  stored: unknown,
  align?: (
    source: unknown,
    stored: unknown,
    selection?: ExpandedBooleanPair['selection'],
  ) => boolean | void,
  preserveCasts = false,
): Map<unknown, RowFieldBinding> {
  const result = new Map<unknown, RowFieldBinding>()
  const visit = (
    source: unknown,
    stored: unknown,
    selection?: ExpandedBooleanPair['selection'],
  ): void => {
    if (Array.isArray(source) && Array.isArray(stored)) {
      if (source.length === stored.length) source.forEach((n, i) => visit(n, stored[i]))
      return
    }
    const a = fields(source),
      b = fields(stored)
    if (!a || !b) return
    if (align?.(source, stored, selection)) return
    const booleanArguments = alignExpandedBooleanArguments(source, stored)
    if (booleanArguments) {
      for (const pair of booleanArguments) visit(pair.source, pair.stored, pair.selection)
      return
    }
    const operator = fields(a['A_Expr']),
      negation = fields(b['BoolExpr']),
      args = negation?.['args']
    if (
      operator?.['kind'] === 'AEXPR_NOT_DISTINCT' &&
      negation?.['boolop'] === 'NOT_EXPR' &&
      Array.isArray(args) &&
      args.length === 1 &&
      fields(fields(args[0])?.['A_Expr'])?.['kind'] === 'AEXPR_DISTINCT'
    ) {
      visit(source, args[0])
      return
    }
    const call = fields(a['FuncCall']),
      selected = fields(b['FuncCall']),
      field = fields(a['A_Indirection']),
      projected = fields(b['A_Indirection']),
      sourceNames = names(call?.['funcname']),
      selectedNames = names(selected?.['funcname']),
      fieldNames = names(field?.['indirection']),
      projectedNames = names(projected?.['indirection']),
      reference = fields(a['ColumnRef']),
      referenceNames = names(reference?.['fields']),
      selectedColumn = names(fields(b['ColumnRef'])?.['fields']),
      cast = fields(b['TypeCast']),
      castNames = names(fields(cast?.['typeName'])?.['names'])
    if (
      call &&
      sourceNames?.length === 1 &&
      selectedColumn?.length === 1 &&
      sourceNames[0] === selectedColumn[0] &&
      Array.isArray(call['args']) &&
      call['args'].length === 1
    ) {
      result.set(call, { kind: 'field', name: selectedColumn[0]! })
      return
    }
    if (
      call &&
      sourceNames?.at(-1) === castNames?.at(-1) &&
      cast &&
      Array.isArray(call['args']) &&
      call['args'].length === 1
    ) {
      result.set(call, { kind: 'cast', typeName: cast['typeName'] })
      visit(call['args'][0], cast['arg'])
      return
    }
    if (
      call &&
      sourceNames?.length === 1 &&
      projected &&
      projectedNames?.length === 1 &&
      sourceNames[0] === projectedNames[0] &&
      Array.isArray(call['args']) &&
      call['args'].length === 1
    ) {
      result.set(call, { kind: 'field', name: projectedNames[0]! })
      visit(call['args'][0], projected['arg'])
      return
    }
    if (selected && selectedNames) {
      if (
        reference &&
        referenceNames &&
        referenceNames.length > 1 &&
        referenceNames.at(-1) === selectedNames.at(-1) &&
        Array.isArray(selected['args']) &&
        selected['args'].length === 1
      ) {
        result.set(reference, { kind: 'function', names: selectedNames })
        return
      }
      if (call && sourceNames?.at(-1) === selectedNames.at(-1)) {
        result.set(call, { kind: 'function', names: selectedNames })
        const sourceArgs = call['args'],
          storedArgs = selected['args']
        let alignedArgs = storedArgs
        if (
          selected['func_variadic'] === true &&
          call['func_variadic'] !== true &&
          Array.isArray(sourceArgs) &&
          Array.isArray(storedArgs) &&
          storedArgs.length
        ) {
          const tail = fields(fields(storedArgs.at(-1))?.['A_ArrayExpr'])
          const members = tail?.['elements'] ?? []
          if (tail && Array.isArray(members)) {
            const expanded = [...storedArgs.slice(0, -1), ...members]
            if (expanded.length === sourceArgs.length) alignedArgs = expanded
          }
        }
        visit(sourceArgs, alignedArgs)
        return
      }
      if (
        field &&
        fieldNames?.length === 1 &&
        fieldNames[0] === selectedNames.at(-1) &&
        Array.isArray(selected['args']) &&
        selected['args'].length === 1
      ) {
        result.set(field, { kind: 'function', names: selectedNames })
        visit(field['arg'], selected['args'][0])
        return
      }
    }
    if (preserveCasts && cast) {
      const sourceCast = fields(a['TypeCast']),
        normalize = (value: unknown): unknown => {
          if (Array.isArray(value)) return value.map(normalize)
          const record = fields(value)
          return record
            ? Object.fromEntries(
                Object.keys(record)
                  .filter((key) => key !== 'location')
                  .sort()
                  .map((key) => [key, normalize(record[key])]),
              )
            : value
        },
        sameType = (left: unknown, right: unknown): boolean => {
          const l = fields(left),
            r = fields(right),
            ln = names(l?.['names']),
            rn = names(r?.['names'])
          return !!(
            ln &&
            rn &&
            ln.at(-1) === rn.at(-1) &&
            (ln.length === 1 || rn.length === 1 || ln[0] === rn[0]) &&
            JSON.stringify(normalize({ ...l, names: [] })) ===
              JSON.stringify(normalize({ ...r, names: [] }))
          )
        },
        typeNames: unknown[] = []
      let inner: unknown = stored
      while (true) {
        const next = fields(fields(inner)?.['TypeCast'])
        if (!next || (sourceCast && sameType(sourceCast['typeName'], next['typeName']))) break
        typeNames.push(next['typeName'])
        inner = next['arg']
      }
      const target = fields(inner)
      if (
        typeNames.length &&
        target &&
        (sourceCast
          ? sameType(sourceCast['typeName'], fields(target['TypeCast'])?.['typeName'])
          : Object.keys(a).some((key) => key in target))
      ) {
        result.set(source, { kind: 'coercion', typeNames })
        visit(source, inner)
        return
      }
    }
    if (a['TypeCast'] && !b['TypeCast']) {
      visit(fields(a['TypeCast'])?.['arg'], stored)
      return
    }
    if (b['TypeCast'] && !a['TypeCast']) {
      visit(source, fields(b['TypeCast'])?.['arg'])
      return
    }
    const sourceCast = fields(a['TypeCast'])
    if (sourceCast && cast) {
      const sourceType = names(fields(sourceCast['typeName'])?.['names']),
        same = (left: string[] | null, right: string[] | null) =>
          !!left &&
          !!right &&
          left.at(-1) === right.at(-1) &&
          (left.length === 1 || right.length === 1 || left[0] === right[0]),
        innerStored = fields(fields(cast['arg'])?.['TypeCast']),
        innerSource = fields(fields(sourceCast['arg'])?.['TypeCast'])
      if (
        !same(sourceType, castNames) &&
        same(sourceType, names(fields(innerStored?.['typeName'])?.['names']))
      ) {
        visit(source, cast['arg'])
        return
      }
      if (innerSource && same(sourceType, names(fields(innerSource['typeName'])?.['names']))) {
        visit(sourceCast['arg'], stored)
        return
      }
    }
    for (const key of Object.keys(a))
      if (key !== 'location' && key !== 'stmt_location' && key in b) visit(a[key], b[key])
  }
  visit(source, stored)
  return result
}

// Whether a domain or a domain beneath it holds a CHECK.
function domainHoldsCheck(domain: DomainInfo, domains: readonly DomainInfo[]): boolean {
  const seen = new Set<number>()
  for (
    let layer: DomainInfo | undefined = domain;
    layer && !seen.has(layer.oid);
    layer = domains.find((item) => item.oid === layer!.baseTypeOid)
  ) {
    seen.add(layer.oid)
    if (layer.checks.length) return true
  }
  return false
}

// The tree of an expression the catalog renders, undefined where it does not parse as one.
const expressionTree = (text: string): unknown => {
  const statement = fields(fields(parseIfSql(`SELECT ${text}`)?.stmts?.[0]?.stmt)?.['SelectStmt'])
  const targets = statement?.['targetList']
  return Array.isArray(targets) && targets.length === 1
    ? fields(fields(targets[0])?.['ResTarget'])?.['val']
    : undefined
}

const checkStatement = (definition: string): string =>
  `ALTER TABLE _pgsid_check_host ADD CONSTRAINT _pgsid_check ${definition}`

function parsedConstraint(parsed: ReturnType<typeof parseSync>): Fields | null {
  const alter = fields(fields(parsed.stmts?.[0]?.stmt)?.['AlterTableStmt'])
  const commands = alter?.['cmds']
  const command = Array.isArray(commands) ? fields(commands[0]) : null
  const body = fields(command?.['AlterTableCmd'])?.['def']
  return fields(fields(body)?.['Constraint'])
}

// How many expressions deep a CHECK may nest. Binding, planning and generating its evaluator walk
// it recursively, each level taking stack, and a CHECK nested deeper runs out of it.
export const checkNestingLimit = 100

// How many expressions deep a parsed CHECK nests, walked without recursion. An AND or OR of many
// terms binds as a balanced tree of pairs, which nests as deep as the logarithm of their count; the
// evaluator tests a CASE's conditions each within the one before, so each one nests a level.
function checkNesting(parsed: ReturnType<typeof parseSync>): number {
  let deepest = 0
  const pending: [unknown, number][] = [[parsedConstraint(parsed)?.['raw_expr'], 0]]
  while (pending.length) {
    const [value, depth] = pending.pop()!
    if (Array.isArray(value)) {
      for (const item of value) pending.push([item, depth])
      continue
    }
    const record = fields(value)
    if (!record) continue
    const keys = Object.keys(record)
    const kind = keys.length === 1 ? keys[0]! : ''
    // A node is the one field named for its kind, which begins with a capital letter.
    if (kind[0] === undefined || kind[0] === kind[0].toLowerCase()) {
      for (const item of Object.values(record)) pending.push([item, depth])
      continue
    }
    const body = fields(record[kind])
    const terms = kind === 'BoolExpr' && body?.['boolop'] !== 'NOT_EXPR' ? body?.['args'] : null
    const branches = kind === 'CaseExpr' ? body?.['args'] : null
    const level =
      depth +
      (Array.isArray(terms) && terms.length > 2
        ? Math.ceil(Math.log2(terms.length))
        : Array.isArray(branches) && branches.length > 1
          ? branches.length
          : 1)
    deepest = Math.max(deepest, level)
    pending.push([body, level])
  }
  return deepest
}

function parseCheck(parsed: ReturnType<typeof parseSync>): Fields | null {
  const check = parsedConstraint(parsed)
  const normalize = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(normalize)
    const record = fields(node)
    if (!record) return node
    const result = Object.fromEntries(
        Object.entries(record).map(([key, value]) => [key, normalize(value)]),
      ),
      indirect = fields(result['A_Indirection']),
      items = indirect?.['indirection']
    if (!indirect || !Array.isArray(items) || items.length < 2) return result
    const groups: unknown[][] = []
    for (const item of items) {
      if (fields(item)?.['String'] || !groups.length || fields(groups.at(-1)?.at(-1))?.['String'])
        groups.push([item])
      else groups.at(-1)!.push(item)
    }
    return groups.reduce<unknown>(
      (arg, group) => ({ A_Indirection: { ...indirect, arg, indirection: group } }),
      indirect['arg'],
    )
  }
  if (check) check['raw_expr'] = normalize(check['raw_expr'])
  return check
}

export function lowerTableCheck(
  table: CheckTable,
  constraint: CheckConstraint,
  enums: readonly EnumInfo[] = [],
  domains: readonly DomainInfo[] = [],
  literalOrigin: 'source' | 'stored' = 'stored',
  rangeTypes: readonly RangeTypeInfo[] = [],
  compositeGraph?: CompositeTypeGraph,
  sourceDefinition?: string,
  // The settings the generated evaluator runs under, which planning computes constants under.
  executionContext: CheckExecutionContext = {},
  // The deployment's routines, which a call names and planning reads.
  functions: readonly FunctionInfo[] = [],
): CatalogCheckPlan | null {
  const bound = boundTableCheck(
    table,
    constraint,
    enums,
    domains,
    literalOrigin,
    rangeTypes,
    compositeGraph,
    sourceDefinition,
    functions,
  )
  if (bound === null) return null
  // The server never evaluates a CHECK that is not enforced, so it never plans it either.
  if (constraint.enforced === false)
    return { name: bound.name, expression: bound.expression, inputs: bound.inputs }
  return plannedChecks([bound], domains, executionContext, {
    enums,
    rangeTypes,
    functions,
    ...(compositeGraph ? { compositeGraph } : {}),
  })[0]!
}

function boundTableCheck(
  table: CheckTable,
  constraint: CheckConstraint,
  enums: readonly EnumInfo[] = [],
  domains: readonly DomainInfo[] = [],
  literalOrigin: 'source' | 'stored' = 'stored',
  rangeTypes: readonly RangeTypeInfo[] = [],
  compositeGraph?: CompositeTypeGraph,
  sourceDefinition?: string,
  functions: readonly FunctionInfo[] = [],
  // The routines a call its planning reads may name, where the binding is given none of them.
  planningFunctions: readonly FunctionInfo[] = functions,
): BoundCheck | null {
  const bound = bindTableCheck(
    table,
    constraint,
    enums,
    domains,
    literalOrigin,
    rangeTypes,
    compositeGraph,
    sourceDefinition,
    functions,
    planningFunctions,
  )
  return bound && constraint.execution ? { ...bound, execution: constraint.execution } : bound
}

function bindTableCheck(
  table: CheckTable,
  constraint: CheckConstraint,
  enums: readonly EnumInfo[] = [],
  domains: readonly DomainInfo[] = [],
  literalOrigin: 'source' | 'stored' = 'stored',
  rangeTypes: readonly RangeTypeInfo[] = [],
  compositeGraph?: CompositeTypeGraph,
  sourceDefinition?: string,
  functions: readonly FunctionInfo[] = [],
  planningFunctions: readonly FunctionInfo[] = functions,
): BoundCheck | null {
  if (constraint.type !== 'check') throw new Error('Expected a table CHECK constraint')
  const routines = functions.length > 0 ? snapshotRoutineResolver(functions, ['public']) : undefined
  let check: Fields | null
  let rowFieldBindings: Map<unknown, RowFieldBinding> | undefined
  let rowCoercionSites: RowCoercionSites | undefined
  let rowConstructorBindings: RowConstructorBindings | undefined
  const xmlConstantBindings = new Map<unknown, string | null>()
  let storedCheck: Fields | null = null
  let storedSites: RowCoercionSites | undefined
  let storedConstructors: RowConstructorBindings | undefined
  const storedScalarBindings = new Map<unknown, RowFieldBinding>()
  let storedXmlConstants: ReadonlyMap<unknown, string | null> | undefined
  const nativeComparisons = new Map<unknown, { nodes: unknown[]; operation?: 'and' | 'or' }>()
  // The definition the source writes is the user's text, which the parser may reject; the stored
  // one is the server's own.
  const written =
    sourceDefinition === undefined ? undefined : parseIfSql(checkStatement(sourceDefinition))
  if (written === null)
    return { name: constraint.name, expression: { kind: 'uncertain' }, inputs: [] }
  const parsed = written ?? parseSync(checkStatement(constraint.definition))
  const parsedStored =
    sourceDefinition === undefined ? parsed : parseSync(checkStatement(constraint.definition))
  const nesting = Math.max(checkNesting(parsed), checkNesting(parsedStored))
  if (nesting > checkNestingLimit)
    return {
      name: constraint.name,
      expression: {
        kind: 'uncertain',
        refused: `CHECK ${JSON.stringify(constraint.name)} nests ${nesting} expressions deep, beyond the ${checkNestingLimit} the generator handles`,
      },
      inputs: [],
    }
  check = parseCheck(parsed)
  if (
    literalOrigin === 'stored' &&
    (sourceDefinition === undefined || sourceDefinition === constraint.definition)
  ) {
    restoreStoredArrayConstants(
      check?.['raw_expr'],
      constraint.definition,
      constraint.arrayConstants,
    )
    restoreStoredXmlNames(check?.['raw_expr'], constraint.definition, constraint.xmlConstants)
    restoreStoredTsvectorConstants(
      check?.['raw_expr'],
      constraint.definition,
      constraint.tsvectorConstants,
    )
    restoreStoredTsqueryConstants(
      check?.['raw_expr'],
      constraint.definition,
      constraint.tsqueryConstants,
    )
  }
  const stored = sourceDefinition === undefined ? check : parseCheck(parsedStored),
    context = constraint.rowCoercionContext
  storedCheck = stored
  if (stored && stored !== check) {
    restoreStoredArrayConstants(
      stored['raw_expr'],
      constraint.definition,
      constraint.arrayConstants,
    )
    restoreStoredXmlNames(stored['raw_expr'], constraint.definition, constraint.xmlConstants)
    restoreStoredTsvectorConstants(
      stored['raw_expr'],
      constraint.definition,
      constraint.tsvectorConstants,
    )
    restoreStoredTsqueryConstants(
      stored['raw_expr'],
      constraint.definition,
      constraint.tsqueryConstants,
    )
  }
  const capturedXml = alignStoredXmlConstants(
    stored?.['raw_expr'],
    constraint.definition,
    constraint.xmlConstants,
  )
  storedXmlConstants = capturedXml
  if (sourceDefinition === undefined || literalOrigin === 'stored')
    for (const [node, text] of capturedXml) xmlConstantBindings.set(node, text)
  const sites =
    context?.definition === constraint.definition
      ? alignStoredRowCoercions(stored?.['raw_expr'], context, compositeGraph)
      : undefined
  const constructors =
    context?.definition === constraint.definition
      ? alignStoredRowConstructors(stored?.['raw_expr'], context)
      : undefined
  if (context?.definition === constraint.definition)
    for (const [node, expression] of alignStoredRowScalars(stored?.['raw_expr'], context))
      storedScalarBindings.set(node, { kind: 'scalar', expression })
  if (context?.definition === constraint.definition)
    for (const [node, call] of alignStoredRowCalls(stored?.['raw_expr'], context))
      if (!storedScalarBindings.has(node)) storedScalarBindings.set(node, { kind: 'call', ...call })
  storedSites = sites
  storedConstructors = constructors
  if (
    literalOrigin === 'source' &&
    (sourceDefinition !== undefined || context?.definition === constraint.definition)
  ) {
    const sourceScalarBindings = new Map<unknown, RowFieldBinding>()
    const sourceConstructors = new Map<unknown, RowConstructorBinding>()
    const aligned = new Map<unknown, readonly NonNullable<typeof context>['casts'][number][]>()
    rowFieldBindings = alignRowFieldBindings(
      check?.['raw_expr'],
      stored?.['raw_expr'],
      (source, stored, selection) => {
        const scalar = storedScalarBindings.get(stored)
        if (scalar) {
          const sourceCall = fields(fields(source)?.['FuncCall']),
            sourceArgs = sourceCall?.['args'] ?? []
          sourceScalarBindings.set(
            source,
            scalar.kind === 'call' && sourceCall && Array.isArray(sourceArgs)
              ? { ...scalar, args: sourceArgs }
              : scalar,
          )
          return scalar.kind !== 'call'
        }
        if (isExpandedRowComparison(source, stored)) {
          nativeComparisons.set(source, selection ?? { nodes: [stored] })
          return true
        }
        if (capturedXml.has(stored)) xmlConstantBindings.set(source, capturedXml.get(stored)!)
        const storedRow = fields(fields(stored)?.['RowExpr']),
          sourceRow = fields(fields(source)?.['RowExpr']),
          constructor = constructors?.get(storedRow)
        if (sourceRow && constructor)
          sourceConstructors.set(sourceRow, {
            ...constructor,
            ...(sourceDefinition !== undefined && sourceDefinition !== constraint.definition
              ? { source: true as const }
              : {}),
          })
        const casts = sites?.get(stored)
        if (casts) aligned.set(source, [...new Set([...(aligned.get(source) ?? []), ...casts])])
      },
      context?.definition === constraint.definition &&
        context.complete &&
        (context.scalars !== undefined || context.calls !== undefined),
    )
    for (const [node, scalar] of sourceScalarBindings) rowFieldBindings.set(node, scalar)
    rowCoercionSites = aligned
    rowConstructorBindings = sourceConstructors
  } else {
    // A bindings map tells the binder that source alignment ran, so an empty one would make
    // unaligned source calls uncertain; only captured stored scalars are passed on.
    rowFieldBindings = storedScalarBindings.size > 0 ? storedScalarBindings : undefined
    rowCoercionSites = sites
    rowConstructorBindings = constructors
  }
  if (check?.['contype'] !== 'CONSTR_CHECK') return null
  const bindPlan = (
    root: unknown,
    origin: 'source' | 'stored',
    bindings: ReadonlyMap<unknown, RowFieldBinding> | undefined,
    sites: RowCoercionSites | undefined,
    constructors: RowConstructorBindings | undefined,
    captured?: Map<
      unknown,
      { expression: EvalBoolExpression; inputs: readonly string[] } | undefined
    >,
    parseFacts = false,
  ) =>
    bindCatalogCheck(
      table.columns,
      root as Node | undefined,
      [],
      enums,
      domains,
      constraint.moneyLiterals,
      origin,
      undefined,
      undefined,
      constraint.coercionContext?.definition === constraint.definition
        ? constraint.coercionContext
        : undefined,
      undefined,
      rangeTypes,
      compositeGraph,
      table.schema && table.name ? { schema: table.schema, name: table.name } : undefined,
      bindings,
      constraint.rowCoercionContext?.definition === constraint.definition
        ? constraint.rowCoercionContext
        : undefined,
      sites,
      constraint.arrayConstructorContext?.definition === constraint.definition
        ? alignStoredArrayConstructors(
            root,
            origin === 'stored'
              ? constraint.arrayConstructorContext
              : {
                  ...constraint.arrayConstructorContext,
                  constructors: constraint.arrayConstructorContext.constructors.filter(
                    (c) => c.type === 'pg_catalog._record',
                  ),
                },
            compositeGraph,
            rangeTypes,
          )
        : undefined,
      origin === 'stored' ? storedXmlConstants : xmlConstantBindings,
      constructors,
      captured,
      'check',
      { parseFacts, ...(parseFacts && routines ? { routines } : {}) },
    )
  // The row comparisons the stored form expands, bound from it, with parse facts where the
  // binding records them.
  const nativeBindings = (
    parseFacts: boolean,
  ): ReadonlyMap<unknown, RowFieldBinding> | undefined => {
    if (!nativeComparisons.size || !storedCheck) return rowFieldBindings
    const captured = new Map<
      unknown,
      { expression: EvalBoolExpression; inputs: readonly string[] } | undefined
    >(
      [...nativeComparisons.values()].flatMap(({ nodes }) =>
        nodes.map((node) => [node, undefined] as const),
      ),
    )
    if (
      constraint.rowCoercionContext?.definition === constraint.definition &&
      (constraint.rowCoercionContext.scalars !== undefined ||
        constraint.rowCoercionContext.calls !== undefined)
    )
      bindPlan(
        storedCheck['raw_expr'],
        'stored',
        storedScalarBindings,
        storedSites,
        storedConstructors,
        captured,
        parseFacts,
      )
    const bindings = new Map(rowFieldBindings)
    for (const [source, { nodes, operation }] of nativeComparisons) {
      const parts = nodes.map(
          (node) =>
            captured.get(node) ?? {
              expression: { kind: 'uncertain' } as EvalBoolExpression,
              inputs: [],
            },
        ),
        expression = parts.slice(1).reduce<EvalBoolExpression>(
          (left, right) => ({
            kind: 'eval-boolean-logic',
            operation: operation!,
            operands: [left, right.expression],
          }),
          parts[0]!.expression,
        ),
        inputs = [...new Set(parts.flatMap((part) => part.inputs))].sort()
      bindings.set(source, { kind: 'expression', expression, inputs })
    }
    return bindings
  }
  // The parts of the stored tree, which the server plans, that its planner may compute, each
  // bound alone against what the catalog captured of the whole tree.
  const storedPlanningParts = (): BoundCheck['planningParts'] => {
    const root = storedCheck?.['raw_expr']
    if (root === undefined) return null
    const arrayConstructors =
      constraint.arrayConstructorContext?.definition === constraint.definition
        ? alignStoredArrayConstructors(
            root,
            constraint.arrayConstructorContext,
            compositeGraph,
            rangeTypes,
          )
        : undefined
    const bindPart = (part: unknown, result: 'check' | 'value', parseFacts: boolean) =>
      bindCatalogCheck(
        table.columns,
        part as Node,
        [],
        enums,
        domains,
        constraint.moneyLiterals,
        'stored',
        undefined,
        undefined,
        undefined,
        undefined,
        rangeTypes,
        compositeGraph,
        table.schema && table.name ? { schema: table.schema, name: table.name } : undefined,
        storedScalarBindings.size > 0 ? storedScalarBindings : undefined,
        undefined,
        storedSites,
        arrayConstructors,
        storedXmlConstants,
        storedConstructors,
        undefined,
        result,
        { parseFacts, ...(parseFacts && routines ? { routines } : {}) },
      )
    const facts = constraint.planningFacts
    if (facts?.expands) return null
    const unknownSupport = (item: { readonly support?: string }): boolean =>
      item.support !== undefined && plannerSupportHandling(item.support) === null
    if (
      (facts?.expanded ?? []).some(unknownSupport) ||
      (facts?.operatorExpanded ?? []).some(unknownSupport) ||
      (facts?.coercionExpanded ?? []).some(unknownSupport)
    )
      return null
    const isInlinableSql = (routine: FunctionInfo): boolean =>
      routine.language === 'sql' &&
      !routine.isProcedure &&
      !routine.isAggregate &&
      !routine.isWindow &&
      !routine.securityDefiner &&
      !routine.returnsSet &&
      routine.returnType !== 'record' &&
      routine.config === null
    const activelyExpands = (item: {
      readonly schema: string
      readonly name: string
      readonly support?: string
    }): boolean => {
      if (item.support !== undefined && plannerSupportHandling(item.support) === 'simplifies')
        return true
      if (item.support === undefined) return true
      return planningFunctions.some(
        (routine) =>
          routine.schema === item.schema && routine.name === item.name && isInlinableSql(routine),
      )
    }
    // A function planning may expand that the tree calls by a call it spells is examined where
    // the call names it; spelled as a cast to a type of its name, it is not.
    const spelled: (readonly string[])[] = []
    const calls = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(calls)
      if (!value || typeof value !== 'object') return
      const call = (value as Fields)['FuncCall'] as Fields | undefined
      const names = Array.isArray(call?.['funcname'])
        ? (call['funcname'] as unknown[]).map(
            (part) => ((part as Fields)?.['String'] as Fields | undefined)?.['sval'],
          )
        : []
      if (names.length > 0 && names.every((part) => typeof part === 'string'))
        spelled.push(names as string[])
      Object.values(value).forEach(calls)
    }
    calls(root)
    if (
      (facts?.expanded ?? []).some(
        (routine) =>
          activelyExpands(routine) &&
          !spelled.some(
            (names) =>
              names.at(-1) === routine.name &&
              (names.length === 1 || names.at(-2) === routine.schema),
          ),
      )
    )
      return null
    const coerced = (facts?.domains ?? []).map((oid) =>
      domains.find((domain) => domain.oid === oid),
    )
    if (coerced.some((domain) => domain === undefined)) return null
    const activeOperators = (facts?.operatorExpanded ?? []).filter(activelyExpands)
    const activeCoercions = (facts?.coercionExpanded ?? []).filter(activelyExpands)
    const names = {
      // Without the stored tree's facts, a type name stands for any domain of its name.
      checkedDomain: (names: readonly string[]) =>
        facts === undefined &&
        domains.some(
          (domain) =>
            domain.name === names.at(-1) &&
            (names.length === 1 || domain.schema === names.at(-2)) &&
            domainHoldsCheck(domain, domains),
        ),
      routines: (names: readonly string[]) => {
        if (names.at(-2) === 'pg_catalog') return []
        const named = planningFunctions.filter(
          (routine) =>
            routine.name === names.at(-1) &&
            (names.length === 1 || routine.schema === names.at(-2)),
        )
        if (named.length === 0) return []
        // A routine simplify_function may rewrite through an unported planner support function is
        // not examined here.
        if (
          facts === undefined ||
          named.some(
            (routine) =>
              routine.support !== null && plannerSupportHandling(routine.support) === null,
          )
        )
          return null
        const routines: PlanningRoutine[] = []
        for (const routine of named) {
          const inputs = routine.args.filter((arg) => arg.mode !== 'out' && arg.mode !== 'table')
          const first = inputs.findIndex((arg) => arg.hasDefault)
          const defaults = (first < 0 ? [] : inputs.slice(first)).map((arg) =>
            arg.defaultExpr === null ? undefined : expressionTree(arg.defaultExpr),
          )
          if (defaults.some((tree) => tree === undefined)) return null
          routines.push({
            immutable: routine.volatile === 'immutable',
            strict: routine.strict,
            parameters: inputs.length,
            defaults,
            // inline_function's conditions on pg_proc, or a ported simplifying support function.
            expands:
              (routine.support !== null &&
                plannerSupportHandling(routine.support) === 'simplifies') ||
              isInlinableSql(routine),
          })
        }
        return routines
      },
      casts: (type: string | null, context: 'i' | 'a') =>
        (facts?.casts ?? []).flatMap((cast) =>
          (type === null || cast.source === type) && (cast.context === 'i' || context === 'a')
            ? [cast.target]
            : [],
        ),
      operatorExpands: (symbol: string) => activeOperators.filter((item) => item.symbol === symbol),
      coercionExpands: (explicit: boolean) =>
        activeCoercions.filter((item) => item.explicit === explicit),
      // A literal of no other type takes the type the parser gives it alone, as COALESCE's
      // only argument does.
      typeOf: (node: unknown) =>
        bindPart(node, 'value', false).type ??
        bindPart({ CoalesceExpr: { args: [node] } }, 'value', false).type ??
        bindPart(node, 'value', true).type ??
        null,
    }
    const bindAnalysis = (analysis: PlanningAnalysis | null) =>
      analysis && {
        parts: analysis.parts.map((part) => ({
          ...(part.computed === undefined ? {} : { computed: part.computed }),
          ...(part.expanded === undefined ? {} : { expanded: part.expanded }),
          expression: bindPart(part.root, 'check', false).expression,
          withFacts: bindPart(part.root, 'check', true).expression,
        })),
        folds: analysis.folds,
      }
    const initial = bindAnalysis(planningParts(root, names))
    return (
      initial && {
        ...initial,
        reanalyze: (constantExpanded: ReadonlySet<unknown>) =>
          bindAnalysis(planningParts(root, names, constantExpanded)),
        domains: (coerced as DomainInfo[]).filter((domain) => domainHoldsCheck(domain, domains)),
      }
    )
  }
  const bound = bindPlan(
    check['raw_expr'],
    literalOrigin,
    nativeBindings(false),
    rowCoercionSites,
    rowConstructorBindings,
  )
  const withFacts = bindPlan(
    check['raw_expr'],
    literalOrigin,
    nativeBindings(true),
    rowCoercionSites,
    rowConstructorBindings,
    undefined,
    true,
  )
  return {
    name: constraint.name,
    expression: bound.expression,
    inputs: bound.inputs,
    withFacts: withFacts.expression,
    withFactsInputs: withFacts.inputs,
    parsed: literalOrigin === 'source',
    ...(constraint.validated === true ? { validated: true } : {}),
    ...(bound.expression.kind === 'uncertain' ? { planningParts: storedPlanningParts() } : {}),
  }
}

// A table CHECK as bound, and what the server's planner makes of it; null for a constraint that
// is no CHECK.
export function tableCheckPlanning(
  table: CheckTable,
  constraint: CheckConstraint,
  enums: readonly EnumInfo[] = [],
  domains: readonly DomainInfo[] = [],
  literalOrigin: 'source' | 'stored' = 'stored',
  rangeTypes: readonly RangeTypeInfo[] = [],
  compositeGraph?: CompositeTypeGraph,
  sourceDefinition?: string,
  executionContext: CheckExecutionContext = {},
  functions: readonly FunctionInfo[] = [],
): {
  readonly bound: EvalBoolExpression
  readonly withFacts: EvalBoolExpression | undefined
  readonly planned: PlannedExpression
} | null {
  const bound = boundTableCheck(
    table,
    constraint,
    enums,
    domains,
    literalOrigin,
    rangeTypes,
    compositeGraph,
    sourceDefinition,
    functions,
  )
  if (bound === null) return null
  const [planned] = planBound(
    checkEngine(executionContext),
    [{ expression: bound.expression, withFacts: bound.withFacts ?? { kind: 'uncertain' } }],
    domains,
    'qual',
    bound.parsed === true,
    { enums, rangeTypes, functions, ...(compositeGraph ? { compositeGraph } : {}) },
  )
  return { bound: bound.expression, withFacts: bound.withFacts, planned: planned!.planned }
}

export function lowerDomainCheck(
  domain: DomainInfo,
  check: DomainInfo['checks'][number],
  enums: readonly EnumInfo[] = [],
  domains: readonly DomainInfo[] = [],
  rangeTypes: readonly RangeTypeInfo[] = [],
  compositeGraph?: CompositeTypeGraph,
  executionContext: CheckExecutionContext = {},
): CatalogCheckPlan | null {
  const bound = boundDomainCheck(domain, check, enums, domains, rangeTypes, compositeGraph)
  return bound === null
    ? null
    : plannedChecks([bound], domains, executionContext, {
        enums,
        rangeTypes,
        ...(compositeGraph ? { compositeGraph } : {}),
      })[0]!
}

function boundDomainCheck(
  domain: DomainInfo,
  check: DomainInfo['checks'][number],
  enums: readonly EnumInfo[] = [],
  domains: readonly DomainInfo[] = [],
  rangeTypes: readonly RangeTypeInfo[] = [],
  compositeGraph?: CompositeTypeGraph,
  functions: readonly FunctionInfo[] = [],
): BoundCheck | null {
  return boundTableCheck(
    {
      columns: [
        {
          name: 'value',
          typeName: domain.baseTypeName,
          typeOid: domain.baseTypeOid,
          isRowType: domain.isRowType,
          collationIsC: domain.collationIsC,
          collationDeterministic: domain.collationDeterministic,
          collationIsDefault: domain.collationIsDefault,
          collationOid: domain.collationOid,
        },
      ],
    },
    { ...check, type: 'check' },
    enums,
    domains,
    'stored',
    rangeTypes,
    compositeGraph,
    undefined,
    [],
    functions,
  )
}

// A CHECK's binding and plan depend on the catalog's objects and the execution context alone, so
// they are kept with those objects: each CHECK is bound and planned once, however many groups of
// checks name it.
interface CatalogBindings {
  tables: WeakMap<TableInfo, WeakMap<ConstraintInfo, BoundCheck | null>>
  // A domain's checks bound with the collation of the domain a value is read as, by that domain.
  domains: WeakMap<DomainInfo, WeakMap<DomainInfo['checks'][number], BoundCheck | null>>
  // A partition's test of its bound, by the partitioned table whose key it tests.
  partitions: WeakMap<TableInfo, WeakMap<TableInfo, BoundCheck>>
  // Each bound CHECK's plan, by the execution context it was planned in.
  plans: Map<string, WeakMap<BoundCheck, CatalogCheckPlan>>
}

const catalogBindingScopes = new WeakMap<object, unknown>()
// Each plan marked as kept, so that asking for its group again gives the same plan.
const keptPasses = new WeakMap<CatalogCheckPlan, CatalogCheckPlan>()
const noCompositeGraph = {}

// The bindings against these objects of a catalog, each of which a binding may read.
function catalogBindings(keys: readonly [object, ...object[]]): CatalogBindings {
  let level = catalogBindingScopes
  for (const key of keys.slice(0, -1)) {
    let next = level.get(key) as WeakMap<object, unknown> | undefined
    if (!next) level.set(key, (next = new WeakMap()))
    level = next
  }
  const last = keys[keys.length - 1]!
  let bindings = level.get(last) as CatalogBindings | undefined
  if (!bindings)
    level.set(
      last,
      (bindings = {
        tables: new WeakMap(),
        domains: new WeakMap(),
        partitions: new WeakMap(),
        plans: new Map(),
      }),
    )
  return bindings
}

const kept = <Owner extends object, Key extends object, Value>(
  map: WeakMap<Owner, WeakMap<Key, Value>>,
  owner: Owner,
  key: Key,
  make: () => Value,
): Value => {
  let values = map.get(owner)
  if (!values) map.set(owner, (values = new WeakMap()))
  if (values.has(key)) return values.get(key)!
  const value = make()
  values.set(key, value)
  return value
}

export function catalogCheckGroups(
  tables: readonly TableInfo[],
  domains: readonly DomainInfo[],
  selectedDomains: readonly DomainInfo[] = domains,
  enums: readonly EnumInfo[] = [],
  rangeTypes: readonly RangeTypeInfo[] = [],
  compositeGraph?: CompositeTypeGraph,
  executionContext: CheckExecutionContext = {},
  functions: readonly FunctionInfo[] = [],
  // Every table of the catalog, where a partitioned table's partitions are found.
  catalogTables: readonly TableInfo[] = tables,
): CatalogCheckGroup[] {
  type Entry = CatalogCheckGroup['checks'][number]
  const bindings = catalogBindings([
    domains,
    enums,
    rangeTypes,
    compositeGraph ?? noCompositeGraph,
    functions,
    catalogTables,
  ])
  const tableChecks = new Map<TableInfo, Entry[]>()
  const checksOf = (table: TableInfo): Entry[] => {
    let checks = tableChecks.get(table)
    if (checks) return checks
    // The server checks no row a foreign-data wrapper writes: a foreign table's CHECKs bind no
    // write, and a partitioned table's own bind none where a row may be routed to one.
    const unchecked = table.relkind === 'f' || (table.relkind === 'p' && table.foreignInTree)
    checks = table.constraints
      .filter((constraint) => !unchecked && constraint.type === 'check' && constraint.enforced)
      .flatMap((constraint) => {
        const plan = kept(bindings.tables, table, constraint, () =>
          boundTableCheck(
            table,
            constraint,
            enums,
            domains,
            'stored',
            rangeTypes,
            compositeGraph,
            undefined,
            functions,
          ),
        )
        return plan
          ? [
              {
                owner: `${table.schema}.${table.name}`,
                source: { schema: table.schema, name: table.name },
                plan,
              },
            ]
          : []
      })
    tableChecks.set(table, checks)
    return checks
  }
  const routines = functions.length > 0 ? snapshotRoutineResolver(functions, ['public']) : undefined
  // A partition's test of its bound, bound as the server would parse it.
  const predicates: BoundCheck[] = []
  const routes = new Map<TableInfo, CatalogRoute>()
  for (const table of tables) {
    const route = partitionRoute<CatalogPartitionTest, CatalogRoutedChecks>(
      table,
      catalogTables,
      (level, partition, expression) => {
        const relation = { schema: partition.schema, name: partition.name }
        if (expression === null) return { partition: relation, plan: null }
        const plan = kept(bindings.partitions, level, partition, (): BoundCheck => {
          const bind = (parseFacts: boolean) =>
            bindCatalogCheck(
              level.columns,
              expression,
              [],
              enums,
              domains,
              [],
              'source',
              undefined,
              undefined,
              undefined,
              undefined,
              rangeTypes,
              compositeGraph,
              { schema: level.schema, name: level.name },
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              'check',
              { parseFacts, ...(parseFacts && routines ? { routines } : {}) },
            )
          const bound = bind(false)
          const withFacts = bind(true)
          return {
            name: partition.name,
            expression: bound.expression,
            inputs: bound.inputs,
            ...(level === partition && level.partitionKey?.execution
              ? { execution: level.partitionKey.execution, relcachePlanned: true }
              : {}),
            withFacts: withFacts.expression,
            withFactsInputs: withFacts.inputs,
            parsed: true,
          }
        })
        predicates.push(plan)
        return { partition: relation, plan }
      },
      (relation) => ({
        relation: { schema: relation.schema, name: relation.name },
        checks: checksOf(relation),
      }),
      (routed) => routed.checks.length > 0,
    )
    if (route) routes.set(table, route)
  }
  const groups: CatalogCheckGroup[] = []
  for (const table of tables) {
    const checks = checksOf(table)
    const routing = routes.get(table)
    if (checks.length || routing)
      groups.push({
        name: `${table.schema}_${table.name}`,
        kind: 'table',
        source: { schema: table.schema, name: table.name },
        checks,
        ...(routing ? { routing } : {}),
      })
  }
  const byOid = new Map(domains.map((domain) => [domain.oid, domain]))
  for (const domain of selectedDomains) {
    const chain: DomainInfo[] = []
    const seen = new Set<number>()
    let current: DomainInfo | undefined = domain
    while (current && !seen.has(current.oid)) {
      seen.add(current.oid)
      chain.push(current)
      current = byOid.get(current.baseTypeOid)
    }
    const checks = chain.flatMap((layer) =>
      layer.checks.flatMap((check) => {
        // VALUE has the layer's own base type, a domain where the layer is over one: the stored
        // CHECK relabels it to that domain's base type, and binding VALUE at the base type
        // instead leaves that RelabelType a cast of the value to its own type.
        const plan = kept(bindings.domains, domain, check, () =>
          boundDomainCheck(
            {
              ...layer,
              collationIsC: domain.collationIsC,
              collationDeterministic: domain.collationDeterministic,
              collationIsDefault: domain.collationIsDefault,
              collationOid: domain.collationOid,
            },
            check,
            enums,
            domains,
            rangeTypes,
            compositeGraph,
            functions,
          ),
        )
        return plan
          ? [
              {
                owner: `${layer.schema}.${layer.name}`,
                source: { schema: layer.schema, name: layer.name },
                plan,
              },
            ]
          : []
      }),
    )
    if (checks.length)
      groups.push({
        name: `${domain.schema}_${domain.name}`,
        kind: 'domain',
        source: { schema: domain.schema, name: domain.name },
        checks,
      })
  }
  // Every CHECK and every partition's test is planned in one batch, whose rounds compute the
  // constants of all of them.
  const bound: readonly BoundCheck[] = [
    ...new Set([
      ...groups.flatMap((group) => group.checks.map((check) => check.plan)),
      ...[...tableChecks.values()].flatMap((checks) => checks.map((check) => check.plan)),
      ...predicates,
    ]),
  ]
  const contextKey = JSON.stringify(executionContext)
  let plans = bindings.plans.get(contextKey)
  if (!plans) bindings.plans.set(contextKey, (plans = new WeakMap()))
  // Planning a CHECK in a batch gives the plan planning it alone gives, so one planned with
  // another batch keeps that plan.
  const unplanned = bound.filter((plan) => !plans.has(plan))
  plannedChecks(unplanned, domains, executionContext, {
    enums,
    rangeTypes,
    functions,
    ...(compositeGraph ? { compositeGraph } : {}),
  }).forEach((plan, index) => plans.set(unplanned[index]!, plan))
  const planned = new Map(
    bound.map((plan) => {
      const checked = privileged(
        plan.execution,
        plans.get(plan)!,
        executionContext.role,
        plan.relcachePlanned,
      )
      const keptPass =
        plan.validated === true &&
        !planningFirst(checked) &&
        checked.planningExpression === undefined &&
        checked.inputs.length > 0 &&
        isImmutableCheck(checked.expression)
      if (!keptPass) return [plan, checked] as const
      let marked = keptPasses.get(checked)
      if (!marked) keptPasses.set(checked, (marked = { ...checked, keptPass: true }))
      return [plan, marked] as const
    }),
  )
  // The server prepares every CHECK before it evaluates any: a table's in the order of their
  // names, a domain's the domain's own first, then each base domain's. A CHECK that fails there is
  // the result before any verdict. The verdicts then come a table's in the order of their names, a
  // domain's base domains first, each domain's in the order of their names.
  const ordered = new Map<readonly Entry[], Entry[]>()
  const order = (group: { kind: 'table' | 'domain'; checks: readonly Entry[] }): Entry[] => {
    const cached = ordered.get(group.checks)
    if (cached) return cached
    let checks = group.checks.map((check) => ({ ...check, plan: planned.get(check.plan)! }))
    // A domain's checks are all planned before any is prepared, in an order not told here, and
    // prepared base domain first, so a privilege one is refused decides the value only where it
    // is the only one and no other check may fail while planned.
    const denied = checks.filter((check) => deniedPlans.has(check.plan))
    if (
      group.kind === 'domain' &&
      denied.length > 0 &&
      (denied.length > 1 ||
        checks.some(
          ({ plan }) =>
            !deniedPlans.has(plan) &&
            (planningFirst(plan) || plan.planningExpression !== undefined),
        ))
    )
      checks = checks.map((check) =>
        deniedPlans.has(check.plan) ? { ...check, plan: deniedPlans.get(check.plan)! } : check,
      )
    const layer = (check: (typeof checks)[number]): number =>
      checks.findIndex((item) => item.owner === check.owner)
    if (group.kind === 'table') {
      const failing = checks.filter((check) => check.plan.planning === 'fails')
      const verdicts = checks.filter((check) => check.plan.planning !== 'fails')
      failing.sort((left, right) => byName(left.plan, right.plan))
      verdicts.sort((left, right) => byName(left.plan, right.plan))
      const result = [...failing, ...verdicts]
      ordered.set(group.checks, result)
      return result
    }
    // load_domaintype_info plans the domain's own checks first, then each base domain's, each
    // level's as the scan of pg_constraint by contypid meets their rows: in the order they are
    // stored, which the catalog does not keep. Those whose planning is undecided may fail first
    // within their level; where several of a level fail with errors that differ, which comes
    // first is that stored order.
    const planning: Entry[] = []
    for (const owner of [...new Set(checks.map((check) => check.owner))]) {
      const own = checks
        .filter((check) => check.owner === owner && planningFirst(check.plan))
        .sort((left, right) => byName(left.plan, right.plan))
      const failing = own.filter((check) => check.plan.planning === 'fails')
      const first = failing[0] && planningErrors.get(failing[0].plan)
      const agreeing =
        first !== undefined &&
        failing.every((check) => {
          const error = planningErrors.get(check.plan)
          return error?.code === first.code && error.message === first.message
        })
      planning.push(
        ...own.filter((check) => check.plan.planning !== 'fails'),
        ...(failing.length > 1 && !agreeing
          ? failing.map((check) => ({ ...check, plan: storedOrderUndecided(check.plan) }))
          : failing),
      )
    }
    const verdicts = checks
      .filter((check) => !planningFirst(check.plan))
      .sort((left, right) => layer(right) - layer(left) || byName(left.plan, right.plan))
    const result = [...planning, ...verdicts]
    ordered.set(group.checks, result)
    return result
  }
  const tableByKey = new Map<string, TableInfo>(
    catalogTables.map((t) => [`${t.schema}.${t.name}`, t]),
  )
  const plannedRoute = (
    route: CatalogRoute,
    ancestors: ReadonlySet<string>,
    targetIsPartitioned: boolean,
  ): CatalogRoute => {
    if (route.kind === 'leaf')
      return {
        ...route,
        checks: { ...route.checks, checks: order({ kind: 'table', checks: route.checks.checks }) },
      }
    if (route.kind !== 'level') return route
    const levelKey = `${route.relation.schema}.${route.relation.name}`
    const isAncestor = ancestors.has(levelKey)
    const levelTable = tableByKey.get(levelKey)
    const keyGranted =
      executeDecision(levelTable?.partitionKey?.execution, executionContext.role) === 'granted'
    const boundGranted =
      executeDecision(levelTable?.partitionKey?.boundExecution, executionContext.role) === 'granted'
    const rawKeys = route.keys?.plan ? planned.get(route.keys.plan)! : null
    const keysPlan =
      rawKeys && isAncestor && !targetIsPartitioned && !keyGranted
        ? privilegeUndecided(rawKeys)
        : rawKeys
    const blockAccepts =
      (isAncestor && !boundGranted) ||
      (!keyGranted && (isAncestor || keysPlan?.planning !== 'fails'))
    return {
      ...route,
      keys: route.keys && {
        partition: route.keys.partition,
        plan: keysPlan,
      },
      partitions: route.partitions.map((partition) => {
        const rawAccepts = partition.accepts.plan ? planned.get(partition.accepts.plan)! : null
        return {
          accepts: {
            partition: partition.accepts.partition,
            plan: rawAccepts && blockAccepts ? privilegeUndecided(rawAccepts) : rawAccepts,
          },
          route: plannedRoute(partition.route, ancestors, targetIsPartitioned),
        }
      }),
      otherwise: plannedRoute(route.otherwise, ancestors, targetIsPartitioned),
      undecided: route.undecided && {
        ...route.undecided,
        checks: order({ kind: 'table', checks: route.undecided.checks }),
      },
    }
  }
  return groups.map((group) => {
    if (!group.routing) return { ...group, checks: order(group) }
    const target = tableByKey.get(`${group.source.schema}.${group.source.name}`)
    const ancestors = new Set<string>()
    for (let bound = target?.partitionBound; bound;) {
      const parentKey = `${bound.parent.schema}.${bound.parent.name}`
      ancestors.add(parentKey)
      bound = tableByKey.get(parentKey)?.partitionBound
    }
    return {
      ...group,
      checks: order(group),
      routing: plannedRoute(group.routing, ancestors, target?.relkind === 'p'),
    }
  })
}

// What a group runs beyond its own checks, each once in the order its route meets it: the
// computation of a level's expression keys, the tests of the partitions' bounds and the checks of
// the relations a row may land in.
export type CatalogRoutedEntry =
  | ({ kind: 'table' } & CatalogCheckGroup['checks'][number])
  | {
      kind: 'partition' | 'partition-key'
      owner: string
      source: { schema: string; name: string }
      plan: CatalogCheckPlan
    }

export function catalogRoutedEntries(group: CatalogCheckGroup): CatalogRoutedEntry[] {
  const own = new Set<unknown>(group.checks)
  const seen = new Set<unknown>()
  const entries: CatalogRoutedEntry[] = []
  const checks = (routed: CatalogRoutedChecks) => {
    for (const check of routed.checks)
      if (!own.has(check) && !seen.has(check)) {
        seen.add(check)
        entries.push({ kind: 'table', ...check })
      }
  }
  const visit = (route: CatalogRoute): void => {
    if (route.kind === 'leaf') checks(route.checks)
    if (route.kind !== 'level') return
    for (const { accepts, route: next, kind } of [
      ...(route.keys ? [{ accepts: route.keys, route: null, kind: 'partition-key' as const }] : []),
      ...route.partitions.map((partition) => ({ ...partition, kind: 'partition' as const })),
    ]) {
      if (accepts.plan && !seen.has(accepts.plan)) {
        seen.add(accepts.plan)
        entries.push({
          kind,
          owner: `${accepts.partition.schema}.${accepts.partition.name}`,
          source: accepts.partition,
          plan: accepts.plan,
        })
      }
      if (next) visit(next)
    }
    visit(route.otherwise)
    if (route.undecided) checks(route.undecided)
  }
  if (group.routing) visit(group.routing)
  return entries
}

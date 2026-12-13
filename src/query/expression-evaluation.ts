import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import type { Node } from 'libpg-query'
import { checkEvaluatorRuntime } from '../codegen/shared/check-evaluator-assets.js'
import { checkRustAssetUrl } from '../codegen/shared/check-rust-assets.js'
import { checkRustValueEntryNames } from '../codegen/shared/check-rust-names.js'
import {
  prepareCheckRustGroup,
  prepareCheckRustValueGroup,
} from '../codegen/shared/check-rust-source.js'
import type { CheckExecutionContext } from '../codegen/shared/check-rust-evaluator.js'
import {
  translateCheckRustTypescriptChecks,
  typescriptRuntimeName,
} from '../codegen/shared/check-rust-transpile.js'
import { builtinCallable, builtinMetadata } from '../postgres/builtins/inventory.js'
import { bindCatalogValue, type CheckColumn } from '../sql-semantics/catalog-check-binder.js'
import type { EvalBoolExpression } from '../sql-semantics/check-expressions.js'
import type { DomainInfo } from '../catalog/types.js'
import {
  catalogSimplificationFacts,
  irType,
  type Evaluation,
  type IrNode,
  type PlanningCatalog,
  type PlanningError,
  type RootContext,
  type Simplification,
  type SimplificationFacts,
  type Simplified,
} from '../sql-semantics/expression-simplification.js'
import { createEvaluatorEngine, type EvaluatorEngine, type Supposed } from './constant-engine.js'
import {
  snapshotRoutineResolver,
  type RoutineResolver,
} from '../sql-semantics/sql-function-bodies.js'
import {
  closedBound,
  computedByPart,
  evaluatedExpression,
  plannedExpression,
  raising,
  type PlannedExpression,
} from './planned-expression.js'
import type { EvalResult } from './subtree-evaluator.js'
import type { SubtreeEvaluationCatalog } from './types.js'

// Closed expressions computed by the CHECK evaluator inside the generator. An expression yields
// an answer only when it binds, every name it spells reaches the pg_catalog object the binder
// chose, every call it makes is an immutable plain function, and the evaluator computes a value
// or NULL with no setting declared; anything it cannot decide that way yields none, which every
// consumer reads as no knowledge.
export interface ExpressionEvaluator {
  // Every outermost subtree under the root that names nothing and binds, evaluated at once. Each
  // such subtree whose planning fails is given to `planningFails` with the error, and has no
  // answer.
  evaluateClosed(
    root: Node,
    catalog: NameResolution,
    planningFails?: Map<Node, PlanningError>,
  ): Map<Node, EvalResult>
}

export type NameResolution = Pick<
  SubtreeEvaluationCatalog,
  'resolveTypeName' | 'selectsBuiltinRoutine' | 'valueBindingCatalog'
>

// Nodes that read a column, a parameter, a relation or a query's rows: a subtree holding one
// has no value of its own.
const openTags = new Set([
  'ColumnRef',
  'ParamRef',
  'SubLink',
  'RangeVar',
  'RangeFunction',
  'RangeSubselect',
  'RangeTableFunc',
  'JoinExpr',
  'WithClause',
  'CommonTableExpr',
  'GroupingFunc',
  'SetToDefault',
  'CurrentOfExpr',
])

// Inside a subquery's body, its own rows' columns and the VALUES lists or set-returning calls
// that produce them are names the binder resolves in the body's scope, refusing any that reaches
// outside it; whatever else holds a relation, a parameter or session state keeps it open.
const bodyScopedTags = new Set(['ColumnRef', 'RangeSubselect', 'RangeFunction', 'SubLink'])

const tagOf = (node: object): string | undefined => {
  const keys = Object.keys(node)
  return keys.length === 1 && /^[A-Z]/u.test(keys[0]!) ? keys[0] : undefined
}

type ArrayData = { elements: { kind: string; value?: unknown }[] }

// A call PostgreSQL may compute differently at another moment, in another session or over a
// set of rows has no value the query's text fixes.
export function callsAreImmutable(expression: EvalBoolExpression): boolean {
  let immutable = true
  const visit = (value: unknown): void => {
    if (!immutable || !value || typeof value !== 'object') return
    if (Array.isArray(value)) return value.forEach(visit)
    const signature = (value as { signature?: unknown }).signature
    if (typeof signature === 'string') {
      const item = builtinCallable(signature)
      const called = item?.kind === 'operator' ? builtinMetadata(item.implementation) : item
      if (
        called === null ||
        called.kind !== 'function' ||
        called.volatility !== 'i' ||
        called.returnsSet
      )
        immutable = false
    }
    Object.values(value).forEach(visit)
  }
  visit(expression)
  return immutable
}

// The packaged runtime modules have no top-level await, so they load synchronously, and the
// module cache keeps each one for every later evaluator in the process.
const loadRuntimeModule = createRequire(import.meta.url)

// The evaluator module's namespace imports become the parameters of one function and its exports
// the object that function returns, so it runs as a plain call over the packaged runtime modules.
// Its re-exports of runtime values are dropped: only its own entries are read from it. The
// rewrite runs after type erasure, so the imports left are exactly those a module load would
// perform. `runtime` is given each runtime module and returns what the module's code calls in its
// place.
export function evaluatorModule(
  typescript: string,
  runtime: (module: Record<string, unknown>) => unknown = (module) => module,
): Record<string, unknown> {
  const parameters: string[] = []
  const specifiers: string[] = []
  const toFunctionBody: ts.TransformerFactory<ts.SourceFile> = (context) => (file) => {
    const factory = context.factory
    // Module code is strict, and the body keeps that.
    const body: ts.Statement[] = [
      factory.createExpressionStatement(factory.createStringLiteral('use strict')),
    ]
    const exported: string[] = []
    for (const statement of file.statements) {
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause
        if (
          !clause?.namedBindings ||
          clause.name ||
          !ts.isNamespaceImport(clause.namedBindings) ||
          !ts.isStringLiteral(statement.moduleSpecifier)
        )
          throw new Error('An evaluator module imports the runtime other than by namespace.')
        parameters.push(clause.namedBindings.name.text)
        specifiers.push(statement.moduleSpecifier.text)
        continue
      }
      if (ts.isExportDeclaration(statement)) continue
      const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined
      if (!modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        body.push(statement)
        continue
      }
      const names =
        ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)
          ? [statement.name]
          : ts.isVariableStatement(statement)
            ? statement.declarationList.declarations.map((declaration) => declaration.name)
            : []
      const identifiers = names.flatMap((name) =>
        name && ts.isIdentifier(name) ? [name.text] : [],
      )
      if (
        !names.length ||
        identifiers.length !== names.length ||
        modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)
      )
        throw new Error('An evaluator module exports other than a named declaration.')
      exported.push(...identifiers)
      body.push(
        factory.replaceModifiers(
          statement as ts.HasModifiers & ts.Statement,
          modifiers.filter((modifier) => modifier.kind !== ts.SyntaxKind.ExportKeyword),
        ),
      )
    }
    body.push(
      factory.createReturnStatement(
        factory.createObjectLiteralExpression(
          exported.map((name) => factory.createShorthandPropertyAssignment(name)),
        ),
      ),
    )
    return factory.updateSourceFile(file, body)
  }
  const javascript = ts.transpileModule(typescript, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    transformers: { after: [toFunctionBody] },
  }).outputText
  const base = checkRustAssetUrl('check-evaluation/checkruntime/runtime.js')
  const modules: unknown[] = specifiers.map((specifier) =>
    runtime(
      loadRuntimeModule(fileURLToPath(new URL(`../${specifier}`, base))) as Record<string, unknown>,
    ),
  )
  const evaluator = new Function(...parameters, javascript) as (
    ...modules: unknown[]
  ) => Record<string, unknown>
  return evaluator(...modules)
}

// Whether each element is known to be present: NULL, and an element whose state the evaluator
// did not decide, both count as absent.
function arrayPresence(data: ArrayData): unknown[] {
  return data.elements.map((element) =>
    element.kind === 'Array'
      ? arrayPresence(element.value as ArrayData)
      : ['Null', 'Unknown', 'Unimplemented', 'Error'].includes(element.kind)
        ? null
        : true,
  )
}

function answer(result: EvaluatedResult, type: string): EvalResult | undefined {
  if (result.kind === 'Null') return { isNull: true, value: null, type }
  if (result.kind === 'NonNull') return { isNull: false, value: undefined, type }
  if (result.kind !== 'Value') return undefined
  const value =
    type.startsWith('array:') && result.value && typeof result.value === 'object'
      ? arrayPresence(result.value as ArrayData)
      : result.value
  return { isNull: false, value, type }
}

// A range test compares its operand with each bound through the ordering operators.
const betweenKinds = new Set([
  'AEXPR_BETWEEN',
  'AEXPR_NOT_BETWEEN',
  'AEXPR_BETWEEN_SYM',
  'AEXPR_NOT_BETWEEN_SYM',
])

const nameOf = (names: unknown): string[] | undefined =>
  Array.isArray(names)
    ? names.map((part) => (part as { String?: { sval?: string } }).String?.sval ?? '')
    : undefined

// A bare type name is looked up along the search path, so it is spelled with the schema of the
// user type it reaches before the binder, which finds a qualified name exactly, reads it. The
// tree is copied only when a name changes.
export function qualifiedTypeNames(root: unknown, names: NameResolution): unknown {
  let changed = false
  const visit = (node: unknown): unknown => {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(visit)
    const copy: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(node)) {
      const spelled =
        key === 'TypeName' || key === 'typeName'
          ? nameOf((child as { names?: unknown } | undefined)?.names)
          : undefined
      const reached = spelled?.length === 1 ? names.resolveTypeName(spelled[0]!) : null
      if (reached) {
        changed = true
        copy[key] = {
          ...(child as object),
          names: reached.map((part) => ({ String: { sval: part } })),
        }
      } else copy[key] = visit(child)
    }
    return copy
  }
  const qualified = visit(root)
  return changed ? qualified : root
}

// The binder resolves routines and operators against pg_catalog alone and refuses a name
// qualified with any other schema. A bare routine or operator is selected among every candidate
// the path makes visible, where a user one may win. Each call site is checked with the operand
// types PostgreSQL selects by: an unknown literal stays unknown, anything else carries its bound
// type.
export function namesReachBuiltins(
  root: unknown,
  names: NameResolution,
  typeOf: (node: unknown, names: NameResolution) => string | null | undefined,
): boolean {
  const routine = (
    kind: 'function' | 'operator',
    name: readonly string[] | undefined,
    operands: readonly unknown[] | null,
    explicitVariadic = false,
  ): boolean => {
    if (!name || name.length !== 1) return true
    if (names.selectsBuiltinRoutine(kind, name[0]!, null, explicitVariadic)) return true
    const types = operands?.map((operand) => typeOf(operand, names))
    return names.selectsBuiltinRoutine(
      kind,
      name[0]!,
      types && types.every((type) => type !== undefined) ? (types as (string | null)[]) : null,
      explicitVariadic,
    )
  }
  const visit = (node: unknown): boolean => {
    if (!node || typeof node !== 'object') return true
    if (Array.isArray(node)) return node.every(visit)
    const fields = node as Record<string, Record<string, unknown> | undefined>
    const call = fields['FuncCall']
    // An explicit VARIADIC spread changes which candidates match, and the binder does not
    // model it.
    if (call?.['func_variadic'] === true) return false
    if (call) {
      const args = (call['args'] as unknown[] | undefined) ?? []
      const named = args.some((arg) => (arg as Record<string, unknown>)['NamedArgExpr'])
      if (
        !routine(
          'function',
          nameOf(call['funcname']),
          named ? null : args,
          call['func_variadic'] === true,
        )
      )
        return false
    }
    const expression = fields['A_Expr']
    if (expression) {
      const kind = expression['kind'],
        name = nameOf(expression['name']),
        left = expression['lexpr'],
        right = expression['rexpr']
      const pair = (operator: readonly string[] | undefined, a: unknown, b: unknown) =>
        routine('operator', operator, a === undefined ? [b] : [a, b])
      if (
        kind === 'AEXPR_OP' ||
        kind === 'AEXPR_LIKE' ||
        kind === 'AEXPR_ILIKE' ||
        kind === 'AEXPR_SIMILAR'
      ) {
        if (!pair(name, left, right)) return false
      } else if (
        kind === 'AEXPR_DISTINCT' ||
        kind === 'AEXPR_NOT_DISTINCT' ||
        kind === 'AEXPR_NULLIF'
      ) {
        if (!pair(['='], left, right)) return false
      } else if (betweenKinds.has(kind as string)) {
        const bounds = (right as { List?: { items?: unknown[] } } | undefined)?.List?.items ?? []
        for (const bound of bounds)
          for (const operator of ['<', '<=', '>', '>='])
            if (!pair([operator], left, bound)) return false
      } else if (!routine('operator', name, null)) return false
    }
    // IN and op ANY/ALL over a subquery compare through an operator the body's column types
    // select, so the name alone is checked.
    const subLink = fields['SubLink']
    if (
      (subLink?.['subLinkType'] === 'ANY_SUBLINK' || subLink?.['subLinkType'] === 'ALL_SUBLINK') &&
      !routine('operator', nameOf(subLink['operName']) ?? ['='], null)
    )
      return false
    const conditional = fields['CaseExpr']
    if (conditional?.['arg']) {
      const whens = (conditional['args'] as { CaseWhen?: { expr?: unknown } }[] | undefined) ?? []
      for (const when of whens)
        if (!routine('operator', ['='], [conditional['arg'], when.CaseWhen?.expr])) return false
    }
    return Object.values(node).every(visit)
  }
  return visit(root)
}

// What the evaluator learns of a closed subtree: its value, or that its planning fails.
type Answer =
  | { readonly kind: 'value'; readonly result: EvalResult }
  | { readonly kind: 'planning-fails'; readonly error: PlanningError }

type Candidate = {
  node: Node
  expression: EvalBoolExpression
  // The same expression bound with the parse facts the planner's simplification reads.
  withFacts: EvalBoolExpression
  type: string
}

// The error a generated function returns for the runtime's error value: its SQLSTATE, which the
// runtime packs as one base-36 number, and the message the runtime gives that value. Null for a
// value that is no runtime error.
export function evaluatorError(error: unknown): { code: string; message: string } | null {
  const state = (error as { state?: unknown } | null | undefined)?.state
  if (typeof state !== 'number') return null
  const checkRuntime = loadRuntimeModule(
    fileURLToPath(checkRustAssetUrl('check-evaluation/checkruntime/runtime.js')),
  ) as { sqlErrorMessage(error: unknown): { message: string } }
  return {
    code: state.toString(36).toUpperCase().padStart(5, '0'),
    message: checkRuntime.sqlErrorMessage(error).message,
  }
}

// What the evaluator's entry for one closed expression returns: its state, and the value in the
// runtime's own form; none where the expression is not supported or its entry fails.
// `engineLength` marks an unknown the evaluation met building a text longer than the JavaScript
// engine holds.
export type EvaluatedResult = {
  readonly kind: string
  readonly value?: unknown
  readonly engineLength?: true
}

// An expression as a value of its type: one the server fails to parse fails so, whatever its
// type, as a boolean CHECK's outcome does.
const valueExpression = (expression: EvalBoolExpression, type: string): EvalBoolExpression =>
  expression.kind === 'parse-error' && type !== 'pg_catalog.bool'
    ? (raising({ kind: 'check', type: 'pg_catalog.bool', expression }, type) ?? expression)
    : expression

// Every expression computed by one generated module, in one generate-translate-run cycle; null
// where the module itself cannot be built, which says nothing of any one expression.
export function evaluateBound(
  expressions: readonly { readonly expression: EvalBoolExpression; readonly type: string }[],
  context: CheckExecutionContext = {},
): (EvaluatedResult | undefined)[] | null {
  const results: (EvaluatedResult | undefined)[] = []
  const group = prepareCheckRustValueGroup(
    expressions.map((item, index) => ({
      expression: valueExpression(item.expression, item.type),
      type: item.type,
      ...checkRustValueEntryNames('fold', String(index)),
    })),
    context,
  )
  if (!group.source) return results
  const module = evaluatorModule(
    translateCheckRustTypescriptChecks(group.source, checkEvaluatorRuntime()),
  )
  group.values.forEach((value, index) => {
    if (value.kind !== 'supported') return
    const entry = module[typescriptRuntimeName(value.entryName)]
    if (typeof entry !== 'function') return
    const refused = engineLengthRefused()
    const result = (entry as () => EvaluatedResult)()
    results[index] =
      result.kind === 'Unknown' && engineLengthRefused() !== refused
        ? { ...result, engineLength: true }
        : result
  })
  return results
}

type RequirementRuntime = {
  checkRequirementCode(code: number): number
  checkRequirementMerge(left: number, right: number): number
  checkRequirementForOutcome(outcome: unknown, reason: number): number
  checkRequirementMessage(code: number): { kind: string; value?: string }
  checkEngineLengthRequirement(): number
}

const requirementRuntime = (): RequirementRuntime =>
  loadRuntimeModule(
    fileURLToPath(checkRustAssetUrl('check-evaluation/checkruntime/runtime.js')),
  ) as RequirementRuntime

// How many times the runtime has answered unknown for a text the JavaScript engine refused, which
// no value it returns tells.
const engineLengthRefused = (): number =>
  (
    loadRuntimeModule(
      fileURLToPath(checkRustAssetUrl('check-evaluation/langruntime/runtime.js')),
    ) as { engineLengthRefused(): number }
  ).engineLengthRefused()

// The requirement code each closed CHECK's outcome carries: the execution settings whose
// declaration would tell what it leaves unknown, as its diagnostic entry codes them, -1 for an
// unknown a CHECK without diagnostics leaves, and 0 for a CHECK it decides; none where its entry
// is not built or fails. Null where the module itself cannot be built.
export function evaluateRequirements(
  checks: readonly EvalBoolExpression[],
  context: CheckExecutionContext = {},
): (number | undefined)[] | null {
  const results: (number | undefined)[] = []
  const group = prepareCheckRustGroup(
    checks.map((expression, index) => ({
      expression,
      identity: {
        schema: 'pg_catalog',
        kind: 'table' as const,
        owner: 'requirement',
        constraint: `${index}`,
      },
    })),
    context,
  )
  if (!group.source) return results
  const module = evaluatorModule(
    translateCheckRustTypescriptChecks(group.source, checkEvaluatorRuntime()),
  )
  const runtime = requirementRuntime()
  group.checks.forEach((check, index) => {
    if (check.kind !== 'supported' || check.inputs.length > 0) return
    const entry = module[typescriptRuntimeName(check.diagnosticEntryName ?? check.entryName)]
    if (typeof entry !== 'function') return
    const refused = engineLengthRefused()
    const result: unknown = (entry as () => unknown)()
    // An unknown the evaluation met at the engine's length is named so, which it is not by any
    // setting.
    const length = engineLengthRefused() === refused ? -1 : runtime.checkEngineLengthRequirement()
    if (check.diagnosticEntryName === undefined)
      results[index] = runtime.checkRequirementForOutcome(result, length)
    else {
      const { reason, outcome } = result as { reason?: unknown; outcome?: { kind?: unknown } }
      if (typeof reason === 'number')
        results[index] =
          length < 0 || outcome?.kind !== 'Unknown'
            ? reason
            : reason > 0
              ? runtime.checkRequirementMerge(reason, length)
              : length
    }
  })
  return results
}

// What a requirement code names, as the runtime describes it; empty where it names nothing.
export function requirementMessage(code: number): string {
  const message = requirementRuntime().checkRequirementMessage(code)
  return message.kind === 'Value' ? message.value!.trim() : ''
}

// The requirement code naming every requirement of the given ones, as the runtime merges them.
export function mergedRequirement(codes: readonly number[]): number {
  const runtime = requirementRuntime()
  return codes.reduce(
    (merged, code) => runtime.checkRequirementMerge(merged, code),
    runtime.checkRequirementCode(0),
  )
}

// Binding over the given columns, without and with the parse facts the planner's simplification
// reads, and the type PostgreSQL selects routines by for an operand. `routines` names the
// deployment's routines a call may resolve to, which only the binding with parse facts reads.
export function valueBinding(
  columns: readonly CheckColumn[] = [],
  routines?: RoutineResolver,
): {
  bind(node: unknown, names: NameResolution): ReturnType<typeof bindCatalogValue>
  bindWithFacts(node: unknown, names: NameResolution): ReturnType<typeof bindCatalogValue>
  typeOf(node: unknown, names: NameResolution): string | null | undefined
} {
  const bind = (node: unknown, names: NameResolution) =>
    bindCatalogValue(qualifiedTypeNames(node, names), columns, names.valueBindingCatalog())
  const bindWithFacts = (node: unknown, names: NameResolution) =>
    bindCatalogValue(qualifiedTypeNames(node, names), columns, names.valueBindingCatalog(), {
      parseFacts: true,
      ...(routines === undefined ? {} : { routines }),
    })
  const typeOf = (node: unknown, names: NameResolution): string | null | undefined => {
    // A constant takes the type the parser gives it: a string or NULL stays unknown, an integer
    // is int4, a numeric literal is int8 when it is integral and fits, numeric otherwise.
    const constant = (node as { A_Const?: Record<string, unknown> } | undefined)?.A_Const
    if (constant) {
      if (constant['sval'] !== undefined || constant['isnull'] === true) return null
      if (constant['ival'] !== undefined) return 'pg_catalog.int4'
      if (constant['boolval'] !== undefined) return 'pg_catalog.bool'
      if (constant['bsval'] !== undefined) return 'pg_catalog."bit"'
      const digits = (constant['fval'] as { fval?: string } | undefined)?.fval
      if (digits !== undefined)
        return /^-?\d+$/u.test(digits) &&
          BigInt(digits) >= -(2n ** 63n) &&
          BigInt(digits) < 2n ** 63n
          ? 'pg_catalog.int8'
          : 'pg_catalog."numeric"'
    }
    const value = bind(node, names)
    return value.expression.kind === 'uncertain' || value.type === null ? undefined : value.type
  }
  return { bind, bindWithFacts, typeOf }
}

// What the server runs for each bound expression, as its planner simplifies the expression on its
// own, the evaluator computing the constants the simplification computes; one engine serves every
// call, so what it learns of a closed expression is learned once.
export function planBound(
  engine: EvaluatorEngine,
  items: readonly {
    readonly expression: EvalBoolExpression
    readonly withFacts: EvalBoolExpression
  }[],
  domains: readonly DomainInfo[],
  context: RootContext = 'target',
  // Whether the expressions are parsed from their text, not read as stored trees.
  parsed = true,
  // The deployment's other types, which a SQL body the planner expands may read.
  catalog: Omit<PlanningCatalog, 'domains'> = {},
): { planned: PlannedExpression; simplification: Simplification | null }[] {
  const functions = catalog.functions ?? []
  const facts = catalogSimplificationFacts(
    new Map(functions.map((routine) => [routine.identity, routine])),
    {
      ...catalog,
      domains,
      ...(functions.length > 0 ? { resolve: snapshotRoutineResolver(functions, ['public']) } : {}),
    },
  )
  // An expression the server fails to parse is never planned: its error is what it runs to.
  const unparsed = (item: (typeof items)[number]): boolean =>
    item.expression.kind === 'parse-error' && item.withFacts.kind === 'parse-error'
  const roots = items.filter((item) => !unparsed(item)).map((item) => item.withFacts)
  const simplifications: (Simplification | null)[] = engine.simplifyAll(
    roots,
    facts,
    context,
    parsed,
  )
  let next = 0
  return items.map((item) => {
    if (unparsed(item))
      return { simplification: null, planned: { kind: 'run', expression: item.expression } }
    const simplification = simplifications[next++]!
    if (simplification === null)
      return {
        simplification,
        planned: {
          kind: 'undecided',
          reason: 'unsupported',
          detail: 'the simplification does not take this expression',
        },
      }
    const planned = plannedExpression(simplification, {
      withFacts: item.withFacts,
      plain: item.expression,
    })
    if (planned.kind !== 'undecided') return { simplification, planned }
    const computed = computedByTarget(engine, item, simplification, facts, context, parsed)
    return computed === null
      ? { simplification, planned }
      : {
          simplification: null,
          planned: {
            kind: 'run',
            expression: computed.expression,
            planningExpression: computed.planningExpression,
          },
        }
  })
}

// What the server runs for an expression whose plan is left undecided by closed parts whose
// computing built a text longer than the generator's JavaScript engine holds, which a target
// holds. The server computes each such part while it plans, after the parts it computes before
// it, so the target computes those and the part first, in that order, for their failures, and
// then runs the plan the server makes of what the part comes to: the expression is simplified
// again for each value the plan turns on, as it would be for that value. A part reached after
// anything but parts the target computes, and a plan undecided for anything else, leave it
// undecided.
//
// Each part is supposed first to come to whatever it does, its value computed again where it is
// read, with its NULL-ness told and a boolean's truth not: where nothing simplified under that
// supposition reads the part's state, that plan is the server's for every value the part comes
// to. Otherwise the plan is made for NULL and for a value, a boolean's truth apart where the
// plan for a value turns on it. Each part is supposed once on each path of suppositions, so the
// plans made are those for the values the server's planning reads apart.
function computedByTarget(
  engine: EvaluatorEngine,
  item: { readonly expression: EvalBoolExpression; readonly withFacts: EvalBoolExpression },
  simplification: Simplification,
  facts: SimplificationFacts,
  context: RootContext,
  parsed: boolean,
): {
  readonly expression: EvalBoolExpression
  readonly planningExpression: EvalBoolExpression
} | null {
  const type =
    item.expression.kind === 'eval-scalar' ? irType(item.expression.expression) : 'pg_catalog.bool'
  if (type === null) return null
  const planTrue: EvalBoolExpression = {
    kind: 'certain',
    expression: { kind: 'boolean', type: 'pg_catalog.bool', value: true },
  }
  type TargetPlan = {
    readonly expression: EvalBoolExpression
    readonly planningExpression: EvalBoolExpression
  }
  // `read` gathers the keys of the supposed parts whose state the simplifications under this one
  // read.
  const supposing = (
    simplified: Simplification,
    assumed: ReadonlyMap<string, Supposed>,
    read: Set<string>,
  ): TargetPlan | null => {
    const planned = plannedExpression(simplified, {
      withFacts: item.withFacts,
      plain: item.expression,
    })
    if (planned.kind === 'run')
      return {
        expression: planned.expression,
        planningExpression: planned.planningExpression ?? planTrue,
      }
    if (planned.kind === 'raises') {
      if (planned.failing === null) return null
      const expression = evaluatedExpression(planned, type)
      const planningExpression =
        type === 'pg_catalog.bool' ? expression : evaluatedExpression(planned, 'pg_catalog.bool')
      return { expression, planningExpression }
    }
    const refusal = simplified.evaluations.find((evaluation) => {
      const part = engine.refused(evaluation.node)
      return part !== null && !assumed.has(part.key)
    })
    if (refusal === undefined) return null
    const before = computedBefore(refusal)
    if (before === null) return null
    const part = engine.refused(refusal.node)!
    const plan = (supposed: Supposed, reads: Set<string>): TargetPlan | null => {
      const again = new Map([...assumed, [part.key, supposed]])
      const [replanned] = engine.simplifyAll([item.withFacts], facts, context, parsed, again, reads)
      return replanned === undefined || replanned === null
        ? null
        : supposing(replanned, again, reads)
    }
    const combine = (outcomes: {
      readonly whenNull?: TargetPlan
      readonly whenTrue?: TargetPlan
      readonly otherwise: TargetPlan
    }): TargetPlan | null => {
      const expression = computedByPart(before, part.expression, {
        ...(outcomes.whenNull ? { whenNull: outcomes.whenNull.expression } : {}),
        ...(outcomes.whenTrue ? { whenTrue: outcomes.whenTrue.expression } : {}),
        otherwise: outcomes.otherwise.expression,
      })
      const planningExpression = computedByPart(before, part.expression, {
        ...(outcomes.whenNull ? { whenNull: outcomes.whenNull.planningExpression } : {}),
        ...(outcomes.whenTrue ? { whenTrue: outcomes.whenTrue.planningExpression } : {}),
        otherwise: outcomes.otherwise.planningExpression,
      })
      return expression === null || planningExpression === null
        ? null
        : { expression, planningExpression }
    }
    const reads = new Set<string>()
    const otherwise = plan('value', reads)
    for (const key of reads) if (key !== part.key) read.add(key)
    if (!reads.has(part.key)) return otherwise === null ? null : combine({ otherwise })
    const whenNull = plan('null', read)
    if (whenNull === null) return null
    if (otherwise !== null) return combine({ whenNull, otherwise })
    if (part.type !== 'pg_catalog.bool') return null
    const whenTrue = plan('true', read)
    const whenFalse = whenTrue === null ? null : plan('false', read)
    return whenTrue === null || whenFalse === null
      ? null
      : combine({ whenNull, whenTrue, otherwise: whenFalse })
  }
  return supposing(simplification, new Map(), new Set())
}

// The closed parts the server computes while it plans before an execution that leaves it maybe
// reached, in the order it computes them, where each is one whose value is not computed for the
// database's reason, which the target computes; none for an execution reached for certain, and
// null where anything else leaves it maybe reached.
function computedBefore(evaluation: Evaluation): IrNode[] | null {
  if (evaluation.reached === 'certain') return []
  if (evaluation.cause !== 'database' || evaluation.after === undefined) return null
  const parts = new Map<string, IrNode>()
  for (const execution of evaluation.after) {
    const closed = closedBound(execution)
    if (closed === null) return null
    const key = JSON.stringify(closed, (_, value: unknown) =>
      typeof value === 'bigint' ? `${value}n` : value,
    )
    if (!parts.has(key)) parts.set(key, closed)
  }
  return [...parts.values()]
}

// What the evaluator gives for a whole expression it planned to run, where the simplification
// computed all of it: a constant the server computes while planning is evaluated before the value
// is read, so the value is the answer only where no such constant is left; and where the subtree
// is the only one, that evaluation is the evaluator's answer for it, which the engine has.
export function computedResult(
  engine: EvaluatorEngine,
  simplification: Simplification,
): EvaluatedResult | undefined {
  if (simplification.outcome !== 'simplified' || !('tree' in simplification)) return undefined
  const tree = simplification.tree
  const pending = simplification.evaluations.filter(
    (evaluation) => evaluation.answer.kind === 'not-computed',
  )
  if (pending.length === 0) return computedRoot(engine, tree)
  return pending.length === 1 &&
    tree.kind === 'constant' &&
    tree.value.kind === 'not-computed' &&
    tree.from !== undefined &&
    pending[0]!.node === tree.from
    ? engine.result(tree.from)
    : undefined
}

// The value the simplification computed for the whole subtree, as the evaluator returned it.
function computedRoot(engine: EvaluatorEngine, tree: Simplified): EvaluatedResult | undefined {
  if (tree.kind !== 'constant') return undefined
  const value = tree.value
  if (value.kind === 'made')
    return value.isNull
      ? { kind: 'Null' }
      : value.truth === null
        ? undefined
        : { kind: 'Value', value: value.truth }
  if (value.kind === 'computed' && tree.from !== undefined) return engine.result(tree.from)
  return undefined
}

export function createExpressionEvaluator(): ExpressionEvaluator {
  const { bind, bindWithFacts, typeOf } = valueBinding()
  const engine = createEvaluatorEngine()
  const bound = (node: Node, names: NameResolution): Candidate | undefined => {
    if (!namesReachBuiltins(node, names, typeOf)) return undefined
    const value = bind(node, names)
    if (value.expression.kind === 'uncertain' || value.type === null) return undefined
    if (!callsAreImmutable(value.expression)) return undefined
    const withFacts = bindWithFacts(node, names)
    return { node, expression: value.expression, withFacts: withFacts.expression, type: value.type }
  }
  // A bound expression's answer is a fact of the expression alone, so one learned for any
  // statement serves every later one; null records an expression with no answer.
  const known = new Map<string, Answer | null>()
  const keyOf = (candidate: Candidate): string =>
    JSON.stringify([candidate.withFacts, candidate.type], (_, value: unknown) =>
      typeof value === 'bigint' ? `${value}n` : value,
    )
  const evaluateCandidates = (
    candidates: readonly Candidate[],
    names: NameResolution,
    planningFails: Map<Node, PlanningError> | undefined,
  ): Map<Node, EvalResult> => {
    const answers = new Map<Node, EvalResult>()
    const keys = candidates.map(keyOf)
    const fresh = [...new Set(keys.filter((key) => !known.has(key)))]
    if (fresh.length) {
      const computed = computeAnswers(
        fresh.map((key) => candidates[keys.indexOf(key)]!),
        names,
      )
      fresh.forEach((key, index) => known.set(key, computed[index] ?? null))
    }
    candidates.forEach((candidate, index) => {
      const answer = known.get(keys[index]!)
      if (answer?.kind === 'value') answers.set(candidate.node, answer.result)
      else if (answer?.kind === 'planning-fails') planningFails?.set(candidate.node, answer.error)
    })
    return answers
  }
  // A closed subtree is answered by what the server runs for it. One the planner fails on has no
  // value: the statement fails wherever planning reaches it, and never computes it where
  // planning does not. One not told has no answer.
  const computeAnswers = (
    candidates: readonly Candidate[],
    names: NameResolution,
  ): (Answer | undefined)[] => {
    const plans = planBound(engine, candidates, names.valueBindingCatalog().domains ?? [])
    const results: (Answer | undefined)[] = []
    const run: { index: number; expression: EvalBoolExpression; type: string }[] = []
    const valued = (result: EvalResult | undefined): Answer | undefined =>
      result === undefined ? undefined : { kind: 'value', result }
    plans.forEach(({ planned, simplification }, index) => {
      if (planned.kind === 'raises') {
        results[index] = { kind: 'planning-fails', error: planned.error }
        return
      }
      if (planned.kind !== 'run') return
      const computed = simplification === null ? undefined : computedResult(engine, simplification)
      if (computed !== undefined) {
        results[index] = valued(answer(computed, candidates[index]!.type))
        return
      }
      run.push({ index, expression: planned.expression, type: candidates[index]!.type })
    })
    ;(evaluateBound(run) ?? []).forEach((result, at) => {
      if (result !== undefined) results[run[at]!.index] = valued(answer(result, run[at]!.type))
    })
    return results
  }
  return {
    evaluateClosed(root, names, planningFails) {
      const open = new WeakMap<object, boolean>()
      const holdsOpen = (value: unknown): boolean => {
        if (!value || typeof value !== 'object') return false
        const known = open.get(value)
        if (known !== undefined) return known
        const tag = Array.isArray(value) ? undefined : tagOf(value)
        const subLink =
          tag === 'SubLink' ? (value as { SubLink: Record<string, unknown> }).SubLink : undefined
        const result = subLink
          ? holdsOpen(subLink['testexpr']) || bodyHoldsOpen(subLink['subselect'])
          : (tag !== undefined && openTags.has(tag)) ||
            Object.entries(Array.isArray(value) ? { ...value } : value).some(
              ([key, child]) => key !== 'typeName' && holdsOpen(child),
            )
        open.set(value, result)
        return result
      }
      const bodyHoldsOpen = (value: unknown): boolean => {
        if (!value || typeof value !== 'object') return false
        const tag = Array.isArray(value) ? undefined : tagOf(value)
        return (
          (tag !== undefined && openTags.has(tag) && !bodyScopedTags.has(tag)) ||
          Object.entries(Array.isArray(value) ? { ...value } : value).some(
            ([key, child]) => key !== 'typeName' && bodyHoldsOpen(child),
          )
        )
      }
      const candidates: Candidate[] = []
      // A bare literal restates what the text already says, so it is never collected alone; a
      // cast target's type modifiers are type syntax, not values.
      const visit = (value: unknown): void => {
        if (!value || typeof value !== 'object') return
        if (Array.isArray(value)) return value.forEach(visit)
        const tag = tagOf(value)
        if (tag !== undefined && tag !== 'A_Const' && !holdsOpen(value)) {
          const candidate = bound(value as Node, names)
          if (candidate) {
            candidates.push(candidate)
            return
          }
        }
        const fields = tag !== undefined ? (value as Record<string, unknown>)[tag] : value
        if (!fields || typeof fields !== 'object') return
        for (const [key, child] of Object.entries(fields)) if (key !== 'typeName') visit(child)
      }
      visit(root)
      return evaluateCandidates(candidates, names, planningFails)
    },
  }
}

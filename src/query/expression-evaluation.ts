import { settingArguments, type SettingArgument } from '../codegen/shared/check-settings.js' // espalier-debt: import_against_direction (folding passes the evaluator its settings as generated code does; the evaluator's interface belongs below both)
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import type { Node } from 'libpg-query'
import { settingsDecide } from '../codegen/shared/check-atom-support.js' // espalier-debt: import_against_direction (whether settings decide a routine's value is a fact of the routine, not of generated code)
import { checkEvaluatorRuntime } from '../codegen/shared/check-evaluator-assets.js' // espalier-debt: import_against_direction (folding runs the evaluator inside the compiler, on the runtime generated code gets)
import { checkRustAssetUrl } from '../codegen/shared/check-rust-assets.js' // espalier-debt: import_against_direction (folding loads the built evaluator; a loader below both layers pays it)
import { rustCallCanFail } from '../codegen/shared/check-rust-validity.js' // espalier-debt: import_against_direction (whether a routine can fail is a fact of the routine, not of generated code)
import { checkRustValueEntryNames } from '../codegen/shared/check-rust-names.js' // espalier-debt: import_against_direction (folding calls the entries by the names lowering gives them)
import {
  prepareCheckRustGroupParts,
  prepareCheckRustValueGroup,
} from '../codegen/shared/check-rust-source.js' // espalier-debt: import_against_direction (folding lowers an expression to Rust as generated code does; lowering belongs below both)
import type { CheckExecutionContext } from '../codegen/shared/check-rust-evaluator.js' // espalier-debt: import_against_direction (the context of an evaluation is declared where Rust is written; it belongs with the settings)
import {
  translateCheckRustTypescriptChecks,
  typescriptRuntimeName,
} from '../codegen/shared/check-rust-transpile.js' // espalier-debt: import_against_direction (folding runs the TypeScript form of what it lowered; lowering belongs below both)
import { builtinCallable, builtinMetadata } from '../postgres/builtins/inventory.js'
import { bindCatalogValue, type CheckColumn } from '../sql-semantics/catalog-check-binder.js'
import type { EvalBoolExpression } from '../sql-semantics/check-expressions.js'
import type { EvalExpression } from '../sql-semantics/eval-expressions.js'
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
  parsedLiteral,
} from '../sql-semantics/expression-simplification.js'
import { createEvaluatorEngine, type EvaluatorEngine, type Supposed } from './constant-engine.js'
import {
  snapshotRoutineResolver,
  type RoutineResolver,
} from '../sql-semantics/sql-function-bodies.js'
import {
  closedBound,
  computedByPart,
  computedFirst,
  evaluatedExpression,
  fit,
  plannedExpression,
  raising,
  type PlannedExpression,
  typedNull,
} from './planned-expression.js'
import type { EvalResult } from './subtree-evaluator.js'
import type { SubtreeEvaluationCatalog } from './types.js'

// Closed expressions computed by the CHECK evaluator inside the generator. An expression yields
// an answer only when it binds, every name it spells reaches the pg_catalog object the binder
// chose, every call it makes is an immutable plain function, and the evaluator computes a value
// or NULL with no setting known; anything it cannot decide that way yields none, which every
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

// Whether the condition holds of every callable an expression calls, each given by its signature.
const everyCall = (
  expression: EvalBoolExpression,
  holds: (signature: string) => boolean,
): boolean => {
  const visit = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return true
    if (Array.isArray(value)) return value.every(visit)
    const signature = (value as { signature?: unknown }).signature
    if (typeof signature === 'string' && !holds(signature)) return false
    return Object.values(value).every(visit)
  }
  return visit(expression)
}

// A call PostgreSQL may compute differently at another moment, in another session or over a
// set of rows has no value the query's text fixes.
export const callsAreImmutable = (expression: EvalBoolExpression): boolean =>
  everyCall(expression, (signature) => {
    const item = builtinCallable(signature)
    const called = item?.kind === 'operator' ? builtinMetadata(item.implementation) : item
    return called?.kind === 'function' && called.volatility === 'i' && !called.returnsSet
  })

// Whether an expression's value turns on its parameters and the settings of its context alone.
export const settingsDecideCalls = (expression: EvalBoolExpression): boolean =>
  everyCall(
    expression,
    (signature) => builtinCallable(signature) !== null && settingsDecide(signature),
  )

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
// engine holds, and `readsSettings` one the evaluation reads settings for, which may be what it
// waits on.
export type EvaluatedResult = {
  readonly kind: string
  readonly value?: unknown
  readonly engineLength?: true
  readonly readsSettings?: true
}

// An expression as a value of its type: one the server fails to parse fails so, whatever its
// type, as a boolean CHECK's outcome does.
const valueExpression = (expression: EvalBoolExpression, type: string): EvalBoolExpression =>
  expression.kind === 'parse-error' && type !== 'pg_catalog.bool'
    ? (raising({ kind: 'check', type: 'pg_catalog.bool', expression }, type) ?? expression)
    : expression

// Every expression computed by one generated module, under the settings given, the others not
// known, in one generate-translate-run cycle; null where the module itself cannot be built, which
// says nothing of any one expression.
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
    const result = (entry as (...settings: SettingArgument[]) => EvaluatedResult)(
      ...settingArguments(value.settings, context),
    )
    results[index] =
      result.kind === 'Unknown' && engineLengthRefused() !== refused
        ? { ...result, engineLength: true }
        : result.kind === 'Unknown' && value.settings.length > 0
          ? { ...result, readsSettings: true }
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
  const { group } = prepareCheckRustGroupParts(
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
    const result: unknown = (entry as (...settings: SettingArgument[]) => unknown)(
      ...settingArguments(check.settings, context),
    )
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

// What the server runs for an expression, what it computes of it while it plans, and whether it
// folds the whole expression to a constant then.
type TargetPlan = {
  readonly expression: EvalBoolExpression
  readonly planningExpression: EvalBoolExpression
  readonly folded: boolean
}

const planTrue: EvalBoolExpression = {
  kind: 'certain',
  expression: { kind: 'boolean', type: 'pg_catalog.bool', value: true },
}

// What the server runs for an expression whose plan is left undecided by closed parts a target
// computes though they are not computed here: one that reads settings, which a target is given,
// or one whose computing built a text longer than the generator's JavaScript engine holds. The
// server computes each such part while it plans, after the parts it computes before it, so the
// target computes those and the part first, in that order, for their failures, and then runs the
// plan the server makes of what the part comes to: the expression is simplified again for each
// value the plan turns on, as it would be for that value. A part reached after anything but parts
// the target computes, and a plan undecided for anything else, leave it undecided.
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
): TargetPlan | null {
  const type =
    item.expression.kind === 'eval-scalar' ? irType(item.expression.expression) : 'pg_catalog.bool'
  if (type === null) return null
  if (foldsAsEvaluated(item.withFacts)) {
    const folded = literalsFirst(simplification, item.expression)
    const planningExpression =
      folded === null ? null : computedFirst([fit(folded, 'scalar')], planTrue)
    if (folded !== null && planningExpression !== null)
      return { expression: folded, planningExpression, folded: true }
  }
  const byOperand = plannedOperands(engine, item, simplification, facts, parsed)
  if (byOperand !== null) return byOperand
  // Each part whose state the plan turns on multiplies the plans, so an expression of many is left
  // undecided.
  const mostPlans = 16
  let plans = 0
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
        folded: simplified.outcome === 'simplified' && simplified.tree.kind === 'constant',
      }
    if (planned.kind === 'raises') {
      if (planned.failing === null) return null
      const expression = evaluatedExpression(planned, type)
      const planningExpression =
        type === 'pg_catalog.bool' ? expression : evaluatedExpression(planned, 'pg_catalog.bool')
      return { expression, planningExpression, folded: true }
    }
    // The executions, each after those that leave it maybe reached.
    const executions = simplified.evaluations.flatMap((evaluation) => [
      ...(evaluation.after ?? []).map(
        (node, index, after): Pick<Evaluation, 'node' | 'reached' | 'cause' | 'after'> =>
          index === 0
            ? { node, reached: 'certain' }
            : { node, reached: 'maybe', cause: 'database', after: after.slice(0, index) },
      ),
      evaluation,
    ])
    const refusal = executions.find((evaluation) => {
      const part = engine.refused(evaluation.node)
      return part !== null && !assumed.has(part.key)
    })
    if (refusal === undefined) return null
    const before = computedBefore(refusal)
    if (before === null) return null
    const part = engine.refused(refusal.node)!
    const plan = (supposed: Supposed, reads: Set<string>): TargetPlan | null => {
      if (++plans > mostPlans) return null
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
        : {
            expression,
            planningExpression,
            folded: Object.values(outcomes).every((outcome) => outcome.folded),
          }
    }
    const reads = new Set<string>()
    const otherwise = plan('value', reads)
    for (const key of reads) if (key !== part.key) read.add(key)
    if (!reads.has(part.key) || constructs(part.expression))
      return otherwise === null ? null : combine({ otherwise })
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
  return (
    plannedCalls(engine, item, simplification, facts, parsed, true) ??
    supposing(simplification, new Map(), new Set()) ??
    plannedCalls(engine, item, simplification, facts, parsed, false)
  )
}

// The plan of strict immutable builtins called with one another, made of a plan for each argument
// that is no such call. None can fail but text concatenation, for its result's size: whether the
// server computes a call while it plans or when it runs, it gives the same. The output function of
// an array or a composite always runs, unless what it reads is a constant NULL and so is its
// result; a row or a one-dimensional array is computed as its members are; and COALESCE of an
// argument and a constant is what the plan of the argument gives, or the constant. No argument of
// several may be a constant NULL, for which the server drops the call and never runs its other
// arguments. Null for any other expression.
function plannedCalls(
  engine: EvaluatorEngine,
  item: { readonly expression: EvalBoolExpression; readonly withFacts: EvalBoolExpression },
  simplification: Simplification,
  facts: SimplificationFacts,
  parsed: boolean,
  // Whether to plan only what reads an output function, where supposing states repeats the most.
  outputsOnly: boolean,
): TargetPlan | null {
  if (item.expression.kind !== 'eval-scalar' || item.withFacts.kind !== 'eval-scalar') return null
  const root = item.expression.expression
  type Operand = { readonly expression: EvalExpression; readonly withFacts: EvalExpression }
  const args: (Operand & { readonly beside: boolean })[] = []
  let outputs = false
  // Whether an argument has a plan of its own: its type has a typed NULL to stand in the branches a
  // plan never takes.
  const plannable = ({ expression }: Operand): boolean =>
    typedNull(irType(expression) ?? '') !== null
  // The expression over the arguments' plans, in the order the arguments are found. `beside` tells
  // whether another argument is dropped where this one is a constant NULL.
  const over = (
    { expression, withFacts }: Operand,
    beside: boolean,
    outermost = false,
  ): (() => EvalExpression) => {
    if (
      expression.kind === 'call' &&
      withFacts.kind === 'call' &&
      expression.operands.length === withFacts.operands.length &&
      strictImmutable(withFacts) &&
      (concatenatesText(withFacts) ||
        (outermost &&
          !rustCallCanFail(
            withFacts.call,
            withFacts.operands.map((operand) => irType(operand) ?? ''),
          )))
    ) {
      const several = beside || expression.operands.length > 1
      const operands = expression.operands.map((operand, index) =>
        over({ expression: operand, withFacts: withFacts.operands[index]! }, several),
      )
      return () => ({ ...expression, operands: operands.map((operand) => operand()) })
    }
    if (
      expression.kind === 'coalesce' &&
      withFacts.kind === 'coalesce' &&
      expression.operands.length === 2 &&
      withFacts.operands.length === 2 &&
      withFacts.operands[1]!.kind === 'certain' &&
      neverNull(withFacts.operands[1]!)
    ) {
      const [read, constant] = expression.operands
      const operand = over({ expression: read!, withFacts: withFacts.operands[0]! }, false)
      return () => ({ ...expression, operands: [operand(), constant!] })
    }
    if (
      !beside &&
      expression.kind === 'call' &&
      withFacts.kind === 'call' &&
      relabelsText(expression) &&
      relabelsText(withFacts)
    ) {
      const operand = over(
        { expression: expression.operands[0]!, withFacts: withFacts.operands[0]! },
        false,
      )
      return () => ({ ...expression, operands: [operand()] })
    }
    if (
      !beside &&
      ((expression.kind === 'array-to-text' && withFacts.kind === 'array-to-text') ||
        (expression.kind === 'composite-to-text' && withFacts.kind === 'composite-to-text'))
    ) {
      const found = args.length
      const operand = over({ expression: expression.operand, withFacts: withFacts.operand }, false)
      if (args.slice(found).every(plannable)) {
        outputs = true
        return () => ({ ...expression, operand: operand() })
      }
      args.length = found
    }
    if (
      !beside &&
      ((expression.kind === 'composite-constructor' &&
        withFacts.kind === 'composite-constructor' &&
        !withFacts.wholeRow &&
        withFacts.physical === undefined) ||
        (expression.kind === 'array-constructor' &&
          withFacts.kind === 'array-constructor' &&
          withFacts.arrayStorage === undefined &&
          !withFacts.multidimensional)) &&
      expression.operands.length === withFacts.operands.length
    ) {
      const operands = expression.operands.map((operand, index) =>
        over({ expression: operand, withFacts: withFacts.operands[index]! }, false),
      )
      return () => ({ ...expression, operands: operands.map((operand) => operand()) })
    }
    const at = args.push({ expression, withFacts, beside }) - 1
    return () => running[at]!
  }
  const running: EvalExpression[] = []
  const whole = over({ expression: root, withFacts: item.withFacts.expression }, false, true)
  if (outputs !== outputsOnly || args.some(({ expression }) => expression === root)) return null
  const leaves = args.map((argument) => ({
    expression: { kind: 'eval-scalar' as const, expression: argument.expression },
    withFacts: { kind: 'eval-scalar' as const, expression: argument.withFacts },
  }))
  const simplified = engine.simplifyAll(
    leaves.map((leaf) => leaf.withFacts),
    facts,
    'target',
    parsed,
  )
  const planning: IrNode[] = []
  let folded = true
  for (const [index, operand] of simplified.entries()) {
    if (parsed && operand.outcome === 'raises') return null
    const runs =
      operand.outcome === 'simplified' &&
      operand.tree.kind !== 'constant' &&
      operand.tree.kind !== 'unknown'
    if (args[index]!.beside && !runs && !neverNull(args[index]!.withFacts)) return null
    const type = irType(args[index]!.expression)
    if (type === null) return null
    const plan = operandPlan(engine, leaves[index]!, operand, facts, parsed, type)
    if (plan === null) return null
    running.push(fit(plan.expression, 'scalar') as EvalExpression)
    folded &&= plan.folded
    const computed = plan.folded ? plan.expression : plan.planningExpression
    const read = fit(computed, 'scalar')
    if (read.kind !== 'certain') planning.push(read)
  }
  const verdict: EvalBoolExpression = { kind: 'eval-scalar', expression: whole() }
  // Where the server computes every argument while it plans, evaluating them in order fails as
  // planning does: an output function fails for its result's size alone, as concatenation does.
  const first = folded ? verdict : computedFirst(planning, verdict)
  const planned = computedFirst(planning, planTrue)
  const expression = first === null ? null : literalsFirst(simplification, first)
  const planningExpression = planned === null ? null : literalsFirst(simplification, planned)
  return expression === null || planningExpression === null
    ? null
    : { expression, planningExpression, folded: folded && !outputs }
}

// Whether the expression makes a row or an array of its members, which is never NULL itself.
function constructs(expression: IrNode): boolean {
  const made = fit(expression, 'scalar')
  return (
    (made.kind === 'composite-constructor' && !made.wholeRow && made.physical === undefined) ||
    made.kind === 'array-constructor'
  )
}

// Whether the expression's form alone keeps it from being NULL.
function neverNull(expression: EvalExpression): boolean {
  if (expression.kind === 'certain')
    return 'value' in expression.expression && expression.expression.value !== null
  return expression.kind === 'coalesce' && expression.operands.some(neverNull)
}

// The function the call runs, an operator's own among them.
function calledFunction(node: Extract<EvalExpression, { kind: 'call' }>) {
  const item = node.call.signature === null ? null : builtinCallable(node.call.signature)
  return item?.kind === 'operator' ? builtinMetadata(item.implementation) : item
}

// Whether the call concatenates two texts, which fails for a result past the size of a value
// alone. Where it does and a later constant fails too, the later failure is given.
function concatenatesText(node: Extract<EvalExpression, { kind: 'call' }>): boolean {
  const called = calledFunction(node)
  return called?.kind === 'function' && called.schema === 'pg_catalog' && called.name === 'textcat'
}

// Whether the call only gives a text another collation.
function relabelsText(node: Extract<EvalExpression, { kind: 'call' }>): boolean {
  return (
    node.call.kind === 'cast' &&
    node.call.signature === null &&
    node.call.type === 'pg_catalog.text' &&
    node.operands.length === 1 &&
    irType(node.operands[0]!) === 'pg_catalog.text'
  )
}

// Whether the call is of a strict immutable builtin that returns one value.
function strictImmutable(node: Extract<EvalExpression, { kind: 'call' }>): boolean {
  const called = calledFunction(node)
  return (
    called?.kind === 'function' && called.volatility === 'i' && called.strict && !called.returnsSet
  )
}

// The plan of a conjunction or disjunction, made of a plan for each of its operands. The server
// simplifies the operands in order and stops at the first it folds to what decides the whole; the
// operands it leaves run in order, and a NULL it folded comes after them. So no plan is made for
// what each operand comes to. The literals the parser reads come before any operand. Null for any
// other expression, and where an operand has no plan.
function plannedOperands(
  engine: EvaluatorEngine,
  item: { readonly expression: EvalBoolExpression; readonly withFacts: EvalBoolExpression },
  simplification: Simplification,
  facts: SimplificationFacts,
  parsed: boolean,
): TargetPlan | null {
  const operation = logicOperands(item.withFacts)?.operation
  const leaves = operation === undefined ? null : logicLeaves(operation, item)
  if (operation === undefined || leaves === null) return null
  const neutral: EvalBoolExpression = {
    kind: 'certain',
    expression: { kind: 'boolean', type: 'pg_catalog.bool', value: operation === 'and' },
  }
  // What the server computes of the operands while it plans, in order; those it folds, and those
  // it leaves to run.
  const planning: EvalBoolExpression[] = []
  const folded: EvalBoolExpression[] = []
  const running: EvalBoolExpression[] = []
  const simplified = engine.simplifyAll(
    leaves.map((leaf) => leaf.withFacts),
    facts,
    'target',
    parsed,
  )
  for (const [index, operand] of simplified.entries()) {
    const leaf = leaves[index]!
    // A literal that fails to parse fails before the operands ahead of it are computed.
    if (parsed && operand.outcome === 'raises') return null
    const plan = operandPlan(engine, leaf, operand, facts, parsed)
    if (plan === null) return null
    if (plan.folded) {
      planning.push(plan.expression)
      folded.push(plan.expression)
      continue
    }
    running.push(plan.expression)
    if (plan.planningExpression.kind === 'certain') continue
    const computed = computedFirst([fit(plan.planningExpression, 'scalar')], neutral)
    if (computed === null) return null
    planning.push(computed)
  }
  const whole = (operands: readonly EvalBoolExpression[]): EvalBoolExpression =>
    operands.reduce((left, right) => ({
      kind: 'eval-boolean-logic',
      operation,
      operands: [left, right],
    }))
  const planTime = planning.length === 0 ? null : whole(planning)
  // The operands left run only where those folded do not decide the whole, whose value is untold
  // where one of them is.
  const guard = planTime === null ? null : (fit(planTime, 'scalar') as EvalExpression)
  const expression = literalsFirst(
    simplification,
    running.length === 0
      ? planTime!
      : guard === null
        ? whole(running)
        : {
            kind: 'eval-scalar',
            expression: {
              kind: 'case',
              type: 'pg_catalog.bool',
              branches: [
                {
                  when:
                    operation === 'or'
                      ? guard
                      : {
                          kind: 'boolean-logic',
                          type: 'pg_catalog.bool',
                          operation: 'not',
                          operands: [guard],
                        },
                  then: {
                    kind: 'certain',
                    expression: {
                      kind: 'boolean',
                      type: 'pg_catalog.bool',
                      value: operation === 'or',
                    },
                  },
                },
              ],
              otherwise: fit(whole([...running, ...folded]), 'scalar') as EvalExpression,
            },
          },
  )
  const planned = guard === null ? planTrue : computedFirst([guard], planTrue)
  const planningExpression = planned === null ? null : literalsFirst(simplification, planned)
  return expression === null || planningExpression === null
    ? null
    : { expression, planningExpression, folded: running.length === 0 }
}

// The plan of one operand, of the type given, as the server simplifies it on its own.
function operandPlan(
  engine: EvaluatorEngine,
  operand: { readonly expression: EvalBoolExpression; readonly withFacts: EvalBoolExpression },
  simplified: Simplification,
  facts: SimplificationFacts,
  parsed: boolean,
  type = 'pg_catalog.bool',
): TargetPlan | null {
  if (foldsAsEvaluated(operand.withFacts) || foldsToConstant(operand.withFacts, simplified))
    return { expression: operand.expression, planningExpression: planTrue, folded: true }
  const planned = plannedExpression(simplified, {
    withFacts: operand.withFacts,
    plain: operand.expression,
  })
  if (planned.kind === 'undecided')
    return computedByTarget(engine, operand, simplified, facts, 'target', parsed)
  if (planned.kind === 'raises')
    return planned.failing === null
      ? null
      : {
          expression: evaluatedExpression(planned, type),
          planningExpression: planTrue,
          folded: true,
        }
  return simplified.outcome === 'simplified' && simplified.tree.kind === 'constant'
    ? {
        expression: evaluatedExpression(planned, type),
        planningExpression: planTrue,
        folded: true,
      }
    : {
        expression: planned.expression,
        planningExpression: planned.planningExpression ?? planTrue,
        folded: false,
      }
}

// The operands of nested conjunctions, or of nested disjunctions, as the server reads them: one
// list. Null where the two bindings of the expression are not of one form.
function logicLeaves(
  operation: 'and' | 'or',
  item: { readonly expression: EvalBoolExpression; readonly withFacts: EvalBoolExpression },
): { expression: EvalBoolExpression; withFacts: EvalBoolExpression }[] | null {
  const plain = logicOperands(item.expression)
  const withFacts = logicOperands(item.withFacts)
  if (withFacts?.operation !== operation) return plain?.operation === operation ? null : [item]
  if (plain?.operation !== operation || plain.operands.length !== withFacts.operands.length)
    return null
  const leaves: { expression: EvalBoolExpression; withFacts: EvalBoolExpression }[] = []
  for (const [index, expression] of plain.operands.entries()) {
    const nested = logicLeaves(operation, { expression, withFacts: withFacts.operands[index]! })
    if (nested === null) return null
    leaves.push(...nested)
  }
  return leaves
}

// An expression evaluated after the literals not computed here, as the parser reads them.
function literalsFirst(
  simplification: Simplification,
  expression: EvalBoolExpression,
): EvalBoolExpression | null {
  const literals = simplification.evaluations
    .filter(({ node }) => node.kind === 'constant' && node.value.kind === 'literal')
    .map(({ node }) => closedBound(node))
  return literals.some((literal) => literal === null)
    ? null
    : computedFirst(literals as IrNode[], expression)
}

// Whether the server leaves a constant of the expression, computed as evaluating it does.
function foldsToConstant(expression: EvalBoolExpression, simplified: Simplification): boolean {
  return (
    simplified.outcome === 'simplified' &&
    simplified.tree.kind === 'constant' &&
    foldsAsEvaluated(expression, true)
  )
}

// Whether the server computes the whole expression while it plans as evaluating it does: strict
// immutable builtins called with constants and with one another, each computed after its
// arguments and NULL where one of them is. `constant` tells that the server is known to leave a
// constant of the expression, so that a cast of each element of an array is computed too.
function foldsAsEvaluated(expression: EvalBoolExpression, constant = false): boolean {
  const folds = (node: EvalExpression): boolean => {
    if (node.kind === 'certain' || parsedLiteral(node)) return true
    if (
      constant &&
      (node.kind === 'array-typmod' ||
        node.kind === 'array-coerce' ||
        node.kind === 'array-domain-coerce')
    )
      return folds(node.operand)
    return node.kind === 'call' && strictImmutable(node) && node.operands.every(folds)
  }
  return expression.kind === 'eval-scalar' && folds(expression.expression)
}

// The operands of a conjunction or disjunction.
function logicOperands(expression: EvalBoolExpression): {
  readonly operation: 'and' | 'or'
  readonly operands: readonly EvalBoolExpression[]
} | null {
  if (expression.kind === 'eval-boolean-logic' && expression.operation !== 'not')
    return { operation: expression.operation, operands: expression.operands }
  if (expression.kind !== 'eval-scalar') return null
  const logic = expression.expression
  return logic.kind === 'boolean-logic' && logic.operation !== 'not'
    ? {
        operation: logic.operation,
        operands: logic.operands.map((operand) => ({ kind: 'eval-scalar', expression: operand })),
      }
    : null
}

// The closed parts the server computes while it plans before an execution that leaves it maybe
// reached, in the order it computes them, where each is one whose value is not computed for the
// database's reason, which the target computes; none for an execution reached for certain, and
// null where anything else leaves it maybe reached.
function computedBefore(
  evaluation: Pick<Evaluation, 'reached' | 'cause' | 'after'>,
): IrNode[] | null {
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

import type { EvalBoolExpression, Wait } from './check-expressions.js'
import type {
  CollationFact,
  EvalExpression,
  FunctionRows,
  InputForm,
  OmittedNode,
  RowSet,
} from './eval-expressions.js'
import {
  domainElementDefinition,
  domainElementType,
  type DomainElementType,
  type ScalarType,
  type SqlCallableExpression,
  type SqlExpression,
  catalogScalarType,
} from './expressions.js'
import { bindCatalogValue, typeCollation, type CheckColumn } from './catalog-check-binder.js'
import {
  literalNullness,
  parsedLiteral,
  parsedLiterals,
  templateFields,
} from './parsed-literals.js'
import {
  builtinBtreeComparisonRows,
  builtinCallable,
  builtinCast,
  builtinRangeType,
  builtinTypeIO,
} from '../postgres/builtins/inventory.js'
import type {
  CompositeTypeGraph,
  DomainInfo,
  EnumInfo,
  FunctionInfo,
  NamespaceUsage,
  RangeCallInfo,
  RangeTypeInfo,
} from '../catalog/types.js'
import { anonymousRecordProfile, canRelabelAnonymousRecords } from './anonymous-records.js'
import { compositeProfile } from './composite-profiles.js'
import { multirangeTypeProfile, rangeTypeProfile } from './range-profiles.js'
import { splitQualifiedName } from '../catalog/qualified-name.js'
import {
  boundContainsVolatileOrSrf,
  eliminateRedundantSortKeys,
  flattenAndClauses,
  makeSortInputTarget,
  orderQualClauses,
  outputIsConstantInEc,
  plannedRowSetChildren,
  processWhereQuals,
  simplifiedReadsRow,
  substituteRowSet,
  type EquivalenceClass,
  type PlannedAggregation,
  type PlannedExpr,
  type PlannedFunctionRows,
  type PlannedRowSet,
  type PlannedRowSource,
} from './subquery-planner.js'
export type {
  PlannedAggregation,
  PlannedExpr,
  PlannedFunctionRows,
  PlannedRowSet,
  PlannedRowSource,
}
import {
  bodyParseFacts,
  bodyQuery,
  builtinRoutineFacts,
  executableByEveryone,
  routineSettings,
  type PlanCacheMode,
  activePath,
  pathSchema,
  routinePath,
  snapshotRoutineResolver,
  spelledTypeNames,
  typePath,
  withTypeSchemas,
  textOutputs,
  typeIo,
  userRoutineFacts,
  withParameterColumns,
  type RoutineFacts,
  type RoutineResolver,
  type SqlRoutine,
} from './sql-function-bodies.js'

// The expression PostgreSQL's planner executes in place of a bound one: its constant-folding pass
// replayed case by case over the binder's tree, in the order PostgreSQL visits the nodes and with
// its short-circuits. Where the pass would compute a new constant, the value is asked of an
// engine; where a decision needs something this tree or engine cannot supply, the node says so.

export type IrNode = EvalExpression | EvalBoolExpression

export { parsedLiteral }

// The bound nodes a simplified node stands for: its own, and those of every node the pass
// replaced by it.
export type Origins = readonly IrNode[]

// A node's type modifier and collation as exprTypmod and exprCollation report them; each is null
// where the bound tree does not establish it, which no comparison may take for a match.
export type NodeFacts = {
  readonly typmod: number | null
  readonly collation: CollationFact | null
}

// Why a constant's value is not computed: it depends on the database, its settings or the
// platform; or computing it is not supported here.
export type NotComputedReason = 'database' | 'unsupported'

export type ConstantValue =
  // A constant already written in the bound tree. Its nullness is null where the literal's form
  // is not read here.
  | { readonly kind: 'literal'; readonly literal: IrNode; readonly isNull: boolean | null }
  // A constant the pass makes itself: a boolean, or a typed NULL.
  | { readonly kind: 'made'; readonly isNull: boolean; readonly truth: boolean | null }
  // A value the engine computed.
  | { readonly kind: 'computed'; readonly value: ComputedValue }
  // PostgreSQL holds a constant here whose value is not computed; `present` where it is known to
  // be computed without failing and not to be NULL, `noFailure` where it is known only to be
  // computed without failing.
  | {
      readonly kind: 'not-computed'
      readonly reason: NotComputedReason
      readonly present?: true
      readonly noFailure?: true
    }

// A value the engine computed: whether it is NULL, a boolean's truth, and a closed bound
// expression that computes it, a literal where the engine writes the value as one.
export type ComputedValue = {
  readonly isNull: boolean
  readonly truth: boolean | null
  readonly expression: IrNode
}

export type UnknownReason =
  // The binder left the node unbound.
  | 'unbound'
  // The binder left the node to the database: what it is turns on a routine, a cast or a setting
  // of the deployment's.
  | 'deployment'
  // A bound node kind this pass has no case for.
  | 'unported-node'
  // A bound form that stands for something other than the node PostgreSQL's parser builds.
  | 'binder-form'
  // The bound tree does not record a type modifier, a collation or a node of the parser's that
  // the decision reads.
  | 'typmod-or-collation'
  // A catalog fact the decision reads is not available.
  | 'catalog-fact'
  // The function's planner support may rewrite the call, and that rewrite is not replayed.
  | 'support-function'
  // Whether a SQL function is expanded in place turns on the session's user holding EXECUTE.
  | 'execute-privilege'
  // A SQL function's body is parsed when the call is planned, under the session's search path.
  | 'search-path'
  // A type name in a SQL function's body is looked up in the session's temporary schema, which
  // the session may not have, first.
  | 'temporary-schema'
  // A schema a SQL function's body names is searched only where the session's current user may
  // use it.
  | 'schema-privilege'
  // The decision reads the value of a constant whose value is not computed.
  | 'constant-value'
  // The decision reads whether a child that cannot be told is a constant or which node it is.
  | 'undecided-child'
  // The decision reads a planner setting of the session.
  | 'planner-setting'

type SimplifiedNode =
  | {
      readonly kind: 'constant'
      readonly type: string | null
      readonly value: ConstantValue
      readonly origins: Origins
      // The node the pass executes to get this constant, where it executes one.
      readonly from?: Simplified
    }
  | {
      readonly kind: 'var'
      readonly type: string | null
      readonly name: string
      readonly origins: Origins
    }
  // A Param: a parameter of the statement, which a generic plan keeps as it is since it holds no
  // value to put in its place, or a value the subquery of an ANY or ALL sublink supplies to its
  // comparison.
  | {
      readonly kind: 'param'
      readonly type: string | null
      readonly name: string
      readonly origins: Origins
    }
  // The simple CASE's test value, where it did not fold to a constant, or an array element an
  // array cast converts.
  | { readonly kind: 'case-test'; readonly type: string | null; readonly origins: Origins }
  | {
      readonly kind: 'call'
      readonly type: string
      readonly call: SqlCallableExpression & { readonly signature: string }
      readonly operands: readonly Simplified[]
      readonly origins: Origins
      // For a routine of the deployment's, whether it is strict.
      readonly strict?: boolean
      // For a SQL function of the deployment's the server calls: its body, as its query runs.
      readonly called?: CalledBody
      // A strict call the planner replaces with a NULL constant where an argument, a constant
      // whose value only the database has, is NULL, and keeps otherwise. Either tree computes the
      // same values without executing anything while planning, so the call stands for both.
      readonly nullOrKept?: true
    }
  | {
      readonly kind: 'relabel'
      readonly type: string
      readonly operand: Simplified
      readonly origins: Origins
      // A RelabelType to the operand's own type, which the pass builds only where the modifier or
      // the collation it gives differs from the operand's, which is not told. Either way the
      // value and the node's modifier and collation are these.
      readonly unsure?: true
    }
  // A CoerceViaIO, with the output function of its operand's type and the input function of its
  // own.
  | {
      readonly kind: 'coerce-io'
      readonly type: string
      readonly operand: Simplified
      readonly output: string
      readonly input: string
      readonly origins: Origins
    }
  | {
      readonly kind: 'convert-row'
      readonly type: string
      readonly operand: Simplified
      readonly origins: Origins
      // The bound conversions between the operand and this one that the pass converts through
      // directly, outermost first.
      readonly through?: Origins
    }
  | {
      readonly kind: 'coerce-domain'
      readonly type: string
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'array-coerce'
      readonly type: string
      readonly operand: Simplified
      readonly element: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'bool'
      readonly type: 'pg_catalog.bool'
      readonly operation: 'and' | 'or' | 'not'
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'case'
      readonly type: string | null
      readonly arg: Simplified | null
      readonly branches: readonly { readonly condition: Simplified; readonly result: Simplified }[]
      readonly otherwise: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'coalesce'
      readonly type: string
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'minmax'
      readonly type: string
      readonly operation: 'greatest' | 'least'
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'null-test'
      readonly type: 'pg_catalog.bool'
      readonly negated: boolean
      // Whether the test reads a composite as a row; null where the operand's type is not known.
      readonly row: boolean | null
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'boolean-test'
      readonly type: 'pg_catalog.bool'
      readonly test: 'true' | 'false' | 'unknown'
      readonly negated: boolean
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'distinct'
      readonly type: 'pg_catalog.bool'
      readonly comparison: SqlCallableExpression & { readonly signature: string }
      readonly operands: readonly [Simplified, Simplified]
      readonly origins: Origins
    }
  | {
      readonly kind: 'nullif'
      readonly type: string
      readonly comparison: SqlCallableExpression & { readonly signature: string }
      readonly operands: readonly [Simplified, Simplified]
      readonly origins: Origins
    }
  | {
      readonly kind: 'scalar-array-op'
      readonly type: 'pg_catalog.bool'
      readonly comparison: SqlCallableExpression & { readonly signature: string }
      readonly any: boolean
      readonly operands: readonly [Simplified, Simplified]
      readonly origins: Origins
    }
  | {
      readonly kind: 'array'
      readonly type: string
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'row'
      readonly type: string
      readonly operands: readonly Simplified[]
      // Where the row holds a NULL for each dropped attribute the bound row leaves out, the
      // position of each bound field among the row's.
      readonly columns?: readonly number[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'subscript'
      readonly type: string
      readonly operand: Simplified
      readonly upper: readonly (Simplified | null)[]
      readonly lower: readonly (Simplified | null)[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'field'
      readonly type: string
      readonly index: number
      readonly operand: Simplified
      readonly origins: Origins
    }
  | {
      readonly kind: 'row-compare'
      readonly type: 'pg_catalog.bool'
      readonly left: readonly Simplified[]
      readonly right: readonly Simplified[]
      readonly origins: Origins
    }
  | {
      readonly kind: 'xml'
      readonly type: string
      readonly operands: readonly Simplified[]
      readonly origins: Origins
    }
  // A subquery: never a constant in this pass, and simplified on its own only when the planner
  // reaches it afterwards.
  | {
      readonly kind: 'sublink'
      readonly type: string
      readonly sublink: Extract<EvalExpression, { kind: 'sublink' }>
      readonly comparison: Simplified | null
      // The subquery's RowSet after PostgreSQL's subquery_planner rules have run on it.
      readonly plannedRows?: PlannedRowSet
      // A ROWCOMPARE the binding takes as correlated whose references to a query around it all
      // vanish in its own constant folding, which build_subplan then makes an initplan.
      readonly initPlan?: true
      readonly origins: Origins
    }
  | {
      readonly kind: 'unknown'
      readonly type: string | null
      readonly reason: UnknownReason
      readonly detail: string
      // Whether what is not told turns on the database or its session alone, or on something not
      // supported here.
      readonly cause: NotComputedReason
      // Where what is not told comes down to executions whose values are not computed for the
      // database's reason, and to nothing else: those executions.
      readonly waits?: readonly Simplified[]
      // What the database decides that the node itself names, where the binding named it: the
      // node's own value then comes down to those alone.
      readonly named?: readonly Wait[]
      readonly origins: Origins
    }

export type Simplified = SimplifiedNode & { readonly facts: NodeFacts }

// The body of a SQL function fmgr_sql runs at each call over its arguments: the body bound with
// parse facts over its parameter columns, and its query as the plan cache's generic plan plans it,
// each parameter a column the plan does not fold; or why the evaluator does not run the call.
export type CalledBody =
  | {
      readonly kind: 'run'
      readonly body: IrNode
      readonly plan: Simplification
      readonly parameters: readonly string[]
      // The function's SET clause entries the evaluator computes the body under.
      readonly settings: readonly string[]
      // The plan cache mode the plan is chosen under, null for the session's.
      readonly planCacheMode: PlanCacheMode | null
      // Where a custom plan, which folds the body over the arguments' values, may compute what
      // the generic plan's run does not, or in another order; 'maybe' where that is not told.
      readonly custom: readonly PlanHazard[] | 'maybe'
      // Under force_custom_plan, the pass each call's custom plan makes over the generic plan's
      // tree before its run; null where it is not modelled.
      readonly customPass: CustomPlan | null
    }
  | { readonly kind: 'refused'; readonly detail: string }

export type SimplifiedConstant = Extract<Simplified, { kind: 'constant' }>

// The error a failing execution yields: what the evaluator's result carries for a run-time
// error of the same condition, its SQLSTATE and the message the runtime gives it.
export type PlanningError = { readonly code: string; readonly message: string }

// What the engine says of a node the pass would execute to get its constant value.
export type EngineAnswer =
  | { readonly kind: 'value'; readonly value: ComputedValue }
  | { readonly kind: 'raises'; readonly error: PlanningError }
  | {
      readonly kind: 'not-computed'
      readonly reason: NotComputedReason
      // The value is computed without failing and is not NULL, though it is not told.
      readonly present?: true
      // The value is computed without failing, though neither it nor whether it is NULL is told.
      readonly noFailure?: true
    }

// Asked of a node whose operands are all constants, none of them left uncomputed: a node the pass
// executes, or a call that reads a constant the pass decides by. `settings` are the SET clause
// entries of the SQL functions whose bodies the node is computed in, outermost first, each
// applied over the settings before it.
export type ConstantEngine = (
  node: Simplified,
  settings?: readonly (readonly string[])[],
) => EngineAnswer

export const noEngine: ConstantEngine = () => ({ kind: 'not-computed', reason: 'unsupported' })

// One execution the pass performs while planning, in visiting order. `reached` is 'maybe' once
// an earlier node could have failed planning first: a node not told here, or an execution whose
// answer is not computed. `cause` then says whether every such earlier node turns on the
// database or its session alone.
export type Evaluation = {
  readonly node: Simplified
  readonly answer: EngineAnswer
  readonly reached: 'certain' | 'maybe'
  readonly cause?: NotComputedReason
  // Where the cause is the database's and each earlier node that leaves the node maybe reached is
  // an execution whose value is not computed for that reason: those executions.
  readonly after?: readonly Simplified[]
}

// The deployment's types a SQL body binds under.
export type PlanningCatalog = {
  readonly domains?: readonly DomainInfo[]
  readonly enums?: readonly EnumInfo[]
  readonly rangeTypes?: readonly RangeTypeInfo[]
  readonly compositeGraph?: CompositeTypeGraph
  // The deployment's routines, which a call names by identity.
  readonly functions?: readonly FunctionInfo[]
  // Whether a role holds EXECUTE on a routine PUBLIC may not execute: the given one, or the
  // session's current user for null; undefined where that is not told.
  readonly executable?: (identity: string, user: string | null) => boolean | undefined
}

export type SimplificationFacts = {
  // The planner support function a routine names, null for none, undefined where the fact is
  // not known.
  readonly support: (identity: string) => string | null | undefined
  // The pg_proc facts of a routine, undefined where they are not known.
  readonly routine: (identity: string) => RoutineFacts | undefined
  // A SQL function body's target bound with parse facts, its parameters the given columns; null
  // where the binder does not bind it.
  readonly bindBody: (
    target: unknown,
    columns: readonly CheckColumn[],
    context?: BodyContext,
  ) => { readonly expression: IrNode; readonly type: string | null } | null
  // Whether a role holds EXECUTE on a routine PUBLIC may not execute, as the catalog tells it.
  readonly executable?: PlanningCatalog['executable']
}

// Where a SQL function body is bound.
export type BodyContext = {
  // The schemas the search path keeps for a body parsed from text, which its names resolve
  // through; null where its names are resolved as the catalog's own routines resolve.
  readonly path?: readonly string[] | null
  // The role the body runs as, null for the session's current user.
  readonly user?: string | null
  // What current_schema gives where the body runs, null where the session decides it.
  readonly schema?: { readonly name: string | null } | null
  // The schemas of the database with the types each holds, which a type name the path resolves
  // is looked up in.
  readonly namespaces?: readonly NamespaceUsage[] | null
}

// The facts the builtin inventory holds, and a user catalog's routines by identity. A body binds
// under the catalog's types, and a call names a user routine where `resolve` finds one.
export function catalogSimplificationFacts(
  routines: ReadonlyMap<string, { readonly support: string | null } | FunctionInfo> = new Map(),
  catalog: PlanningCatalog & { readonly resolve?: RoutineResolver } = {},
): SimplificationFacts {
  return {
    ...(catalog.executable ? { executable: catalog.executable } : {}),
    support(identity) {
      const routine = routines.get(identity)
      if (routine) return routine.support
      const builtin = builtinCallable(identity)
      return builtin !== null && builtin.kind !== 'operator'
        ? (builtin.plannerSupport ?? null)
        : undefined
    },
    routine(identity) {
      const routine = routines.get(identity)
      if (routine === undefined) return builtinRoutineFacts(identity) ?? undefined
      return 'definition' in routine ? (userRoutineFacts(routine) ?? undefined) : undefined
    },
    bindBody(
      given,
      parameters,
      { path = null, user = null, schema = null, namespaces = null } = {},
    ) {
      // A parameter of a domain or an enum of the deployment's is told by its catalog identity.
      const named = (schema: string, name: string) => `${quotedName(schema)}.${quotedName(name)}`
      const columns = parameters.map((column) => {
        const owner =
          (catalog.domains ?? []).find(
            (domain) => named(domain.schema, domain.name) === column.typeName,
          ) ??
          (catalog.enums ?? []).find((item) => named(item.schema, item.name) === column.typeName)
        return owner?.oid === undefined ? column : { ...column, typeOid: owner.oid }
      })
      // The parser searches pg_catalog first, where the path does not put it later; the routines
      // a name resolves to are then the deployment's in the path's schemas.
      const routines = path === null ? null : routinePath(path)
      const resolve =
        routines === null
          ? catalog.resolve
          : snapshotRoutineResolver(catalog.functions ?? [], routines)
      // A type name the path resolves is looked up in the session's temporary schema first, and
      // in pg_catalog, where the path does not place them later. The parser takes the type of
      // that name in the first schema that holds one, which the name is then qualified by.
      const schemas = new Map<string, string>()
      if (path !== null)
        for (const name of spelledTypeNames(given).unqualified) {
          const found =
            namespaces === null ? null : typeSchema(name, typePath(path), namespaces, catalog)
          if (found === null) return null
          if (found === 'pg_temp')
            return {
              expression: {
                kind: 'uncertain',
                reason: 'context',
                waits: [{ kind: 'session-state', state: 'temporary-schema' }],
              },
              type: null,
            }
          if (found !== 'pg_catalog') schemas.set(name, found)
        }
      const target =
        schemas.size === 0 ? given : withTypeSchemas(given, (name) => schemas.get(name) ?? null)
      const bindTarget = (node: unknown) =>
        bindCatalogValue(
          node,
          columns,
          {
            domains: catalog.domains ?? [],
            enums: catalog.enums ?? [],
            rangeTypes: catalog.rangeTypes ?? [],
            ...(catalog.compositeGraph ? { compositeGraph: catalog.compositeGraph } : {}),
          },
          { parseFacts: true, user, schema, ...(resolve ? { routines: resolve } : {}) },
        )
      let bound = bindTarget(target)
      // The binder leaves a typed literal alone unbound; cast to its own type, the parser builds
      // the same constant.
      const literal = literalType(target)
      const name = literal === null ? null : pgCatalogTypeName(literal)
      if (bound.expression.kind === 'uncertain' && name !== null)
        bound = bindTarget({ TypeCast: { arg: target, typeName: name } })
      // A body left to the database for what it names is that, whatever runs it.
      if (
        bound.expression.kind === 'uncertain' &&
        bound.expression.reason === 'context' &&
        bound.expression.waits !== undefined &&
        bound.expression.waits.length > 0
      )
        return {
          expression: {
            ...bound.expression,
            // The same read of the session, met twice, is one thing the body waits on.
            waits: [
              ...new Map(
                bound.expression.waits.map((wait) => [JSON.stringify(wait), wait]),
              ).values(),
            ],
          },
          type: bound.type ?? null,
        }
      if (bound.expression.kind === 'uncertain') return null
      const expression = withCatalogTextCasts(bound.expression, columns, catalog.compositeGraph)
      return expression === null ? null : { expression, type: bound.type }
    },
  }
}

// The schema TypenameGetTypidExtended finds a type name of one name in along the path: the first
// that holds a type of that name, pg_temp where the session's temporary schema comes first, which
// may hold any type; null where no schema holds it, or where the type it finds is not one the
// binder takes: a builtin type pg_catalog holds, or a domain, an enum, a range, a multirange or a
// composite of the deployment's.
function typeSchema(
  name: string,
  path: readonly string[],
  namespaces: readonly NamespaceUsage[],
  catalog: PlanningCatalog,
): string | null {
  const builtin =
    builtinTypeIO(`pg_catalog.${name}`) ??
    builtinTypeIO(`pg_catalog."${name.replaceAll('"', '""')}"`)
  const named = (item: { readonly schema: string; readonly name: string }) => item.name === name
  const holders = new Set([
    ...(catalog.domains ?? []).filter(named).map((item) => item.schema),
    ...(catalog.enums ?? []).filter(named).map((item) => item.schema),
    ...(catalog.rangeTypes ?? []).filter(named).map((item) => item.schema),
    ...(catalog.rangeTypes ?? [])
      .filter((item) => item.multirangeName === name)
      .map((item) => item.multirangeSchema),
    ...(catalog.compositeGraph?.definitions ?? []).filter(named).map((item) => item.schema),
  ])
  for (const schema of path) {
    if (schema === 'pg_temp') return schema
    if (!namespaces.some((item) => item.name === schema && item.types.includes(name))) continue
    if (schema === 'pg_catalog') return builtin ? schema : null
    return holders.has(schema) ? schema : null
  }
  return null
}

// The collation a parameter of the type has: its type's, through arrays; a domain over a type
// without collations has none, and one over a type with them may declare its own, not told here.
function parameterCollation(type: string): CollationFact | null {
  if (type.startsWith('array:')) return parameterCollation(type.slice('array:'.length))
  const domain = domainElementDefinition(type)
  if (domain === null) return typeCollation(type)
  const base = parameterCollation(domain.base)
  return base?.form === 'none' ? base : null
}

// The type a parameter of a deployment's type the catalog names is, told by the argument passed
// to it: the argument's own type, or the base type of a domain the parser relabels to it.
function declaredDeploymentType(declared: string, actual: string | null): string | null {
  for (let type = actual; type !== null;) {
    if (deploymentTypeName(type)?.name === declared) return type
    type = domainElementDefinition(type)?.base ?? null
  }
  return null
}

// The catalog's description of the type a cast from the given type starts at: a domain is read
// as its base type, an array as the array type of its element's; undefined for a builtin type and
// null for a type the catalog does not describe.
function castSource(
  type: string,
  graph: CompositeTypeGraph | undefined,
): CompositeTypeGraph['definitions'][number] | null | undefined {
  const domain = domainElementDefinition(type)
  if (domain !== null) return castSource(domain.base, graph)
  if (type.startsWith('array:')) {
    const element = castSource(type.slice('array:'.length), graph)
    if (element === undefined || element === null) return element
    return graph?.definitions.find((item) => item.identity === element.array) ?? null
  }
  const named = deploymentTypeName(type)
  if (named === null) return undefined
  const match = /^("(?:[^"]|"")*"|[^."]+)\.("(?:[^"]|"")*"|[^."]+)$/u.exec(named.name)
  if (match === null) return null
  const unquote = (part: string) =>
    part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part
  const [schema, name] = [unquote(match[1]!), unquote(match[2]!)]
  return graph?.definitions.find((item) => item.schema === schema && item.name === name) ?? null
}

// A SQL body as the parser binds it where a parameter of a type of the deployment's is converted
// to text: pg_cast's row for the type, which the binder does not read, decides the conversion. A
// conversion through the type's output function stands where there is no row or the row converts
// through I/O; a row naming a function is a call of it; any other row, or a type the catalog does
// not describe, leaves the body not bound.
function withCatalogTextCasts(
  body: IrNode,
  columns: readonly CheckColumn[],
  graph: CompositeTypeGraph | undefined,
): IrNode | null {
  const parameters = new Set(columns.map((column) => column.name))
  let refused = false
  // A node shared between places in the tree, such as a test value a CASE records as written,
  // stays one node.
  const rewritten = new Map<object, unknown>()
  const rewrite = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') return value
    const known = rewritten.get(value)
    if (known !== undefined) return known
    const result = rewriteNode(value)
    rewritten.set(value, result)
    return result
  }
  const rewriteNode = (value: object): unknown => {
    if (Array.isArray(value)) {
      const items = value.map(rewrite)
      return items.every((item, index) => item === value[index]) ? value : items
    }
    const node = value as Record<string, unknown>
    const operand = node['operand'] as IrNode | undefined
    if (
      typeof node['kind'] === 'string' &&
      textOutputs.has(node['kind']) &&
      operand?.kind === 'input' &&
      parameters.has(operand.name)
    ) {
      const definition = castSource(operand.nominalType ?? operand.type, graph)
      if (definition !== undefined) {
        const cast = definition === null ? undefined : definition.textCast
        if (cast === undefined) refused = true
        else if (cast !== null && cast.method === 'f' && cast.function !== null)
          return {
            kind: 'call',
            call: { kind: 'function', signature: cast.function, type: 'pg_catalog.text' },
            operands: [operand],
          }
        else if (cast !== null && cast.method !== 'i') refused = true
      }
    }
    const entries = Object.entries(node).map(([key, item]) => [key, rewrite(item)] as const)
    return entries.every(([key, item]) => item === node[key]) ? node : Object.fromEntries(entries)
  }
  const result = rewrite(body) as IrNode
  return refused ? null : result
}

// The type make_const gives a literal that has one: an integer that fits in int4 is one, a wider
// one an int8 where it fits, any other number a numeric, and a boolean a bool.
function literalType(node: unknown): string | null {
  const constant =
    node !== null && typeof node === 'object' && 'A_Const' in node
      ? (node as { A_Const: Record<string, unknown> }).A_Const
      : null
  if (constant === null) return null
  if (constant['ival'] !== undefined) return 'pg_catalog.int4'
  if (constant['boolval'] !== undefined) return 'pg_catalog.bool'
  const float = (constant['fval'] as { fval?: unknown } | undefined)?.fval
  if (typeof float !== 'string') return null
  if (!/^-?\d+$/u.test(float)) return 'pg_catalog."numeric"'
  const value = BigInt(float)
  return value >= -(2n ** 63n) && value < 2n ** 63n ? 'pg_catalog.int8' : 'pg_catalog."numeric"'
}

// A scalar pg_catalog type as the parser's type name.
export function pgCatalogTypeName(type: string): unknown {
  const match = /^pg_catalog\.(?:"([^"]+)"|([a-z_0-9]+))$/u.exec(type)
  if (match === null) return null
  return {
    names: ['pg_catalog', match[1] ?? match[2]!].map((sval) => ({ String: { sval } })),
    typemod: -1,
  }
}

export type Simplification =
  | {
      readonly outcome: 'simplified'
      readonly tree: Simplified
      readonly evaluations: readonly Evaluation[]
      // Subqueries that survive, each planned afterwards, where it may fail on its own.
      readonly sublinks: readonly Simplified[]
      // The nodes not told for a reason of their own, which the nodes above them carry on.
      readonly untold: readonly { readonly reason: UnknownReason; readonly detail: string }[]
    }
  | {
      readonly outcome: 'raises'
      readonly error: PlanningError
      readonly evaluations: readonly Evaluation[]
    }

const supportFunction = (name: string): string =>
  `function:${JSON.stringify(['pg_catalog', name])}(pg_catalog.internal)`

// The builtin support functions that answer a request to simplify a call, each with its port.
type SupportPort = 'numeric' | 'varchar' | 'varbit' | 'time' | 'timestamp' | 'interval' | 'range'
const simplifyingSupport = new Map<string, readonly [SupportPort, 'range-first' | 'range-last']>([
  [supportFunction('numeric_support'), ['numeric', 'range-first']],
  [supportFunction('varchar_support'), ['varchar', 'range-first']],
  [supportFunction('varbit_support'), ['varbit', 'range-first']],
  [supportFunction('time_support'), ['time', 'range-first']],
  [supportFunction('timestamp_support'), ['timestamp', 'range-first']],
  [supportFunction('interval_support'), ['interval', 'range-first']],
  [supportFunction('range_contains_elem_support'), ['range', 'range-first']],
  [supportFunction('elem_contained_by_range_support'), ['range', 'range-last']],
])

// The builtin support functions whose source answers no request to simplify a call: they handle
// selectivity, index conditions, row estimates, window monotonicity or in-place modification.
const otherSupport: ReadonlySet<string> = new Set(
  [
    'textlike_support',
    'texticlike_support',
    'textregexeq_support',
    'texticregexeq_support',
    'text_starts_with_support',
    'network_subset_support',
    'generate_series_int4_support',
    'generate_series_int8_support',
    'generate_series_numeric_support',
    'generate_series_timestamp_support',
    'int8inc_support',
    'window_row_number_support',
    'window_rank_support',
    'window_dense_rank_support',
    'window_percent_rank_support',
    'window_cume_dist_support',
    'window_ntile_support',
    'array_unnest_support',
    'array_subscript_handler_support',
    'array_append_support',
    'array_prepend_support',
  ].map(supportFunction),
)

// What this pass knows of a builtin planner support function: that it answers a request to
// simplify a call, ported here; that it answers none; or nothing.
export function plannerSupportHandling(identity: string): 'simplifies' | 'other' | null {
  if (simplifyingSupport.has(identity)) return 'simplifies'
  return otherSupport.has(identity) ? 'other' : null
}

// The B-tree operator a constant range's bound is compared with, for each strategy.
export function rangeBoundOperators(range: string): Readonly<Record<1 | 2 | 4 | 5, string | null>> {
  const metadata = builtinRangeType(range)
  const member = (strategy: 1 | 2 | 4 | 5) =>
    metadata === null ? null : rangeBoundOperator(metadata.comparator, metadata.subtype, strategy)
  return { 1: member(1), 2: member(2), 4: member(4), 5: member(5) }
}

const booleanEqual = 'operator:["pg_catalog","="](pg_catalog.bool,pg_catalog.bool)'
const booleanNotEqual = 'operator:["pg_catalog","<>"](pg_catalog.bool,pg_catalog.bool)'
// Whether an operator is rewritten as its boolean operand where the other is a constant.
export const isBooleanEquality = (signature: string): boolean =>
  signature === booleanEqual || signature === booleanNotEqual
const bool = 'pg_catalog.bool'
const int4 = 'pg_catalog.int4'
const int8 = 'pg_catalog.int8'

// A domain's base type, through every domain it is over; any other type itself.
function baseType(type: string): string {
  const domain = domainElementDefinition(type)
  return domain ? baseType(domain.base) : type
}

// The identity a call of a range type's constructor is known by, in the inventory's form.
export function capturedSignature(callable: RangeCallInfo): string {
  return `function:${JSON.stringify([callable.schema, callable.name])}(${callable.args.join(',')})`
}

// A composite attribute's collation as the catalog names it, schema and name each quoted where
// quote_ident quotes them; none for an attribute without one.
function attributeCollation(collation: string | null): CollationFact | null {
  if (collation === null) return noCollation
  const parts = /^("(?:[^"]|"")*"|[^."]+)\.("(?:[^"]|"")*"|[^."]+)$/u.exec(collation)
  return parts
    ? {
        form: 'named',
        names: [parts[1]!, parts[2]!].map((part) =>
          part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part,
        ),
      }
    : null
}

// The parameter types coerce_type passes an argument of a concrete type through as it is, without
// a node: the polymorphic ones, record for a row type and record[] for an array of one. A domain's
// value is relabelled to its base type, and the anycompatible family coerces each argument to the
// common type.
const asWrittenPolymorphic: ReadonlySet<string> = new Set(
  [
    '"any"',
    'anyelement',
    'anynonarray',
    'anyarray',
    'anyenum',
    'anyrange',
    'anymultirange',
    'record',
    '_record',
  ].map((name) => `pg_catalog.${name}`),
)

// The distinct column inputs a bound element conversion reads, which stand for the element.
function elementInputs(node: unknown, found: IrNode[] = []): IrNode[] {
  if (node === null || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const item of node) elementInputs(item, found)
    return found
  }
  const record = node as { kind?: unknown }
  if (record.kind === 'input') {
    if (!found.includes(node as IrNode)) found.push(node as IrNode)
    return found
  }
  for (const [key, value] of Object.entries(node))
    if (!templateFields.has(key)) elementInputs(value, found)
  return found
}

// The polymorphic parameter types an argument of a domain type resolves to as that domain, and
// those it resolves to as the domain's base type.
const elementPolymorphic: ReadonlySet<string> = new Set(
  ['"any"', 'anyelement', 'anynonarray', 'anyenum'].map((name) => `pg_catalog.${name}`),
)
const containerPolymorphic: ReadonlySet<string> = new Set(
  ['anyarray', 'anyrange', 'anymultirange'].map((name) => `pg_catalog.${name}`),
)

// The parameter types coerce_type converts each argument of to the type common to all of them.
const compatiblePolymorphic: ReadonlySet<string> = new Set(
  [
    'anycompatible',
    'anycompatiblearray',
    'anycompatiblenonarray',
    'anycompatiblerange',
    'anycompatiblemultirange',
  ].map((name) => `pg_catalog.${name}`),
)

// An int4 Const the parser builds, as a length coercion's modifier argument.
function integerConstant(value: number): Simplified {
  return {
    kind: 'constant',
    type: int4,
    value: {
      kind: 'literal',
      literal: {
        kind: 'certain',
        expression: { kind: 'integer', type: int4, value: String(value) },
      },
      isNull: false,
    },
    origins: [],
    facts: plainFacts,
  }
}

// The node under the wrappers that are no node of PostgreSQL's.
function unwrapped(node: IrNode): IrNode {
  return node.kind === 'eval-scalar' || node.kind === 'check' ? unwrapped(node.expression) : node
}

// exprType of a bound node as the parser built it, where a consumer coerces it: a column of a
// domain type, and a cast to a domain, have the domain.
function parsedTypeOf(node: IrNode): string | null {
  const above = ('omitted' in node ? (node.omitted ?? []) : []).at(-1)
  if (above?.form === 'domain') return above.domain
  if (above?.form === 'unknown') return null
  switch (node.kind) {
    case 'eval-scalar':
    case 'check':
      return parsedTypeOf(node.expression)
    case 'input':
      return node.nominalType ?? node.type
    case 'domain-cast':
      return domainElementType(node, node.type as Exclude<ScalarType, DomainElementType>)
    case 'call':
      return node.parsed?.form === 'none' ? parsedTypeOf(node.operands[0]!) : irType(node)
    default:
      return irType(node)
  }
}

const noCollation: CollationFact = { form: 'none' }

// The facts parse analysis saw for a node that now stands where another was parsed: an argument
// in place of the parameter of an expanded SQL body.
const parsedFacts = new WeakMap<Simplified, NodeFacts>()

const polymorphicTypes: ReadonlySet<string> = new Set(
  [
    'anyelement',
    'anyarray',
    'anynonarray',
    'anyenum',
    'anyrange',
    'anymultirange',
    'anycompatible',
    'anycompatiblearray',
    'anycompatiblenonarray',
    'anycompatiblerange',
    'anycompatiblemultirange',
  ].map((name) => `pg_catalog.${name}`),
)

// A collation as a column's flags name it to the binder: only the default and C collations.
function collationFlags(
  collation: CollationFact,
): Pick<CheckColumn, 'collationIsC' | 'collationIsDefault'> | null {
  if (collation.form === 'none') return { collationIsC: false, collationIsDefault: true }
  if (collation.form !== 'named' || collation.names.length !== 2) return null
  if (collation.names[0] !== 'pg_catalog') return null
  if (collation.names[1] === 'default') return { collationIsC: false, collationIsDefault: true }
  if (collation.names[1] === 'C') return { collationIsC: true, collationIsDefault: false }
  return null
}

// exprCollation of a bound node as the parser built it, where its facts establish it.
function parsedCollation(node: IrNode): CollationFact | null {
  const above = ('omitted' in node ? (node.omitted ?? []) : []).at(-1)
  if (above !== undefined)
    switch (above.form) {
      case 'collate':
      case 'relabel':
        return above.collation
      case 'domain':
        return above.collation ?? fixedCollation(above.domain)
      case 'unknown':
        return null
    }
  switch (node.kind) {
    case 'call':
      if (node.parsed?.form === 'none') return parsedCollation(node.operands[0]!)
      if (node.parsed?.form === 'relabel') return node.parsed.collation
      return node.facts?.collation ?? fixedCollation(node.call.type)
    case 'certain':
      return 'untyped' in node && node.untyped ? noCollation : typeCollation(node.expression.type)
    case 'input':
      return node.facts?.collation ?? null
    default: {
      // The collation parse analysis gave a node that records it, such as a CASE.
      const recorded = (node as { readonly parsedCollation?: CollationFact }).parsedCollation
      if (recorded !== undefined) return recorded
      // A conversion to text is a CoerceViaIO or a call over its operand alone: the operand's
      // collation where it has one, and text's own where its type has none.
      if (node.kind.endsWith('-to-text') && 'operand' in node) {
        const operand = node.operand as IrNode
        const own = collatable(irType(operand))
        if (own === false) return typeCollation(irType(node))
        return own === true ? parsedCollation(operand) : null
      }
      return fixedCollation(irType(node))
    }
  }
}
const plainFacts: NodeFacts = { typmod: -1, collation: noCollation }

// The reasons a node is not told that turn on the session or the database alone, and those that
// carry over what is not told beneath the node.
const sessionReasons: ReadonlySet<UnknownReason> = new Set([
  'deployment',
  'execute-privilege',
  'search-path',
  'temporary-schema',
  'schema-privilege',
  'planner-setting',
])
const inheritedReasons: ReadonlySet<UnknownReason> = new Set(['constant-value', 'undecided-child'])
// The reasons that are a state of the session the node waits on, which the node itself names.
export const sessionStateReasons: ReadonlySet<UnknownReason> = new Set([
  'search-path',
  'temporary-schema',
  'schema-privilege',
])

// Why a node is not told or a constant not computed; the executions whose values, not computed
// for the database's reason, it comes down to, null where it comes down to anything else; and
// whether it leaves a later execution maybe reached, which a value computed without failing does
// not.
type Cause = {
  readonly reason: NotComputedReason
  readonly waits: readonly Simplified[] | null
  readonly leavesMaybe: boolean
}

// The executions the causes come down to, null where one comes down to something else.
function causeWaits(causes: readonly Cause[]): Simplified[] | null {
  const waits: Simplified[] = []
  for (const cause of causes) {
    if (cause.waits === null) return null
    waits.push(...cause.waits)
  }
  return waits
}
const unknownFacts: NodeFacts = { typmod: null, collation: null }

class PlanningFailed extends Error {
  constructor(readonly failure: PlanningError) {
    super('planning failed')
  }
}

type Three = 'yes' | 'no' | 'maybe'

type CallOutcome =
  | { readonly kind: 'replaced'; readonly node: Simplified }
  | { readonly kind: 'kept'; readonly nullOrKept?: true; readonly called?: CalledBody }
  | {
      readonly kind: 'undecided'
      readonly reason: UnknownReason
      readonly detail: string
      // What the database decides that the call's value comes down to, where it is named.
      readonly named?: readonly Wait[]
    }

type Source =
  | { readonly kind: 'ir'; readonly node: IrNode }
  | { readonly kind: 'done'; readonly node: Simplified }

const literalKinds = new Set<SqlExpression['kind']>([
  'boolean',
  'text',
  'refcursor',
  'name',
  'internal-char',
  'bytea',
  'bit',
  'point',
  'line',
  'lseg',
  'money',
  'tsvector',
  'tsquery',
  'aclitem',
  'xid',
  'cid',
  'pg_lsn',
  'tid',
  'xid8',
  'snapshot',
  'multirange',
  'range',
  'oid',
  'polygon',
  'path',
  'circle',
  'box',
  'uuid',
  'json',
  'jsonb',
  'jsonpath',
  'xml',
  'temporal',
  'enum',
  'integer',
  'network',
  'mac',
  'decimal',
  'float',
  'array',
  'temporal-storage',
  'geometry-storage',
  'system-storage',
  'snapshot-storage',
])

export function constantKnown(
  constant: SimplifiedConstant,
): { readonly isNull: boolean; readonly truth: boolean | null } | null {
  const value = constant.value
  switch (value.kind) {
    case 'made':
      return { isNull: value.isNull, truth: value.truth }
    case 'computed':
      return { isNull: value.value.isNull, truth: value.value.truth }
    case 'literal': {
      if (value.isNull === null) return null
      const literal = value.literal
      const truth =
        !value.isNull && literal.kind === 'certain' && literal.expression.kind === 'boolean'
          ? literal.expression.value
          : null
      return { isNull: value.isNull, truth }
    }
    case 'not-computed':
      return value.present ? { isNull: false, truth: null } : null
  }
}

// The integer a constant holds, where it is written as one; null otherwise.
function constantInteger(constant: SimplifiedConstant): number | null {
  const value = constant.value
  const written =
    value.kind === 'computed'
      ? value.value.expression
      : value.kind === 'literal'
        ? value.literal
        : null
  const expression = written?.kind === 'certain' ? written.expression : null
  return expression?.kind === 'integer' && expression.value !== null
    ? Number(expression.value)
    : null
}

function withOrigins(node: Simplified, more: Origins): Simplified {
  if (more.length === 0) return node
  const copy = { ...node, origins: [...more, ...node.origins] } as Simplified
  // The node stands for the same part of a custom plan.
  const dropped = droppedParts.get(node)
  if (dropped !== undefined) droppedParts.set(copy, dropped)
  if (rowTestExpansions.has(node)) rowTestExpansions.add(copy)
  const expanded = expandedCalls.get(node)
  if (expanded !== undefined) expandedCalls.set(copy, expanded)
  return copy
}

// type_is_rowtype: a composite or record type, or a domain over a composite.
function isRowType(type: string | null): boolean | null {
  if (type === null) return null
  const domain = domainElementDefinition(type)
  if (domain) return isRowType(domain.base)
  if (type.startsWith('domain:')) return null
  return type.startsWith('composite:') || type.startsWith('anonymous-record:')
}

// Whether values of the type carry a collation; null where that is not known. A domain over a
// type without one has none; a domain over one that has one may declare its own.
function collatable(type: string | null): boolean | null {
  if (type === null) return null
  if (type.startsWith('array:')) return collatable(type.slice('array:'.length))
  const domain = domainElementDefinition(type)
  if (domain) return collatable(domain.base) === false ? false : null
  const collation = typeCollation(type)
  return collation === null ? null : collation.form !== 'none'
}

// exprCollation of a node of the type, where the type alone decides it.
function fixedCollation(type: string | null): CollationFact | null {
  return collatable(type) === false ? noCollation : null
}

// The collation parse analysis gives a node over these children: none for a type without one;
// otherwise the one its collatable children share, or the type's own where none of them has one.
// Children that disagree, or one whose collation is not known, leave it not known: which one wins
// depends on how each was derived, which the simplified tree does not keep.
function bubbledCollation(
  type: string | null,
  children: readonly Simplified[],
): CollationFact | null {
  const own = collatable(type)
  if (own === false) return noCollation
  if (own === null) return null
  let found: CollationFact | null = null
  for (const child of children) {
    // An array cast's element placeholder carries no collation (coercions do not care).
    if (child.kind === 'case-test' && child.facts.collation?.form === 'none') continue
    const collation = (parsedFacts.get(child) ?? child.facts).collation
    if (collation === null) return null
    if (collation.form === 'none') {
      if (collatable(child.type) !== false) return null
      continue
    }
    if (found === null) found = collation
    else if (sameCollation(found, collation) !== true) return null
  }
  return found ?? typeCollation(type)
}

// exprTypmod of a CASE, COALESCE, GREATEST or LEAST and an array constructor: the modifier every
// alternative shares when each has the node's type, otherwise none.
function sharedTypmod(type: string | null, alternatives: readonly Simplified[]): number | null {
  if (alternatives.length === 0) return -1
  let typmod: number | null = null
  for (const [index, alternative] of alternatives.entries()) {
    if (alternative.type === null || type === null) return null
    if (alternative.type !== type) return -1
    const own = alternative.facts.typmod
    if (own === null) return null
    if (index === 0) {
      if (own < 0) return -1
      typmod = own
    } else if (own !== typmod) return -1
  }
  return typmod
}

// The type a bound node yields.
export function irType(node: IrNode): string | null {
  switch (node.kind) {
    case 'certain':
      return 'untyped' in node && node.untyped ? 'pg_catalog.unknown' : node.expression.type
    case 'call':
      return node.call.type
    case 'check':
    case 'eval-boolean-logic':
    case 'eval-case':
    case 'eval-test':
      return bool
    case 'eval-scalar':
      return irType(node.expression)
    case 'uncertain':
      return 'type' in node ? node.type : bool
    default:
      return 'type' in node ? (node.type as string) : null
  }
}

type Routine = { readonly identity: string; readonly metadata: RoutineFacts }

// What a bound SQL body whose whole value the database decides names, or null for another body.
function databaseBody(body: IrNode): readonly Wait[] | null {
  const value = body.kind === 'eval-scalar' ? body.expression : body
  return value.kind === 'uncertain' &&
    'reason' in value &&
    value.reason === 'context' &&
    'waits' in value &&
    value.waits !== undefined &&
    value.waits.length > 0
    ? value.waits
    : null
}

// A Const the server holds whose value only the database has: no execution computes it.
function heldConstant(node: Simplified): boolean {
  const held = node.origins[0]
  return (
    node.kind === 'constant' &&
    node.value.kind === 'not-computed' &&
    node.from === undefined &&
    held?.kind === 'uncertain' &&
    'literal' in held &&
    held.literal === true
  )
}

// The call a kept outcome leaves, marked where it may instead be a NULL constant.
function keptCall(outcome: CallOutcome, call: Simplified): Simplified {
  return outcome.kind === 'kept' && outcome.nullOrKept && call.kind === 'call'
    ? { ...call, nullOrKept: true }
    : call
}

// The function a call executes: an operator's implementation, or the function itself, a builtin
// or a routine of the catalog the facts hold.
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

function routineOf(signature: string, facts: SimplificationFacts): Routine | null {
  let identity = signature
  // A signature no builtin has is a routine of the catalog.
  const builtin = builtinCallable(signature)
  if (builtin?.kind === 'operator') identity = builtin.implementation
  else if (builtin !== null && builtin.kind !== 'function') return null
  const metadata = facts.routine(identity)
  return metadata === undefined ? null : { identity, metadata }
}

function negatorOf(signature: string): string | null | undefined {
  const metadata = builtinCallable(signature)
  return metadata?.kind === 'operator' ? metadata.negator : undefined
}

// Whether two collations are the same catalog row. A collation is known by one name, so two
// different names are two rows; anything less than that is not told.
function sameCollation(left: CollationFact, right: CollationFact): boolean | null {
  if (left.form === 'none' || right.form === 'none') return left.form === right.form
  if (left.form === 'named' && right.form === 'named') {
    if (
      left.names.length === right.names.length &&
      left.names.every((n, i) => n === right.names[i])
    )
      return true
    // A collation is one row per schema and name, so two qualified names in different schemas
    // are two rows; an unqualified name may reach either.
    if (left.names.length === 2 && right.names.length === 2) return false
    return left.names.at(-1) === right.names.at(-1) ? null : false
  }
  if (left.form === 'oid' && right.form === 'oid') return left.oid === right.oid
  if (left.form === 'column' && right.form === 'column' && left.column === right.column) return true
  // The binder names the database's default and the C collation, and gives a collation by OID only
  // where the catalog says it is neither.
  const builtin = (fact: CollationFact): boolean =>
    fact.form === 'named' &&
    fact.names.length === 2 &&
    fact.names[0] === 'pg_catalog' &&
    (fact.names[1] === 'default' || fact.names[1] === 'C')
  if ((left.form === 'oid' && builtin(right)) || (right.form === 'oid' && builtin(left)))
    return false
  return null
}

// The IR type the parser's node has where the bound tree has a cast the parser did not build.
function parsedType(node: IrNode): string | null {
  return node.kind === 'call' && node.parsed?.form === 'none'
    ? parsedType(node.operands[0]!)
    : irType(node)
}

// The COLLATE nodes topmost above a bound node, which a coercion of it moves or drops.
function topCollates(node: IrNode): number {
  const omitted = 'omitted' in node ? (node.omitted ?? []) : []
  let count = 0
  while (count < omitted.length && omitted[omitted.length - 1 - count]!.form === 'collate') count++
  return count
}

// contain_volatile_functions and contain_mutable_functions over a simplified tree, for the node
// kinds whose functions this tree names; 'maybe' where a node cannot be told. A subscript, a field
// selection and an XML node name no function of their own; an array cast's element conversion is
// one of its children.
function containsFunctions(
  node: Simplified,
  volatilities: ReadonlySet<string>,
  facts: SimplificationFacts,
): Three {
  const routines: string[] = []
  switch (node.kind) {
    case 'unknown':
      return 'maybe'
    case 'call':
      routines.push(node.call.signature)
      break
    case 'distinct':
    case 'nullif':
    case 'scalar-array-op':
      routines.push(node.comparison.signature)
      break
    case 'coerce-io':
      routines.push(node.output, node.input)
      break
    case 'sublink':
    case 'row-compare':
      return 'maybe'
  }
  let result: Three = 'no'
  for (const signature of routines) {
    const routine = routineOf(signature, facts)
    if (routine === null) result = 'maybe'
    else if (volatilities.has(routine.metadata.volatility)) return 'yes'
  }
  for (const child of simplifiedChildren(node)) {
    if (child === null) continue
    const inner = containsFunctions(child, volatilities, facts)
    if (inner === 'yes') return 'yes'
    if (inner === 'maybe') result = 'maybe'
  }
  return result
}

// What eval_const_expressions makes of a node of a SQL function's generic plan when the
// parameters are constants, as a custom plan simplifies the query: a constant it computes while
// planning, a node the query computes as it runs, or not told.
type Stage = 'plan' | 'run' | 'maybe'

// The parts of a generic plan's tree that the generic planner dropped, as it does with the other
// fields of a row constructor a field selection or a NULL test reads where a field is not a
// constant, and that a custom plan computes while it simplifies the row's fields.
const droppedParts = new WeakMap<Simplified, readonly Simplified[]>()
// A test of a row constructor for NULL the generic planner replaced with the tests of its fields
// it does not decide, where a custom plan computes every field into a constant row first and
// keeps the test over that row for the query's run.
const rowTestExpansions = new WeakSet<Simplified>()
// A call of a SQL function of the deployment's the planner expanded in place: an immutable one
// over constants alone is executed instead, as fmgr_sql runs it, so a custom plan runs the
// function's own query through its own plans.
const expandedCalls = new WeakMap<
  Simplified,
  { readonly immutable: boolean; readonly called: () => CallOutcome }
>()

// A part of a SQL function's query, with the parts within it a custom plan computes while it is
// planned.
export type PlanPart = { readonly node: Simplified; readonly early: readonly Simplified[] }

// A part a custom plan computes while it is planned, where the generic plan's run over the same
// arguments may compute other parts first or not compute it at all, and those parts. The two
// plans compute the call alike unless the part fails and one of those parts fails or skips it.
export type PlanHazard = {
  readonly early: PlanPart
  // Whether a part the generic plan computes first decides whether it computes this one.
  readonly skipped: boolean
  // The parts the generic plan computes first, any of which fails before this one.
  readonly before: readonly PlanPart[]
}

// A constant the generic planner computes that may fail: an execution whose value is not
// computed here.
function failingConstant(node: Simplified): node is SimplifiedConstant {
  return (
    node.kind === 'constant' &&
    node.from !== undefined &&
    node.value.kind === 'not-computed' &&
    !node.value.present &&
    !node.value.noFailure
  )
}

// Whether a node computes anything beyond reading a parameter or a constant.
function computes(node: Simplified): boolean {
  return [...simplifiedNodes(node)].some(
    (item) =>
      item.kind !== 'var' &&
      item.kind !== 'param' &&
      item.kind !== 'constant' &&
      item.kind !== 'relabel' &&
      item.kind !== 'case-test',
  )
}

// The hazards of a SQL function's generic plan against the custom plans the plan cache may run
// instead (GetCachedPlan, choose_custom_plan): each custom plan simplifies the query with the
// arguments as constants (PARAM_FLAG_CONST), so it computes while planning every part over them it
// can fold, in the planner's order, before the query runs; the generic plan computes those parts
// as the query runs, in the executor's order, and only those its run reaches. 'maybe' where a
// part is not told. Where the generic plan fails while it is planned, `failing` is the constant
// it fails at: the custom plan fails there too unless it computes another part first.
function planHazards(
  tree: Simplified,
  parameters: ReadonlySet<string>,
  facts: SimplificationFacts,
  failing?: Simplified,
): readonly PlanHazard[] | 'maybe' {
  const walk = new HazardWalk(parameters, facts, failing)
  walk.planned(tree, 'plan', [], false)
  if (failing !== undefined) return walk.found ? walk.hazards : 'maybe'
  walk.run(tree, 'plan', [], false)
  return walk.maybe ? 'maybe' : walk.hazards
}

// What a custom plan of a SQL function's query computes while it is planned, as
// eval_const_expressions simplifies the query with the arguments as constants, in its order: a
// part it computes whole (`fold`); parts in turn (`each`); a WHEN whose test it computes, going on
// to its result where the test holds and to the next WHEN (or the ELSE) otherwise (`when`); an
// argument of AND, OR or COALESCE it computes, past which it goes on only where the argument does
// not decide the node (`until`: false for AND, true for OR, a value for COALESCE); and the rest of
// a WHEN whose test the run computes, which goes on only where the custom plan keeps the test, a
// strict call it replaces with NULL where an operand is NULL and drops the alternative for
// (`kept`); and the WHENs of a simple CASE whose test value it computes, which read that value
// where the placeholder stands (`tested`).
export type PlanPass =
  | { readonly kind: 'fold'; readonly node: Simplified }
  | { readonly kind: 'each'; readonly passes: readonly PlanPass[] }
  | {
      readonly kind: 'when'
      readonly test: Simplified
      readonly result: PlanPass
      readonly otherwise: PlanPass
    }
  | {
      readonly kind: 'until'
      readonly node: Simplified
      readonly decides: 'false' | 'true' | 'value'
      readonly rest: PlanPass
    }
  | { readonly kind: 'kept'; readonly node: Simplified; readonly rest: PlanPass }
  | { readonly kind: 'tested'; readonly subject: Simplified; readonly pass: PlanPass }

// The pass a custom plan makes, and the nodes of the generic plan's tree it puts a constant in
// place of: a strict call that evaluate_function replaces with NULL where one of `nulls`' operands
// is NULL, each a part the pass computes or a strict call replaced so itself; AND or OR, which
// simplify_and_arguments and simplify_or_arguments replace with FALSE or TRUE where one of
// `decided`'s arguments, each a part the pass computes after one the run computes, decides it,
// dropping the arguments before it; a simple CASE whose every WHEN tests one of `nulls`, which
// it replaces with its ELSE alone, without its test value, where each is replaced with NULL; a
// simple CASE whose test value it computes (`searched`), which it runs as the searched CASE of
// the WHENs it keeps, each comparing that value. `drops` is whether any of these may leave out a
// part the generic plan's run computes.
export type CustomPlan = {
  readonly pass: PlanPass
  readonly nulls: ReadonlyMap<Simplified, readonly Simplified[]>
  readonly decided: ReadonlyMap<Simplified, readonly Simplified[]>
  readonly defaults: ReadonlySet<Simplified>
  readonly searched: ReadonlySet<Simplified>
  readonly drops: boolean
}

// The pass a custom plan makes over a SQL function's generic plan, whose parameters it takes for
// constants; the query's run then computes the rest of the generic plan's tree, with the constants
// the custom plan puts in place of its nodes. Null where that rest differs from what the generic
// plan runs other than as the pass decides: the generic planner left out or rewrote a part a
// custom plan computes, or a node's stage is not told.
export function customPlanPass(
  tree: Simplified,
  parameters: ReadonlySet<string>,
  facts: SimplificationFacts,
): CustomPlan | null {
  for (const node of simplifiedNodes(tree))
    if (droppedParts.has(node) || rowTestExpansions.has(node) || expandedCalls.has(node))
      return null
  const walk = new HazardWalk(parameters, facts)
  const none: PlanPass = { kind: 'each', passes: [] }
  const nulls = new Map<Simplified, readonly Simplified[]>()
  const decided = new Map<Simplified, readonly Simplified[]>()
  const defaults = new Set<Simplified>()
  const searched = new Set<Simplified>()
  let refused = false,
    drops = false
  // `test` is the stage of the CASE test value a placeholder reads.
  const stage = (node: Simplified, test: Stage): Stage => {
    const found = walk.stage(node, test)
    if (found === 'maybe') refused = true
    return found
  }
  const pass = (node: Simplified, test: Stage): PlanPass => {
    if (refused) return none
    const own = stage(node, test)
    if (own === 'plan')
      return failingConstant(node) || computes(node) ? { kind: 'fold', node } : none
    if (own === 'maybe') return none
    // The arguments in turn, each that the pass computes deciding whether it goes on.
    const chain = (
      operands: readonly Simplified[],
      decides: 'false' | 'true' | 'value',
    ): PlanPass => {
      const passes = operands.map((operand) =>
        stage(operand, test) === 'plan' ? null : pass(operand, test),
      )
      return operands.reduceRight<PlanPass>(
        (rest, operand, at) =>
          passes[at] === null
            ? { kind: 'until', node: operand, decides, rest }
            : { kind: 'each', passes: [passes[at]!, rest] },
        none,
      )
    }
    switch (node.kind) {
      case 'case': {
        // The test value is simplified first, and a placeholder reads it. A constant one makes
        // each WHEN a test of its own over it, which the CASE then runs as a searched CASE.
        const arg = node.arg === null ? null : stage(node.arg, test)
        const inner = arg ?? test
        const first = node.arg === null ? none : pass(node.arg, test)
        const arms = (index: number): PlanPass => {
          const branch = node.branches[index]
          if (branch === undefined) return pass(node.otherwise, inner)
          if (stage(branch.condition, inner) === 'plan')
            return {
              kind: 'when',
              test: branch.condition,
              result: pass(branch.result, inner),
              otherwise: arms(index + 1),
            }
          // A test the run computes is kept and its result simplified, unless it becomes a NULL
          // constant, which drops the alternative without its result.
          const condition = pass(branch.condition, inner)
          const result = pass(branch.result, inner)
          return {
            kind: 'each',
            passes: [
              condition,
              nulls.has(branch.condition)
                ? { kind: 'kept', node: branch.condition, rest: result }
                : result,
              arms(index + 1),
            ],
          }
        }
        const passes = arms(0)
        if (arg === 'plan') {
          searched.add(node)
          return {
            kind: 'each',
            passes: [first, { kind: 'tested', subject: node.arg!, pass: passes }],
          }
        }
        if (node.arg !== null && node.branches.every((branch) => nulls.has(branch.condition)))
          defaults.add(node)
        return { kind: 'each', passes: [first, passes] }
      }
      case 'bool': {
        if (node.operation === 'not') break
        const stages = node.operands.map((operand) => stage(operand, test))
        const deciding = node.operands.filter(
          (_, at) => stages[at] === 'plan' && stages.slice(0, at).includes('run'),
        )
        if (deciding.length > 0) decided.set(node, deciding)
        return chain(node.operands, node.operation === 'and' ? 'false' : 'true')
      }
      case 'coalesce':
        return chain(node.operands, 'value')
      case 'call': {
        const passes = node.operands.map((operand) => pass(operand, test))
        const strict = routineOf(node.call.signature, facts)?.metadata.strict
        if (strict === undefined) {
          refused = true
          return none
        }
        // evaluate_function replaces a strict call with NULL where an operand is a NULL
        // constant, whatever else it keeps for the run and whatever its volatility, unless it
        // returns record.
        const constants = strict
          ? node.operands.filter((operand) => stage(operand, test) === 'plan' || nulls.has(operand))
          : []
        if (constants.length > 0 && node.type !== 'pg_catalog.record') {
          nulls.set(node, constants)
          if (node.operands.some((operand) => stage(operand, test) !== 'plan')) drops = true
        }
        return { kind: 'each', passes }
      }
      // An element conversion reads each element the run computes.
      case 'array-coerce':
        return { kind: 'each', passes: [pass(node.operand, test), pass(node.element, 'run')] }
    }
    return {
      kind: 'each',
      passes: simplifiedChildren(node).flatMap((child) =>
        child === null ? [] : [pass(child, test)],
      ),
    }
  }
  const result = pass(tree, 'plan')
  return refused
    ? null
    : {
        pass: result,
        nulls,
        decided,
        defaults,
        searched,
        drops: drops || decided.size + defaults.size > 0,
      }
}

class HazardWalk {
  readonly hazards: PlanHazard[] = []
  maybe = false
  // Whether the constant the generic plan fails at was reached.
  found = false
  private readonly stages = { plan: new WeakMap(), run: new WeakMap(), maybe: new WeakMap() } as {
    readonly [K in Stage]: WeakMap<Simplified, Stage>
  }

  constructor(
    private readonly parameters: ReadonlySet<string>,
    private readonly facts: SimplificationFacts,
    private readonly failing?: Simplified,
  ) {}

  stage(node: Simplified, test: Stage): Stage {
    const known = this.stages[test].get(node)
    if (known !== undefined) return known
    const stage = this.computeStage(node, test)
    this.stages[test].set(node, stage)
    return stage
  }

  private own(signature: string): Three {
    const routine = routineOf(signature, this.facts)
    return routine === null ? 'maybe' : routine.metadata.volatility === 'i' ? 'yes' : 'no'
  }

  // `test` is the stage of the CASE test value a placeholder reads.
  private computeStage(node: Simplified, test: Stage): Stage {
    // A node folds where every child folds and its own processing folds over constants.
    const combine = (children: readonly Stage[], own: Three): Stage =>
      own === 'no' || children.includes('run')
        ? 'run'
        : own === 'maybe' || children.includes('maybe')
          ? 'maybe'
          : 'plan'
    const of = (children: readonly (Simplified | null)[], inner = test): Stage[] =>
      children.flatMap((child) => (child === null ? [] : [this.stage(child, inner)]))
    if (rowTestExpansions.has(node)) return 'run'
    switch (node.kind) {
      case 'constant':
        return 'plan'
      // The function's parameters, and the values a session reads as the query runs.
      case 'var':
      case 'param':
        return this.parameters.has(node.name) ? 'plan' : 'run'
      case 'case-test':
        return test
      case 'unknown':
      case 'sublink':
        return 'maybe'
      // eval_const_expressions keeps an XmlExpr, a RowCompareExpr and a CoerceToDomain of a
      // domain with constraints over constants alike.
      case 'xml':
      case 'row-compare':
      case 'coerce-domain':
        return 'run'
      // Over a constant array, an element conversion that is immutable and no domain coercion.
      case 'array-coerce':
        return combine(
          [
            this.stage(node.operand, test),
            node.element.kind === 'coerce-domain' ? 'run' : this.stage(node.element, 'plan'),
          ],
          'yes',
        )
      case 'case': {
        const arg = node.arg === null ? null : this.stage(node.arg, test)
        const inner = arg ?? test
        return combine(
          [
            ...(arg === null ? [] : [arg]),
            ...of(
              node.branches.flatMap((branch) => [branch.condition, branch.result]),
              inner,
            ),
            ...of([node.otherwise], inner),
          ],
          'yes',
        )
      }
      // A NULL test reading a composite as a row keeps a constant row.
      case 'null-test':
        return combine(
          of([node.operand]),
          node.row === false ? 'yes' : node.row === true ? 'no' : 'maybe',
        )
      case 'call':
        return combine(of(node.operands), this.own(node.call.signature))
      case 'distinct':
      case 'nullif':
      case 'scalar-array-op':
        return combine(of(node.operands), this.own(node.comparison.signature))
      case 'coerce-io': {
        const output = this.own(node.output)
        const input = this.own(node.input)
        return combine(
          of([node.operand]),
          output === 'no' || input === 'no'
            ? 'no'
            : output === 'maybe' || input === 'maybe'
              ? 'maybe'
              : 'yes',
        )
      }
      default:
        return combine(of(simplifiedChildren(node)), 'yes')
    }
  }

  // A part, with the parts within it a custom plan computes while planning.
  private part(node: Simplified, test: Stage): PlanPart {
    const early: Simplified[] = []
    const visit = (item: Simplified, inner: Stage): void => {
      if (this.stage(item, inner) === 'plan') {
        if (failingConstant(item) || computes(item)) early.push(item)
        return
      }
      if (item.kind === 'case') {
        if (item.arg !== null) visit(item.arg, inner)
        const own = item.arg === null ? inner : this.stage(item.arg, inner)
        for (const child of simplifiedChildren(item).slice(1)) if (child) visit(child, own)
        return
      }
      if (item.kind === 'array-coerce') {
        visit(item.operand, inner)
        visit(item.element, 'run')
        return
      }
      for (const child of simplifiedChildren(item)) if (child !== null) visit(child, inner)
    }
    if (this.stage(node, test) !== 'plan') visit(node, test)
    else for (const item of simplifiedNodes(node)) if (failingConstant(item)) early.push(item)
    return { node, early }
  }

  // The parts the generic plan computes as the query runs, in the executor's order
  // (ExecInitExprRec): `before` the parts computed earlier on the way, `skipped` whether one of
  // them decides whether this one is reached.
  run(node: Simplified, test: Stage, before: readonly PlanPart[], skipped: boolean): void {
    const stage = this.stage(node, test)
    if (stage === 'maybe') {
      this.maybe = true
      return
    }
    if (stage === 'plan') {
      for (const item of simplifiedNodes(node)) {
        // A part the generic planner dropped is one its run never computes.
        for (const dropped of droppedParts.get(item) ?? []) this.run(dropped, test, before, true)
        // A custom plan runs the function's own query through the plans its plan cache picks.
        const expanded = expandedCalls.get(item)
        if (expanded?.immutable) {
          const outcome = expanded.called()
          if (outcome.kind !== 'kept' || outcome.called?.kind !== 'run') this.maybe = true
          else if (outcome.called.custom === 'maybe') this.maybe = true
          else this.hazards.push(...outcome.called.custom)
        }
      }
      if ((skipped || before.length > 0) && computes(node))
        this.hazards.push({ early: this.part(node, test), skipped, before })
      return
    }
    for (const dropped of droppedParts.get(node) ?? []) this.run(dropped, test, before, true)
    // Each child in turn, a part computed as the query runs counting for those after it.
    const sequence = (
      children: readonly (Simplified | null)[],
      inner: Stage,
      from: readonly PlanPart[],
      decided: boolean,
      // Whether a child decides whether those after it are computed.
      control: (index: number) => boolean,
    ): { readonly before: readonly PlanPart[]; readonly skipped: boolean } => {
      let parts = from
      let skips = decided
      children.forEach((child, index) => {
        if (child === null) return
        this.run(child, inner, parts, skips || (index > 0 && rowTestExpansions.has(node)))
        if (this.stage(child, inner) !== 'plan') {
          parts = [...parts, this.part(child, inner)]
          if (control(index)) skips = true
        }
      })
      return { before: parts, skipped: skips }
    }
    const never = () => false
    const always = () => true
    switch (node.kind) {
      // AND and OR stop at the first argument that decides them, COALESCE at the first that is
      // not NULL.
      case 'bool':
        sequence(node.operands, test, before, skipped, node.operation === 'not' ? never : always)
        return
      case 'coalesce':
        sequence(node.operands, test, before, skipped, always)
        return
      // The test value, then each WHEN in turn, its result only where it holds and the ELSE where
      // none does.
      case 'case': {
        let parts = before
        let skips = skipped
        let inner = test
        if (node.arg !== null) {
          ;({ before: parts, skipped: skips } = sequence([node.arg], test, parts, skips, always))
          inner = this.stage(node.arg, test)
        }
        for (const branch of node.branches) {
          ;({ before: parts, skipped: skips } = sequence(
            [branch.condition],
            inner,
            parts,
            skips,
            always,
          ))
          this.run(branch.result, inner, parts, skips)
        }
        this.run(node.otherwise, inner, parts, skips)
        return
      }
      // The container, then the subscripts, none of them where the container is NULL.
      case 'subscript': {
        const container = sequence([node.operand], test, before, skipped, always)
        sequence([...node.upper, ...node.lower], test, container.before, container.skipped, never)
        return
      }
      // The array, then the element conversion over each element it has.
      case 'array-coerce': {
        const array = sequence([node.operand], test, before, skipped, never)
        this.run(node.element, 'run', array.before, true)
        return
      }
      // Each pair of fields in turn, a pair only where the fields before it are equal.
      case 'row-compare': {
        let parts = before
        let skips = skipped
        node.left.forEach((left, index) => {
          ;({ before: parts } = sequence(
            [left, node.right[index] ?? null],
            test,
            parts,
            skips,
            never,
          ))
          skips = true
        })
        return
      }
      default:
        sequence(simplifiedChildren(node), test, before, skipped, never)
    }
  }

  // The constants the generic planner computes, which a custom plan computes too, in the
  // planner's order: `earlier` the parts over the arguments a custom plan computed before, and
  // `controlled` whether one of them decides whether the planner reaches this one.
  planned(
    node: Simplified,
    test: Stage,
    earlier: readonly PlanPart[],
    controlled: boolean,
  ): readonly PlanPart[] {
    // The constant the generic plan fails at is taken for one not NULL, which it never is.
    const fails =
      this.failing !== undefined && node.kind === 'constant' && node.from === this.failing
    if (fails || failingConstant(node)) {
      const counted = this.failing === undefined || fails
      if (fails) this.found = true
      if (counted && (earlier.length > 0 || controlled))
        this.hazards.push({
          early: { node: fails ? this.failing! : node, early: [] },
          skipped: controlled,
          before: earlier,
        })
      return earlier
    }
    let parts = earlier
    for (const dropped of droppedParts.get(node) ?? [])
      parts = this.planned(dropped, test, parts, controlled)
    // A part over the arguments the custom planner folds decides what it reaches as a constant.
    const folds = (child: Simplified, inner: Stage) =>
      this.stage(child, inner) === 'plan' && this.overArguments(child)
    const sequence = (
      children: readonly (Simplified | null)[],
      inner: Stage,
      decided: boolean,
      control: boolean,
    ): boolean => {
      let skips = decided
      for (const child of children) {
        if (child === null) continue
        parts = this.planned(child, inner, parts, skips)
        if (control && folds(child, inner)) skips = true
      }
      return skips
    }
    switch (node.kind) {
      case 'bool':
        sequence(node.operands, test, controlled, node.operation !== 'not')
        break
      case 'coalesce':
        sequence(node.operands, test, controlled, true)
        break
      case 'case': {
        let skips = controlled
        let inner = test
        if (node.arg !== null) {
          skips = sequence([node.arg], test, skips, true)
          inner = this.stage(node.arg, test)
        }
        for (const branch of node.branches) {
          skips = sequence([branch.condition], inner, skips, true)
          sequence([branch.result], inner, skips, false)
        }
        sequence([node.otherwise], inner, skips, false)
        break
      }
      case 'array-coerce':
        sequence([node.operand], test, controlled, false)
        sequence([node.element], 'run', controlled, false)
        break
      default:
        sequence(simplifiedChildren(node), test, controlled, false)
    }
    if (this.stage(node, test) === 'plan' && computes(node))
      parts = [...parts, this.part(node, test)]
    return parts
  }

  // Whether a node reads an argument: a parameter, or a CASE test value over one.
  private overArguments(node: Simplified): boolean {
    return [...simplifiedNodes(node)].some(
      (item) =>
        ((item.kind === 'param' || item.kind === 'var') && this.parameters.has(item.name)) ||
        item.kind === 'case-test',
    )
  }
}

// contain_subplans over a simplified tree.
function containsSubplans(node: Simplified): Three {
  let result: Three = 'no'
  for (const item of simplifiedNodes(node)) {
    if (item.kind === 'sublink') return 'yes'
    if (item.kind === 'unknown') result = 'maybe'
  }
  return result
}

// contain_context_dependent_node: a CASE placeholder outside the CASE that has a test value, or
// outside an array cast's element conversion, which supply its value.
function containsContextDependent(node: Simplified, allowed = false): Three {
  if (node.kind === 'unknown') return 'maybe'
  if (node.kind === 'case-test') return allowed ? 'no' : 'yes'
  const parts: [Simplified | null, boolean][] =
    node.kind === 'array-coerce'
      ? [
          [node.operand, allowed],
          [node.element, true],
        ]
      : simplifiedChildren(node).map((child) => [
          child,
          allowed || (node.kind === 'case' && node.arg !== null),
        ])
  let result: Three = 'no'
  for (const [child, inside] of parts) {
    if (child === null) continue
    const found = containsContextDependent(child, inside)
    if (found === 'yes') return 'yes'
    if (found === 'maybe') result = 'maybe'
  }
  return result
}

// cost_qual_eval of an expression in units of cpu_operator_cost, for the node kinds whose cost is
// a sum of their functions' procost; null for any other. A function's planner support could give
// its own cost; no builtin one does.
function operatorCost(node: Simplified, facts: SimplificationFacts): number | null {
  let own = 0
  switch (node.kind) {
    case 'constant':
    case 'var':
    case 'param':
    case 'case-test':
      return 0
    case 'call':
    case 'distinct':
    case 'nullif': {
      const routine = routineOf(
        node.kind === 'call' ? node.call.signature : node.comparison.signature,
        facts,
      )
      if (routine === null) return null
      const support = facts.support(routine.identity)
      if (support === undefined || (support !== null && plannerSupportHandling(support) === null))
        return null
      own = routine.metadata.cost
      break
    }
    case 'coerce-io': {
      const routines = [node.output, node.input].map((signature) => routineOf(signature, facts))
      if (routines.some((routine) => routine === null)) return null
      own = routines.reduce((sum, routine) => sum + routine!.metadata.cost, 0)
      break
    }
    case 'minmax':
    case 'xml':
    case 'coerce-domain':
      own = 1
      break
    case 'relabel':
    case 'bool':
    case 'null-test':
    case 'boolean-test':
    case 'case':
    case 'coalesce':
    case 'row':
    case 'array':
    case 'field':
      break
    default:
      return null
  }
  for (const child of simplifiedChildren(node)) {
    if (child === null) continue
    const inner = operatorCost(child, facts)
    if (inner === null) return null
    own += inner
  }
  return own
}

// An identifier as the catalog writes it in a qualified type name.
function quotedName(name: string): string {
  return /^[a-z_][a-z0-9_$]*$/u.test(name) ? name : `"${name.replaceAll('"', '""')}"`
}

// The qualified name the catalog gives a type of the deployment's, and whether it is a row type;
// null for a type not named here.
export function deploymentTypeName(
  type: string,
): { readonly name: string; readonly row: boolean } | null {
  const qualified = (schema: unknown, name: unknown): string | null =>
    typeof schema === 'string' && typeof name === 'string'
      ? `${quotedName(schema)}.${quotedName(name)}`
      : null
  if (type.startsWith('array:')) {
    const element = deploymentTypeName(type.slice('array:'.length))
    return element === null ? null : { name: `${element.name}[]`, row: false }
  }
  if (type.startsWith('enum:')) {
    let parts: unknown
    try {
      parts = JSON.parse(type.slice('enum:'.length))
    } catch {
      return null
    }
    if (!Array.isArray(parts) || parts.length !== 2) return null
    const name = qualified(parts[0], parts[1])
    return name === null ? null : { name, row: false }
  }
  const domain = domainElementDefinition(type)
  if (domain !== null) {
    const name = qualified(domain.schema, domain.name)
    return name === null ? null : { name, row: isRowType(domain.base) === true }
  }
  const composite = compositeProfile(type)
  if (composite !== null) {
    const definition = composite.graph.definitions.find(
      (item) => item.identity === composite.identity,
    )
    const name = definition === undefined ? null : qualified(definition.schema, definition.name)
    return name === null ? null : { name, row: true }
  }
  for (const [prefix, schema, name] of [
    ['range:', 'schema', 'name'],
    ['multirange:', 'multirangeSchema', 'multirangeName'],
  ] as const) {
    if (!type.startsWith(prefix)) continue
    let profile: unknown
    try {
      profile = JSON.parse(type.slice(prefix.length))
    } catch {
      return null
    }
    if (profile === null || typeof profile !== 'object') return null
    const fields = profile as Record<string, unknown>
    const qualifiedName = qualified(fields[schema], fields[name])
    return qualifiedName === null ? null : { name: qualifiedName, row: false }
  }
  return null
}

// The settings a SQL function's body is planned under: the SET clause entries of the functions
// it runs in, outermost first, and the plan cache mode.
type BodyScope = {
  readonly settings: readonly (readonly string[])[]
  readonly planCacheMode: PlanCacheMode | null
}

// The names a subquery's rows give their own values: its columns, an expanded call's column, its
// aggregates' results, its sort keys' inputs, and its arms'.
function rowSetNames(rows: RowSet): Set<string> {
  const names = new Set(rows.columns.map((column) => column.name))
  if (rows.expand) names.add(rows.expand.column.name)
  for (const aggregate of rows.aggregates ?? []) names.add(aggregate.name)
  for (const key of rows.order?.keys ?? []) for (const input of key.inputs) names.add(input)
  for (const arm of rows.union ?? []) for (const name of rowSetNames(arm)) names.add(name)
  for (const key of rows.setOperation?.keys ?? []) for (const input of key.inputs) names.add(input)
  for (const arm of rows.setOperation?.arms ?? [])
    for (const name of rowSetNames(arm)) names.add(name)
  return names
}

// The expressions a subquery's planning simplifies.
function rowSetExpressions(rows: RowSet): EvalExpression[] {
  const source = (from: RowSet['source']): EvalExpression[] =>
    from.kind === 'rows'
      ? from.rows.flat()
      : from.kind === 'series'
        ? [from.start, from.finish, from.step]
        : [from.array]
  return [
    ...source(rows.source),
    ...(rows.expand ? source(rows.expand.source) : []),
    ...(rows.filter ? [rows.filter] : []),
    ...(rows.aggregates ?? []).flatMap((aggregate) => [
      ...(aggregate.initial ? [aggregate.initial] : []),
      ...aggregate.arguments,
    ]),
    ...(rows.limit ? [rows.limit.offset, rows.limit.count].flatMap((item) => item ?? []) : []),
    ...(rows.order ? [...rows.order.extras, ...rows.order.keys.map((key) => key.comparison)] : []),
    ...(rows.junk ?? []),
    ...rows.targets,
    ...(rows.union ?? []).flatMap(rowSetExpressions),
    ...(rows.setOperation?.keys ?? []).map((key) => key.comparison),
    ...(rows.setOperation?.arms ?? []).flatMap(rowSetExpressions),
  ]
}

// The inputs of a query around it a subquery's rows read, its own subqueries' included.
function outerNames(rows: RowSet): Set<string> {
  const own = rowSetNames(rows)
  const found = new Set<string>()
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node || typeof node !== 'object') return
    const record = node as Record<string, unknown>
    if (record['kind'] === 'sublink' && record['rows']) {
      for (const name of outerNames(record['rows'] as RowSet)) if (!own.has(name)) found.add(name)
      const combine = record['combine'] as { comparison?: unknown } | undefined
      visit(combine?.comparison)
      return
    }
    if (
      record['kind'] === 'input' &&
      typeof record['name'] === 'string' &&
      !own.has(record['name'])
    )
      found.add(record['name'])
    Object.values(record).forEach(visit)
  }
  rowSetExpressions(rows).forEach(visit)
  return found
}

class Simplifier {
  private caseValue: Simplified | null = null
  // Bound nodes whose COLLATE stands where the bound tree has it: where the parser coerced the
  // collated expression, it moved the COLLATE above the coercion or dropped it.
  private readonly collateInPlace = new Set<IrNode>()
  // Bound nodes under a coercion to a type without collations, which drops this many COLLATE
  // nodes topmost above them.
  private readonly collatesDropped = new Map<IrNode, number>()
  // Columns of a domain type read where the parser reads the Var as it is, and those read as the
  // given base type, which the parser relabels them to.
  private readonly domainAsIs = new Set<IrNode>()
  private readonly domainAsBase = new Map<IrNode, string>()
  private reached: 'certain' | 'maybe' = 'certain'
  // The domains whose constraints the session has loaded.
  private readonly loadedDomains = new Set<string>()
  // Why each node not told and each constant not computed so far is so, in visiting order, and
  // where those of each node being simplified begin.
  private readonly causes: Cause[] = []
  private readonly frames: number[] = []
  private readonly params = new Set<string>()
  // The SQL functions being expanded, innermost last, and the arguments each one's parameters
  // stand for.
  private readonly active: string[] = []
  // Bound nodes that stand for a placeholder while a coercion of them is replayed over it.
  private readonly standIns = new Map<IrNode, Simplified>()
  // The names a stored CASE binds its placeholder to, innermost last, while its WHENs simplify.
  private readonly caseBindings: string[] = []
  private readonly substitutions: ReadonlyMap<string, Simplified>[] = []
  readonly evaluations: Evaluation[] = []
  readonly sublinks: Simplified[] = []
  // Each node not told for a reason of its own, in visiting order.
  readonly untold: { readonly reason: UnknownReason; readonly detail: string }[] = []

  constructor(
    private readonly engine: ConstantEngine,
    private readonly facts: SimplificationFacts,
    // The SQL functions whose call this pass plans the body of, which none of their calls in it
    // expands.
    calling: readonly string[] = [],
    // The search path a SQL function's SET clause runs the planned body under, null for the
    // session's.
    private searchPath: readonly string[] | null = null,
    // Whether a computation that fails leaves a constant not computed, taken for one that is not
    // NULL, instead of failing the pass, so the pass gives the whole tree.
    private readonly throughFailures = false,
    // The role the planned body runs as where the catalog names it, null for the session's
    // current user.
    private user: string | null = null,
    // The SET clause entries of the SQL functions whose body is planned, outermost first.
    private settings: readonly (readonly string[])[] = [],
    // The plan cache mode a SQL function's SET clause chooses plans under, null for the
    // session's.
    private planCacheMode: PlanCacheMode | null = null,
  ) {
    this.active.push(...calling)
    if (throughFailures) this.reached = 'maybe'
  }

  // A node not told here may hide an execution that fails planning before any later one.
  private unknown(
    type: string | null,
    reason: UnknownReason,
    detail: string,
    origins: Origins,
    named?: readonly Wait[],
  ): Simplified {
    this.reached = 'maybe'
    if (!inheritedReasons.has(reason)) this.untold.push({ reason, detail })
    // A node that waits on a child or a constant turns on the database alone when everything not
    // told beneath it does.
    const beneath = this.causes.slice(this.frames.at(-1) ?? 0)
    const inherited =
      inheritedReasons.has(reason) &&
      beneath.length > 0 &&
      beneath.every((item) => item.reason === 'database')
    const cause: NotComputedReason =
      sessionReasons.has(reason) || inherited ? 'database' : 'unsupported'
    // A reason of the node's own comes down to no execution, but a state of the session comes
    // down to the node, which names it.
    const waits = inherited ? causeWaits(beneath) : null
    const node: Simplified = {
      kind: 'unknown',
      type,
      reason,
      detail,
      cause,
      ...(waits !== null ? { waits } : {}),
      ...(named !== undefined && cause === 'database' ? { named } : {}),
      origins,
      facts: unknownFacts,
    }
    this.causes.push({
      reason: cause,
      waits: sessionStateReasons.has(reason) || 'named' in node ? [node] : waits,
      leavesMaybe: true,
    })
    return node
  }

  // One execution as reached after the nodes before it.
  private reachedEvaluation(node: Simplified, answer: EngineAnswer): Evaluation {
    if (this.reached === 'certain') return { node, answer, reached: 'certain' }
    if (this.causes.some((item) => item.reason === 'unsupported'))
      return { node, answer, reached: 'maybe', cause: 'unsupported' }
    const after = causeWaits(this.causes.filter((item) => item.leavesMaybe))
    return { node, answer, reached: 'maybe', cause: 'database', ...(after ? { after } : {}) }
  }

  private made(
    type: string | null,
    isNull: boolean,
    truth: boolean | null,
    origins: Origins,
    facts: NodeFacts = plainFacts,
  ): Simplified {
    return { kind: 'constant', type, value: { kind: 'made', isNull, truth }, origins, facts }
  }

  private pending(
    type: string | null,
    reason: NotComputedReason,
    origins: Origins,
    facts: NodeFacts,
    from: Simplified,
    present = false,
    noFailure = false,
  ): Simplified {
    this.causes.push({
      reason,
      waits: reason === 'database' ? [from] : null,
      leavesMaybe: !present && !noFailure,
    })
    return {
      kind: 'constant',
      type,
      value: {
        kind: 'not-computed',
        reason,
        ...(present ? { present: true as const } : {}),
        ...(noFailure ? { noFailure: true as const } : {}),
      },
      origins,
      facts,
      from,
    }
  }

  // Why a value computed from these operands is not computed: one of them is not computed or not
  // read, and a value not supported leaves unsupported what depends on it.
  private uncomputedReason(operands: readonly (Simplified | null)[]): NotComputedReason {
    let reason: NotComputedReason = 'database'
    let any = false
    for (const operand of operands) {
      if (operand === null || operand.kind !== 'constant') continue
      if (operand.value.kind === 'not-computed') {
        any = true
        if (operand.value.reason === 'unsupported') reason = 'unsupported'
      } else if (operand.value.kind === 'literal' && operand.value.isNull === null) {
        any = true
        reason = 'unsupported'
      }
    }
    return any ? reason : 'unsupported'
  }

  // The pass executes the node to get its value, as a constant with the given modifier and
  // collation; a failure there fails planning.
  private evaluate(
    node: Simplified,
    type: string | null,
    facts: NodeFacts,
    origins: Origins,
  ): Simplified {
    const operands = this.operandsOf(node)
    const answer = this.ask(node, operands)
    this.evaluations.push(this.reachedEvaluation(node, answer))
    if (answer.kind === 'raises') {
      if (this.reached === 'certain') throw new PlanningFailed(answer.error)
      return this.pending(type, 'unsupported', origins, facts, node, this.throughFailures)
    }
    if (answer.kind === 'value') {
      return {
        kind: 'constant',
        type,
        value: { kind: 'computed', value: answer.value },
        origins,
        facts,
        from: node,
      }
    }
    // A value computed without failing leaves later executions as certain to be reached.
    if (answer.present) return this.pending(type, answer.reason, origins, facts, node, true)
    if (answer.noFailure)
      return this.pending(type, answer.reason, origins, facts, node, false, true)
    this.reached = 'maybe'
    return this.pending(type, answer.reason, origins, facts, node)
  }

  // Whether a constant is NULL and a boolean's truth, a boolean the bound tree holds as text read
  // by the engine; null where that is not told.
  private known(
    constant: SimplifiedConstant,
  ): { readonly isNull: boolean; readonly truth: boolean | null } | null {
    const known = constantKnown(constant)
    if (known === null || known.isNull || known.truth !== null || constant.type !== bool)
      return known
    const answer = this.engine(constant, this.settings)
    return answer.kind === 'value' && !answer.value.isNull && answer.value.truth !== null
      ? { isNull: false, truth: answer.value.truth }
      : null
  }

  // A value the decision reads, computed from constants without being an execution of the pass.
  private read(node: Simplified): EngineAnswer {
    return this.ask(node, this.operandsOf(node))
  }

  // The engine's answer for a node over these operands. One it does not compute over an operand
  // not computed is not computed for that operand's reason.
  private ask(node: Simplified, operands: readonly (Simplified | null)[]): EngineAnswer {
    if (!this.computable(operands))
      return { kind: 'not-computed', reason: this.uncomputedReason(operands) }
    const answer = this.engine(node, this.settings)
    const pending = operands.some(
      (operand) => operand?.kind === 'constant' && operand.value.kind === 'not-computed',
    )
    return answer.kind === 'not-computed' && pending
      ? {
          kind: 'not-computed',
          reason: this.uncomputedReason(operands),
          ...(answer.present ? { present: true as const } : {}),
          ...(answer.noFailure ? { noFailure: true as const } : {}),
        }
      : answer
  }

  // Whether the engine can be asked of a node over these operands: each is a constant, one not
  // computed asked as the execution it stands for, so that the engine computes it as part of the
  // node.
  // A Const the server holds, whose value only the database has, is asked as it is bound.
  private computable(operands: readonly (Simplified | null)[]): boolean {
    return operands.every(
      (operand) =>
        operand === null ||
        (operand.kind === 'constant' &&
          (operand.value.kind !== 'not-computed' ||
            operand.from !== undefined ||
            heldConstant(operand))),
    )
  }

  private operandsOf(node: Simplified): readonly (Simplified | null)[] {
    switch (node.kind) {
      case 'call':
      case 'array':
      case 'row':
      case 'minmax':
      case 'coalesce':
      case 'xml':
        return node.operands
      case 'scalar-array-op':
      case 'distinct':
      case 'nullif':
        return node.operands
      case 'subscript':
        return [...node.upper, ...node.lower, node.operand]
      case 'field':
      case 'array-coerce':
      case 'convert-row':
        return [node.operand]
      default:
        return []
    }
  }

  // Reads a COLLATE on the node as standing where the bound tree has it.
  inPlace(node: IrNode): IrNode {
    this.collateInPlace.add(node)
    return node
  }

  // Whether the arguments of the anycompatible family all have the element type they resolve to,
  // so that coerce_type converts none of them: each one's own type, an array's element type.
  private compatibleAlike(parameters: readonly string[], operands: readonly IrNode[]): boolean {
    const elements = parameters.flatMap((parameter, index) => {
      if (!compatiblePolymorphic.has(parameter)) return []
      const type = operands[index] === undefined ? null : parsedTypeOf(operands[index])
      if (type === null) return [null]
      if (parameter === 'pg_catalog.anycompatiblearray')
        return [type.startsWith('array:') ? type.slice('array:'.length) : null]
      return parameter === 'pg_catalog.anycompatible' ||
        parameter === 'pg_catalog.anycompatiblenonarray'
        ? [type]
        : [null]
    })
    return elements.every((element) => element !== null && element === elements[0])
  }

  // The operand of a node that is no coercion of the parser's or a RelabelType, which the pass
  // collapses whichever side of it a COLLATE stands: in place where the node itself is.
  private passThrough(node: IrNode, operand: IrNode): IrNode {
    return this.collateInPlace.has(node) ? this.inPlace(operand) : operand
  }

  // The operand of a coercion to the type: a COLLATE topmost above it is dropped where the type
  // has no collation.
  private coerced(operand: IrNode, type: string | null): IrNode {
    const count = topCollates(operand)
    if (count > 0 && collatable(type) === false) this.collatesDropped.set(operand, count)
    return operand
  }

  // The COLLATE nodes topmost above the operand of a coercion to a type with collations, which
  // coerce_type moves above the coercion it builds, innermost first; null where whether the type
  // has collations is not known.
  private moveCollates(operand: IrNode, type: string | null): CollationFact[] | null {
    const count = topCollates(operand)
    if (count === 0 || collatable(type) === false) return []
    if (collatable(type) === null) return null
    this.collatesDropped.set(operand, count)
    const omitted = 'omitted' in operand ? (operand.omitted ?? []) : []
    return omitted
      .slice(omitted.length - count)
      .map((above) => (above as Extract<OmittedNode, { form: 'collate' }>).collation)
  }

  // The coercion with the COLLATE nodes moved above it, each simplified as a RelabelType.
  // The COLLATE coerce_to_target_type puts back above the length coercion it builds: it strips
  // every COLLATE topmost above its input, which is the operand of the RelabelType coerce_type
  // built or the length coercion's own operand where coerce_type built nothing, and reinstalls
  // only the topmost one.
  private lengthCollates(operand: IrNode, type: string | null): CollationFact[] | null {
    const input =
      topCollates(operand) === 0 &&
      operand.kind === 'call' &&
      operand.call.kind === 'cast' &&
      operand.call.signature === null &&
      operand.parsed?.form === 'relabel'
        ? operand.operands[0]!
        : operand
    const moved = this.moveCollates(input, type)
    return moved === null ? null : moved.slice(-1)
  }

  private collated(
    node: Simplified,
    collations: readonly CollationFact[],
    origin: IrNode,
  ): Simplified {
    return collations.reduce(
      (result, collation) =>
        this.applyRelabel(result, result.type, result.facts.typmod, collation, [origin]),
      node,
    )
  }

  // A column of a domain type read as it is.
  asWritten(node: IrNode): IrNode {
    if (node.kind === 'input' && node.nominalType !== undefined) this.domainAsIs.add(node)
    return node
  }

  // An operand read as the parser left it, a column of a domain type as that domain.
  private written(node: IrNode): Simplified {
    this.asWritten(unwrapped(node))
    return this.simplify(node)
  }

  // An operand the parser coerces to the type (coerce_type, coerce_to_boolean, make_fn_arguments):
  // an expression of a domain over that type, a column of one among them, gets the RelabelType
  // coerce_type builds; any other is read as it is.
  private coercedOperand(node: IrNode, type: string | null | undefined): Simplified {
    const simplified = this.written(node)
    return type ? this.toBase(simplified, type) : simplified
  }

  // An operand coerced to a comparison's input type or a construct's common type: one that has
  // the type already is read as the parser left it, a COLLATE on it where it stands.
  private comparedOperand(node: IrNode, type: string | null): Simplified {
    return this.coercedOperand(
      type !== null && parsedTypeOf(node) === type ? this.inPlace(node) : node,
      type,
    )
  }

  private toBase(simplified: Simplified, type: string): Simplified {
    if (simplified.kind === 'unknown' || simplified.type === null || simplified.type === type)
      return simplified
    if (domainElementDefinition(simplified.type) === null || baseType(simplified.type) !== type)
      return simplified
    return this.applyRelabel(simplified, type, -1, bubbledCollation(type, [simplified]), [])
  }

  // The type of a comparison's parameter, as the bound tree names types.
  private parameterType(comparison: SqlCallableExpression, index: number): string | null {
    if (comparison.signature === null) return null
    const parameter = builtinCallable(comparison.signature)?.args[index]
    return parameter === undefined ? null : catalogScalarType(parameter)
  }

  // select_common_type over a construct's inputs: inputs all of one type keep it, which is how a
  // construct comes to have a domain's type; otherwise domains count as their base types, and the
  // type resolved over them, which the bound node has, is the one each input is coerced to.
  private common(
    nodes: readonly IrNode[],
    resolved: string,
  ): { readonly type: string; readonly read: (node: IrNode) => Simplified } {
    const types = nodes.map(parsedTypeOf)
    const first = types[0]
    if (
      first !== undefined &&
      first !== null &&
      domainElementDefinition(first) !== null &&
      types.every((type) => type === first)
    )
      return { type: first, read: (node) => this.written(node) }
    return { type: resolved, read: (node) => this.comparedOperand(node, resolved) }
  }

  // The root as the clause it roots has it: a target as written; a qualification through
  // coerce_to_boolean, and a count through coerce_to_specific_type to bigint, each a coercion in
  // assignment context, which relabels a domain to its base type and calls an assignment cast.
  // The constants the parser computes from untyped literals, before anything is planned: the first
  // whose computing fails, while every one before it is told, fails the statement; one whose
  // computing is not told leaves whether a later failure is reached not told.
  parse(root: IrNode): void {
    // Those the root orders first, then the rest as the tree holds them.
    const ordered = 'literals' in root && root.kind !== 'parse-error' ? (root.literals ?? []) : []
    for (const literal of new Set([...ordered, ...parsedLiterals(root)])) {
      const constant: Simplified = {
        kind: 'constant',
        type: irType(literal),
        value: { kind: 'literal', literal, isNull: null },
        origins: [literal],
        facts: plainFacts,
      }
      const answer = this.engine(constant, this.settings)
      // A constant computed without failing, told or not, leaves later failures reached.
      if (
        answer.kind === 'value' ||
        (answer.kind === 'not-computed' && (answer.present || answer.noFailure))
      )
        continue
      if (answer.kind === 'raises' && this.reached === 'certain') {
        this.evaluations.push({ node: constant, answer, reached: 'certain' })
        throw new PlanningFailed(answer.error)
      }
      // A constant not computed here is computed before the rest, as the server computes it
      // first.
      if (answer.kind === 'not-computed')
        this.evaluations.push(
          this.reached === 'certain'
            ? { node: constant, answer, reached: 'certain' }
            : { node: constant, answer, reached: 'maybe', cause: answer.reason },
        )
      this.reached = 'maybe'
      this.causes.push(
        answer.kind === 'not-computed'
          ? {
              reason: answer.reason,
              waits: answer.reason === 'database' ? [constant] : null,
              leavesMaybe: true,
            }
          : { reason: 'unsupported', waits: null, leavesMaybe: true },
      )
    }
  }

  root(root: IrNode, context: RootContext): Simplified {
    const before = this.sublinks.length
    const tree = this.rootWithoutSublinks(root, context)
    return this.sublinks.length > before ? this.planSublinks(tree) : tree
  }

  private rootWithoutSublinks(root: IrNode, context: RootContext): Simplified {
    const top = root.kind === 'eval-scalar' ? root.expression : root
    const target = context === 'qual' ? bool : context === 'limit' ? int8 : null
    if (target === null) this.asWritten(top)
    else if (top.kind === 'input' && top.nominalType !== undefined) {
      const domain = domainElementDefinition(top.nominalType)
      if (domain && baseType(domain.base) === target) this.domainAsBase.set(top, target)
    }
    const tree = this.simplify(this.inPlace(root))
    if (target === null || tree.type === target) return tree
    if (tree.type === null)
      return this.unknown(target, 'undecided-child', "the root's type", [root])
    if (baseType(tree.type) === target)
      return this.applyRelabel(tree, target, -1, noCollation, [root])
    const cast = builtinCast(tree.type, target)
    if (cast === null || cast.context === 'e')
      return this.unknown(target, 'unported-node', "a coercion of a clause's root", [root])
    if (cast.method === 'b') return this.applyRelabel(tree, target, -1, noCollation, [root])
    if (cast.method !== 'f' || cast.implementation === null)
      return this.unknown(target, 'unported-node', "a coercion of a clause's root", [root])
    return this.routineCall(
      { kind: 'cast', signature: cast.implementation, type: target },
      cast.implementation,
      () => [tree],
      [root],
      () => plainFacts,
    )
  }

  // An argument the parser coerces to the parameter's type: a column of a domain type read as its
  // base type is relabelled to it.
  // A polymorphic parameter of the element family resolves to the domain itself, which needs no
  // coercion; one of the array, range and multirange families to the domain's base type
  // (enforce_generic_type_consistency), as does the anycompatible family, whose common type is
  // chosen among base types.
  private argument(node: IrNode, parameter: string | undefined): IrNode {
    if (node.kind !== 'input' || node.nominalType === undefined || parameter === undefined)
      return node
    const domain = domainElementDefinition(node.nominalType)
    // The catalog names an array parameter by its array type, the bound tree by its element.
    const declared = catalogScalarType(parameter) ?? parameter
    if (domain && domain.base === declared) this.domainAsBase.set(node, declared)
    else if (domain && elementPolymorphic.has(parameter)) this.domainAsIs.add(node)
    else if (
      domain &&
      (containerPolymorphic.has(parameter) || compatiblePolymorphic.has(parameter))
    )
      this.domainAsBase.set(node, baseType(node.nominalType))
    return node
  }

  // The node, then the nodes of the parse tree the bound tree leaves out above it.
  simplify(node: IrNode): Simplified {
    const standIn = this.standIns.get(node)
    if (standIn !== undefined) return standIn
    this.frames.push(this.causes.length)
    try {
      return this.simplifyAbove(node)
    } finally {
      this.frames.pop()
    }
  }

  private simplifyAbove(node: IrNode): Simplified {
    const all = 'omitted' in node ? (node.omitted ?? []) : []
    const omitted = all.slice(0, all.length - (this.collatesDropped.get(node) ?? 0))
    if (omitted.some((above) => above.form === 'collate') && !this.collateInPlace.has(node))
      return this.unknown(irType(node), 'binder-form', 'a COLLATE under a coercion', [node])
    // A column of a domain type cast to its base type is the column relabelled.
    if (node.kind === 'input' && omitted[0]?.form === 'relabel') this.asWritten(node)
    return omitted.reduce(
      (result, above) => this.omittedNode(above, result, node),
      this.simplifyNode(node),
    )
  }

  // A CollateExpr and a RelabelType become a RelabelType or nothing, and a CoerceToDomain to a
  // domain without constraints a RelabelType, as the pass applies them.
  private omittedNode(above: OmittedNode, operand: Simplified, node: IrNode): Simplified {
    switch (above.form) {
      case 'collate':
        return this.applyRelabel(operand, operand.type, operand.facts.typmod, above.collation, [
          node,
        ])
      case 'relabel':
        // The bound node has the type the RelabelType keeps, a domain value's base type.
        return this.applyRelabel(operand, irType(node), above.typmod, above.collation, [node])
      case 'domain':
        // A CoerceToDomain has modifier -1, and the collation parse analysis gives it: the one
        // the domain declares, or its input's.
        return this.applyRelabel(
          operand,
          above.domain,
          -1,
          above.collation === null
            ? bubbledCollation(domainElementDefinition(above.domain)?.base ?? null, [operand])
            : (above.collation ?? fixedCollation(above.domain)),
          [node],
        )
      case 'unknown':
        return this.unknown(
          operand.type,
          'typmod-or-collation',
          'whether the parser built a node above this one',
          [node],
        )
    }
  }

  private simplifyNode(node: IrNode): Simplified {
    switch (node.kind) {
      // A SQL function's kept call lowers its body to these, which the binder never builds.
      case 'routine-settings':
      case 'caller-settings':
        return this.unknown(node.type, 'unported-node', 'a value computed under other settings', [
          node,
        ])
      case 'eval-scalar':
        return withOrigins(this.simplify(this.inPlace(node.expression)), [node])
      case 'check':
        return withOrigins(this.simplify(node.expression), [node])
      case 'certain':
        return this.certain(node)
      // eval_const_expressions copies a SQLValueFunction as it is: it is stable, and computed only
      // where the node runs.
      case 'session-value':
        return {
          kind: 'var',
          type: node.type,
          name: node.operation,
          origins: [node],
          facts: { typmod: -1, collation: noCollation },
        }
      case 'uncertain':
        // A value the database computes only where the node runs, as a stable function's call
        // that eval_const_expressions keeps as it is.
        if ('type' in node && node.preparation === 'runtime')
          return {
            kind: 'var',
            type: node.type,
            name: 'database',
            origins: [node],
            facts: { typmod: -1, collation: typeCollation(node.type) },
          }
        // A Const the server holds, whose value only the database has.
        if ('literal' in node && node.literal)
          return {
            kind: 'constant',
            type: node.type,
            value: { kind: 'not-computed', reason: 'database', present: true },
            origins: [node],
            facts: { typmod: -1, collation: typeCollation(node.type) },
          }
        if ('reason' in node && node.reason === 'context')
          return this.unknown(
            irType(node),
            'deployment',
            'the database decides this node',
            [node],
            'waits' in node && node.waits !== undefined && node.waits.length > 0
              ? node.waits
              : undefined,
          )
        return this.unknown(irType(node), 'unbound', 'the binder left this node unbound', [node])
      case 'input':
        return this.input(node)
      case 'input-null-test':
        // Bound only for a column known not to be a composite, so the test reads it as a scalar.
        // A parameter of an expanded body is its argument.
        return this.nullTest(
          node,
          node.negated,
          false,
          () =>
            this.substitutions.at(-1)?.get(node.name) ?? {
              kind: 'var',
              type: null,
              name: node.name,
              origins: [],
              facts: unknownFacts,
            },
        )
      case 'call':
        return this.call(node)
      case 'boolean-logic':
      case 'eval-boolean-logic':
        if (node.operation === 'not') return this.not(node, node.operands[0]!)
        return this.andOr(
          node.operation,
          node.operands.map((operand): Source => ({ kind: 'ir', node: operand })),
          [node],
        )
      case 'case':
        return this.caseExpression(node)
      case 'eval-case':
        return this.caseBranches(
          node,
          null,
          node.branches.map((branch) => ({
            condition: () => this.coercedOperand(branch.when, bool),
            result: branch.then,
          })),
          node.otherwise,
          bool,
          (result) => this.coercedOperand(result, bool),
        )
      case 'eval-test':
        return this.booleanTest(node, node.test, node.negated, node.operand)
      // The server fails before it plans, once it has read the literals before the failure;
      // where one of them is not told, whether the parser reaches the failure is not told either.
      case 'parse-error': {
        const error = { code: node.state, message: node.message }
        if (this.reached === 'certain') throw new PlanningFailed(error)
        const failing: Simplified = {
          kind: 'constant',
          type: bool,
          value: { kind: 'literal', literal: node, isNull: null },
          origins: [node],
          facts: plainFacts,
        }
        this.evaluations.push(this.reachedEvaluation(failing, { kind: 'raises', error }))
        return this.pending(bool, 'unsupported', [node], plainFacts, failing, this.throughFailures)
      }
      case 'null-test':
        return this.nullTest(
          node,
          node.negated,
          node.datum ? false : isRowType(irType(node.operand)),
          () => this.simplify(this.inPlace(this.asWritten(node.operand))),
        )
      case 'coalesce':
        return this.coalesce(node)
      case 'distinct':
        return this.distinct(node)
      case 'nullif':
        return this.nullif(node)
      case 'array-quantifier': {
        // make_scalar_array_op coerces the left side to the operator's left input and the array
        // to an array of its right input; an operand that has that type already is read as
        // written, a COLLATE on it where it stands.
        const left = this.parameterType(node.comparison, 0)
        const right = this.parameterType(node.comparison, 1)
        const [value, array] = node.operands
        return this.scalarArrayOp(
          node.comparison,
          node.any,
          () => this.comparedOperand(value, left),
          () => this.comparedOperand(array, right === null ? null : `array:${right}`),
          [node],
        )
      }
      case 'membership':
        return this.membership(node)
      case 'minmax': {
        const { type, read } = this.common(node.operands, node.type)
        return this.generic(
          node.operands.map(read),
          (operands) => ({
            kind: 'minmax',
            type,
            operation: node.operation,
            operands,
            origins: [node],
            facts: {
              typmod: sharedTypmod(type, operands),
              collation: node.parsedCollation ?? fixedCollation(type),
            },
          }),
          type,
          [node],
        )
      }
      case 'array-constructor': {
        const sharedType = node.multidimensional
          ? node.type
          : node.type.startsWith('array:')
            ? node.type.slice('array:'.length)
            : null
        // The elements take a common type, the array's element type; one of a domain is that of
        // elements all of that domain.
        const element = node.multidimensional ? null : sharedType
        return this.generic(
          node.operands.map((operand) =>
            element !== null && domainElementDefinition(element) === null
              ? this.comparedOperand(operand, element)
              : this.written(operand),
          ),
          (operands) => ({
            kind: 'array',
            type: node.type,
            operands,
            origins: [node],
            facts: {
              typmod: sharedType === null ? null : sharedTypmod(sharedType, operands),
              collation: node.parsedCollation ?? fixedCollation(node.type),
            },
          }),
          node.type,
          [node],
        )
      }
      case 'composite-constructor':
        if (node.wholeRow) return this.wholeRow(node)
        return this.rowConstructor(node)
      case 'array-subscript':
        return this.subscript(node)
      case 'composite-field':
        return this.field(node)
      case 'row-compare':
        return this.rowCompare(node)
      case 'range-constant':
      case 'multirange-constant':
        // A range constant of the stored expression: a Const, never NULL, with no collation.
        return {
          kind: 'constant',
          type: node.type,
          value: { kind: 'literal', literal: node, isNull: false },
          origins: [node],
          facts: { typmod: -1, collation: noCollation },
        }
      case 'captured-range-call':
        return this.rangeCall(node)
      case 'composite-coerce':
        return this.convertRowtype(node)
      case 'array-typmod':
        return this.arrayTypmod(node)
      // An XmlExpr is no case of the pass: its arguments are simplified and the node is kept.
      case 'xml-constructor':
        return {
          kind: 'xml',
          type: node.type,
          operands: node.operands.map((operand) =>
            node.operation === 'concat'
              ? this.coercedOperand(operand, node.type)
              : this.written(operand),
          ),
          origins: [node],
          facts: plainFacts,
        }
      case 'xml-operation':
        if (node.operation === 'cast') return this.xmlCast(node)
        // The cast from xml to text the catalog has as binary: a RelabelType with no modifier and
        // the collation of text.
        if (node.operation === 'text') {
          const operand = this.simplify(this.coerced(this.asWritten(node.operand), node.type))
          return this.applyRelabel(operand, node.type, -1, bubbledCollation(node.type, [operand]), [
            node,
          ])
        }
        return {
          kind: 'xml',
          type: node.type,
          operands: [this.written(node.operand)],
          origins: [node],
          // XMLSERIALIZE has the collation of its text, every other XML node none.
          facts: { typmod: -1, collation: typeCollation(node.type) },
        }
      case 'domain-cast':
        return this.domain(node)
      case 'array-coerce':
        return this.arrayCoerce(node)
      case 'array-io-coerce':
        return this.arrayIoCoerce(node)
      case 'array-domain-coerce':
        return this.arrayDomainCoerce(node)
      case 'sublink':
        return this.sublink(node)
      case 'io-to-text':
        return this.coerceViaIo(node, node.operand, node.output, 'pg_catalog.text')
      case 'text-to-integer':
      case 'text-to-numeric':
      case 'text-to-boolean':
        if (node.literal) return this.literalCoercion(node)
        return this.coerceViaIo(
          node,
          node.operand,
          builtinTypeIO(irType(node.operand) ?? '')?.output ?? null,
          node.type,
        )
      case 'text-to-enum':
        if (node.literal) return this.literalCoercion(node)
        return this.ioCast(node, node.operand, node.type, node.enum.inputFunction ?? null)
      case 'text-to-array':
        return this.textInput(node, node.parsedInput ?? null)
      case 'refcursor-text-coercion':
        return this.ioCast(node, node.operand, node.type)
      case 'text-to-composite':
      case 'text-to-range':
      case 'text-to-multirange':
      case 'text-to-vector':
      case 'text-to-float':
      case 'text-to-bytea':
      case 'text-to-bit':
      case 'text-to-date':
      case 'text-to-timestamp':
      case 'text-to-timestamptz':
      case 'text-to-json':
      case 'text-to-uuid':
      case 'text-to-network':
      case 'text-to-mac':
      case 'text-to-point':
      case 'text-to-line':
      case 'text-to-lseg':
      case 'text-to-money':
      case 'text-to-tsvector':
      case 'text-to-tsquery':
      case 'text-to-aclitem':
      case 'text-to-xid':
      case 'text-to-cid':
      case 'text-to-pg_lsn':
      case 'text-to-tid':
      case 'text-to-xid8':
      case 'text-to-snapshot':
      case 'text-to-oid':
      case 'text-to-polygon':
      case 'text-to-path':
      case 'text-to-circle':
      case 'text-to-box':
      case 'text-to-clock':
      case 'text-to-interval':
        return this.textInput(node, typeIo(node.type).input)
      // A conversion of a typed value to text.
      case 'uuid-to-text':
      case 'bit-to-text':
      case 'mac-to-text':
      case 'clock-to-text':
      case 'composite-to-text':
      case 'array-to-text':
        return this.ioCast(node, node.operand, node.type)
      case 'array-text-literal':
        return {
          kind: 'constant',
          type: node.type,
          value: { kind: 'literal', literal: node, isNull: false },
          origins: [node],
          facts: { typmod: -1, collation: typeCollation(node.type) },
        }
      // NULL cast to a row type is the parser's NULL constant of that type.
      case 'composite-null':
        return {
          kind: 'constant',
          type: node.type,
          value: { kind: 'literal', literal: node, isNull: true },
          origins: [node],
          facts: { typmod: -1, collation: noCollation },
        }
      case 'interval-literal':
        return {
          kind: 'constant',
          type: node.type,
          value: { kind: 'literal', literal: node, isNull: false },
          origins: [node],
          facts: { typmod: node.modifier, collation: noCollation },
        }
    }
  }

  // A column's Var, or a statement parameter's Param. Either of a domain type has the domain's
  // type: read as it is, or as its base type through the RelabelType the parser adds, which has no
  // modifier and the input's collation; anywhere else its node is not told.
  private input(node: Extract<EvalExpression, { kind: 'input' }>): Simplified {
    // The placeholder of a stored CASE: its constant test value, or the placeholder itself.
    if (this.caseBindings.at(-1) === node.name) {
      const value = this.caseValue ?? this.caseTest
      if (value !== null) return withOrigins(value, [node])
    }
    // A parameter of an expanded body is its argument, which the pass already simplified and
    // which a second pass leaves as it is. The body's nodes above it took their collations from
    // the parameter when the body was parsed.
    const argument = this.substitutions.at(-1)?.get(node.name)
    if (argument !== undefined) {
      const copy = withOrigins(argument, [node])
      parsedFacts.set(copy, node.facts ?? unknownFacts)
      return copy
    }
    if (this.params.has(node.name))
      return {
        kind: 'param',
        type: node.type,
        name: node.name,
        origins: [node],
        facts: { typmod: null, collation: fixedCollation(node.type) },
      }
    const type = node.nominalType ?? node.type
    const facts: NodeFacts = node.facts ?? { typmod: null, collation: fixedCollation(type) }
    const variable: Simplified = {
      kind: node.parameter ? 'param' : 'var',
      type,
      name: node.name,
      origins: [node],
      facts,
    }
    if (node.nominalType === undefined || this.domainAsIs.has(node)) return variable
    const base = this.domainAsBase.get(node)
    if (base === undefined)
      return this.unknown(
        node.type,
        'binder-form',
        'a column of a domain type read as its base type',
        [node],
      )
    return {
      kind: 'relabel',
      type: base,
      operand: { ...variable, origins: [] },
      origins: [node],
      facts: { typmod: -1, collation: bubbledCollation(base, [variable]) },
    }
  }

  private certain(node: Extract<IrNode, { kind: 'certain' }>): Simplified {
    const expression = node.expression
    // eval_const_expressions copies a SQLValueFunction as it is.
    if ('executed' in node && node.executed)
      return {
        kind: 'var',
        type: expression.type,
        name: 'current_user',
        origins: [node],
        facts: { typmod: -1, collation: typeCollation(expression.type) },
      }
    if (!literalKinds.has(expression.kind))
      return this.unknown(expression.type, 'binder-form', `a bound ${expression.kind}`, [node])
    const untyped = 'untyped' in node && node.untyped === true
    return {
      kind: 'constant',
      type: irType(node),
      value: { kind: 'literal', literal: node, isNull: literalNullness(expression) },
      origins: [node],
      // A literal's Const has its type's collation, an untyped one none.
      facts: { typmod: -1, collation: untyped ? noCollation : typeCollation(expression.type) },
    }
  }

  // A cast of an untyped literal, which the parser turns into a constant of the target type with
  // no modifier and the type's collation.
  private literalCoercion(node: EvalExpression & { operand: EvalExpression }): Simplified {
    const operand = node.operand
    const isNull =
      operand.kind === 'certain' && 'value' in operand.expression
        ? operand.expression.value === null
        : null
    const type = irType(node)
    return {
      kind: 'constant',
      type,
      value: { kind: 'literal', literal: node, isNull },
      origins: [node],
      facts: { typmod: -1, collation: typeCollation(type) },
    }
  }

  // exprTypmod and exprCollation of a bound call: those parse analysis recorded on it, or for a
  // call in cast form the modifier its constant int4 second argument gives, and the collation its
  // arguments give.
  private callFacts(
    node: Extract<EvalExpression, { kind: 'call' }>,
    type: string,
    operands: readonly Simplified[],
  ): NodeFacts {
    if (node.facts) return node.facts
    const castForm =
      node.call.kind === 'cast' ||
      node.parsed?.form === 'length' ||
      node.parsed?.form === 'function'
    let typmod: number | null = -1
    if (castForm && operands.length >= 2 && operands.length <= 3) {
      const second = operands[1]!
      if (second.kind === 'unknown') typmod = null
      else if (second.kind === 'constant' && second.type === int4) {
        const known = constantKnown(second)
        typmod = known === null ? null : known.isNull ? -1 : constantInteger(second)
      }
    }
    return { typmod, collation: bubbledCollation(type, operands) }
  }

  // A call of a builtin function or operator, as PostgreSQL simplifies one: the arguments first,
  // then execution, then the function's planner support, then expansion of a SQL body.
  private call(node: Extract<EvalExpression, { kind: 'call' }>): Simplified {
    // A conversion the bound call reads its input through is how the evaluator computes the
    // function, no node of the parser's.
    const call = node.call
    if (call.signature === null) return this.relabel(node, node.operands[0]!)
    if (node.subscript) return this.fetch(node, call.signature)
    if (node.parsed?.form === 'none')
      return withOrigins(this.simplify(this.passThrough(node, node.operands[0]!)), [node])
    if (node.parsed?.form === 'unknown' || node.parsed?.form === 'coerce-via-io')
      return this.unknown(call.type, 'typmod-or-collation', 'whether the parser built this call', [
        node,
      ])
    const signature = call.signature
    const parameters: readonly string[] =
      builtinCallable(signature)?.args ?? this.facts.routine(signature)?.args ?? []
    // The arguments the parser passes, where the bound operands are their conversions to text.
    if (node.parsedOperands !== undefined)
      return this.routineCall(
        call,
        signature,
        () =>
          node.parsedOperands!.map((operand) =>
            this.simplify(this.inPlace(this.asWritten(operand))),
          ),
        [node],
        (operands) => this.callFacts(node, call.type, operands),
      )
    const cast = call.kind === 'cast' || node.parsed?.form === 'function'
    const moved = cast
      ? this.moveCollates(node.operands[0]!, call.type)
      : node.parsed?.form === 'length'
        ? this.lengthCollates(node.operands[0]!, call.type)
        : []
    if (moved === null)
      return this.unknown(call.type, 'catalog-fact', 'whether a cast target has collations', [node])
    if (moved.length > 0)
      return this.collated(
        this.routineCall(
          call,
          signature,
          () => [
            this.simplify(this.asWritten(node.operands[0]!)),
            ...node.operands.slice(1).map((operand) => this.simplify(operand)),
          ],
          [node],
          (operands) => this.callFacts(node, call.type, operands),
        ),
        moved,
        node,
      )
    return this.routineCall(
      call,
      signature,
      () =>
        node.operands.map((operand, index) => {
          // A cast is built over its operand as it is; a call coerces each argument to its
          // parameter's type, a domain's to its base type by a RelabelType.
          if (cast) return this.simplify(this.coerced(this.asWritten(operand), call.type))
          // Arguments past the parameters are those of a variadic one, each of its element type.
          const declared = parameters[index] ?? parameters.at(-1)
          const argument = this.argument(operand, declared)
          const simplified = this.simplify(
            node.parsed === undefined &&
              this.readsAsWritten(
                signature,
                index,
                operand,
                node.operands,
                node.facts !== undefined,
              )
              ? this.inPlace(argument)
              : argument,
          )
          const type = declared === undefined ? null : catalogScalarType(declared)
          return type === null ? simplified : this.toBase(simplified, type)
        }),
      [node],
      (operands) => this.callFacts(node, call.type, operands),
    )
  }

  // Whether the call reads an argument as the parser built it, so that a COLLATE on it stands
  // where the bound tree has it: the parameter has the argument's type, and the function is not
  // one a cast between those types names, which the parser would have built from a cast written
  // around the COLLATE.
  private readsAsWritten(
    signature: string,
    index: number,
    operand: IrNode,
    operands: readonly IrNode[] = [],
    // The parser built the call as written, as a function or an operator, not from a cast.
    written = false,
  ): boolean {
    const metadata = builtinCallable(signature)
    if (metadata === null) {
      // A routine of the catalog is never the cast between two types the binder binds.
      const parameter = this.facts.routine(signature)?.args[index]
      const type = irType(operand)
      return parameter !== undefined && type !== null && catalogScalarType(parameter) === type
    }
    // An argument past the parameters is one of a variadic "any" parameter, which the parser
    // passes as it is.
    const parameter =
      metadata.args[index] ??
      (metadata.kind === 'function' && metadata.variadic === 'pg_catalog."any"'
        ? metadata.args.at(-1)
        : undefined)
    const type = irType(operand)
    if (parameter === undefined || type === null) return false
    if (asWrittenPolymorphic.has(parameter)) return parsedTypeOf(operand) === type
    if (compatiblePolymorphic.has(parameter))
      return parsedTypeOf(operand) === type && this.compatibleAlike(metadata.args, operands)
    if (parameter !== type) return false
    return (
      written ||
      metadata.kind === 'operator' ||
      builtinCast(type, metadata.result)?.implementation !== signature
    )
  }

  // A function or operator call once its arguments are known: execution, planner support and
  // SQL-body expansion in that order, then the boolean equality rewrite for an operator.
  private routineCall(
    call: SqlCallableExpression,
    signature: string,
    operands: () => readonly Simplified[],
    origins: Origins,
    factsOf: (operands: readonly Simplified[]) => NodeFacts,
  ): Simplified {
    const type = call.type
    const routine = routineOf(signature, this.facts)
    if (routine === null)
      return this.unknown(type, 'catalog-fact', `no builtin ${signature}`, origins)
    const args = operands()
    const facts = factsOf(args)
    const user = builtinRoutineFacts(routine.identity) === null
    const build = (built: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type,
      call: { ...call, signature } as SqlCallableExpression & { readonly signature: string },
      operands: built,
      origins,
      ...(user ? { strict: routine.metadata.strict } : {}),
      facts: factsOf(built),
    })
    const outcome = this.simplifyFunction(routine, args, type, facts, true, build, origins)
    if (outcome.kind === 'replaced') return outcome.node
    if (outcome.kind === 'undecided')
      return this.unknown(type, outcome.reason, outcome.detail, origins, outcome.named)
    const kept = (node: Simplified): Simplified =>
      outcome.called === undefined || node.kind !== 'call'
        ? node
        : { ...node, called: outcome.called }
    if (outcome.nullOrKept) return kept(keptCall(outcome, build(args)))
    if (call.kind === 'operator' && isBooleanEquality(signature)) {
      const equality = this.booleanEquality(signature === booleanEqual, args, origins)
      if (equality) return equality
    }
    return kept(build(args))
  }

  // simplify_function: execution first; then, where a non-constant result is allowed, the planner
  // support function, whose result is taken as already simplified; then expansion of a SQL body.
  // `facts` are the modifier and collation the call's constant would have.
  private simplifyFunction(
    routine: Routine,
    operands: readonly Simplified[],
    type: string | null,
    facts: NodeFacts,
    allowNonConst: boolean,
    build: (operands: readonly Simplified[]) => Simplified,
    origins: Origins,
  ): CallOutcome {
    const evaluated = this.evaluateFunction(
      routine.identity,
      routine.metadata,
      operands,
      type,
      facts,
      build,
      origins,
      builtinRoutineFacts(routine.identity) === null ? routine.identity : undefined,
    )
    if (evaluated.kind !== 'kept' || !allowNonConst) return evaluated
    // Where the call may instead be a NULL constant, the tree kept has to be the call itself.
    if (evaluated.nullOrKept) {
      const rest = this.keptBeyondExecution(routine, operands, type, facts, origins)
      return rest.kind === 'kept'
        ? { ...evaluated, ...(rest.called === undefined ? {} : { called: rest.called }) }
        : {
            kind: 'undecided',
            reason: this.undecidedReason(operands),
            detail: 'whether a strict call has a NULL constant argument',
          }
    }
    return this.keptBeyondExecution(routine, operands, type, facts, origins)
  }

  // What simplify_function does with a call it does not execute: the planner support function,
  // then expansion of a SQL body.
  private keptBeyondExecution(
    routine: Routine,
    operands: readonly Simplified[],
    type: string | null,
    facts: NodeFacts,
    origins: Origins,
  ): CallOutcome {
    const identity = routine.identity
    const support = this.facts.support(identity)
    if (support === undefined)
      return { kind: 'undecided', reason: 'catalog-fact', detail: `planner support of ${identity}` }
    if (support !== null) {
      const port = simplifyingSupport.get(support)
      if (port) {
        const supported = this.support(port, operands, origins)
        if (supported.kind !== 'kept') return supported
      } else if (!otherSupport.has(support))
        return { kind: 'undecided', reason: 'support-function', detail: support }
    }
    const inlined = this.inline(routine, operands, type, facts, origins)
    if (inlined.kind !== 'kept' || builtinRoutineFacts(identity) !== null) return inlined
    return this.called(routine, operands, type, facts)
  }

  // A SQL function of the deployment's the planner keeps as a call: fmgr_sql runs its body at
  // each call, as a query of its own whose parameters are the arguments, so the call is that
  // query's value. fmgr_security_definer runs a SECURITY DEFINER function as its owner and one
  // with SET clauses under their settings, and a body of other than one SELECT of one expression
  // is a query the evaluator does not run.
  private called(
    routine: Routine,
    args: readonly Simplified[],
    type: string | null,
    facts: NodeFacts,
  ): CallOutcome {
    const { identity, metadata } = routine
    // The planner keeps the call all the same.
    const refused = (detail: string): CallOutcome => ({
      kind: 'kept',
      called: { kind: 'refused', detail },
    })
    const sql = metadata.sql
    if (sql === null) return refused(`a call of ${identity}, a function not written in SQL`)
    if (sql === undefined)
      return { kind: 'undecided', reason: 'catalog-fact', detail: `the SQL body of ${identity}` }
    if (metadata.kind !== 'function' || metadata.returnsSet || metadata.returnsRecord)
      return refused(`a call of ${identity}, which returns a set or a record`)
    if (this.active.includes(identity)) return refused(`a SQL function whose body calls itself`)
    // fmgr_security_definer runs the body as the function's owner, which only what reads the
    // current user tells apart, and under the settings its SET clauses give.
    const settings = routineSettings(sql.config)
    if (settings.other !== null)
      return refused(`a call of a SQL function whose SET clause sets ${settings.other}`)
    const searchPath = settings.searchPath === null ? this.searchPath : settings.searchPath.schemas
    const user = this.runningUser(sql)
    const scope = this.bodyScope(settings)
    // ExecInitFunc checks the privilege to execute, which the current user's roles decide.
    // Where the declared role is refused, keep the call in the planned tree so later planning
    // (short-circuiting, failing arguments) finishes and ExecInitExpr catches the refusal.
    if (!executableByEveryone(sql.acl)) {
      const executable = this.facts.executable?.(identity, this.user)
      if (executable === false) return { kind: 'kept' }
      if (executable !== true)
        return {
          kind: 'undecided',
          reason: 'execute-privilege',
          detail: `whether the session may execute ${identity}`,
        }
    }
    if (metadata.args.length !== args.length)
      return refused(`a call of ${identity} with arguments its parameters do not match`)
    if (type === null)
      return {
        kind: 'undecided',
        reason: 'catalog-fact',
        detail: 'the type of a SQL function call',
      }
    const bound = this.boundBody(metadata, sql, args, type, facts, searchPath, user)
    if (!('body' in bound))
      return bound.kind === 'kept'
        ? refused('a call of a SQL function whose body is not one SELECT of one expression')
        : bound
    const { body, columns } = bound
    const parameters = new Set(columns.map((column) => column.name))
    const calling = [...this.active, identity]
    // The body's query is planned with its parameters as they are, not folded, as the generic
    // plan plans it; a body kept as text is parsed first, and its literals read.
    const planner = new Simplifier(
      this.engine,
      this.facts,
      calling,
      searchPath,
      false,
      user,
      scope.settings,
      scope.planCacheMode,
    )
    let plan: Simplification
    let custom: readonly PlanHazard[] | 'maybe'
    try {
      if (bound.text) planner.parse(body.expression)
    } catch (error) {
      if (!(error instanceof PlanningFailed)) throw error
      // Both plans parse the body first, and fail there alike.
      plan = { outcome: 'raises', error: error.failure, evaluations: planner.evaluations }
      return this.run(body.expression, plan, columns, [], settings.evaluated, scope.planCacheMode)
    }
    try {
      plan = {
        outcome: 'simplified',
        tree: planner.root(body.expression, 'target'),
        evaluations: planner.evaluations,
        sublinks: planner.sublinks,
        untold: planner.untold,
      }
      custom = planHazards(plan.tree, parameters, this.facts)
    } catch (error) {
      if (!(error instanceof PlanningFailed)) throw error
      plan = { outcome: 'raises', error: error.failure, evaluations: planner.evaluations }
      custom = this.failingHazards(
        body.expression,
        bound.text,
        parameters,
        calling,
        searchPath,
        user,
        scope,
      )
    }
    return this.run(body.expression, plan, columns, custom, settings.evaluated, scope.planCacheMode)
  }

  private run(
    body: IrNode,
    plan: Simplification,
    columns: readonly CheckColumn[],
    custom: readonly PlanHazard[] | 'maybe',
    settings: readonly string[],
    planCacheMode: PlanCacheMode | null,
  ): CallOutcome {
    const parameters = columns.map((column) => column.name)
    return {
      kind: 'kept',
      called: {
        kind: 'run',
        body,
        plan,
        parameters,
        custom,
        settings,
        planCacheMode,
        customPass:
          planCacheMode === 'force_custom_plan' && plan.outcome === 'simplified'
            ? customPlanPass(plan.tree, new Set(parameters), this.facts)
            : null,
      },
    }
  }

  // The settings a SQL function's body is planned under: those in force with its SET clause
  // entries applied, and the plan cache mode it sets, or the one in force.
  private bodyScope(settings: ReturnType<typeof routineSettings>): BodyScope {
    return {
      settings:
        settings.evaluated.length > 0 ? [...this.settings, settings.evaluated] : this.settings,
      planCacheMode: settings.planCacheMode ?? this.planCacheMode,
    }
  }

  // Where the generic plan of a SQL function's query fails while it is planned: the hazards of the
  // constant it fails at, from the whole tree a pass that goes on past failures gives.
  private failingHazards(
    body: IrNode,
    text: boolean,
    parameters: ReadonlySet<string>,
    calling: readonly string[],
    searchPath: readonly string[] | null,
    user: string | null,
    scope: BodyScope,
  ): readonly PlanHazard[] | 'maybe' {
    const planner = new Simplifier(
      this.engine,
      this.facts,
      calling,
      searchPath,
      true,
      user,
      scope.settings,
      scope.planCacheMode,
    )
    let tree: Simplified
    try {
      if (text) planner.parse(body)
      tree = planner.root(body, 'target')
    } catch (error) {
      if (!(error instanceof PlanningFailed)) throw error
      // An error the server raises while it parses the body, before either plan.
      return []
    }
    const failing = planner.evaluations.find((evaluation) => evaluation.answer.kind === 'raises')
    if (failing === undefined) return 'maybe'
    return planHazards(tree, parameters, this.facts, failing.node)
  }

  // inline_function: a SQL function whose body is one plain SELECT of one expression, passing
  // every check in the source's order, becomes that expression over the call's arguments, given
  // the call's collation where the expression has another, and simplified again with the
  // function active, which keeps it from expanding itself.
  private inline(
    routine: Routine,
    args: readonly Simplified[],
    type: string | null,
    facts: NodeFacts,
    origins: Origins,
  ): CallOutcome {
    const kept: CallOutcome = { kind: 'kept' }
    const undecided = (reason: UnknownReason, detail: string): CallOutcome => ({
      kind: 'undecided',
      reason,
      detail,
    })
    const { identity, metadata } = routine
    const sql = metadata.sql
    if (sql === null) return kept
    if (sql === undefined) return undecided('catalog-fact', `the SQL body of ${identity}`)
    if (
      metadata.kind !== 'function' ||
      sql.securityDefiner ||
      metadata.returnsSet ||
      metadata.returnsRecord ||
      sql.config !== null ||
      metadata.args.length !== args.length
    )
      return kept
    if (this.active.includes(identity)) return kept
    // inline_function expands only a function the current user may execute.
    if (!executableByEveryone(sql.acl)) {
      const executable = this.facts.executable?.(identity, this.user)
      if (executable === false) return kept
      if (executable === undefined)
        return undecided('execute-privilege', `whether the session may execute ${identity}`)
    }
    if (type === null) return undecided('catalog-fact', 'the type of a SQL function call')
    const bound = this.boundBody(metadata, sql, args, type, facts)
    if (!('body' in bound)) return bound
    const { body, columns } = bound
    // A body whose value the database decides gives the call that value, expanded in place or
    // run: what it names decides it. A strict function's call is NULL for a NULL argument either
    // way, since an expanded strict body is strict in every node and reads every parameter, so
    // the call is taken as kept, which computes that NULL without the body.
    const decided = databaseBody(body.expression)
    if (decided !== null && metadata.strict && builtinRoutineFacts(identity) === null) return kept
    if (decided !== null)
      return {
        kind: 'undecided',
        reason: 'deployment',
        detail: 'a SQL body whose value the database decides',
        named: decided,
      }
    // A body kept as text is parsed here, before any check on it, and its literals with it.
    if (bound.text) this.parse(body.expression)
    const names = new Set(columns.map((column) => column.name))
    const parsed = bodyParseFacts(body.expression, names)
    const fails: string[] = []
    const maybes: { reason: UnknownReason; detail: string }[] = []
    const judge = (answer: Three, fail: string, reason: UnknownReason, detail: string) => {
      if (answer === 'yes') fails.push(fail)
      else if (answer === 'maybe') maybes.push({ reason, detail })
    }
    const called = parsed.routines.map((signature) => routineOf(signature, this.facts))
    const converting = [...parsed.routines, ...parsed.conversions].map((signature) =>
      routineOf(signature, this.facts),
    )
    const anyOf =
      (routines: readonly (Routine | null)[]) =>
      (test: (routine: RoutineFacts) => boolean): Three =>
        routines.some((routine) => routine !== null && test(routine.metadata))
          ? 'yes'
          : routines.some((routine) => routine === null) || parsed.untold !== null
            ? 'maybe'
            : 'no'
    // Volatility counts every function a node calls; strictness not those of a CoerceViaIO or an
    // array cast's elements.
    const anyCalled = anyOf(converting)
    const anyStrictness = anyOf(called)
    // Not told where a node of the body is not, or a routine it calls is not known.
    const bodyReason: UnknownReason = parsed.untold !== null ? 'unported-node' : 'catalog-fact'
    // The body may not be more volatile than the function is declared: a transaction's date or
    // time is stable.
    if (metadata.volatility === 'i' && parsed.readsSession) fails.push('mutable')
    if (metadata.volatility === 'i')
      judge(
        anyCalled((routine) => routine.volatility !== 'i'),
        'mutable',
        bodyReason,
        'whether a SQL body calls a function that is not immutable',
      )
    else if (metadata.volatility === 's')
      judge(
        anyCalled((routine) => routine.volatility === 'v'),
        'volatile',
        bodyReason,
        'whether a SQL body calls a volatile function',
      )
    // A strict function's body must be strict in every node.
    if (metadata.strict) {
      const called = anyStrictness((routine) => !routine.strict)
      judge(
        parsed.nonStrict === true || called === 'yes'
          ? 'yes'
          : parsed.nonStrict === null || called === 'maybe'
            ? 'maybe'
            : 'no',
        'non-strict',
        bodyReason,
        'whether a SQL body is strict in every node',
      )
    }
    for (const arg of args)
      judge(
        containsContextDependent(arg),
        'context',
        'undecided-child',
        'whether an argument holds a CASE placeholder',
      )
    columns.forEach((column, index) => {
      const uses = parsed.uses.get(column.name) ?? 0
      if (parsed.untold !== null && uses <= 1)
        return judge('maybe', '', 'unported-node', 'how often a SQL body reads a parameter')
      if (uses === 0) {
        if (metadata.strict) fails.push('unused')
        return
      }
      if (uses === 1) return
      // A parameter read more than once must be cheap and not volatile.
      const arg = args[index]!
      judge(
        containsSubplans(arg),
        'subplan',
        'undecided-child',
        'whether an argument holds a subquery',
      )
      const cost = operatorCost(arg, this.facts)
      if (cost === null)
        judge('maybe', '', 'undecided-child', 'the cost of an argument read more than once')
      // Over ten operators' cost, the argument is costly unless the session costs operators at 0.
      else if (cost > 10)
        judge('maybe', '', 'planner-setting', 'whether an argument read more than once is costly')
      judge(
        containsFunctions(arg, new Set(['v']), this.facts),
        'volatile argument',
        'undecided-child',
        'whether an argument read more than once is volatile',
      )
    })
    if (fails.length > 0) return kept
    if (maybes.length > 0) return undecided(maybes[0]!.reason, maybes[0]!.detail)
    // The expression's collation before it is simplified: a parameter's is its argument's.
    const top =
      body.expression.kind === 'eval-scalar' ? body.expression.expression : body.expression
    const own =
      top.kind === 'input' && names.has(top.name) && (top.omitted ?? []).length === 0
        ? args[Number(top.name.slice(1)) - 1]!.facts.collation
        : parsedCollation(top)
    if (facts.collation === null)
      return undecided('typmod-or-collation', 'the collation of a SQL function call')
    let collate: CollationFact | null = null
    if (facts.collation.form !== 'none') {
      if (own === null)
        return undecided('typmod-or-collation', 'the collation of an expanded SQL body')
      if (own.form !== 'none') {
        const same = sameCollation(own, facts.collation)
        if (same === null) return undecided('typmod-or-collation', 'whether two collations are one')
        if (!same) collate = facts.collation
      }
    }
    this.active.push(identity)
    this.substitutions.push(new Map(columns.map((column, index) => [column.name, args[index]!])))
    let expanded: Simplified
    try {
      // The body is the target of its own query, read as a target is.
      this.asWritten(top)
      expanded = this.simplify(this.inPlace(body.expression))
    } finally {
      this.active.pop()
      this.substitutions.pop()
    }
    if (collate !== null)
      expanded = this.applyRelabel(expanded, expanded.type, expanded.facts.typmod, collate, [])
    const replaced = withOrigins(expanded, origins)
    expandedCalls.set(replaced, {
      immutable: metadata.volatility === 'i',
      called: () => this.called(routine, args, type, facts),
    })
    return { kind: 'replaced', node: replaced }
  }

  // A SQL function's body as the parser analyzes it for the call: one plain SELECT of one
  // expression, bound over its parameters, its result coerced to the declared type as
  // check_sql_fn_retval coerces it; kept for a body of any other form.
  private boundBody(
    metadata: RoutineFacts,
    sql: SqlRoutine,
    args: readonly Simplified[],
    type: string,
    facts: NodeFacts,
    // The search path a body kept as text is parsed under, null for the session's.
    searchPath: readonly string[] | null = this.searchPath,
    // The role the body runs as, null for the session's current user.
    user: string | null = this.user,
  ):
    | {
        readonly body: { readonly expression: IrNode; readonly type: string | null }
        readonly columns: readonly CheckColumn[]
        // Whether the body is text, parsed where the call is planned.
        readonly text: boolean
      }
    | CallOutcome {
    const query = bodyQuery(sql, searchPath, user)
    if (query.kind === 'kept') return { kind: 'kept' }
    if (query.kind === 'undecided')
      return { kind: 'undecided', reason: query.reason, detail: query.detail }
    const target = withParameterColumns(query.target, sql)
    if (target === null)
      return { kind: 'undecided', reason: 'unbound', detail: 'a parameter reference in a SQL body' }
    const columns = this.parameterColumns(metadata, args, type, facts, query.text)
    if (!Array.isArray(columns)) return columns as CallOutcome
    // A body kept as text resolves its names through the search path; a stored one holds them.
    // current_schema reads the path where the body runs, either way.
    const active = activePath(searchPath, user, sql.namespaces)
    const context = {
      path: query.path,
      user,
      schema: active.kind === 'path' ? pathSchema(active.explicit) : null,
      namespaces: sql.namespaces,
    }
    let body = this.facts.bindBody(target, columns, context)
    // check_sql_fn_retval coerces the expression to the declared type where they differ, in
    // assignment context: an untyped literal becomes a constant of that type, and a type with an
    // implicit or assignment cast takes the cast an explicit one would pick.
    const literal = target !== null && typeof target === 'object' && 'A_Const' in target
    const coercion =
      body === null || body.type === null || body.type === type
        ? null
        : builtinCast(body.type, type)?.context
    const typeName = pgCatalogTypeName(type)
    if (typeName !== null && ((body === null && literal) || coercion === 'i' || coercion === 'a'))
      body = this.facts.bindBody({ TypeCast: { arg: target, typeName } }, columns, context)
    if (body === null)
      return { kind: 'undecided', reason: 'unbound', detail: 'a SQL body the binder does not bind' }
    // check_sql_fn_retval makes the value one of the declared type, which the database decides
    // where the body's value is the database's.
    if (body.expression.kind === 'uncertain' && body.expression.reason === 'context')
      body = {
        expression: {
          kind: 'eval-scalar',
          expression: {
            kind: 'uncertain',
            type,
            reason: 'context',
            ...(body.expression.waits ? { waits: body.expression.waits } : {}),
          },
        },
        type,
      }
    if (body.type !== type)
      return {
        kind: 'undecided',
        reason: 'unported-node',
        detail: 'a SQL body of a type its function result coerces',
      }
    return { body, columns, text: query.text }
  }

  // The body of a SQL function simplified as the planner of the function's own query simplifies
  // it, each parameter standing for the given node, with nothing it records kept: the outcome is
  // its tree, or the error a computation in it fails with.
  // The role a SQL function's body runs as: fmgr_security_definer runs a SECURITY DEFINER one as
  // its owner, null where the catalog does not name the owner; any other runs as its caller.
  private runningUser(sql: SqlRoutine): string | null {
    return sql.securityDefiner ? sql.owner : this.user
  }

  private bodyPlanned(
    identity: string,
    body: IrNode,
    columns: readonly CheckColumn[],
    stand: (index: number) => Simplified,
    // The search path the function's SET clause runs its query under, null for the session's.
    searchPath: readonly string[] | null,
    // The role the query runs as, null for the session's current user.
    user: string | null,
    scope: BodyScope,
  ):
    | { readonly kind: 'tree'; readonly tree: Simplified; readonly clean: boolean }
    | { readonly kind: 'raises'; readonly error: PlanningError; readonly node: Evaluation } {
    const evaluations = this.evaluations.length
    const causes = this.causes.length
    const reached = this.reached
    const outerPath = this.searchPath
    const outerUser = this.user
    const outerSettings = this.settings
    const outerMode = this.planCacheMode
    this.reached = 'certain'
    this.searchPath = searchPath ?? outerPath
    this.user = user
    this.settings = scope.settings
    this.planCacheMode = scope.planCacheMode
    this.active.push(identity)
    this.substitutions.push(new Map(columns.map((column, index) => [column.name, stand(index)])))
    try {
      const tree = this.simplify(this.inPlace(body))
      const clean =
        this.reached === 'certain' &&
        this.evaluations
          .slice(evaluations)
          .every((evaluation) => evaluation.answer.kind === 'value') &&
        ![...simplifiedNodes(tree)].some((node) => node.kind === 'unknown')
      return { kind: 'tree', tree, clean }
    } catch (error) {
      if (!(error instanceof PlanningFailed)) throw error
      return { kind: 'raises', error: error.failure, node: this.evaluations.at(-1)! }
    } finally {
      this.active.pop()
      this.substitutions.pop()
      this.evaluations.length = evaluations
      this.causes.length = causes
      this.reached = reached
      this.searchPath = outerPath
      this.user = outerUser
      this.settings = outerSettings
      this.planCacheMode = outerMode
    }
  }

  // An argument computed under the caller's settings, standing for a parameter of a body computed
  // under the function's SET clause entries: a constant whose expression is read under the
  // caller's; null where whether it is NULL is not told.
  private callerConstant(operand: Simplified): Simplified | null {
    if (operand.kind !== 'constant') return null
    const value = operand.value
    if (value.kind === 'made') return operand
    const known = constantKnown(operand)
    const expression =
      value.kind === 'computed'
        ? value.value.expression
        : value.kind === 'literal'
          ? value.literal
          : null
    const type = expression === null ? null : irType(expression)
    if (known === null || expression === null || type === null) return null
    const read = {
      kind: 'caller-settings',
      type: type as ScalarType,
      operand: expression as EvalExpression,
    } satisfies EvalExpression
    return { ...operand, value: { kind: 'computed', value: { ...known, expression: read } } }
  }

  // What the generic plan of a SQL function's query computes when it runs over the arguments, the
  // evaluator computing it as the executor does.
  private genericRun(
    tree: Simplified,
    columns: readonly CheckColumn[],
    operands: readonly Simplified[],
  ): EngineAnswer {
    const names = new Map(columns.map((column, index) => [column.name, operands[index]!]))
    const bind = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(bind)
      if (value === null || typeof value !== 'object') return value
      const node = value as Record<string, unknown>
      if (node['kind'] === 'param' && typeof node['name'] === 'string' && names.has(node['name']))
        return names.get(node['name'])
      return Object.fromEntries(
        Object.entries(node).map(([key, item]) =>
          // Origins and computed values are bound nodes, which hold no parameter of the pass.
          key === 'origins' || key === 'facts' || key === 'value' || key === 'from'
            ? [key, item]
            : [key, bind(item)],
        ),
      )
    }
    const run = bind(tree) as Simplified
    // The body is the value of its query's target, not the boolean wrapper the binder puts on it.
    const value = {
      ...run,
      origins: run.origins.filter((origin) => origin.kind !== 'eval-scalar'),
    } as Simplified
    return this.engine(value, this.settings)
  }

  // fmgr_sql running a SQL function over constant arguments while the planner simplifies a call:
  // the function's query is planned with its parameters as the constants when the plan cache
  // builds a custom plan, and as parameters when it builds the generic one, which plan_cache_mode
  // and the function's earlier runs choose; the value is known where the two plans agree, or
  // where plan_cache_mode forces one. A body other than one SELECT of one expression, or a function of another
  // language, is not computed.
  private executeBody(
    identity: string,
    metadata: RoutineFacts,
    operands: readonly Simplified[],
    type: string | null,
    facts: NodeFacts,
    build: (operands: readonly Simplified[]) => Simplified,
    origins: Origins,
  ): CallOutcome {
    const call = build(operands)
    const notComputed = (reason: NotComputedReason): CallOutcome => {
      this.evaluations.push(this.reachedEvaluation(call, { kind: 'not-computed', reason }))
      this.reached = 'maybe'
      return { kind: 'replaced', node: this.pending(type, reason, origins, facts, call) }
    }
    const sql = metadata.sql
    if (sql === undefined || sql === null || type === null) return notComputed('unsupported')
    // fmgr_security_definer runs the function under the settings its SET clauses give.
    const settings = routineSettings(sql.config)
    if (settings.other !== null) return notComputed('unsupported')
    const searchPath = settings.searchPath === null ? this.searchPath : settings.searchPath.schemas
    const user = this.runningUser(sql)
    const scope = this.bodyScope(settings)
    if (operands.some((operand) => operand.kind !== 'constant')) return notComputed('unsupported')
    // The arguments were computed under the caller's settings, which the body's are not.
    const standing =
      settings.evaluated.length === 0
        ? operands
        : operands.map((operand) => this.callerConstant(operand))
    if (standing.some((operand) => operand === null)) return notComputed('unsupported')
    const values = standing as readonly Simplified[]
    const bound = this.boundBody(metadata, sql, operands, type, facts, searchPath, user)
    if (!('body' in bound))
      return notComputed(
        bound.kind === 'undecided' && sessionReasons.has(bound.reason) ? 'database' : 'unsupported',
      )
    const { body, columns } = bound
    // Running a body kept as text parses it first, and its literals with it, whichever plan runs.
    if (bound.text) {
      const outerSettings = this.settings
      this.settings = scope.settings
      try {
        this.parse(body.expression)
      } finally {
        this.settings = outerSettings
      }
    }
    const custom = () =>
      this.bodyPlanned(
        identity,
        body.expression,
        columns,
        (index) => values[index]!,
        searchPath,
        user,
        scope,
      )
    const generic = () =>
      this.bodyPlanned(
        identity,
        body.expression,
        columns,
        (index) => ({
          kind: 'param',
          type: operands[index]!.type,
          name: columns[index]!.name,
          origins: [],
          facts: operands[index]!.facts,
        }),
        searchPath,
        user,
        scope,
      )
    // The run of the generic plan over the arguments, under the function's settings.
    const genericRun = (tree: Simplified): EngineAnswer => {
      const outerSettings = this.settings
      this.settings = scope.settings
      try {
        return this.genericRun(tree, columns, values)
      } finally {
        this.settings = outerSettings
      }
    }
    const fails = (error: PlanningError, node: Evaluation): CallOutcome => {
      this.evaluations.push(node)
      if (this.reached === 'certain') throw new PlanningFailed(error)
      return notComputed('unsupported')
    }
    // A body the plan leaves something of runs it, which is not computed here. A body that is an
    // argument gives the argument's value, which the caller computed.
    const value = (planned: ReturnType<typeof custom>): CallOutcome => {
      if (planned.kind !== 'tree' || !planned.clean || planned.tree.kind !== 'constant')
        return notComputed('unsupported')
      const tree = planned.tree
      const result =
        tree.value.kind === 'computed' && tree.value.value.expression.kind === 'caller-settings'
          ? {
              ...tree,
              value: {
                ...tree.value,
                value: { ...tree.value.value, expression: tree.value.value.expression.operand },
              },
            }
          : tree
      return {
        kind: 'replaced',
        node: { ...withOrigins(result, origins), type, facts } as Simplified,
      }
    }
    // plan_cache_mode forces one plan for every call.
    if (scope.planCacheMode === 'force_custom_plan') {
      const planned = custom()
      return planned.kind === 'raises' ? fails(planned.error, planned.node) : value(planned)
    }
    if (scope.planCacheMode === 'force_generic_plan') {
      const planned = generic()
      if (planned.kind === 'raises') return fails(planned.error, planned.node)
      if (!planned.clean) return notComputed('unsupported')
      const run = genericRun(planned.tree)
      if (run.kind === 'raises')
        return fails(run.error, this.reachedEvaluation(call, { kind: 'raises', error: run.error }))
      if (run.kind === 'not-computed') return notComputed(run.reason)
      return {
        kind: 'replaced',
        node: {
          kind: 'constant',
          type,
          value: { kind: 'computed', value: run.value },
          origins,
          facts,
        },
      }
    }
    const customPlan = custom()
    const genericPlan = generic()
    if (genericPlan.kind === 'tree' && !genericPlan.clean) return notComputed('unsupported')
    if (customPlan.kind === 'raises') {
      // The generic plan fails too: while it is planned, or where its run computes what the
      // custom plan computed while planning.
      const run = genericPlan.kind === 'raises' ? null : genericRun(genericPlan.tree)
      const failure =
        genericPlan.kind === 'raises'
          ? genericPlan.error
          : run?.kind === 'raises'
            ? run.error
            : null
      if (failure === null || failure.code !== customPlan.error.code) return notComputed('database')
      return fails(customPlan.error, customPlan.node)
    }
    if (genericPlan.kind === 'raises') return notComputed('database')
    return value(customPlan)
  }

  // The columns a SQL body's parameters bind as: each of its declared type, or of its argument's
  // where the declared type is polymorphic, with no modifier, and with the type's collation or,
  // for a body parsed at the call, the call's input collation.
  private parameterColumns(
    metadata: RoutineFacts,
    args: readonly Simplified[],
    type: string,
    facts: NodeFacts,
    text: boolean,
  ): CheckColumn[] | CallOutcome {
    const undecided = (reason: UnknownReason, detail: string): CallOutcome => ({
      kind: 'undecided',
      reason,
      detail,
    })
    const columns: CheckColumn[] = []
    let input: CollationFact | null | undefined
    for (const [index, declared] of metadata.args.entries()) {
      const actual = args[index]!.type
      const name = polymorphicTypes.has(declared)
        ? actual?.startsWith('array:')
          ? `${actual.slice('array:'.length)}[]`
          : actual
        : declared
      const builtin = name === null ? null : catalogScalarType(name)
      const scalar =
        builtin !== null &&
        (builtin.startsWith('pg_catalog.') || builtin.startsWith('array:pg_catalog.'))
          ? builtin
          : polymorphicTypes.has(declared)
            ? actual
            : (builtin ?? declaredDeploymentType(declared, actual))
      // A type of the deployment's binds by the name the catalog gives it.
      const named =
        scalar === null
          ? null
          : scalar === builtin
            ? { name: name!, row: false }
            : deploymentTypeName(scalar)
      if (scalar === null || named === null)
        return undecided('catalog-fact', 'the type of a SQL function parameter')
      let collation = parameterCollation(scalar)
      if (collation === null)
        return undecided('catalog-fact', 'the collation of a SQL function parameter type')
      if (collation.form !== 'none' && text) {
        // sql_fn_make_param: the call's input collation, where it has one, overrides the type's.
        if (input === undefined) {
          // A call of a collatable type has its input collation as its own, where an argument
          // gives one.
          if (collatable(type) !== true || facts.collation === null)
            return undecided('typmod-or-collation', 'the input collation of a SQL function call')
          input =
            args.some((arg) => collatable(arg.type) === true) && facts.collation.form !== 'none'
              ? facts.collation
              : null
        }
        if (input !== null) collation = input
      }
      const flags = collationFlags(collation)
      if (flags === null)
        return undecided('typmod-or-collation', 'the collation of a SQL function parameter')
      columns.push({
        name: `$${index + 1}`,
        typeName: named.name,
        typeMod: -1,
        isRowType: named.row,
        collationDeterministic: true,
        ...flags,
      })
    }
    return columns
  }

  // A strict function with a NULL constant argument is never called, whatever its volatility and
  // its other arguments; otherwise only an immutable one over constants alone is executed.
  private evaluateFunction(
    identity: string,
    metadata: RoutineFacts,
    operands: readonly Simplified[],
    type: string | null,
    facts: NodeFacts,
    build: (operands: readonly Simplified[]) => Simplified,
    origins: Origins,
    // A routine of the deployment's, which the evaluator runs through its SQL body.
    user?: string,
  ): CallOutcome {
    if (metadata.returnsSet || metadata.returnsRecord) return { kind: 'kept' }
    const nullArgument = this.anyNullConstant(operands)
    const nonConstant = this.anyNonConstant(operands)
    if (metadata.strict && nullArgument === 'yes')
      return { kind: 'replaced', node: this.made(type, true, null, origins, facts) }
    const executes: Three =
      nonConstant === 'yes'
        ? 'no'
        : nonConstant === 'maybe'
          ? 'maybe'
          : metadata.volatility === 'i'
            ? 'yes'
            : 'no'
    if (metadata.strict && nullArgument === 'maybe') {
      // Either branch gives a constant only when the call would otherwise be executed.
      if (executes === 'yes') {
        const restricted =
          this.facts.executable !== undefined
            ? this.facts.executable(identity, this.user) !== true
            : user !== undefined &&
              metadata.sql !== undefined &&
              metadata.sql !== null &&
              !executableByEveryone(metadata.sql.acl)
        if (restricted) {
          const call = build(operands)
          this.evaluations.push(
            this.reachedEvaluation(call, { kind: 'not-computed', reason: 'database' }),
          )
          this.reached = 'maybe'
          return { kind: 'replaced', node: this.pending(type, 'database', origins, facts, call) }
        }
        return { kind: 'replaced', node: this.evaluate(build(operands), type, facts, origins) }
      }
      // Over constants and calls that are each a NULL constant or kept, the call is a NULL
      // constant or kept: evaluating it reads only those, and a strict call over a NULL returns
      // NULL, so the two trees agree on every row and neither executes anything while planning.
      if (
        operands.every(
          (operand) =>
            operand.kind === 'constant' || (operand.kind === 'call' && operand.nullOrKept),
        )
      )
        return { kind: 'kept', nullOrKept: true }
      return {
        kind: 'undecided',
        reason: this.undecidedReason(operands),
        detail: 'whether a strict call has a NULL constant argument',
      }
    }
    if (executes === 'maybe')
      return {
        kind: 'undecided',
        reason: 'undecided-child',
        detail: 'whether every argument is a constant',
      }
    if (executes === 'yes') {
      // evaluate_expr runs ExecInitExpr -> ExecInitFunc, which checks EXECUTE before running.
      const executable = this.facts.executable?.(identity, this.user)
      if (executable === false) {
        const name = functionIdentityName(identity)
        const call = build(operands)
        if (name !== null) {
          const error: PlanningError = {
            code: '42501',
            message: `permission denied for function ${name}`,
          }
          if (this.reached === 'certain') throw new PlanningFailed(error)
          const failing: Simplified = {
            kind: 'constant',
            type,
            value: {
              kind: 'literal',
              literal: { kind: 'parse-error', state: error.code, message: error.message },
              isNull: null,
            },
            origins,
            facts,
          }
          this.evaluations.push(this.reachedEvaluation(failing, { kind: 'raises', error }))
          return {
            kind: 'replaced',
            node: this.pending(type, 'database', origins, facts, failing, this.throughFailures),
          }
        }
        this.evaluations.push(
          this.reachedEvaluation(call, { kind: 'not-computed', reason: 'database' }),
        )
        this.reached = 'maybe'
        return { kind: 'replaced', node: this.pending(type, 'database', origins, facts, call) }
      }
      if (
        executable === undefined &&
        (this.facts.executable !== undefined ||
          (user !== undefined &&
            metadata.sql !== undefined &&
            metadata.sql !== null &&
            !executableByEveryone(metadata.sql.acl)))
      ) {
        const call = build(operands)
        this.evaluations.push(
          this.reachedEvaluation(call, { kind: 'not-computed', reason: 'database' }),
        )
        this.reached = 'maybe'
        return { kind: 'replaced', node: this.pending(type, 'database', origins, facts, call) }
      }
      if (user !== undefined)
        return this.executeBody(user, metadata, operands, type, facts, build, origins)
      return { kind: 'replaced', node: this.evaluate(build(operands), type, facts, origins) }
    }
    return { kind: 'kept' }
  }

  private undecidedReason(operands: readonly Simplified[]): UnknownReason {
    return operands.some((operand) => operand.kind === 'unknown')
      ? 'undecided-child'
      : 'constant-value'
  }

  private anyNullConstant(operands: readonly (Simplified | null)[]): Three {
    let result: Three = 'no'
    for (const operand of operands) {
      if (operand === null) continue
      if (operand.kind === 'unknown' || (operand.kind === 'call' && operand.nullOrKept))
        result = 'maybe'
      else if (operand.kind === 'constant') {
        const known = constantKnown(operand)
        if (known === null) result = 'maybe'
        else if (known.isNull) return 'yes'
      }
    }
    return result
  }

  private anyNonConstant(operands: readonly (Simplified | null)[]): Three {
    let result: Three = 'no'
    for (const operand of operands) {
      if (operand === null || operand.kind === 'constant') continue
      // A call that may be a NULL constant is one where it is NULL.
      if (operand.kind === 'unknown' || (operand.kind === 'call' && operand.nullOrKept))
        result = 'maybe'
      else return 'yes'
    }
    return result
  }

  // A planner support function's answer to a request to simplify the call.
  private support(
    [port, order]: readonly [SupportPort, 'range-first' | 'range-last'],
    operands: readonly Simplified[],
    origins: Origins,
  ): CallOutcome {
    if (port === 'range') {
      const [range, element] =
        order === 'range-first' ? [operands[0]!, operands[1]!] : [operands[1]!, operands[0]!]
      return this.rangeSupport(range, element, origins)
    }
    return this.lengthSupport(port, operands, origins)
  }

  // A length coercion whose new modifier, a constant, cannot change the value is the source
  // relabelled to that modifier.
  private lengthSupport(
    port: Exclude<SupportPort, 'range'>,
    operands: readonly Simplified[],
    origins: Origins,
  ): CallOutcome {
    const [source, modifier] = operands as [Simplified, Simplified]
    if (modifier.kind === 'unknown')
      return {
        kind: 'undecided',
        reason: 'undecided-child',
        detail: 'whether a length coercion has a constant modifier',
      }
    if (modifier.kind !== 'constant') return { kind: 'kept' }
    const known = constantKnown(modifier)
    if (known === null)
      return {
        kind: 'undecided',
        reason: 'constant-value',
        detail: 'the modifier of a length coercion',
      }
    if (known.isNull) return { kind: 'kept' }
    const target = constantInteger(modifier)
    if (target === null)
      return {
        kind: 'undecided',
        reason: 'constant-value',
        detail: 'the modifier of a length coercion',
      }
    const old = source.facts.typmod
    const noop = lengthNoop(port, old, target)
    if (noop === null)
      return {
        kind: 'undecided',
        reason: source.kind === 'unknown' ? 'undecided-child' : 'typmod-or-collation',
        detail: 'the modifier of a length coercion source',
      }
    if (!noop) return { kind: 'kept' }
    return {
      kind: 'replaced',
      node: this.applyRelabel(source, source.type, target, source.facts.collation, origins),
    }
  }

  // An element tested against a constant range: no element of an empty range, every element of
  // one unbounded both ways, otherwise a comparison with each finite bound by the operators of the
  // range's B-tree family, both only for an element that is not volatile and cheap.
  private rangeSupport(range: Simplified, element: Simplified, origins: Origins): CallOutcome {
    if (range.kind === 'unknown')
      return {
        kind: 'undecided',
        reason: 'undecided-child',
        detail: 'whether a range is a constant',
      }
    if (range.kind !== 'constant') return { kind: 'kept' }
    const known = constantKnown(range)
    if (known === null)
      return { kind: 'undecided', reason: 'constant-value', detail: 'a constant range' }
    if (known.isNull) return { kind: 'kept' }
    // A range type of the deployment's has the subtype and B-tree comparator its creation
    // captured, which name its rngsubopc family as a builtin range type's do.
    const captured = range.type === null ? null : rangeTypeProfile(range.type)
    const metadata =
      range.type === null
        ? null
        : (builtinRangeType(range.type) ??
          (captured?.captured
            ? {
                identity: captured.identity,
                subtype: captured.elementType,
                comparator: captured.comparator,
              }
            : null))
    if (metadata === null)
      return { kind: 'undecided', reason: 'catalog-fact', detail: `the range type ${range.type}` }
    const elementType = metadata.subtype
    const ask = (name: string, type: string): EngineAnswer =>
      this.read({
        kind: 'call',
        type,
        call: {
          kind: 'function',
          signature: `function:${JSON.stringify(['pg_catalog', name])}(pg_catalog.anyrange)`,
          type,
        } as SqlCallableExpression & { readonly signature: string },
        operands: [range],
        origins: [],
        facts: plainFacts,
      })
    const truth = (name: string): boolean | null => {
      const answer = ask(name, bool)
      return answer.kind === 'value' ? answer.value.truth : null
    }
    const undecided: CallOutcome = {
      kind: 'undecided',
      reason: 'constant-value',
      detail: 'the bounds of a constant range',
    }
    const empty = truth('isempty')
    if (empty === null) return undecided
    if (empty) return { kind: 'replaced', node: this.made(bool, false, false, origins) }
    const lowerInfinite = truth('lower_inf')
    const upperInfinite = truth('upper_inf')
    if (lowerInfinite === null || upperInfinite === null) return undecided
    if (lowerInfinite && upperInfinite)
      return { kind: 'replaced', node: this.made(bool, false, true, origins) }
    if (!lowerInfinite && !upperInfinite) {
      const volatile = containsFunctions(element, new Set(['v']), this.facts)
      if (volatile === 'yes') return { kind: 'kept' }
      const sublink = [...simplifiedNodes(element)].some((node) => node.kind === 'sublink')
      if (sublink) return { kind: 'kept' }
      const cost = operatorCost(element, this.facts)
      if (volatile === 'maybe' || cost === null)
        return {
          kind: 'undecided',
          reason: 'undecided-child',
          detail: 'whether a range element is volatile or costly',
        }
      // Over ten operators' cost, the element is costly unless the session costs operators at 0.
      if (cost > 10)
        return {
          kind: 'undecided',
          reason: 'planner-setting',
          detail: 'whether a range element is costly',
        }
    }
    const bound = (lower: boolean): Simplified | CallOutcome => {
      const inclusive = truth(lower ? 'lower_inc' : 'upper_inc')
      if (inclusive === null) return undecided
      const strategy = lower ? (inclusive ? 4 : 5) : inclusive ? 2 : 1
      const operator = rangeBoundOperator(metadata.comparator, elementType, strategy)
      if (operator === null)
        return {
          kind: 'undecided',
          reason: 'catalog-fact',
          detail: `the B-tree family of ${metadata.identity}`,
        }
      const value = ask(lower ? 'lower' : 'upper', elementType)
      if (value.kind !== 'value') return undecided
      const constant: Simplified = {
        kind: 'constant',
        type: elementType,
        value: { kind: 'computed', value: value.value },
        origins: [],
        facts: { typmod: -1, collation: typeCollation(elementType) },
      }
      return {
        kind: 'call',
        type: bool,
        call: { kind: 'operator', signature: operator, type: bool } as SqlCallableExpression & {
          readonly signature: string
        },
        operands: [element, constant],
        origins,
        facts: plainFacts,
      }
    }
    const parts: Simplified[] = []
    if (!lowerInfinite) {
      const lower = bound(true)
      if (!('origins' in lower)) return lower
      parts.push(lower)
    }
    if (!upperInfinite) {
      const upper = bound(false)
      if (!('origins' in upper)) return upper
      parts.push(upper)
    }
    if (parts.length === 1) return { kind: 'replaced', node: parts[0]! }
    return {
      kind: 'replaced',
      node: {
        kind: 'bool',
        type: bool,
        operation: 'and',
        operands: parts,
        origins,
        facts: plainFacts,
      },
    }
  }

  // A node PostgreSQL executes whenever every argument is a constant, with no volatility check.
  // Its constant has the node's own modifier and collation.
  private generic(
    operands: readonly Simplified[],
    build: (operands: readonly Simplified[]) => Simplified,
    type: string | null,
    origins: Origins,
    others: readonly (Simplified | null)[] = [],
  ): Simplified {
    const all = this.anyNonConstant([...operands, ...others])
    const built = build(operands)
    if (all === 'yes') return built
    if (all === 'maybe')
      return this.unknown(type, 'undecided-child', 'whether every argument is a constant', origins)
    return this.evaluate(built, type, built.facts, origins)
  }

  // x = true is x, x = false is NOT x, and the reverse for <>. Reached only when the call did not
  // fold, so a constant side is never NULL.
  private booleanEquality(
    equal: boolean,
    operands: readonly Simplified[],
    origins: Origins,
  ): Simplified | null {
    const [left, right] = operands as [Simplified, Simplified]
    for (const [constant, other] of [
      [left, right],
      [right, left],
    ] as const) {
      if (constant.kind === 'unknown')
        return this.unknown(
          bool,
          'undecided-child',
          'whether a side of a boolean equality is a constant',
          origins,
        )
      if (constant.kind !== 'constant') continue
      // A side the parser computed from a literal, such as 'true', is a Const it reads the value
      // of.
      const known = this.known(constant)
      if (known === null || known.truth === null)
        return this.unknown(
          bool,
          'constant-value',
          'the constant side of a boolean equality',
          origins,
        )
      return known.truth === equal ? withOrigins(other, origins) : this.negate(other, origins)
    }
    return null
  }

  // NOT is pushed into its argument where the result means the same: a constant flips, an
  // operator or array comparison takes its negator, AND and OR swap with their arguments negated,
  // a double NOT cancels, and scalar NULL and boolean tests flip.
  private not(node: IrNode, operand: IrNode): Simplified {
    return this.negate(this.coercedOperand(operand, bool), [node])
  }

  private negate(node: Simplified, origins: Origins): Simplified {
    const all = [...origins, ...node.origins]
    switch (node.kind) {
      case 'constant': {
        const known = this.known(node)
        if (known === null)
          return this.pending(
            bool,
            this.uncomputedReason([node]),
            all,
            plainFacts,
            {
              kind: 'bool',
              type: bool,
              operation: 'not',
              operands: [node],
              origins,
              facts: plainFacts,
            },
            // NOT of a boolean computed without failing and not NULL is one too.
            node.value.kind === 'not-computed' && node.value.present === true,
          )
        if (known.isNull) return this.made(bool, true, null, all)
        return this.made(bool, false, !known.truth, all)
      }
      case 'call': {
        if (node.call.kind !== 'operator') break
        const negator = negatorOf(node.call.signature)
        if (negator === undefined)
          return this.unknown(bool, 'catalog-fact', `negator of ${node.call.signature}`, all)
        if (negator === null) break
        return { ...node, call: { ...node.call, signature: negator }, origins: all }
      }
      case 'scalar-array-op': {
        const negator = negatorOf(node.comparison.signature)
        if (negator === undefined)
          return this.unknown(bool, 'catalog-fact', `negator of ${node.comparison.signature}`, all)
        if (negator === null) break
        return {
          ...node,
          comparison: { ...node.comparison, signature: negator },
          any: !node.any,
          origins: all,
        }
      }
      case 'bool':
        if (node.operation === 'not') return withOrigins(node.operands[0]!, origins)
        return {
          kind: 'bool',
          type: bool,
          operation: node.operation === 'and' ? 'or' : 'and',
          operands: node.operands.map((operand) => this.negate(operand, [])),
          origins: all,
          facts: plainFacts,
        }
      case 'null-test':
        if (node.row === null)
          return this.unknown(bool, 'catalog-fact', 'whether a NULL test reads a row', all)
        if (node.row) break
        return { ...node, negated: !node.negated, origins: all }
      case 'boolean-test':
        return { ...node, negated: !node.negated, origins: all }
      case 'unknown':
        return this.unknown(bool, 'undecided-child', 'the negated node', all)
    }
    return {
      kind: 'bool',
      type: bool,
      operation: 'not',
      operands: [node],
      origins: origins,
      facts: plainFacts,
    }
  }

  // The arguments of a bound clause of the given kind, seen through the wrappers that are no node
  // of PostgreSQL's, with the bound nodes passed on the way.
  private nestedClause(
    node: IrNode,
    operation: 'and' | 'or',
  ): { readonly operands: readonly IrNode[]; readonly nodes: readonly IrNode[] } | null {
    if (node.kind === 'eval-scalar' || node.kind === 'check') {
      const inner = this.nestedClause(node.expression, operation)
      return inner && { operands: inner.operands, nodes: [node, ...inner.nodes] }
    }
    if (
      (node.kind === 'boolean-logic' || node.kind === 'eval-boolean-logic') &&
      node.operation === operation
    )
      return { operands: node.operands, nodes: [node] }
    return null
  }

  // AND and OR: nested ones of the same kind are flattened in order; each argument is simplified
  // in turn; a forcing constant (TRUE for OR, FALSE for AND) ends the scan before later arguments
  // are simplified; the other constant is dropped; one NULL is kept, placed last.
  private andOr(operation: 'and' | 'or', sources: readonly Source[], origins: Origins): Simplified {
    const forcing = operation === 'or'
    const queue: Source[] = [...sources]
    const kept: Simplified[] = []
    const all: IrNode[] = [...origins]
    let haveNull = false
    let undecided: Simplified | null = null
    while (queue.length > 0) {
      const source = queue.shift()!
      if (source.kind === 'ir') {
        const nested = this.nestedClause(source.node, operation)
        if (nested) {
          all.push(...nested.nodes)
          queue.unshift(...nested.operands.map((node): Source => ({ kind: 'ir', node })))
          continue
        }
      }
      // An argument that simplifies to the same kind of clause is spliced in and the pass runs
      // over its arguments again. Each is the pass's own output, which it leaves as it is: every
      // decision reads the node's own fields, the catalog facts of the functions it names and
      // which children are constants, and a negated operator's function has the facts of the
      // function it replaced.
      const argument = source.kind === 'ir' ? this.coercedOperand(source.node, bool) : source.node
      if (argument.kind === 'bool' && argument.operation === operation) {
        all.push(...argument.origins)
        queue.unshift(...argument.operands.map((node): Source => ({ kind: 'done', node })))
        continue
      }
      if (argument.kind === 'unknown') {
        undecided ??= argument
        kept.push(argument)
        continue
      }
      if (argument.kind === 'constant') {
        const known = this.known(argument)
        if (known === null) {
          undecided ??= argument
          kept.push(argument)
          continue
        }
        if (known.isNull) {
          haveNull = true
          continue
        }
        // Whatever an undecided earlier argument turns out to be, the result is this constant.
        if (known.truth === forcing)
          return this.made(bool, false, forcing, [...all, ...argument.origins])
        continue
      }
      kept.push(argument)
    }
    if (undecided)
      return this.unknown(
        bool,
        undecided.kind === 'unknown' ? 'undecided-child' : 'constant-value',
        `an ${operation.toUpperCase()} argument`,
        all,
      )
    if (haveNull) kept.push(this.made(bool, true, null, []))
    if (kept.length === 0) return this.made(bool, false, !forcing, all)
    if (kept.length === 1) return withOrigins(kept[0]!, all)
    return { kind: 'bool', type: bool, operation, operands: kept, origins: all, facts: plainFacts }
  }

  private caseExpression(node: Extract<EvalExpression, { kind: 'case' }>): Simplified {
    if (node.parsedCall) return withOrigins(this.simplify(node.parsedCall), [node])
    const scrutinee = node.scrutinee
    if (scrutinee?.binding !== undefined) {
      // A stored CASE: each WHEN is the comparison the parser built, its placeholder bound as a
      // column of the binding's name, which reads the test value as CaseTestExpr does.
      const binding = scrutinee.binding
      const { type, read } = this.common(
        [...node.branches.map((branch) => branch.then), node.otherwise],
        node.type,
      )
      return this.caseBranches(
        node,
        scrutinee.expression,
        node.branches.map((branch) => ({
          condition: () => {
            this.caseBindings.push(binding)
            try {
              return this.coercedOperand(branch.when, bool)
            } finally {
              this.caseBindings.pop()
            }
          },
          result: branch.then,
        })),
        node.otherwise,
        type,
        read,
        node.parsedCollation ?? fixedCollation(type),
      )
    }
    if (scrutinee && node.branches.some((branch) => !branch.equality))
      return this.unknown(node.type, 'binder-form', 'a simple CASE without its equality', [node])
    // The results take a common type, and each WHEN of a searched CASE is a boolean.
    const { type, read } = this.common(
      [...node.branches.map((branch) => branch.then), node.otherwise],
      node.type,
    )
    const collation = node.parsedCollation ?? fixedCollation(type)
    if (!scrutinee)
      return this.caseBranches(
        node,
        null,
        node.branches.map((branch) => ({
          condition: () => this.coercedOperand(branch.when, bool),
          result: branch.then,
        })),
        node.otherwise,
        type,
        read,
        collation,
      )
    // The parser keeps the test value as written and coerces the placeholder to each equality's
    // input in its WHEN. The bound test value is the coerced one; the written one is recorded
    // beside it, and the coercion is replayed over the placeholder. A column of a domain type is
    // coerced to its base type by a RelabelType the bound tree does not show.
    const coerced = scrutinee.expression
    const written = scrutinee.parsedOperand
    const legacy =
      written === undefined &&
      coerced.kind === 'call' &&
      coerced.call.signature === null &&
      coerced.parsed === undefined &&
      (coerced.omitted ?? []).length === 0
    const compared = legacy ? (coerced as { call: { type: string } }).call.type : irType(coerced)
    if (
      node.branches.some((branch) => {
        const signature = branch.equality!.signature
        if (signature === null) return false
        const metadata = builtinCallable(signature)
        if (metadata === null) return true
        const parameter = metadata.args[0]!
        // A polymorphic parameter takes the test value as it is.
        return parameter !== compared && !(asWrittenPolymorphic.has(parameter) && compared !== null)
      })
    )
      return this.unknown(
        node.type,
        'binder-form',
        'a simple CASE whose WHENs coerce the test value to different types',
        [node],
      )
    const argument =
      written ?? (legacy ? (coerced as { operands: readonly IrNode[] }).operands[0]! : coerced)
    const placeholder = (value: Simplified): Simplified => {
      if (legacy)
        return this.applyRelabel(value, compared, -1, bubbledCollation(compared, [value]), [
          coerced,
        ])
      if (written === undefined || written === coerced)
        return compared === null ? value : this.toBase(value, compared)
      this.standIns.set(written, value)
      try {
        return this.simplify(coerced)
      } finally {
        this.standIns.delete(written)
      }
    }
    return this.caseBranches(
      node,
      argument,
      node.branches.map((branch) => ({
        condition: () =>
          this.caseEquality(branch.equality!, branch.when, [branch.when], placeholder),
        result: branch.then,
      })),
      node.otherwise,
      type,
      read,
      collation,
    )
  }

  // The parser compares a simple CASE's test value through a placeholder, which the pass replaces
  // with the test value when that is a constant; the placeholder has the test value's modifier
  // and collation.
  private caseTest: Simplified | null = null

  private caseEquality(
    equality: SqlCallableExpression,
    when: IrNode,
    origins: Origins,
    coerce: (placeholder: Simplified) => Simplified,
  ): Simplified {
    if (equality.signature === null)
      return this.unknown(bool, 'binder-form', 'a CASE equality that is a cast', origins)
    const placeholder: Simplified = this.caseValue ??
      this.caseTest ?? { kind: 'case-test', type: null, origins: [], facts: unknownFacts }
    return this.routineCall(
      equality,
      equality.signature,
      () => [coerce(placeholder), this.comparedOperand(when, this.parameterType(equality, 1))],
      origins,
      (operands) => ({ typmod: -1, collation: bubbledCollation(equality.type, operands) }),
    )
  }

  // CASE: a WHEN that is a FALSE or NULL constant is dropped without simplifying its result; the
  // first TRUE constant makes its result the default and ends the scan, so later WHENs and the
  // ELSE are never simplified; with no WHEN left, the CASE is its default.
  private caseBranches(
    node: IrNode,
    argument: IrNode | null,
    branches: readonly { readonly condition: () => Simplified; readonly result: IrNode }[],
    otherwise: IrNode,
    type: string | null,
    read: (result: IrNode) => Simplified,
    collation: CollationFact | null = fixedCollation(type),
  ): Simplified {
    const saved = this.caseValue
    const savedTest = this.caseTest
    let arg: Simplified | null = null
    this.caseTest = null
    if (argument !== null) {
      const simplified = this.written(argument)
      if (simplified.kind === 'unknown')
        return this.unknown(type, 'undecided-child', 'whether the CASE test value is a constant', [
          node,
        ])
      if (simplified.kind === 'constant') this.caseValue = simplified
      else {
        this.caseValue = null
        arg = simplified
        this.caseTest = {
          kind: 'case-test',
          type: simplified.type,
          origins: [],
          facts: simplified.facts,
        }
      }
    } else this.caseValue = null
    try {
      const kept: { condition: Simplified; result: Simplified }[] = []
      let defaultResult: Simplified | null = null
      for (const branch of branches) {
        const condition = branch.condition()
        if (condition.kind === 'unknown')
          return this.unknown(type, 'undecided-child', 'whether a WHEN is a constant', [node])
        if (condition.kind === 'constant') {
          const known = this.known(condition)
          if (known === null)
            return this.unknown(type, 'constant-value', 'the value of a constant WHEN', [node])
          if (known.isNull || !known.truth) continue
          defaultResult = read(branch.result)
          break
        }
        kept.push({ condition, result: read(branch.result) })
      }
      defaultResult ??= read(otherwise)
      if (kept.length === 0) return withOrigins(defaultResult, [node])
      return {
        kind: 'case',
        type,
        arg,
        branches: kept,
        otherwise: defaultResult,
        origins: [node],
        facts: {
          typmod: sharedTypmod(type, [defaultResult, ...kept.map((branch) => branch.result)]),
          collation,
        },
      }
    } finally {
      this.caseValue = saved
      this.caseTest = savedTest
    }
  }

  // COALESCE: NULL constants are dropped; a non-NULL constant is the result when nothing precedes
  // it, and otherwise the last argument, the rest never simplified.
  private coalesce(node: Extract<EvalExpression, { kind: 'coalesce' }>): Simplified {
    const kept: Simplified[] = []
    const { type, read } = this.common(node.operands, node.type)
    for (const operand of node.operands) {
      const argument = read(operand)
      if (argument.kind === 'unknown')
        return this.unknown(
          node.type,
          'undecided-child',
          'whether a COALESCE argument is a constant',
          [node],
        )
      if (argument.kind === 'constant') {
        const known = constantKnown(argument)
        if (known === null)
          return this.unknown(node.type, 'constant-value', 'whether a COALESCE constant is NULL', [
            node,
          ])
        if (known.isNull) continue
        if (kept.length === 0) return withOrigins(argument, [node])
        kept.push(argument)
        break
      }
      kept.push(argument)
    }
    const collation = node.parsedCollation ?? fixedCollation(type)
    if (kept.length === 0) return this.made(type, true, null, [node], { typmod: -1, collation })
    return {
      kind: 'coalesce',
      type,
      operands: kept,
      origins: [node],
      facts: { typmod: sharedTypmod(type, kept), collation },
    }
  }

  // IS [NOT] NULL over a row constructor becomes a test per field, a constant field deciding the
  // whole test or dropping out; a scalar test of a constant is a constant.
  private nullTest(
    node: IrNode,
    negated: boolean,
    row: boolean | null,
    operand: () => Simplified,
  ): Simplified {
    const argument = operand()
    if (argument.kind === 'unknown' && row !== false)
      return this.unknown(
        bool,
        'undecided-child',
        'whether a row NULL test reads a row constructor',
        [node],
      )
    if (row === true && argument.kind === 'row') {
      const tests: Simplified[] = []
      // The fields a test the planner decides from a constant field leaves out.
      const decided = (field: Simplified): Simplified => {
        const made = this.made(bool, false, false, [node])
        droppedParts.set(
          made,
          argument.operands.filter((other) => other !== field),
        )
        return made
      }
      for (const field of argument.operands) {
        if (field.kind === 'unknown')
          return this.unknown(bool, 'undecided-child', 'whether a row field is a constant', [node])
        if (field.kind === 'constant') {
          const known = constantKnown(field)
          if (known === null)
            return this.unknown(bool, 'constant-value', 'whether a row field is NULL', [node])
          if (known.isNull === negated) return decided(field)
          continue
        }
        tests.push({
          kind: 'null-test',
          type: bool,
          negated,
          row: false,
          operand: field,
          origins: [node],
          facts: plainFacts,
        })
      }
      if (tests.length === 0) return this.made(bool, false, true, [node])
      const expansion: Simplified =
        tests.length === 1
          ? tests[0]!
          : {
              kind: 'bool',
              type: bool,
              operation: 'and',
              operands: tests,
              origins: [node],
              facts: plainFacts,
            }
      rowTestExpansions.add(expansion)
      return expansion
    }
    if (row === null && (argument.kind === 'row' || argument.kind === 'constant'))
      return this.unknown(bool, 'catalog-fact', 'whether a NULL test reads a row', [node])
    if (row === false && argument.kind === 'unknown')
      return this.unknown(bool, 'undecided-child', 'whether a NULL test operand is a constant', [
        node,
      ])
    const test: Simplified = {
      kind: 'null-test',
      type: bool,
      negated,
      row,
      operand: argument,
      origins: [node],
      facts: plainFacts,
    }
    if (row === false && argument.kind === 'constant') {
      const known = constantKnown(argument)
      if (known === null)
        return this.pending(bool, this.uncomputedReason([argument]), [node], plainFacts, test)
      return this.made(bool, false, known.isNull !== negated, [node])
    }
    return test
  }

  private booleanTest(
    node: IrNode,
    test: 'true' | 'false' | 'unknown',
    negated: boolean,
    operand: IrNode,
  ): Simplified {
    const argument = this.coercedOperand(operand, bool)
    if (argument.kind === 'unknown')
      return this.unknown(bool, 'undecided-child', 'whether a boolean test operand is a constant', [
        node,
      ])
    const built: Simplified = {
      kind: 'boolean-test',
      type: bool,
      test,
      negated,
      operand: argument,
      origins: [node],
      facts: plainFacts,
    }
    if (argument.kind === 'constant') {
      const known = this.known(argument)
      if (known === null)
        return this.pending(bool, this.uncomputedReason([argument]), [node], plainFacts, built)
      const holds =
        test === 'unknown' ? known.isNull : !known.isNull && known.truth === (test === 'true')
      return this.made(bool, false, holds !== negated, [node])
    }
    return built
  }

  // The two operands of a comparison, each read as the comparison's parameter type.
  // An operand of the parameter's own type is read as the parser built it, so that a COLLATE on
  // it stands where the bound tree has it.
  private compared(
    comparison: SqlCallableExpression,
    operands: readonly [IrNode, IrNode],
  ): readonly [Simplified, Simplified] {
    const read = (index: 0 | 1): Simplified => {
      const operand = operands[index]
      const signature = comparison.signature
      return this.coercedOperand(
        signature !== null && this.readsAsWritten(signature, index, operand)
          ? this.inPlace(operand)
          : operand,
        this.parameterType(comparison, index),
      )
    }
    return [read(0), read(1)]
  }

  // IS DISTINCT FROM over constants: both NULL is false, one NULL is true, otherwise the
  // equality is executed if immutable and its result negated. IS NOT DISTINCT FROM is the parser's
  // NOT over it.
  private distinct(node: Extract<EvalExpression, { kind: 'distinct' }>): Simplified {
    if (node.negated) {
      const inner: Extract<EvalExpression, { kind: 'distinct' }> = { ...node, negated: false }
      return this.negate(this.distinctNode(node, inner), [node])
    }
    return this.distinctNode(node, node)
  }

  private distinctNode(
    origin: IrNode,
    node: Extract<EvalExpression, { kind: 'distinct' }>,
  ): Simplified {
    const origins = origin === node ? [node] : []
    const comparison = node.comparison
    if (comparison.kind === 'cast' || comparison.signature === null)
      return this.unknown(bool, 'binder-form', 'a distinct test through a cast', [origin])
    const signature = comparison.signature
    const routine = routineOf(signature, this.facts)
    if (routine === null)
      return this.unknown(bool, 'catalog-fact', `no builtin ${signature}`, [origin])
    const metadata = routine.metadata
    const operands = this.compared(comparison, node.operands)
    const build: Simplified = {
      kind: 'distinct',
      type: bool,
      comparison: { ...comparison, signature },
      operands,
      origins,
      facts: plainFacts,
    }
    const nonConstant = this.anyNonConstant(operands)
    if (nonConstant === 'yes') return build
    if (nonConstant === 'maybe')
      return this.unknown(bool, 'undecided-child', 'whether both sides are constants', [origin])
    const known = operands.map((operand) => constantKnown(operand as SimplifiedConstant))
    const immutable = metadata.volatility === 'i' && !metadata.returnsSet && !metadata.returnsRecord
    if (known.some((value) => value === null)) {
      if (immutable)
        return this.pending(bool, this.uncomputedReason(operands), origins, plainFacts, build)
      return this.unknown(bool, 'constant-value', 'whether a distinct side is NULL', [origin])
    }
    const nulls = known.map((value) => value!.isNull)
    if (nulls.every(Boolean)) return this.made(bool, false, false, origins)
    if (nulls.some(Boolean)) return this.made(bool, false, true, origins)
    if (!immutable) return build
    const equality: Simplified = {
      kind: 'call',
      type: bool,
      call: { ...comparison, kind: 'operator', signature, type: bool },
      operands,
      origins: [],
      facts: plainFacts,
    }
    // The equality's constant has no modifier and the distinct test's collation, a boolean's.
    const result = this.evaluate(equality, bool, plainFacts, origins)
    if (result.kind !== 'constant') return result
    const value = constantKnown(result)
    if (value !== null && value.isNull) return result
    // An equality whose truth is not told here is negated where it is computed.
    return this.negate(result, origins)
  }

  // NULLIF: a NULL constant argument makes the result the first argument; over constants alone
  // an immutable equality is executed.
  private nullif(node: Extract<EvalExpression, { kind: 'nullif' }>): Simplified {
    const comparison = node.comparison
    if (comparison.kind === 'cast' || comparison.signature === null)
      return this.unknown(node.type, 'binder-form', 'a NULLIF through a cast', [node])
    const signature = comparison.signature
    const routine = routineOf(signature, this.facts)
    if (routine === null)
      return this.unknown(node.type, 'catalog-fact', `no builtin ${signature}`, [node])
    const metadata = routine.metadata
    const operands = this.compared(comparison, node.operands)
    let nonConstant = false
    for (const operand of operands) {
      if (operand.kind === 'unknown')
        return this.unknown(
          node.type,
          'undecided-child',
          'whether a NULLIF argument is a constant',
          [node],
        )
      if (operand.kind !== 'constant') {
        nonConstant = true
        continue
      }
      const known = constantKnown(operand)
      if (known === null)
        return this.unknown(node.type, 'constant-value', 'whether a NULLIF argument is NULL', [
          node,
        ])
      if (known.isNull) return withOrigins(operands[0], [node])
    }
    const build: Simplified = {
      kind: 'nullif',
      type: node.type,
      comparison: { ...comparison, signature },
      operands,
      origins: [node],
      facts: {
        typmod: operands[0].facts.typmod,
        collation: node.parsedCollation ?? bubbledCollation(node.type, operands),
      },
    }
    if (!nonConstant && metadata.volatility === 'i')
      return this.evaluate(build, node.type, build.facts, [node])
    return build
  }

  // = ANY and = ALL over an array: executed when both sides are constants and the operator is
  // immutable.
  private scalarArrayOp(
    comparison: SqlCallableExpression,
    any: boolean,
    left: () => Simplified,
    right: () => Simplified,
    origins: Origins,
  ): Simplified {
    if (comparison.kind === 'cast' || comparison.signature === null)
      return this.unknown(bool, 'binder-form', 'an array comparison through a cast', origins)
    const signature = comparison.signature
    const routine = routineOf(signature, this.facts)
    if (routine === null)
      return this.unknown(bool, 'catalog-fact', `no builtin ${signature}`, origins)
    const metadata = routine.metadata
    const operands = [left(), right()] as const
    const build: Simplified = {
      kind: 'scalar-array-op',
      type: bool,
      comparison: { ...comparison, signature },
      any,
      operands,
      origins,
      facts: plainFacts,
    }
    const nonConstant = this.anyNonConstant(operands)
    if (nonConstant === 'maybe')
      return this.unknown(bool, 'undecided-child', 'whether both sides are constants', origins)
    if (nonConstant === 'no' && metadata.volatility === 'i')
      return this.evaluate(build, bool, plainFacts, origins)
    return build
  }

  // The parser's form of IN over a list: the members without columns, when more than one, are
  // compared as one array; each other member by its own comparison; the parts joined by OR (by
  // AND for NOT IN), each part reading its own copy of the left side.
  private membership(node: Extract<EvalExpression, { kind: 'membership' }>): Simplified {
    // Each part compares under its own collation, which parse analysis derives from its operands
    // alone; the operator is the same for every part.
    const comparisons = node.groups.map(
      (_, index) => node.groupComparisons?.[index] ?? node.comparison,
    )
    if (
      comparisons.some(
        (item) => item.kind === 'cast' || item.signature !== node.comparison.signature,
      )
    )
      return this.unknown(bool, 'binder-form', 'an IN list through a cast', [node])
    const comparison = node.comparison
    if (comparison.kind === 'cast' || comparison.signature === null)
      return this.unknown(bool, 'binder-form', 'an IN list through a cast', [node])
    const signature = comparison.signature
    const memberType = irType(node.groups[0]?.[0] ?? node.subject)
    // Each comparison coerces the left side and a lone member to its parameters' types; the
    // members compared as one array are coerced to the type common to them and the left side,
    // which is a domain only where all of them have it.
    const left = () => this.comparedOperand(node.subject, this.parameterType(comparison, 0))
    const arrayed = node.groups.flatMap((group) => (group.length > 1 ? group : []))
    const types = [node.subject, ...arrayed].map(parsedTypeOf)
    // Where those all have one domain, the array is of the domain, and the comparison casts it to
    // an array of the base type, each element relabelled.
    const shared =
      arrayed.length > 0 && types.every((type) => type === types[0])
        ? domainElementDefinition(types[0] ?? '') && types[0]!
        : null
    const array = (group: readonly IrNode[]): Simplified => {
      const elementType = shared || memberType
      const type = elementType === null ? null : `array:${elementType}`
      const built = this.generic(
        group.map((member) =>
          shared ? this.written(member) : this.comparedOperand(member, memberType),
        ),
        (operands) => ({
          kind: 'array',
          type: type ?? 'array',
          operands,
          origins: [node],
          facts: {
            typmod: elementType === null ? null : sharedTypmod(elementType, operands),
            collation: fixedCollation(type),
          },
        }),
        type,
        [node],
      )
      if (!shared || memberType === null) return built
      return this.arrayCast(
        node,
        `array:${memberType}`,
        built,
        (placeholder) =>
          this.applyRelabel(
            placeholder,
            memberType,
            -1,
            bubbledCollation(memberType, [placeholder]),
            [node],
          ),
        shared,
      )
    }
    const parts = node.groups.map((group, index): Simplified | (() => Simplified) => {
      const own = comparisons[index]!
      if (group.length > 1)
        return () =>
          this.scalarArrayOp(own, node.operation === 'or', left, () => array(group), [node])
      return () =>
        this.routineCall(
          own,
          signature,
          () => [left(), this.comparedOperand(group[0]!, this.parameterType(comparison, 1))],
          [node],
          (operands) => ({ typmod: -1, collation: bubbledCollation(comparison.type, operands) }),
        )
    })
    const run = (part: Simplified | (() => Simplified)): Simplified =>
      typeof part === 'function' ? part() : part
    if (parts.length === 1) return run(parts[0]!)
    return this.andOr(
      node.operation,
      parts.map((part): Source => ({ kind: 'done', node: run(part) })),
      [node],
    )
  }

  // A jsonb subscript is a SubscriptingRef: its subscripts are simplified, then its container, and
  // it is executed where every one is a constant. No function's strictness folds it.
  private fetch(node: Extract<EvalExpression, { kind: 'call' }>, signature: string): Simplified {
    const path = this.simplify(node.operands[1]!)
    const container = this.simplify(node.operands[0]!)
    const type = node.call.type
    return this.generic(
      [container, path],
      (operands) => ({
        kind: 'call',
        type,
        call: { ...node.call, signature } as SqlCallableExpression & {
          readonly signature: string
        },
        operands,
        origins: [node],
        facts: this.callFacts(node, type, operands),
      }),
      type,
      [node],
    )
  }

  private subscript(node: Extract<EvalExpression, { kind: 'array-subscript' }>): Simplified {
    // Index lists are visited before the subscripted value.
    // Each index is coerced to int4; a container of a domain type is subscripted as it is.
    const index = (item: IrNode | null) => (item === null ? null : this.coercedOperand(item, int4))
    const upper = node.upper.map(index)
    const lower = node.lower.map(index)
    const operand = this.written(this.inPlace(node.operand))
    return this.generic(
      [operand],
      ([value]) => ({
        kind: 'subscript',
        type: node.type,
        operand: value!,
        upper,
        lower,
        origins: [node],
        // A subscript keeps the modifier and collation the parser stored, its container's then.
        facts: {
          typmod: node.containerTypmod ?? null,
          collation: node.parsedCollation ?? fixedCollation(node.type),
        },
      }),
      node.type,
      [node],
      [...upper, ...lower],
    )
  }

  // A field of a row constructor is that field only when its type, modifier and collation match
  // the selection's, which the bound tree records only in part; a field of a constant is executed.
  private field(node: Extract<EvalExpression, { kind: 'composite-field' }>): Simplified {
    const operand = this.written(node.operand)
    // A selection from a row type has its attribute's modifier and collation.
    const profile = compositeProfile(irType(node.operand) ?? '')
    const attribute = profile?.graph.definitions.find((item) => item.identity === profile.identity)
      ?.fields[node.index]
    const build: Simplified = {
      kind: 'field',
      type: node.type,
      index: node.index,
      operand,
      origins: [node],
      facts:
        attribute === undefined
          ? { typmod: null, collation: fixedCollation(node.type) }
          : { typmod: attribute.typeMod, collation: attributeCollation(attribute.collation) },
    }
    if (operand.kind === 'unknown')
      return this.unknown(node.type, 'undecided-child', 'the selected-from node', [node])
    if (operand.kind === 'row') {
      const field = this.selectedField(node, operand)
      if (field === undefined)
        return this.unknown(
          node.type,
          'typmod-or-collation',
          'whether a row field matches its selection',
          [node],
        )
      if (field === null) return build
      const selected = withOrigins(field, [node])
      droppedParts.set(
        selected,
        operand.operands.filter((other) => other !== field),
      )
      return selected
    }
    if (operand.kind === 'constant') return this.evaluate(build, node.type, build.facts, [node])
    return build
  }

  // The field of a row constructor a selection is replaced by: one whose type, modifier and
  // collation are those the selection has, which the parser took from the row type's attribute,
  // for a record from the field as written; null for one that differs, undefined where that is
  // not told.
  private selectedField(
    node: Extract<EvalExpression, { kind: 'composite-field' }>,
    row: Extract<Simplified, { kind: 'row' }>,
  ): Simplified | null | undefined {
    const constructor = row.origins.find(
      (origin): origin is Extract<IrNode, { kind: 'composite-constructor' }> =>
        origin.kind === 'composite-constructor',
    )
    if (constructor === undefined) return undefined
    let position: number
    let typmod: number | null
    let collation: CollationFact | null
    let domain: { readonly schema: string; readonly name: string } | undefined
    if (anonymousRecordProfile(constructor.type)) {
      // The parser selects from a row of type record through the descriptor its fields build
      // (get_expr_result_tupdesc), so the selection has the field's own type, modifier and
      // collation, which always match.
      const field = row.operands[node.index]
      if (field === undefined) return null
      return field.kind === 'unknown' ? undefined : field
    } else {
      const profile = compositeProfile(constructor.type)
      const definition = profile?.graph.definitions.find(
        (item) => item.identity === profile.identity,
      )
      const attribute = definition?.fields[node.index]
      if (profile === null || attribute === undefined) return undefined
      // A domain the attribute is declared with is the selection's type, which the bound tree
      // reads as its base type.
      const declared = profile.graph.definitions.find((item) => item.identity === attribute.type)
      if (declared?.kind === 'd') domain = declared
      position = constructor.physical || row.columns ? attribute.position - 1 : node.index
      typmod = attribute.typeMod
      collation = attributeCollation(attribute.collation)
    }
    const field = row.operands[position]
    if (field === undefined) return null
    if (field.kind === 'unknown') return undefined
    if (domain !== undefined) {
      const own = field.type === null ? null : domainElementDefinition(field.type)
      if (own === null) return field.type === null ? undefined : null
      if (own.schema !== domain.schema || own.name !== domain.name) return null
    } else if (field.type !== node.type) return null
    if (typmod === null || collation === null || field.facts.typmod === null) return undefined
    if (field.facts.typmod !== typmod) return null
    if (field.facts.collation === null) return undefined
    const same = sameCollation(field.facts.collation, collation)
    return same === null ? undefined : same ? field : null
  }

  private rowCompare(node: Extract<EvalExpression, { kind: 'row-compare' }>): Simplified {
    const left = node.pairs.map((pair) =>
      this.comparedOperand(pair.operands[0], this.parameterType(pair.comparison, 0)),
    )
    const right = node.pairs.map((pair) =>
      this.comparedOperand(pair.operands[1], this.parameterType(pair.comparison, 1)),
    )
    return { kind: 'row-compare', type: bool, left, right, origins: [node], facts: plainFacts }
  }

  // A RowExpr. One of a row type holds a field for each attribute, a dropped one's a NULL constant
  // (coerce_record_to_complex), as the bound node's physical operands do where it has them. The
  // parser coerces each field to its attribute's type, which the bound field shows, and a COLLATE
  // on one stands where it is.
  private rowConstructor(
    node: Extract<EvalExpression, { kind: 'composite-constructor' }>,
  ): Simplified {
    const field = (operand: EvalExpression) => this.written(this.inPlace(operand))
    let fields: Simplified[]
    let columns: readonly number[] | undefined
    const profile = compositeProfile(node.type)
    const definition = profile?.graph.definitions.find((item) => item.identity === profile.identity)
    if (node.physical) fields = node.physical.operands.map(field)
    else if (definition && typeof definition.attributeCount === 'number') {
      if (definition.fields.length !== node.operands.length)
        return this.unknown(node.type, 'catalog-fact', 'the attributes of a row type', [node])
      const count = definition.attributeCount
      const at = new Map(definition.fields.map((item, index) => [item.position - 1, index]))
      const bound = node.operands.map(field)
      fields = Array.from({ length: count }, (_, position) => {
        const index = at.get(position)
        return index === undefined ? this.made(int4, true, null, [], plainFacts) : bound[index]!
      })
      columns = definition.fields.map((item) => item.position - 1)
    } else fields = node.operands.map(field)
    return this.generic(
      fields,
      (operands) => ({
        kind: 'row',
        type: node.type,
        operands,
        ...(columns === undefined ? {} : { columns }),
        origins: [node],
        facts: plainFacts,
      }),
      node.type,
      [node],
    )
  }

  // A whole row: the table's whole-row Var, which no step of the pass changes, or a Const of the
  // row type the stored expression holds.
  private wholeRow(node: Extract<EvalExpression, { kind: 'composite-constructor' }>): Simplified {
    const facts: NodeFacts = { typmod: -1, collation: noCollation }
    if (node.parsedNode === 'var')
      return { kind: 'var', type: node.type, name: '', origins: [node], facts }
    if (node.parsedNode === 'const')
      return {
        kind: 'constant',
        type: node.type,
        value: { kind: 'literal', literal: node, isNull: false },
        origins: [node],
        facts,
      }
    return this.unknown(node.type, 'binder-form', 'which node a whole row stands for', [node])
  }

  // A call of a constructor a range type's creation makes, which the binder resolved against the
  // catalog's rows: its arguments in the parser's order with defaults in place, as the pass
  // expands them; for the variadic multirange constructor, its ranges packed into the array the
  // parser builds. It is a function of the internal language, with no SQL body to expand, and, as
  // every builtin constructor of the same implementation, no planner support function.
  private rangeCall(node: Extract<EvalExpression, { kind: 'captured-range-call' }>): Simplified {
    const callable = node.callable
    const signature = capturedSignature(callable)
    const metadata: RoutineFacts = {
      kind: callable.kind,
      args: callable.args,
      returnsRecord: false,
      strict: callable.strict,
      volatility: callable.volatility,
      returnsSet: callable.returnsSet,
      cost: 1,
      sql: null,
    }
    const facts: NodeFacts = { typmod: -1, collation: noCollation }
    const build = (operands: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type: node.type,
      call: { kind: 'function', signature, type: node.type },
      operands,
      origins: [node],
      facts,
    })
    let args: Simplified[]
    if (node.expanded) {
      const range = multirangeTypeProfile(node.type)?.rangeType
      if (range === undefined)
        return this.unknown(node.type, 'catalog-fact', 'the range type of a multirange', [node])
      const type = `array:${range}`
      args = [
        this.generic(
          node.operands.map((operand) => this.simplify(operand)),
          (operands) => ({ kind: 'array', type, operands, origins: [node], facts }),
          type,
          [node],
        ),
      ]
    } else
      args = node.operands.map((operand, index) => {
        // make_fn_arguments coerces each argument to its parameter's type: a column of the
        // domain the parameter names needs no coercion, one of a domain over the parameter's
        // type gets a RelabelType.
        const parameter = callable.args[index]
        const domain =
          operand.kind === 'input' && operand.nominalType !== undefined
            ? domainElementDefinition(operand.nominalType)
            : null
        const named = parameter === undefined ? null : splitQualifiedName(parameter)
        if (domain !== null && named?.schema === domain.schema && named.name === domain.name)
          return this.written(operand)
        const type = parameter === undefined ? null : catalogScalarType(parameter)
        return this.coercedOperand(operand, type)
      })
    const outcome = this.evaluateFunction(signature, metadata, args, node.type, facts, build, [
      node,
    ])
    if (outcome.kind === 'undecided')
      return this.unknown(node.type, outcome.reason, outcome.detail, [node], outcome.named)
    return outcome.kind === 'replaced' ? outcome.node : keptCall(outcome, build(args))
  }

  // A ConvertRowtypeExpr, from a table's row type to an ancestor's: a constant row is converted
  // while planning. One over another such conversion converts the inner one's row directly, since
  // the conversion matches columns by name and a column an intermediate row lacks the outer one
  // lacks too.
  private convertRowtype(node: Extract<EvalExpression, { kind: 'composite-coerce' }>): Simplified {
    const written = this.written(node.operand)
    if (written.kind === 'unknown')
      return this.unknown(node.type, 'undecided-child', 'the row a conversion reads', [node])
    const inner = written.kind === 'convert-row' ? written : null
    const operand = inner === null ? written : inner.operand
    const build: Simplified = {
      kind: 'convert-row',
      type: node.type,
      operand,
      origins: [node],
      ...(inner === null ? {} : { through: [...inner.origins, ...(inner.through ?? [])] }),
      facts: plainFacts,
    }
    return operand.kind === 'constant' ? this.evaluate(build, node.type, plainFacts, [node]) : build
  }

  // A length coercion of an array, as coerce_type_typmod builds one: nothing where the array has
  // the modifier already; an ArrayCoerceExpr calling the element type's length coercion function
  // on each element; or a RelabelType where the element type has none.
  private arrayTypmod(node: Extract<EvalExpression, { kind: 'array-typmod' }>): Simplified {
    const operand = this.written(node.operand)
    if (operand.kind === 'unknown')
      return this.unknown(node.type, 'undecided-child', 'the array a length coercion reads', [node])
    if (operand.facts.typmod === null)
      return this.unknown(node.type, 'typmod-or-collation', 'the modifier of a coerced array', [
        node,
      ])
    if (operand.facts.typmod === node.modifier) return withOrigins(operand, [node])
    const element = baseType(node.elementType)
    const cast = builtinCast(element, element)
    if (cast === null || cast.method !== 'f' || cast.implementation === null)
      return this.applyRelabel(operand, node.type, node.modifier, operand.facts.collation, [node])
    const signature = cast.implementation
    return this.arrayCast(
      node,
      node.type,
      operand,
      (placeholder) => this.lengthCoercion(node, signature, element, placeholder, node.modifier),
      node.elementType,
    )
  }

  // A length coercion function called as build_coercion_expression calls one: over the value,
  // the modifier as an int4 constant, and for a function of three arguments whether the coercion
  // is explicit, which no decision here reads and the bound node does not record.
  private lengthCoercion(
    origin: IrNode,
    signature: string,
    type: string,
    value: Simplified,
    modifier: number,
    explicit: boolean | null = null,
  ): Simplified {
    const routine = routineOf(signature, this.facts)
    if (routine === null)
      return this.unknown(type, 'catalog-fact', `no builtin ${signature}`, [origin])
    const args: Simplified[] = [value]
    if (routine.metadata.args.length >= 2) args.push(integerConstant(modifier))
    if (routine.metadata.args.length === 3) args.push(this.made(bool, false, explicit, []))
    const facts = (operands: readonly Simplified[]): NodeFacts => ({
      typmod: modifier,
      collation: bubbledCollation(type, operands),
    })
    const build = (operands: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type,
      call: { kind: 'function', signature, type },
      operands,
      origins: [origin],
      facts: facts(operands),
    })
    const outcome = this.simplifyFunction(routine, args, type, facts(args), true, build, [origin])
    if (outcome.kind === 'undecided')
      return this.unknown(type, outcome.reason, outcome.detail, [origin], outcome.named)
    return outcome.kind === 'replaced' ? outcome.node : keptCall(outcome, build(args))
  }

  // A cast of text to xml: the function the cast catalog names, over the operand as written.
  private xmlCast(node: Extract<EvalExpression, { kind: 'xml-operation' }>): Simplified {
    const source = parsedType(node.operand)
    const cast = source === null ? null : builtinCast(baseType(source), node.type)
    if (cast === null || cast.method !== 'f' || cast.implementation === null)
      return this.unknown(node.type, 'catalog-fact', 'the function of a cast to xml', [node])
    const signature = cast.implementation
    return this.routineCall(
      { kind: 'cast', signature, type: node.type },
      signature,
      () => [this.simplify(this.coerced(this.asWritten(node.operand), node.type))],
      [node],
      () => plainFacts,
    )
  }

  // A domain cast stays a check unless the domain has no constraints, which the bound node shows
  // only when it lists one. The bound node has the base type; the parser's has the domain, and no
  // modifier.
  private domain(node: Extract<EvalExpression, { kind: 'domain-cast' }>): Simplified {
    const type = domainElementType(node, node.type as Exclude<ScalarType, DomainElementType>)
    // A column of another domain over the same base is the CoerceToDomain's argument as it is, or
    // under the RelabelType to the base type a cast written before this one builds; the bound
    // tree does not tell which, and the pass decides the same over a column either way.
    const operand = this.written(node.operand)
    if (!node.notNull && node.checks.length === 0)
      return this.unknown(type, 'catalog-fact', 'whether the domain has constraints', [node])
    this.loadDomain(node)
    return {
      kind: 'coerce-domain',
      type,
      operand,
      origins: [node],
      facts: { typmod: -1, collation: fixedCollation(type) },
    }
  }

  // Asking whether a domain has constraints loads them, the first time in a session, and plans
  // each CHECK as it does: a CHECK that fails to plan fails the statement there.
  private loadDomain(node: Extract<EvalExpression, { kind: 'domain-cast' }>): void {
    const key = JSON.stringify([node.schema, node.name])
    if (this.loadedDomains.has(key)) return
    this.loadedDomains.add(key)
    for (const check of node.checks) {
      const planned = simplifyExpression(
        check.expression,
        this.facts,
        (constant, settings = []) => this.engine(constant, [...this.settings, ...settings]),
        'qual',
        false,
      )
      if (planned.outcome === 'raises') {
        if (this.reached === 'certain') {
          this.evaluations.push(...planned.evaluations)
          throw new PlanningFailed(planned.error)
        }
        this.causes.push({ reason: 'unsupported', waits: null, leavesMaybe: true })
        continue
      }
      const untold = [...simplifiedNodes(planned.tree)].find((item) => item.kind === 'unknown')
      if (
        untold?.kind === 'unknown' ||
        planned.evaluations.some((item) => item.answer.kind !== 'value')
      ) {
        this.reached = 'maybe'
        // What the domain's CHECK waits on is not named here.
        this.causes.push({
          reason: untold?.kind === 'unknown' ? untold.cause : 'database',
          waits: null,
          leavesMaybe: true,
        })
      }
    }
  }

  // An array cast folds over a constant array where its element conversion, simplified with no
  // enclosing CASE value, is no domain check and calls no function that is not immutable. The
  // conversion reads each element through a placeholder with the array's modifier and no
  // collation; the cast has the conversion's modifier.
  private arrayCast(
    node: IrNode,
    type: string,
    operand: Simplified,
    element: (placeholder: Simplified) => Simplified,
    sourceElementType: string,
  ): Simplified {
    const saved = this.caseValue
    const savedTest = this.caseTest
    this.caseValue = null
    this.caseTest = null
    let converted: Simplified
    try {
      converted = element({
        kind: 'case-test',
        type: sourceElementType,
        origins: [],
        facts: { typmod: operand.facts.typmod, collation: noCollation },
      })
    } finally {
      this.caseValue = saved
      this.caseTest = savedTest
    }
    if (converted.kind === 'unknown')
      return this.unknown(type, converted.reason, converted.detail, [node])
    const build: Simplified = {
      kind: 'array-coerce',
      type,
      operand,
      element: converted,
      origins: [node],
      facts: { typmod: converted.facts.typmod, collation: bubbledCollation(type, [operand]) },
    }
    if (operand.kind === 'unknown')
      return this.unknown(type, 'undecided-child', 'whether the array is a constant', [node])
    if (operand.kind !== 'constant' || converted.kind === 'coerce-domain') return build
    const mutable = containsFunctions(converted, new Set(['s', 'v']), this.facts)
    if (mutable === 'maybe')
      return this.unknown(type, 'undecided-child', 'whether an element conversion is immutable', [
        node,
      ])
    if (mutable === 'yes') return build
    return this.evaluate(build, type, build.facts, [node])
  }

  // An array cast whose element conversion is a function, or a relabelling where the element
  // types are binary-compatible. The parser converts each element as coerce_to_target_type
  // converts a value of the source element type to the target one with the cast's modifier: the
  // function, passed the modifier where it takes one, then the target type's length coercion where
  // a modifier is given and the function does not apply it.
  private arrayCoerce(node: Extract<EvalExpression, { kind: 'array-coerce' }>): Simplified {
    const signature = node.conversion.signature
    const operand = this.written(node.operand)
    return this.arrayCast(
      node,
      node.type,
      operand,
      (placeholder) => {
        let converted: Simplified
        let applied = false
        // The placeholder has no collation, so the RelabelType has its type's.
        if (signature === null)
          converted = this.applyRelabel(
            placeholder,
            node.elementType,
            -1,
            typeCollation(node.elementType),
            [node],
          )
        else {
          const routine = routineOf(signature, this.facts)
          if (routine === null)
            return this.unknown(node.type, 'catalog-fact', `no builtin ${signature}`, [node])
          const takes = routine.metadata.args.length
          applied = takes >= 2
          const args: Simplified[] = [placeholder]
          if (takes >= 2) args.push(integerConstant(node.modifier))
          if (takes === 3) args.push(this.made(bool, false, node.explicit, []))
          const facts = (operands: readonly Simplified[]): NodeFacts => ({
            typmod: takes >= 2 ? node.modifier : -1,
            collation: bubbledCollation(node.elementType, operands),
          })
          const build = (operands: readonly Simplified[]): Simplified => ({
            kind: 'call',
            type: node.elementType,
            call: { kind: 'function', signature, type: node.elementType },
            operands,
            origins: [node],
            facts: facts(operands),
          })
          const outcome = this.simplifyFunction(
            routine,
            args,
            node.elementType,
            facts(args),
            true,
            build,
            [node],
          )
          if (outcome.kind === 'undecided')
            return this.unknown(node.type, outcome.reason, outcome.detail, [node], outcome.named)
          converted = outcome.kind === 'replaced' ? outcome.node : keptCall(outcome, build(args))
        }
        return applied
          ? converted
          : this.elementTypmod(node, converted, node.modifier, node.explicit)
      },
      node.sourceElementType,
    )
  }

  // coerce_type_typmod over a converted element: nothing for no modifier or one the element has,
  // otherwise the element type's length coercion, or a RelabelType where it has none.
  private elementTypmod(
    node: Extract<EvalExpression, { kind: 'array-coerce' | 'array-io-coerce' }>,
    converted: Simplified,
    modifier: number,
    explicit: boolean | null,
  ): Simplified {
    if (modifier < 0 || converted.kind === 'unknown') return converted
    if (converted.facts.typmod === null)
      return this.unknown(node.type, 'typmod-or-collation', 'the modifier of a converted element', [
        node,
      ])
    if (converted.facts.typmod === modifier) return converted
    const element = baseType(node.elementType)
    const cast = builtinCast(element, element)
    if (cast === null || cast.method !== 'f' || cast.implementation === null)
      return this.applyRelabel(converted, node.elementType, modifier, converted.facts.collation, [
        node,
      ])
    return this.lengthCoercion(node, cast.implementation, element, converted, modifier, explicit)
  }

  // An array cast whose elements convert through their output and input functions, the type
  // modifier applied after, as for a cast of each element.
  // A conversion the evaluator reads each element's text through is how it runs the element
  // type's input function, which the CoerceViaIO calls all the same.
  private arrayIoCoerce(node: Extract<EvalExpression, { kind: 'array-io-coerce' }>): Simplified {
    const operand = this.written(node.operand)
    return this.arrayCast(
      node,
      node.type,
      operand,
      (placeholder) =>
        this.elementTypmod(
          node,
          this.ioConversion(node, placeholder, node.output, node.elementType, [node], node.input),
          node.modifier,
          null,
        ),
      node.sourceElementType,
    )
  }

  // An array cast to an array of a domain over the source element type, which the parser converts
  // element by element with a domain check: kept where the domain has constraints, otherwise a
  // RelabelType. A placeholder with no modifier needs no other step between.
  private arrayDomainCoerce(
    node: Extract<EvalExpression, { kind: 'array-domain-coerce' }>,
  ): Simplified {
    const domain = domainElementDefinition(node.elementType)
    const conversion = node.conversion
    const element =
      conversion.kind === 'domain-cast' && (conversion.notNull || conversion.checks.length > 0)
        ? conversion.operand
        : conversion
    const omitted = 'omitted' in element ? (element.omitted ?? []) : []
    const checked = element !== conversion
    const shape =
      domain !== null &&
      domain.base === node.sourceElementType &&
      element.kind === 'input' &&
      omitted.length === (checked ? 1 : 2) &&
      omitted[0]!.form === 'unknown' &&
      (checked
        ? conversion.kind === 'domain-cast' &&
          domainElementType(conversion, domain.base) === node.elementType
        : omitted[1]!.form === 'domain' && omitted[1]!.domain === node.elementType)
    if (!shape) return this.convertedArray(node)
    const operand = this.written(node.operand)
    if (operand.facts.typmod === null)
      return this.unknown(
        node.type,
        'typmod-or-collation',
        'the modifier of the elements an array cast converts',
        [node],
      )
    if (operand.facts.typmod !== -1)
      return this.unknown(node.type, 'unported-node', 'an array cast of elements with a modifier', [
        node,
      ])
    return this.arrayCast(
      node,
      node.type,
      operand,
      (placeholder): Simplified =>
        checked
          ? {
              kind: 'coerce-domain',
              type: node.elementType,
              operand: placeholder,
              origins: [node],
              facts: { typmod: -1, collation: fixedCollation(node.elementType) },
            }
          : this.applyRelabel(placeholder, node.elementType, -1, fixedCollation(node.elementType), [
              node,
            ]),
      node.sourceElementType,
    )
  }

  // An array cast whose elements the bound node converts by an expression over one element input:
  // the parser's element conversion is that expression over the placeholder, a cast to the
  // element type that is a CoerceToDomain where the target is a domain with constraints.
  private convertedArray(
    node: Extract<EvalExpression, { kind: 'array-domain-coerce' }>,
  ): Simplified {
    const inputs = elementInputs(node.conversion)
    if (inputs.length !== 1)
      return this.unknown(node.type, 'binder-form', 'an array cast reading no one element', [node])
    const input = inputs[0]!
    const operand = this.written(node.operand)
    return this.arrayCast(
      node,
      node.type,
      operand,
      (placeholder) => {
        this.standIns.set(input, placeholder)
        try {
          return this.simplify(node.conversion)
        } finally {
          this.standIns.delete(input)
        }
      },
      node.sourceElementType,
    )
  }

  private sublink(node: Extract<EvalExpression, { kind: 'sublink' }>): Simplified {
    let comparison: Simplified | null = null
    if (node.combine) {
      const added = node.combine.inputs.filter((name) => !this.params.has(name))
      for (const name of added) this.params.add(name)
      try {
        comparison = this.simplify(node.combine.comparison)
      } finally {
        for (const name of added) this.params.delete(name)
      }
    }
    const result: Simplified = {
      kind: 'sublink',
      type: node.type,
      sublink: node,
      comparison,
      origins: [node],
      facts:
        node.sublink === 'expr' || node.sublink === 'array'
          ? { typmod: null, collation: fixedCollation(node.type) }
          : plainFacts,
    }
    this.sublinks.push(result)
    return result
  }

  // Port of SS_process_sublinks: plan every surviving SubLink in the expression tree after
  // eval_const_expressions and canonicalize_qual have finished (dropping any SubLink in a dead
  // branch).
  private planSublinks(node: Simplified): Simplified {
    const mapList = (items: readonly Simplified[]): readonly Simplified[] => {
      let changed = false
      const next = items.map((item) => {
        const planned = this.planSublinks(item)
        if (planned !== item) changed = true
        return planned
      })
      return changed ? next : items
    }
    const mapOptList = (items: readonly (Simplified | null)[]): readonly (Simplified | null)[] => {
      let changed = false
      const next = items.map((item) => {
        if (item === null) return null
        const planned = this.planSublinks(item)
        if (planned !== item) changed = true
        return planned
      })
      return changed ? next : items
    }
    switch (node.kind) {
      case 'sublink': {
        if (node.plannedRows !== undefined) return node
        const comparison = node.comparison ? this.planSublinks(node.comparison) : null
        return this.planSubquery(node, comparison)
      }
      case 'call':
      case 'array':
      case 'row':
      case 'minmax':
      case 'coalesce':
      case 'xml':
      case 'bool': {
        const operands = mapList(node.operands)
        return operands === node.operands ? node : { ...node, operands }
      }
      case 'scalar-array-op':
      case 'distinct':
      case 'nullif': {
        const operands = mapList(node.operands) as readonly [Simplified, Simplified]
        return operands === node.operands ? node : { ...node, operands }
      }
      case 'relabel':
      case 'coerce-io':
      case 'coerce-domain':
      case 'convert-row':
      case 'null-test':
      case 'boolean-test':
      case 'field': {
        const operand = this.planSublinks(node.operand)
        return operand === node.operand ? node : { ...node, operand }
      }
      case 'array-coerce': {
        const operand = this.planSublinks(node.operand)
        const element = this.planSublinks(node.element)
        return operand === node.operand && element === node.element
          ? node
          : { ...node, operand, element }
      }
      case 'subscript': {
        const upper = mapOptList(node.upper)
        const lower = mapOptList(node.lower)
        const operand = this.planSublinks(node.operand)
        return upper === node.upper && lower === node.lower && operand === node.operand
          ? node
          : { ...node, upper, lower, operand }
      }
      case 'row-compare': {
        const left = mapList(node.left)
        const right = mapList(node.right)
        return left === node.left && right === node.right ? node : { ...node, left, right }
      }
      case 'case': {
        const arg = node.arg ? this.planSublinks(node.arg) : null
        let changed = arg !== node.arg
        const branches = node.branches.map((branch) => {
          const condition = this.planSublinks(branch.condition)
          const result = this.planSublinks(branch.result)
          if (condition !== branch.condition || result !== branch.result) changed = true
          return condition === branch.condition && result === branch.result
            ? branch
            : { condition, result }
        })
        const otherwise = this.planSublinks(node.otherwise)
        if (otherwise !== node.otherwise) changed = true
        return changed ? { ...node, arg, branches, otherwise } : node
      }
      default:
        return node
    }
  }

  // Extract the NULL-ness and int64 value of a simplified int8 constant (for simplify_EXISTS_query).
  private constantLimitInt64(
    node: Simplified,
  ):
    | { readonly kind: 'null' }
    | { readonly kind: 'int64'; readonly value: bigint }
    | { readonly kind: 'not-computed' }
    | { readonly kind: 'non-constant' } {
    if (node.kind !== 'constant') return { kind: 'non-constant' }
    const val = node.value
    if (val.kind === 'made') return val.isNull ? { kind: 'null' } : { kind: 'not-computed' }
    if (val.kind === 'not-computed') return { kind: 'not-computed' }
    const expr = val.kind === 'literal' ? val.literal : val.value.expression
    const isNull = val.kind === 'literal' ? val.isNull : val.value.isNull
    if (isNull === true) return { kind: 'null' }
    const inner = expr.kind === 'certain' ? expr.expression : expr
    if (inner.kind === 'integer') {
      if (inner.value === null) return { kind: 'null' }
      if (/^-?\d+$/u.test(inner.value)) return { kind: 'int64', value: BigInt(inner.value) }
    }
    return { kind: 'not-computed' }
  }

  // Port of make_subplan -> simplify_EXISTS_query -> subquery_planner.
  private planSubquery(
    node: Extract<Simplified, { kind: 'sublink' }>,
    comparison: Simplified | null,
  ): Simplified {
    const sub = node.sublink
    let rows: RowSet = sub.rows
    let preSimplifiedLimitCount: PlannedExpr | undefined

    // 1. simplify_EXISTS_query (subselect.c:1621): runs before subquery_planner.
    if (
      sub.sublink === 'exists' &&
      !rows.union &&
      !rows.setOperation &&
      !rows.aggregates &&
      !rows.expand &&
      !rows.limit?.offset
    ) {
      let canSimplify = true
      if (rows.limit?.count) {
        const simplifiedCount = this.root(rows.limit.count, 'limit')
        const limitVal = this.constantLimitInt64(simplifiedCount)
        if (limitVal.kind === 'not-computed') {
          if (rows.targets.length > 0 || rows.order)
            return this.unknown(
              node.type,
              'constant-value',
              'whether an EXISTS subquery LIMIT is positive or NULL',
              node.origins,
            )
          canSimplify = false
          preSimplifiedLimitCount = { simplified: simplifiedCount, bound: rows.limit.count }
        } else if (limitVal.kind === 'null' || (limitVal.kind === 'int64' && limitVal.value > 0n)) {
          canSimplify = true
        } else {
          canSimplify = false
          preSimplifiedLimitCount = { simplified: simplifiedCount, bound: rows.limit.count }
        }
      }
      if (canSimplify) {
        const { limit: _l, order: _o, junk: _j, lazy: _la, firstOnly: _f, ...rest } = rows
        rows = { ...rest, targets: [] }
      }
    }

    // 2. tuple_fraction (subselect.c:191-200).
    const tupleFraction =
      sub.sublink === 'exists' ? 1.0 : sub.sublink === 'any' || sub.sublink === 'all' ? 0.5 : 0.0

    // 3. subquery_planner on the subquery's RowSet.
    const planned = this.planRowSet(rows, tupleFraction, preSimplifiedLimitCount)

    // 4. For ROWCOMPARE, check whether outer column references vanished during planning
    //    (build_subplan turns uncorrelated ROWCOMPARE into an InitPlan).
    let initPlan: true | undefined = sub.initPlan
    if (sub.sublink === 'rowcompare' && !initPlan) {
      const outer = outerNames(sub.rows)
      const stillReadsOuter =
        outer.size > 0 &&
        plannedRowSetChildren(planned.rows).some((child) => simplifiedReadsRow(child, outer))
      if (!stillReadsOuter) initPlan = true
    }

    return {
      ...node,
      comparison,
      plannedRows: planned.rows,
      ...(initPlan ? { initPlan } : {}),
    }
  }

  // The LIMIT/OFFSET and ORDER BY of a set operation's result, whose keys name its outputs: a
  // key naming an output an earlier key names is redundant.
  private planSetClauses(
    rawRows: RowSet,
    preSimplifiedLimitCount: PlannedExpr | undefined,
  ): Pick<PlannedRowSet, 'limit' | 'order'> {
    const limit = rawRows.limit
      ? {
          offset: rawRows.limit.offset
            ? {
                simplified: this.root(rawRows.limit.offset, 'limit'),
                bound: rawRows.limit.offset,
              }
            : null,
          count: rawRows.limit.count
            ? (preSimplifiedLimitCount ?? {
                simplified: this.root(rawRows.limit.count, 'limit'),
                bound: rawRows.limit.count,
              })
            : null,
        }
      : undefined
    let order: PlannedRowSet['order']
    if (rawRows.order) {
      const seenCells = new Set<number>()
      const keptKeys: NonNullable<RowSet['order']>['keys'][number][] = []
      const writtenLimit = rawRows.order.distinct?.written ?? rawRows.order.keys.length
      let keptWritten = 0
      rawRows.order.keys.forEach((key, index) => {
        if (seenCells.has(key.cell)) return
        seenCells.add(key.cell)
        keptKeys.push(key)
        if (index < writtenLimit) keptWritten++
      })
      order = {
        extras: [],
        keys: keptKeys,
        ...(rawRows.order.distinct ? { distinct: { written: keptWritten } } : {}),
      }
    }
    return { ...(limit ? { limit } : {}), ...(order ? { order } : {}) }
  }

  // Port of subquery_planner (planner.c:664) for a table-free RowSet.
  private planRowSet(
    rawRows: RowSet,
    tupleFraction: number,
    preSimplifiedLimitCount?: PlannedExpr,
  ): {
    readonly rows: PlannedRowSet
    readonly eqClasses: EquivalenceClass[]
    readonly ownColumns: Set<string>
  } {
    const savedCase = this.caseValue
    this.caseValue = null
    try {
      // UNION / UNION ALL: plan each leaf arm in order, then outer LIMIT/OFFSET and ORDER BY.
      if (rawRows.union) {
        const plannedArms = rawRows.union.map((arm) => this.planRowSet(arm, tupleFraction))
        const union: PlannedRowSet[] = plannedArms.map(({ rows: arm, eqClasses, ownColumns }) => {
          if (
            rawRows.unionDistinct &&
            !rawRows.unionCoerced &&
            arm.columns.length > 0 &&
            !arm.expand
          ) {
            const allConstant = arm.targets.every((target) =>
              outputIsConstantInEc(
                target.simplified,
                target.simplified.type ?? (target.bound ? irType(target.bound) : null) ?? '',
                eqClasses,
                ownColumns,
                this.facts,
                null,
                !!arm.aggregates,
              ),
            )
            if (allConstant) return { ...arm, lazy: 'plan' as const }
          }
          return arm
        })
        return {
          rows: {
            columns: [],
            source: { kind: 'rows', rows: [] },
            filters: [],
            union,
            ...this.planSetClauses(rawRows, preSimplifiedLimitCount),
            targets: [],
          },
          eqClasses: [],
          ownColumns: new Set(),
        }
      }

      // INTERSECT / EXCEPT: each arm is planned to fetch every row (generate_nonunion_paths sets
      // tuple_fraction to 0 for them), then the outer LIMIT/OFFSET and ORDER BY.
      if (rawRows.setOperation) {
        const operation = rawRows.setOperation
        const arms = operation.arms.map((arm) => this.planRowSet(arm, 0).rows) as [
          PlannedRowSet,
          PlannedRowSet,
        ]
        return {
          rows: {
            columns: [],
            source: { kind: 'rows', rows: [] },
            filters: [],
            setOperation: { ...operation, arms },
            ...this.planSetClauses(rawRows, preSimplifiedLimitCount),
            targets: [],
          },
          eqClasses: [],
          ownColumns: new Set(),
        }
      }

      let rows = rawRows

      // Step 1: preprocess_function_rtes (planner.c:760) — const-fold RTE_FUNCTION arguments
      // BEFORE targetList (SubLink expansion inside RTE_FUNCTION runs later in step 6).
      let preFoldedFuncSource: PlannedFunctionRows | null = null
      if (rows.source.kind === 'series') {
        preFoldedFuncSource = {
          kind: 'series',
          type: rows.source.type,
          start: {
            simplified: this.rootWithoutSublinks(rows.source.start, 'target'),
            bound: rows.source.start,
          },
          finish: {
            simplified: this.rootWithoutSublinks(rows.source.finish, 'target'),
            bound: rows.source.finish,
          },
          step: {
            simplified: this.rootWithoutSublinks(rows.source.step, 'target'),
            bound: rows.source.step,
          },
        }
      } else if (rows.source.kind === 'unnest') {
        preFoldedFuncSource = {
          kind: 'unnest',
          elementType: rows.source.elementType,
          array: {
            simplified: this.rootWithoutSublinks(rows.source.array, 'target'),
            bound: rows.source.array,
          },
        }
      }

      // Step 2: pull_up_simple_values (prepjointree.c:1968-2103) — pull up a one-row VALUES RTE
      // with no set-returning or volatile functions into the parent query, replacing it with
      // RTE_RESULT before preprocess_expression runs.
      if (rows.source.kind === 'rows' && rows.columns.length > 0 && rows.source.rows.length === 1) {
        const row = rows.source.rows[0]!
        if (boundContainsVolatileOrSrf(row, this.facts, true) === 'no') {
          const substitutions = new Map<string, EvalExpression>(
            rows.columns.map((col, idx) => [col.name, row[idx]!]),
          )
          const substituted = substituteRowSet(rows, substitutions)
          rows = {
            ...substituted,
            columns: [],
            source: { kind: 'rows', rows: [[]] },
          }
        }
      }

      // Step 3: preprocess_expression(targetList, EXPRKIND_TARGET) (planner.c:918):
      // eval_const_expressions over targets (with expand.source inline at its target position),
      // order.extras (resjunk), and aggregates' arguments, THEN SS_process_sublinks over them.
      const sublinksBeforeTarget = this.sublinks.length
      let foldedExpandSource: PlannedFunctionRows | null = null
      const foldFuncRows = (src: FunctionRows): PlannedFunctionRows =>
        src.kind === 'series'
          ? {
              kind: 'series',
              type: src.type,
              start: {
                simplified: this.rootWithoutSublinks(src.start, 'target'),
                bound: src.start,
              },
              finish: {
                simplified: this.rootWithoutSublinks(src.finish, 'target'),
                bound: src.finish,
              },
              step: { simplified: this.rootWithoutSublinks(src.step, 'target'), bound: src.step },
            }
          : {
              kind: 'unnest',
              elementType: src.elementType,
              array: {
                simplified: this.rootWithoutSublinks(src.array, 'target'),
                bound: src.array,
              },
            }

      const foldedAggregates: PlannedAggregation[] | undefined = rows.aggregates?.map((agg) => ({
        name: agg.name,
        type: agg.type,
        state: agg.state,
        transition: agg.transition,
        initial: agg.initial,
        final: agg.final,
        arguments: agg.arguments.map((arg) => ({
          simplified: this.rootWithoutSublinks(arg, 'target'),
          bound: arg,
        })),
      }))

      const foldedTargets: PlannedExpr[] = rows.targets.map((target) => {
        if (
          rows.expand &&
          !foldedExpandSource &&
          target.kind === 'input' &&
          target.name === rows.expand.column.name
        ) {
          foldedExpandSource = foldFuncRows(rows.expand.source)
        }
        return {
          simplified: this.rootWithoutSublinks(target, 'target'),
          bound: target,
        }
      })
      if (rows.expand && !foldedExpandSource) foldedExpandSource = foldFuncRows(rows.expand.source)

      const foldedExtras: PlannedExpr[] = (rows.order?.extras ?? []).map((extra) => ({
        simplified: this.rootWithoutSublinks(extra, 'target'),
        bound: extra,
      }))

      const planIfSublinks = (expr: PlannedExpr): PlannedExpr =>
        this.sublinks.length > sublinksBeforeTarget
          ? { ...expr, simplified: this.planSublinks(expr.simplified) }
          : expr
      const planFuncSublinks = (src: PlannedFunctionRows): PlannedFunctionRows =>
        src.kind === 'series'
          ? {
              ...src,
              start: planIfSublinks(src.start),
              finish: planIfSublinks(src.finish),
              step: planIfSublinks(src.step),
            }
          : { ...src, array: planIfSublinks(src.array) }

      const plannedAggregates: PlannedAggregation[] | undefined = foldedAggregates?.map((agg) => ({
        ...agg,
        arguments: agg.arguments.map(planIfSublinks),
      }))
      const plannedTargets: PlannedExpr[] = foldedTargets.map(planIfSublinks)
      const plannedExpand =
        rows.expand && foldedExpandSource
          ? { column: rows.expand.column, source: planFuncSublinks(foldedExpandSource) }
          : undefined
      const plannedExtras: PlannedExpr[] = foldedExtras.map(planIfSublinks)

      // Step 4: preprocess_qual_conditions(jointree) (planner.c:938): WHERE clause.
      const simplifiedFilter: PlannedExpr | null =
        rows.filter !== null
          ? { simplified: this.root(rows.filter, 'qual'), bound: rows.filter }
          : null

      // Step 5: limitOffset and limitCount (planner.c:954-956).
      const plannedLimit = rows.limit
        ? {
            offset: rows.limit.offset
              ? { simplified: this.root(rows.limit.offset, 'limit'), bound: rows.limit.offset }
              : null,
            count: rows.limit.count
              ? (preSimplifiedLimitCount ?? {
                  simplified: this.root(rows.limit.count, 'limit'),
                  bound: rows.limit.count,
                })
              : null,
          }
        : undefined

      // Step 6: preprocess_expression on RTEs (planner.c:1030-1050).
      let plannedSource: PlannedRowSource
      if (preFoldedFuncSource !== null) {
        const planFunc = (src: PlannedFunctionRows): PlannedFunctionRows =>
          src.kind === 'series'
            ? {
                ...src,
                start: { ...src.start, simplified: this.planSublinks(src.start.simplified) },
                finish: { ...src.finish, simplified: this.planSublinks(src.finish.simplified) },
                step: { ...src.step, simplified: this.planSublinks(src.step.simplified) },
              }
            : {
                ...src,
                array: { ...src.array, simplified: this.planSublinks(src.array.simplified) },
              }
        plannedSource = planFunc(preFoldedFuncSource)
      } else if (rows.source.kind === 'rows') {
        plannedSource = {
          kind: 'rows',
          rows: rows.source.rows.map((row) =>
            row.map((cell) => ({ simplified: this.root(cell, 'target'), bound: cell })),
          ),
        }
      } else {
        plannedSource = foldFuncRows(rows.source)
      }

      // Step 7: distribute_qual_to_rels, process_equivalence, and order_qual_clauses.
      const ownColumns = new Set(rows.columns.map((col) => col.name))
      const hasFromScan = rows.columns.length > 0
      const expandColName = rows.expand?.column.name ?? null
      const conjuncts = simplifiedFilter
        ? flattenAndClauses(simplifiedFilter.simplified, simplifiedFilter.bound)
        : []
      const { oneTimeQuals, rowQuals, eqClasses } = processWhereQuals(
        conjuncts,
        ownColumns,
        this.facts,
        expandColName,
        hasFromScan,
      )
      const orderedOneTime = orderQualClauses(oneTimeQuals, this.facts, ownColumns)
      const orderedFilters = orderQualClauses(rowQuals, this.facts, ownColumns)
      const oneTimeFilter: PlannedExpr | undefined =
        orderedOneTime.length === 0
          ? undefined
          : orderedOneTime.length === 1
            ? orderedOneTime[0]!
            : {
                simplified: {
                  kind: 'bool',
                  type: bool,
                  operation: 'and',
                  operands: orderedOneTime.map((item) => item.simplified),
                  origins: [],
                  facts: plainFacts,
                },
              }

      // Step 8: constant sort keys & WHERE-pinned keys (get_eclass_for_sort_expr /
      // pathkey_is_redundant) and DISTINCT over constant outputs (create_final_distinct_paths).
      let plannedOrder: PlannedRowSet['order']
      let lazy: 'plan' | undefined
      let firstOnly: true | undefined
      let junk: PlannedExpr[] | undefined

      if (rows.order) {
        const cells = [...plannedTargets, ...plannedExtras]
        const { keptKeys, keptWritten, keptOn } = eliminateRedundantSortKeys(
          rows.order.keys,
          cells,
          rows.order.distinct,
          eqClasses,
          ownColumns,
          this.facts,
          expandColName,
          !!plannedAggregates,
        )
        const on = rows.order.distinct?.on
        if (keptKeys.length === 0) {
          if (on !== undefined) {
            // DISTINCT ON whose keys are all one value: the only path is a LIMIT 1, since a hash
            // is refused DISTINCT ON while a sorted path exists (create_final_distinct_paths).
            firstOnly = true
            if (plannedExtras.length > 0) junk = plannedExtras
          } else if (rows.order.distinct) {
            if (hasFromScan && !plannedExpand) {
              lazy = 'plan'
              firstOnly = true
            }
          } else if (plannedExtras.length > 0) {
            junk = plannedExtras
          }
        } else {
          plannedOrder = {
            extras: plannedExtras,
            keys: keptKeys,
            ...(rows.order.distinct
              ? {
                  distinct: {
                    written: keptWritten,
                    ...(on !== undefined ? { on: keptOn } : {}),
                  },
                }
              : {}),
          }
        }
      }

      // Step 9: postponed outputs (make_sort_input_target, planner.c:6574).
      let postponed: number[] | undefined
      let expandAfterSort: true | undefined
      if (plannedOrder !== undefined && !rows.order?.distinct) {
        const referencedTargets = new Set(rows.order?.referencedTargets ?? [])
        const hasLimitCount = rows.limit?.count != null
        const split = makeSortInputTarget(
          plannedTargets,
          plannedExtras,
          referencedTargets,
          expandColName,
          hasLimitCount,
          tupleFraction,
          this.facts,
          ownColumns,
        )
        if (split.postponed.length > 0) postponed = split.postponed
        if (split.expandAfterSort) expandAfterSort = true
      }

      return {
        rows: {
          columns: rows.columns,
          source: plannedSource,
          ...(oneTimeFilter ? { oneTimeFilter } : {}),
          filters: orderedFilters,
          ...(plannedExpand ? { expand: plannedExpand } : {}),
          ...(plannedAggregates ? { aggregates: plannedAggregates } : {}),
          ...(plannedLimit ? { limit: plannedLimit } : {}),
          ...(plannedOrder ? { order: plannedOrder } : {}),
          ...(lazy ? { lazy } : {}),
          ...(firstOnly ? { firstOnly } : {}),
          ...(postponed ? { postponed } : {}),
          ...(expandAfterSort ? { expandAfterSort } : {}),
          ...(junk ? { junk } : {}),
          targets: plannedTargets,
        },
        eqClasses,
        ownColumns,
      }
    } finally {
      this.caseValue = savedCase
    }
  }

  // A cast the parser builds as a CoerceViaIO, which it does where the cast catalog names no
  // function between the operand's type and the target, calling the target type's input function.
  private ioCast(
    node: IrNode,
    operand: IrNode,
    type: string,
    input: string | null = typeIo(type).input,
  ): Simplified {
    const source = parsedType(operand)
    if (source === null)
      return this.unknown(type, 'catalog-fact', 'the type a cast through text reads', [node])
    const cast = builtinCast(baseType(source), type)
    if (cast !== null && cast.method !== 'i')
      return this.unknown(type, 'unported-node', `a cast by ${cast.method} from ${source}`, [node])
    // A conversion that names the output function it calls, as an array's does, calls that one.
    const named = 'output' in node && typeof node.output === 'string' ? node.output : null
    return this.coerceViaIo(node, operand, named ?? typeIo(source).output, type, input)
  }

  // A cast of text to a type, as the parser recorded it: over an untyped literal, the constant it
  // computes; otherwise a CoerceViaIO calling the given input function.
  private textInput(
    node: EvalExpression & {
      readonly operand: EvalExpression
      readonly parsed?: InputForm
      readonly literal?: boolean
    },
    input: string | null,
  ): Simplified {
    const type = irType(node)
    if (node.parsed === 'constant') return this.literalCoercion(node)
    const conversion = node.operand
    if (node.parsed === 'operand-io' && type !== null && textOutputs.has(conversion.kind)) {
      const source = conversion as EvalExpression & { readonly operand: EvalExpression }
      const named = 'output' in source && typeof source.output === 'string' ? source.output : null
      const written = parsedType(source.operand)
      return this.coerceViaIo(
        node,
        source.operand,
        named ?? (written === null ? null : typeIo(written).output),
        type,
        input,
        conversion,
      )
    }
    if (node.parsed === 'coerce-via-io' && type !== null)
      return this.ioCast(node, node.operand, type, input)
    // The binder makes this form only of an untyped literal.
    if (node.parsed === undefined && node.literal === true) return this.literalCoercion(node)
    return this.unknown(type, 'binder-form', `whether the parser computed a ${node.kind}`, [node])
  }

  // A cast through text over a bound operand: a COLLATE topmost on it is dropped when the target
  // has no collation.
  private coerceViaIo(
    node: IrNode,
    operandIr: IrNode,
    output: string | null,
    type: string,
    input: string | null = typeIo(type).input,
    // A bound conversion to text between the node and its operand, no node of the parser's.
    between?: IrNode,
  ): Simplified {
    if (output === null || input === null)
      return this.unknown(
        type,
        'catalog-fact',
        'the input and output functions of a cast through text',
        [node],
      )
    const moved = this.moveCollates(operandIr, type)
    if (moved === null)
      return this.unknown(type, 'catalog-fact', 'whether a cast target has collations', [node])
    const operand = this.simplify(this.coerced(this.asWritten(operandIr), type))
    const converted = this.ioConversion(
      node,
      between === undefined ? operand : withOrigins(operand, [between]),
      output,
      type,
      [node],
      input,
    )
    return this.collated(converted, moved, node)
  }

  // A CoerceViaIO: the source's output function and the target's input function, each
  // simplified as a call; folded only when both fold. When only the output folds, PostgreSQL keeps
  // the cast over the folded text. It has no modifier, and the collation its operand gives.
  private ioConversion(
    node: IrNode,
    operand: Simplified,
    output: string,
    type: string,
    origins: Origins,
    input: string | null = typeIo(type).input,
  ): Simplified {
    const outputRoutine = routineOf(output, this.facts)
    const inputRoutine = input === null ? null : routineOf(input, this.facts)
    if (outputRoutine === null || inputRoutine === null)
      return this.unknown(
        type,
        'catalog-fact',
        'the input and output functions of a cast through text',
        origins,
      )
    const facts: NodeFacts = { typmod: -1, collation: bubbledCollation(type, [operand]) }
    const cstring: NodeFacts = { typmod: -1, collation: noCollation }
    // Each call is known by the cast it stands for, whose bound node names the conversion.
    const outputCall = (args: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type: 'pg_catalog.cstring',
      call: { kind: 'function', signature: output, type: 'pg_catalog.cstring' },
      operands: args,
      origins: [node],
      facts: cstring,
    })
    const first = this.simplifyFunction(
      outputRoutine,
      [operand],
      'pg_catalog.cstring',
      cstring,
      true,
      outputCall,
      origins,
    )
    if (first.kind === 'undecided')
      return this.unknown(type, first.reason, first.detail, origins, first.named)
    if (first.kind === 'kept' && first.nullOrKept)
      return this.unknown(
        type,
        this.undecidedReason([operand]),
        'whether a strict call has a NULL constant argument',
        origins,
      )
    if (first.kind === 'kept')
      return { kind: 'coerce-io', type, operand, output, input: input!, origins, facts }
    const text = first.node
    const inputArguments: Simplified[] = [
      text,
      this.made('pg_catalog.oid', false, null, []),
      this.made(int4, false, null, []),
    ]
    const inputCall = (args: readonly Simplified[]): Simplified => ({
      kind: 'call',
      type,
      call: { kind: 'function', signature: input!, type },
      operands: args,
      origins: [node],
      facts,
    })
    const second = this.simplifyFunction(
      inputRoutine,
      inputArguments,
      type,
      facts,
      true,
      inputCall,
      origins,
    )
    if (second.kind === 'undecided')
      return this.unknown(type, second.reason, second.detail, origins, second.named)
    if (second.kind === 'replaced') return second.node
    if (second.nullOrKept)
      return this.unknown(
        type,
        this.undecidedReason(inputArguments),
        'whether a strict call has a NULL constant argument',
        origins,
      )
    return { kind: 'coerce-io', type, operand: text, output, input: input!, origins, facts }
  }

  // A binary-compatible cast, as the parser recorded it: no node, a RelabelType, one CoerceViaIO
  // from the operand's own input, or one of these depending on a fact not recorded. Without the
  // record, the cast is a coercion the parser relabels with no modifier, and a cast to the
  // operand's own type cannot be told from no node, which the parser builds only to change the
  // type modifier.
  private relabel(
    node: Extract<EvalExpression, { kind: 'call' }>,
    operandIr: EvalExpression,
  ): Simplified {
    const type = node.call.type
    const parsed = node.parsed
    // Rows of record type are one type to the parser, which the bound tree tells apart by their
    // fields.
    const source = irType(operandIr)
    if (parsed?.form === 'none') {
      // The operand is the parser's node. A cast function the bound tree types as the function
      // returns is a FuncExpr whose result type is the cast's, binary-compatible with that.
      const simplified = this.simplify(this.asWritten(this.passThrough(node, operandIr)))
      const retyped =
        simplified.type !== type && (simplified.kind === 'call' || simplified.kind === 'constant')
          ? ({ ...simplified, type } as Simplified)
          : simplified
      return withOrigins(retyped, [node])
    }
    if (source !== null && canRelabelAnonymousRecords(source, type))
      return withOrigins(this.simplify(this.passThrough(node, operandIr)), [node])
    // One CoerceViaIO from the operand's own conversion to text, calling that conversion's
    // output function.
    if (parsed?.form === 'coerce-via-io' && textOutputs.has(operandIr.kind)) {
      const conversion = operandIr as EvalExpression & { readonly operand: EvalExpression }
      const source = parsedType(conversion.operand)
      const named =
        'output' in conversion && typeof conversion.output === 'string' ? conversion.output : null
      const output = named ?? (source === null ? null : typeIo(source).output)
      return withOrigins(this.coerceViaIo(operandIr, conversion.operand, output, type), [node])
    }
    // Over any other operand the record says it is of type unknown to the parser, whose output
    // function the CoerceViaIO calls.
    if (parsed?.form === 'coerce-via-io')
      return withOrigins(
        this.coerceViaIo(node, operandIr, typeIo('pg_catalog.unknown').output, type),
        [node],
      )
    if (parsed !== undefined && parsed.form !== 'relabel')
      return this.unknown(type, 'typmod-or-collation', 'whether the parser built this cast', [node])
    const operand = this.simplify(
      this.asWritten(this.coerced(this.passThrough(node, operandIr), type)),
    )
    if (parsed) return this.applyRelabel(operand, type, parsed.typmod, parsed.collation, [node])
    let stripped = operand
    const origins: IrNode[] = [node]
    while (stripped.kind === 'relabel') {
      origins.push(...stripped.origins)
      stripped = stripped.operand
    }
    if (stripped.kind === 'unknown')
      return this.unknown(type, 'undecided-child', 'the relabelled node', origins)
    const facts: NodeFacts = { typmod: -1, collation: bubbledCollation(type, [operand]) }
    if (stripped.kind === 'constant')
      return { ...stripped, type, origins: [...origins, ...stripped.origins], facts }
    if (operand.type === null || operand.type === type)
      return this.unknown(type, 'typmod-or-collation', 'a cast to the type of its operand', origins)
    // A cast from another type is a RelabelType, which collapses onto the relabels under it and
    // leaves a node that already has the type, modifier and collation alone.
    return this.applyRelabel(operand, type, facts.typmod, facts.collation, [node])
  }

  // applyRelabelType: stacked RelabelTypes collapse to the new one; a constant takes the new type,
  // modifier and collation in place; a node whose type, modifier and collation already are the
  // new ones stands alone. A modifier or collation given as null is not known, which the decision
  // may not need.
  private applyRelabel(
    operand: Simplified,
    type: string | null,
    typmod: number | null,
    collation: CollationFact | null,
    origins: Origins,
  ): Simplified {
    let stripped = operand
    const passed: IrNode[] = [...origins]
    while (stripped.kind === 'relabel') {
      passed.push(...stripped.origins)
      stripped = stripped.operand
    }
    if (stripped.kind === 'unknown')
      return this.unknown(type, 'undecided-child', 'the relabelled node', passed)
    const facts: NodeFacts = { typmod, collation }
    if (stripped.kind === 'constant')
      return { ...stripped, type, origins: [...passed, ...stripped.origins], facts }
    if (type === null || stripped.type === null)
      return this.unknown(type, 'catalog-fact', 'the type a relabel gives', passed)
    const operandNode = stripped
    const relabelled = (unsure?: true): Simplified => ({
      kind: 'relabel',
      type,
      operand: operandNode,
      origins: passed,
      facts,
      ...(unsure ? { unsure } : {}),
    })
    if (stripped.type !== type) return relabelled()
    const own = stripped.facts
    // No later step of the pass reads whether a node over a value of this type is a RelabelType,
    // only that it is no constant and what its modifier and collation are.
    const unsure = (): Simplified => relabelled(true)
    if (own.typmod === null || own.collation === null || typmod === null || collation === null)
      return unsure()
    if (own.typmod !== typmod) return relabelled()
    const same = sameCollation(own.collation, collation)
    if (same === null) return unsure()
    return same ? withOrigins(stripped, passed) : relabelled()
  }
}

// Whether a length coercion from the old modifier to the new one leaves every value as it is,
// as each support function decides; null where the decision reads an old modifier not known.
function lengthNoop(
  port: Exclude<SupportPort, 'range'>,
  old: number | null,
  target: number,
): boolean | null {
  const header = 4
  switch (port) {
    case 'varchar':
      if (target < 0) return true
      if (old === null) return null
      return old >= 0 && old - header <= target - header
    case 'varbit':
      if (target <= 0) return true
      if (old === null) return null
      return old > 0 && old <= target
    case 'time':
    case 'timestamp':
      if (target < 0 || target === 6) return true
      if (old === null) return null
      return old >= 0 && target >= old
    case 'numeric': {
      const valid = (typmod: number) => typmod >= header
      const scale = (typmod: number) => (((typmod - header) & 0x7ff) ^ 1024) - 1024
      const precision = (typmod: number) => ((typmod - header) >> 16) & 0xffff
      if (!valid(target)) return true
      if (old === null) return null
      return valid(old) && scale(target) === scale(old) && precision(target) >= precision(old)
    }
    case 'interval': {
      if (target < 0) return true
      if (old === null) return null
      const oldLeast = intervalLeastField(old)
      const newLeast = intervalLeastField(target)
      if (oldLeast === null || newLeast === null) return null
      const oldPrecision = old < 0 ? 0xffff : old & 0xffff
      const newPrecision = target & 0xffff
      return (
        newLeast <= oldLeast && (oldLeast > 0 || newPrecision >= 6 || newPrecision >= oldPrecision)
      )
    }
  }
}

// intervaltypmodleastfield: the least field an interval modifier keeps, SECOND being 0; null for a
// modifier that is not one.
function intervalLeastField(typmod: number): number | null {
  if (typmod < 0) return 0
  const mask = (bit: number) => 1 << bit
  const [month, year, day, hour, minute, second] = [1, 2, 3, 10, 11, 12].map(mask) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const fields = (typmod >> 16) & 0x7fff
  const least = new Map<number, number>([
    [year, 5],
    [month, 4],
    [day, 3],
    [hour, 2],
    [minute, 1],
    [second, 0],
    [year | month, 4],
    [day | hour, 2],
    [day | hour | minute, 1],
    [day | hour | minute | second, 0],
    [hour | minute, 1],
    [hour | minute | second, 0],
    [minute | second, 0],
    [0x7fff, 0],
  ])
  return least.get(fields) ?? null
}

// get_opfamily_member over the B-tree family of a range's subtype class: the family is the one
// whose order function for the subtype is the range's comparator, where exactly one has it; the
// operator is that family's member for the subtype on both sides at the strategy.
function rangeBoundOperator(
  comparator: string | null,
  subtype: string,
  strategy: 1 | 2 | 3 | 4 | 5,
): string | null {
  if (comparator === null) return null
  const suffix = `(${subtype},${subtype})`
  const rows = builtinBtreeComparisonRows().filter(
    (row) => row.comparator === comparator && row.operator.endsWith(suffix),
  )
  const families = new Set(rows.map((row) => row.family))
  if (families.size !== 1) return null
  const members = rows.filter((row) => row.strategy === strategy)
  return members.length === 1 ? members[0]!.operator : null
}

// The clause an expression roots, as preprocess_expression's kinds tell them apart for the parse
// tree they receive: a target list entry, which a sort or grouping key is too; a qualification
// (WHERE, HAVING, JOIN ON), which parse analysis coerces to boolean; and a LIMIT or OFFSET count,
// which it coerces to bigint. The pass itself is the same for each; what preprocess_expression
// does after it by kind (canonicalize_qual, hashed array comparisons, subplans, the implicit-AND
// list) is not replayed here.
export type RootContext = 'target' | 'qual' | 'limit'

// Replays PostgreSQL's constant-folding pass over a bound expression rooting the given clause.
// `parsed` says whether the expression is parsed from its text first, as a written statement or
// CHECK is, or read as the tree the catalog stores, whose constants the parser computed before.
export function simplifyExpression(
  root: IrNode,
  facts: SimplificationFacts,
  engine: ConstantEngine = noEngine,
  context: RootContext = 'target',
  parsed = true,
): Simplification {
  const simplifier = new Simplifier(engine, facts)
  try {
    if (parsed) simplifier.parse(root)
    const tree = simplifier.root(root, context)
    return {
      outcome: 'simplified',
      tree,
      evaluations: simplifier.evaluations,
      sublinks: simplifier.sublinks,
      untold: simplifier.untold,
    }
  } catch (error) {
    if (!(error instanceof PlanningFailed)) throw error
    return { outcome: 'raises', error: error.failure, evaluations: simplifier.evaluations }
  }
}

// The children of a simplified node in visiting order, null for an absent one.
function simplifiedChildren(node: Simplified): (Simplified | null)[] {
  switch (node.kind) {
    case 'call':
    case 'array':
    case 'row':
    case 'minmax':
    case 'coalesce':
    case 'xml':
    case 'bool':
      return [...node.operands]
    case 'scalar-array-op':
    case 'distinct':
    case 'nullif':
      return [...node.operands]
    case 'relabel':
    case 'coerce-io':
    case 'coerce-domain':
    case 'convert-row':
    case 'null-test':
    case 'boolean-test':
    case 'field':
      return [node.operand]
    case 'array-coerce':
      return [node.operand, node.element]
    case 'subscript':
      return [...node.upper, ...node.lower, node.operand]
    case 'row-compare':
      return [...node.left, ...node.right]
    case 'case': {
      const children: (Simplified | null)[] = [node.arg]
      for (const branch of node.branches) children.push(branch.condition, branch.result)
      children.push(node.otherwise)
      return children
    }
    case 'sublink':
      return [node.comparison, ...(node.plannedRows ? plannedRowSetChildren(node.plannedRows) : [])]
    default:
      return []
  }
}

// Every node of a simplified tree, the tree first, children in visiting order.
export function* simplifiedNodes(node: Simplified): Generator<Simplified> {
  yield node
  for (const child of simplifiedChildren(node)) if (child !== null) yield* simplifiedNodes(child)
}

// The simplified nodes standing for each bound node that survives the pass.
export function simplifiedByOrigin(tree: Simplified): Map<IrNode, Simplified[]> {
  const map = new Map<IrNode, Simplified[]>()
  for (const node of simplifiedNodes(tree)) {
    for (const origin of node.origins) {
      const entries = map.get(origin) ?? []
      entries.push(node)
      map.set(origin, entries)
    }
  }
  return map
}

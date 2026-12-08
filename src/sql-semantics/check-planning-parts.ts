import { PG18_BUILTIN_CASTS } from '../postgres/builtins/casts.generated.js'
import { builtinCallables } from '../postgres/builtins/inventory.js'
import type { FunctionMetadata } from '../postgres/builtins/catalog.js'
import { parseSync } from '../sql-parser.js'

type Fields = Record<string, unknown>

const fields = (value: unknown): Fields | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : null

const tagOf = (node: unknown): string | undefined => {
  const record = fields(node)
  if (!record) return undefined
  const keys = Object.keys(record)
  return keys.length === 1 && /^[A-Z]/u.test(keys[0]!) ? keys[0] : undefined
}

const bodyOf = (node: unknown): Fields => fields(fields(node)?.[tagOf(node)!]) ?? {}

const nameList = (value: unknown): string[] | null => {
  if (!Array.isArray(value)) return null
  const parts = value.map((part) => fields(fields(part)?.['String'])?.['sval'])
  return parts.every((part): part is string => typeof part === 'string') ? parts : null
}

// A routine of the deployment's a call may name, as the planner reads it.
export interface PlanningRoutine {
  // pg_proc.provolatile is immutable: a call over constants is computed (evaluate_function).
  readonly immutable: boolean
  readonly strict: boolean
  // Its parameters' count, and the trees of the default expressions of the last of them, which
  // expand_function_arguments inserts for a call that omits them.
  readonly parameters: number
  readonly defaults: readonly unknown[]
  // Whether simplify_function may expand its SQL body in place (inline_function's conditions on
  // pg_proc).
  readonly expands: boolean
}

// What the catalog tells of the names a stored CHECK spells, and the type the server gives a
// closed part of it.
export interface PlanningNames {
  // Whether a type name may name a domain that holds a CHECK: the server plans that domain's
  // checks as it prepares a coercion to it.
  checkedDomain(names: readonly string[]): boolean
  // The routines of the deployment a function name may name; null where the planner may rewrite
  // one through a planner support function, or that is not told.
  routines(names: readonly string[]): readonly PlanningRoutine[] | null
  // The types the deployment's own casts take a value of the given type, or of any type for null,
  // to in the given context.
  casts(type: string | null, context: 'i' | 'a'): readonly string[]
  // The type a closed part of the tree has, null where it is not told.
  typeOf(node: unknown): string | null
}

// What a part that reads a column can become as eval_const_expressions simplifies it: never a
// constant; only NULL, as a strict call over a NULL constant folds without being called; a
// boolean constant; or any constant.
type Reduction = 'none' | 'null' | 'bool' | 'any'

// The coercion the node above an operand applies to its value: none; an implicit cast, as an
// operator's or a function's operand takes; an assignment cast, as a subscript takes; one to
// boolean in assignment context, as coerce_to_boolean applies to a condition; the cast to a named
// type, as an explicit cast of an ARRAY coerces each element; or one not told here.
type Coercion = 'none' | 'i' | 'a' | 'boolean' | { readonly typeName: unknown } | 'untold'

type Part =
  | {
      readonly closed: true
      // A literal of no type yet, which the parser converts to the type its place takes; a
      // literal of a type, which the parser read; or anything the planner computes.
      readonly form: 'unknown' | 'typed' | 'computed'
      // Whether the part may be NULL.
      readonly nullable: boolean
    }
  | { readonly closed: false; readonly reduction: Reduction }

class Untold extends Error {}

// The builtin functions a call may name.
const builtinFunctions = (name: readonly string[]): FunctionMetadata[] =>
  name.length > 2 || (name.length === 2 && name[0] !== 'pg_catalog')
    ? []
    : builtinCallables().filter(
        (item): item is FunctionMetadata =>
          item.kind === 'function' && item.schema === 'pg_catalog' && item.name === name.at(-1),
      )

const castNames = new Map<string, unknown>()

// The type name a cast to the given type spells, as the parser reads it.
const typeNameOf = (type: string): unknown => {
  let name = castNames.get(type)
  if (name === undefined) {
    const statement = fields(parseSync(`SELECT NULL::${type}`).stmts?.[0]?.stmt)
    const target = fields(
      fields(
        fields(
          fields(
            (fields(statement?.['SelectStmt'])?.['targetList'] as unknown[] | undefined)?.[0],
          )?.['ResTarget'],
        )?.['val'],
      )?.['TypeCast'],
    )?.['typeName']
    if (target === undefined) throw new Error(`Unreadable type name ${type}`)
    castNames.set(type, (name = target))
  }
  return name
}

// The types a value of the given type may be cast to in the given context through a function
// or its type's input and output: an implicit cast where the context is implicit, an implicit or
// an assignment cast where it is assignment (find_coercion_pathway). An array is cast element by
// element (an ArrayCoerceExpr). A cast to the type itself applies a type modifier, which neither
// context gives. The deployment's own casts are read as the catalog gives them.
const castTargets = (
  type: string,
  context: 'i' | 'a',
  deployment: PlanningNames['casts'],
): { readonly target: string; readonly deployment: boolean }[] => {
  const element = type.startsWith('array:') ? type.slice('array:'.length) : null
  const source = element ?? type
  return [
    ...Object.values(PG18_BUILTIN_CASTS).flatMap((cast) =>
      cast.source === source &&
      cast.target !== source &&
      cast.method !== 'b' &&
      (cast.context === 'i' || (context === 'a' && cast.context === 'a'))
        ? [{ target: cast.target, deployment: false }]
        : [],
    ),
    ...deployment(source, context).map((target) => ({ target, deployment: true })),
  ].map((cast) => (element === null ? cast : { ...cast, target: `${cast.target}[]` }))
}

const bool = 'pg_catalog.bool'

const nullTest = (arg: unknown): unknown => ({
  NullTest: { arg, nulltesttype: 'IS_NULL' },
})

// A closed part of a stored CHECK the planner may compute, as a boolean expression that computes
// it alone. `computed`: the part itself, where the expression tests it for NULL; none where the
// expression casts it to a type the node above it may take. `expanded`: a call the planner may
// expand in place, with its arguments, where the expression tests it for NULL.
export interface PlanningPart {
  readonly root: unknown
  readonly computed?: unknown
  readonly expanded?: unknown
}

export interface PlanningAnalysis {
  readonly parts: readonly PlanningPart[]
  // Whether a part that reads a column may become a constant the planner computes over or
  // coerces, given which of the parts it computes may be NULL and which expanded calls planning
  // made constants.
  readonly folds: (
    nullable: (computed: unknown) => boolean,
    constant: (expanded: unknown) => boolean,
  ) => boolean
}

// The parts of a stored CHECK the server may compute while it plans the CHECK (ExecPrepareExpr:
// expression_planner's eval_const_expressions); null where a part it may compute cannot be told
// alone.
//
// The planner computes a node whose operands are all constants once simplified. A closed part,
// one reading no column, is such a node unless it is a literal the parser read. Its value is also
// coerced to the type the node above it takes, which the planner computes too, so each cast that
// node may apply is a part. A part that reads a column becomes a constant only where
// simplification drops what reads it: AND and OR decided by a constant, a CASE whose conditions
// are constants, a COALESCE led by one, a strict call over a NULL constant, a test of a constant.
// A computation over such a part, or a coercion of one that may be any value, folds; which parts
// do depends on which closed parts are NULL, which only planning them tells.
export function planningParts(root: unknown, names: PlanningNames): PlanningAnalysis | null {
  const closedness = new WeakMap<object, boolean>()
  const closed = (node: unknown): boolean => {
    if (!node || typeof node !== 'object') return true
    const known = closedness.get(node)
    if (known !== undefined) return known
    const tag = Array.isArray(node) ? undefined : tagOf(node)
    const result =
      tag !== 'ColumnRef' &&
      Object.entries(node).every(([key, child]) => key === 'typeName' || closed(child))
    closedness.set(node, result)
    return result
  }
  const untold = (): never => {
    throw new Untold()
  }
  // Nodes whose analysis is not ported here; a CHECK holds none of them.
  const refused = new Set(['SubLink', 'ParamRef', 'GroupingFunc', 'SetToDefault', 'CurrentOfExpr'])
  const scan = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach(scan)
    const tag = tagOf(node)
    if (tag !== undefined && refused.has(tag)) untold()
    const body = tag === undefined ? (node as Fields) : bodyOf(node)
    const typeName = fields(body['typeName'])
    const typeNames = nameList(typeName?.['names'])
    if (typeName && (typeNames === null || names.checkedDomain(typeNames))) untold()
    if (tag === 'FuncCall') {
      const routine = nameList(body['funcname'])
      if (routine === null || names.routines(routine) === null) untold()
    }
    for (const [key, child] of Object.entries(body)) if (key !== 'typeName') scan(child)
  }
  const literal = (node: unknown): 'unknown' | 'typed' | 'computed' => {
    const tag = tagOf(node)
    const body = bodyOf(node)
    if (tag === 'A_Const')
      return body['sval'] !== undefined || body['isnull'] === true ? 'unknown' : 'typed'
    if (tag === 'TypeCast')
      return tagOf(body['arg']) === 'A_Const' && literal(body['arg']) === 'unknown'
        ? 'typed'
        : 'computed'
    if (tag === 'CollateClause') return literal(body['arg'])
    return 'computed'
  }
  const nullLiteral = (node: unknown): boolean => {
    const tag = tagOf(node)
    const body = bodyOf(node)
    if (tag === 'A_Const') return body['isnull'] === true
    return (tag === 'TypeCast' || tag === 'CollateClause') && nullLiteral(body['arg'])
  }
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
  const rank: Record<Reduction, number> = { none: 0, null: 1, bool: 2, any: 3 }
  const join = (reductions: readonly Reduction[]): Reduction =>
    reductions.reduce<Reduction>((left, right) => (rank[right] > rank[left] ? right : left), 'none')
  // One pass over the tree: gathering the parts, or telling whether anything folds given which
  // computed parts may be NULL.
  const walk = (
    parts: PlanningPart[] | null,
    nullable: (computed: unknown) => boolean,
    constant: (expanded: unknown) => boolean,
  ): void => {
    const folds = (): void => {
      if (parts === null) untold()
    }
    // A closed part's value as the node above it takes it.
    const coerceClosed = (node: unknown, form: 'typed' | 'computed', coercion: Coercion): void => {
      if (coercion === 'none') return
      if (coercion === 'untold') return untold()
      if (typeof coercion === 'object') {
        parts?.push({ root: nullTest({ TypeCast: { arg: node, typeName: coercion.typeName } }) })
        return
      }
      if (parts === null) return
      if (coercion === 'boolean' && !castToBoolean()) return
      const context = coercion === 'boolean' ? 'a' : coercion
      if (form === 'typed' && nullLiteral(node) && !deploymentCast(context)) return
      const type = names.typeOf(node)
      if (type === null) return untold()
      if (coercion === 'boolean' && type === bool) return
      for (const cast of castTargets(type, context, names.casts))
        if (
          (coercion !== 'boolean' || cast.target === bool) &&
          // A NULL constant is cast to NULL uncomputed by PostgreSQL's casts: every builtin
          // cast's function, and the input and output functions its I/O casts call, are strict.
          (cast.deployment || form !== 'typed' || !nullLiteral(node))
        )
          parts.push({
            root: nullTest({ TypeCast: { arg: node, typeName: typeNameOf(cast.target) } }),
          })
    }
    // Whether a cast of the deployment's may coerce a value of a type not told here.
    const deploymentCast = (context: 'i' | 'a', target?: string): boolean =>
      names.casts(null, context).some((item) => target === undefined || item === target)
    // Whether any cast coerces a value to boolean in assignment context.
    const castToBoolean = (): boolean =>
      deploymentCast('a', bool) ||
      Object.values(PG18_BUILTIN_CASTS).some(
        (cast: { readonly target: string; readonly context: string; readonly method: string }) =>
          cast.target === bool && cast.context !== 'e' && cast.method !== 'b',
      )
    // A constant an open part may become, as the node above it takes it.
    const coerceOpen = (reduction: Reduction, coercion: Coercion): void => {
      if (coercion === 'none' || reduction === 'none') return
      if (coercion === 'boolean') {
        if (reduction !== 'bool' && castToBoolean()) folds()
        return
      }
      if (reduction === 'null') {
        if ((coercion === 'i' || coercion === 'a') && deploymentCast(coercion)) folds()
        return
      }
      if (
        reduction === 'bool' &&
        (coercion === 'i' || coercion === 'a') &&
        castTargets(bool, coercion, names.casts).length === 0
      )
        return
      folds()
    }
    const settled = (part: Part): boolean => part.closed || part.reduction !== 'none'
    const mayBeNull = (part: Part): boolean =>
      part.closed ? part.nullable : part.reduction !== 'none'
    // A node the planner computes once its operands are all constants, and folds to NULL
    // uncomputed where it is strict and one is NULL.
    const computed = (operands: readonly Part[]): Reduction => {
      if (operands.every(settled)) folds()
      return operands.some(mayBeNull) ? 'null' : 'none'
    }
    const visit = (node: unknown, coercion: Coercion): Part => {
      if (tagOf(node) === 'NamedArgExpr') return visit(bodyOf(node)['arg'], coercion)
      if (closed(node)) {
        const form = literal(node)
        if (form === 'computed') parts?.push({ root: nullTest(node), computed: node })
        if (form !== 'unknown') coerceClosed(node, form, coercion)
        return {
          closed: true,
          form,
          nullable: form === 'computed' ? nullable(node) : nullLiteral(node),
        }
      }
      const reduction = open(node)
      coerceOpen(reduction, coercion)
      return { closed: false, reduction }
    }
    // What a closed result the CASE or COALESCE may become is.
    const selected = (part: Part, node: unknown): Reduction =>
      part.closed ? (part.nullable && nullLiteral(node) ? 'null' : 'any') : part.reduction
    const array = (node: unknown, element: Coercion): Part => {
      if (closed(node)) return visit(node, 'none')
      return {
        closed: false,
        reduction: computed(
          list(bodyOf(node)['elements']).map((item) =>
            tagOf(item) === 'A_ArrayExpr' ? array(item, element) : visit(item, element),
          ),
        ),
      }
    }
    const rowFields = (node: unknown, coercion: Coercion): Reduction =>
      computed(list(bodyOf(node)['args']).map((field) => visit(field, coercion)))
    const open = (node: unknown): Reduction => {
      const tag = tagOf(node)
      const body = bodyOf(node)
      switch (tag) {
        case 'ColumnRef':
          return 'none'
        case 'CollateClause':
          return open(body['arg'])
        case 'BoolExpr':
          return list(body['args'])
            .map((arg) => visit(arg, 'boolean'))
            .some(settled)
            ? 'bool'
            : 'none'
        case 'NullTest':
        case 'BooleanTest': {
          const operand = visit(body['arg'], tag === 'BooleanTest' ? 'boolean' : 'none')
          const row =
            tagOf(body['arg']) === 'RowExpr' &&
            list(bodyOf(body['arg'])['args']).some((field) => closed(field))
          return settled(operand) || row ? 'bool' : 'none'
        }
        case 'CaseExpr': {
          const subject = body['arg']
          if (subject !== undefined) {
            if (closed(subject)) untold()
            if (settled(visit(subject, 'i'))) folds()
          }
          // The CASE becomes the result of the first condition that is a constant true, every
          // condition before it a constant, or the ELSE where every condition is a constant.
          const results: Reduction[] = []
          let blocked = false
          for (const item of list(body['args'])) {
            const when = bodyOf(item)
            const condition = visit(when['expr'], subject === undefined ? 'boolean' : 'i')
            const result = visit(when['result'], 'i')
            if (blocked) continue
            // A simple CASE compares an operand that reads a column, which only a NULL folds.
            if (subject === undefined ? !settled(condition) : !mayBeNull(condition)) {
              blocked = true
              continue
            }
            if (settled(result)) results.push(selected(result, when['result']))
          }
          const otherwise = body['defresult'] === undefined ? null : visit(body['defresult'], 'i')
          if (!blocked)
            results.push(
              otherwise === null
                ? 'null'
                : settled(otherwise)
                  ? selected(otherwise, body['defresult'])
                  : 'none',
            )
          return join(results)
        }
        case 'CoalesceExpr': {
          const args = list(body['args'])
          const operands = args.map((arg) => visit(arg, 'i'))
          return operands[0] !== undefined && settled(operands[0])
            ? join(operands.map((operand, at) => selected(operand, args[at])))
            : 'none'
        }
        case 'MinMaxExpr':
          return computed(list(body['args']).map((arg) => visit(arg, 'i')))
        case 'FuncCall': {
          const args = list(body['args'])
          const operands = args.map((arg) => visit(arg, 'i'))
          const name = nameList(body['funcname']) ?? []
          const routines = names.routines(name) ?? untold()
          // expand_function_arguments inserts the defaults of the parameters a call omits, each
          // a closed expression; with a named argument, which those are is not told here, so
          // every default is taken.
          const named = args.some((arg) => tagOf(arg) === 'NamedArgExpr')
          for (const routine of routines) {
            const first = routine.parameters - routine.defaults.length
            routine.defaults.forEach((tree, at) => {
              if (named || first + at >= args.length) operands.push(visit(tree, 'none'))
            })
          }
          // eval_const_expressions simplifies a call's arguments before the call, whatever the
          // call becomes, so a call whose SQL body the planner may expand in place is planned
          // alone with its arguments, as inline_function and the simplification of the body
          // that follows plan it: that tells whether a constant computed there fails, and
          // whether the call comes to a constant.
          if (routines.some((routine) => routine.expands)) {
            parts?.push({ root: nullTest(node), expanded: node })
            return parts === null && constant(node) ? 'any' : 'none'
          }
          // A builtin inlines its SQL body over the operands, constants among them.
          const builtins = builtinFunctions(name)
          if (builtins.some((item) => item.sqlBody) && operands.some(settled)) folds()
          const candidates = [
            ...builtins.map((item) => ({
              immutable: item.volatility === 'i',
              strict: item.strict,
            })),
            ...routines,
          ]
          // A call that is not immutable is never computed while planning (evaluate_function),
          // though a strict one over a NULL constant folds to NULL.
          if (candidates.length > 0 && candidates.every((item) => !item.immutable))
            return operands.some(mayBeNull) && candidates.some((item) => item.strict)
              ? 'null'
              : 'none'
          return computed(operands)
        }
        case 'A_Expr': {
          const kind = body['kind']
          if (
            kind === 'AEXPR_IN' ||
            kind === 'AEXPR_BETWEEN' ||
            kind === 'AEXPR_NOT_BETWEEN' ||
            kind === 'AEXPR_BETWEEN_SYM' ||
            kind === 'AEXPR_NOT_BETWEEN_SYM'
          ) {
            // Each item is compared with the operand on its own.
            const operand = visit(body['lexpr'], 'i')
            const items = list(
              fields(body['rexpr'])?.['List'] ? bodyOf(body['rexpr'])['items'] : [],
            ).map((item) => visit(item, 'i'))
            if (settled(operand) && items.some(settled)) folds()
            return [operand, ...items].some(mayBeNull) ? 'bool' : 'none'
          }
          if (
            kind === 'AEXPR_OP' ||
            kind === 'AEXPR_OP_ANY' ||
            kind === 'AEXPR_OP_ALL' ||
            kind === 'AEXPR_DISTINCT' ||
            kind === 'AEXPR_NOT_DISTINCT' ||
            kind === 'AEXPR_NULLIF' ||
            kind === 'AEXPR_LIKE' ||
            kind === 'AEXPR_ILIKE' ||
            kind === 'AEXPR_SIMILAR'
          )
            return computed(
              [body['lexpr'], body['rexpr']]
                .filter((operand) => operand !== undefined)
                .map((operand) => visit(operand, 'i')),
            )
          break
        }
        case 'TypeCast': {
          const arg = body['arg']
          const typeName = fields(body['typeName'])
          const bounds = typeName?.['arrayBounds']
          // An ARRAY cast to an array type coerces each element to the element type.
          if (tagOf(arg) === 'A_ArrayExpr' && Array.isArray(bounds) && bounds.length > 0) {
            const { arrayBounds: _, ...element } = typeName!
            const elements = array(arg, { typeName: element })
            return elements.closed ? 'none' : elements.reduction
          }
          const operand =
            tagOf(arg) === 'RowExpr'
              ? { closed: false as const, reduction: rowFields(arg, 'untold') }
              : visit(arg, 'none')
          if (operand.closed || operand.reduction === 'none') return 'none'
          if (operand.reduction !== 'null') folds()
          return 'null'
        }
        case 'A_ArrayExpr': {
          const elements = array(node, 'i')
          return elements.closed ? 'none' : elements.reduction
        }
        case 'RowExpr':
          return rowFields(node, 'i')
        case 'A_Indirection': {
          const operands = [visit(body['arg'], 'none')]
          for (const item of list(body['indirection'])) {
            const indices = tagOf(item) === 'A_Indices' ? bodyOf(item) : null
            for (const bound of indices ? [indices['lidx'], indices['uidx']] : [])
              if (bound !== undefined) operands.push(visit(bound, 'a'))
          }
          return computed(operands)
        }
      }
      // A node not ported here: what it computes and coerces is not told.
      for (const [key, child] of Object.entries(body))
        if (key !== 'typeName' && child && typeof child === 'object')
          for (const item of Array.isArray(child) ? child : [child])
            if (tagOf(item) !== undefined) {
              if (closed(item)) untold()
              if (settled(visit(item, 'none'))) folds()
            }
      return 'none'
    }
    visit(root, 'boolean')
  }
  const parts: PlanningPart[] = []
  try {
    scan(root)
    walk(
      parts,
      () => true,
      () => true,
    )
  } catch (error) {
    if (error instanceof Untold) return null
    throw error
  }
  return {
    parts,
    folds: (nullable, constant) => {
      try {
        walk(null, nullable, constant)
        return false
      } catch (error) {
        if (error instanceof Untold) return true
        throw error
      }
    },
  }
}

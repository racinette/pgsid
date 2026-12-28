import type { Node } from 'libpg-query'

/** PostgreSQL's MAXDIM. */
const MOST = 6

/** What a condition comes to of an array: each value is one it may have. */
type Truth = ReadonlySet<true | false | null>

const ANY: Truth = new Set([true, false, null])
const only = (value: true | false | null): Truth => new Set([value])

/**
 * The numbers of dimensions an array may have under a CHECK condition of the column that holds it,
 * or null where the condition refuses none. `array_ndims` of an empty array is NULL, so a condition
 * on it lets those be.
 */
export function admittedDimensions(condition: Node, column: string): readonly number[] | null {
  const counts = Array.from({ length: MOST }, (_, index) => index + 1)
  const admitted = counts.filter((count) => {
    const truth = evaluate(condition, column, count)
    return truth.has(true) || truth.has(null)
  })
  return admitted.length === MOST || admitted.length === 0 ? null : admitted
}

const invert = (truth: Truth): Truth =>
  new Set([...truth].map((value) => (value === null ? null : !value)))

function join(left: Truth, right: Truth, conjunction: boolean): Truth {
  const values = new Set<true | false | null>()
  for (const a of left)
    for (const b of right) {
      const decided = !conjunction
      if (a === decided || b === decided) values.add(decided)
      else values.add(a === null || b === null ? null : conjunction)
    }
  return values
}

function evaluate(node: Node, column: string, count: number): Truth {
  if ('BoolExpr' in node) {
    const args = (node.BoolExpr.args ?? []).map((item) => evaluate(item, column, count))
    if (node.BoolExpr.boolop === 'NOT_EXPR') return invert(args[0] ?? ANY)
    const conjunction = node.BoolExpr.boolop === 'AND_EXPR'
    return args.reduce((left, right) => join(left, right, conjunction), only(conjunction))
  }
  if ('NullTest' in node) {
    const { arg, nulltesttype } = node.NullTest
    return arg && valueOf(arg, column, count) !== null ? only(nulltesttype === 'IS_NOT_NULL') : ANY
  }
  if (!('A_Expr' in node)) return ANY
  const { kind, name, lexpr, rexpr } = node.A_Expr
  const operator = name?.map((part) => ('String' in part ? part.String.sval : '')).at(-1) ?? ''
  const left = lexpr ? valueOf(lexpr, column, count) : null
  if (left === null || !rexpr) return ANY
  if (kind === 'AEXPR_OP') {
    const right = valueOf(rexpr, column, count)
    return right === null ? ANY : compared(left, operator, right)
  }
  const items =
    'List' in rexpr
      ? rexpr.List.items
      : 'A_ArrayExpr' in rexpr
        ? rexpr.A_ArrayExpr.elements
        : undefined
  if (!items) return ANY
  const each = (test: (item: Node, index: number) => Truth, conjunction: boolean) =>
    items.map(test).reduce((a, b) => join(a, b, conjunction), only(conjunction))
  const item = (node: Node, by: string): Truth => {
    const right = valueOf(node, column, count)
    return right === null ? ANY : compared(left, by, right)
  }
  switch (kind) {
    case 'AEXPR_IN':
    case 'AEXPR_OP_ANY':
      return each((node) => item(node, operator), operator === '<>' && kind === 'AEXPR_IN')
    case 'AEXPR_OP_ALL':
      return each((node) => item(node, operator), true)
    case 'AEXPR_BETWEEN':
      return each((node, index) => item(node, index === 0 ? '>=' : '<='), true)
    case 'AEXPR_NOT_BETWEEN':
      return each((node, index) => item(node, index === 0 ? '<' : '>'), false)
    default:
      return ANY
  }
}

function compared(left: number, operator: string, right: number): Truth {
  switch (operator) {
    case '=':
      return only(left === right)
    case '<>':
      return only(left !== right)
    case '<':
      return only(left < right)
    case '<=':
      return only(left <= right)
    case '>':
      return only(left > right)
    case '>=':
      return only(left >= right)
    default:
      return ANY
  }
}

// An integer, or the number of dimensions of the column.
function valueOf(node: Node, column: string, count: number): number | null {
  if ('A_Const' in node) return node.A_Const.ival ? (node.A_Const.ival.ival ?? 0) : null
  if ('TypeCast' in node) {
    const name = node.TypeCast.typeName?.names?.at(-1)
    const integer = name && 'String' in name && /^int[248]$/u.test(name.String.sval ?? '')
    return integer && node.TypeCast.arg ? valueOf(node.TypeCast.arg, column, count) : null
  }
  if (!('FuncCall' in node)) return null
  const { funcname = [], args = [] } = node.FuncCall
  const names = funcname.map((part) => ('String' in part ? part.String.sval : ''))
  // A cast from one array type to another, or from a domain over one, keeps the dimensions.
  let [arg] = args
  while (arg && 'TypeCast' in arg && arg.TypeCast.typeName?.arrayBounds?.length)
    arg = arg.TypeCast.arg
  const own =
    names.at(-1) === 'array_ndims' &&
    (names.length === 1 || names[0] === 'pg_catalog') &&
    args.length === 1 &&
    arg !== undefined &&
    'ColumnRef' in arg &&
    arg.ColumnRef.fields?.length === 1 &&
    'String' in arg.ColumnRef.fields[0]! &&
    arg.ColumnRef.fields[0].String.sval === column
  return own ? count : null
}

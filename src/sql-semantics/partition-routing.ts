import type { Node } from 'libpg-query'
import type { PartitionKeyInfo, TableInfo } from '../catalog/types.js'
import { parseSync } from '../sql-parser.js'

// Where tuple routing sends a row written through a partitioned table, as ExecFindPartition walks
// the partition tree: at each partitioned table, get_partition_for_tuple picks the partition whose
// bound holds the row's key, the DEFAULT partition when none does, and fails when there is no
// DEFAULT either. Each partition's test is a boolean expression over the row, built from the same
// support function calls the server makes, so the CHECK evaluator decides it.

export type Relation = { readonly schema: string; readonly name: string }

export type RouteNode<Predicate, Checks> =
  // A partitioned table: the first partition whose test is true takes the row, else `otherwise`.
  // Where a test is undecided the partition is too, and the row may land in any partition whose
  // test is not false up to the first that is true, or `otherwise` where none is: the row's
  // outcome is decided where every such partition gives the same. `undecided` holds the checks
  // every partition below shares, which a violation found alike in each names the table for; null
  // where the outcomes may not be compared: a partition failure is also possible, a foreign
  // partition below checks nothing, or computing the key may raise an error. `keys` computes the
  // expression keys before any bound is compared, an error it raises failing the row before any
  // check; null where every key is a column.
  | {
      readonly kind: 'level'
      readonly relation: Relation
      readonly keys: Predicate | null
      readonly partitions: readonly {
        readonly accepts: Predicate
        readonly route: RouteNode<Predicate, Checks>
      }[]
      readonly otherwise: RouteNode<Predicate, Checks>
      readonly undecided: Checks | null
    }
  // A partition that stores rows: the row meets its checks.
  | { readonly kind: 'leaf'; readonly relation: Relation; readonly checks: Checks }
  // The server rejects the row before any check, with this message.
  | { readonly kind: 'rejected'; readonly relation: Relation; readonly message: string }
  // A partition outside the captured catalog, of which nothing is known: one of the relation's, or
  // the relation itself where its ancestors are not captured.
  | { readonly kind: 'unknown'; readonly relation: Relation }

// Why a row routed into a partition outside the captured catalog meets checks only the database
// knows.
export const unknownRouteMessage = (route: { readonly relation: Relation }): string =>
  `Partitions of ${route.relation.schema}.${route.relation.name} are not in the captured catalog; the database decides where the row lands.`

const string = (sval: string): Node => ({ String: { sval } }) as Node
const names = (...parts: string[]): Node[] => parts.map(string)
const integer = (ival: number): Node => ({ A_Const: { ival: ival === 0 ? {} : { ival } } }) as Node
const boolean = (boolval: boolean): Node => ({ A_Const: { boolval: { boolval } } }) as Node
const column = (name: string): Node => ({ ColumnRef: { fields: [string(name)] } }) as Node
const call = (name: readonly string[], args: Node[]): Node =>
  ({ FuncCall: { funcname: names(...name), args, funcformat: 'COERCE_EXPLICIT_CALL' } }) as Node
const operator = (name: string, lexpr: Node, rexpr: Node): Node =>
  ({ A_Expr: { kind: 'AEXPR_OP', name: names(name), lexpr, rexpr } }) as Node
const logic = (boolop: 'AND_EXPR' | 'OR_EXPR', args: Node[]): Node =>
  args.length === 1 ? args[0]! : ({ BoolExpr: { boolop, args } } as Node)
const nullTest = (arg: Node, nulltesttype: 'IS_NULL' | 'IS_NOT_NULL'): Node =>
  ({ NullTest: { arg, nulltesttype } }) as Node
const caseWhen = (when: Node, then: Node, otherwise: Node): Node =>
  ({
    CaseExpr: { args: [{ CaseWhen: { expr: when, result: then } }], defresult: otherwise },
  }) as Node
const collate = (arg: Node, collation: Relation | null): Node =>
  collation
    ? ({ CollateClause: { arg, collname: names(collation.schema, collation.name) } } as Node)
    : arg

// The type name a catalog type spelling parses to, which format_type writes as SQL.
const typeNameNode = (typeName: string): Node => {
  const target = (
    parseSync(`SELECT CAST(NULL AS ${typeName})`).stmts?.[0]?.stmt as {
      SelectStmt?: { targetList?: { ResTarget?: { val?: { TypeCast?: { typeName?: Node } } } }[] }
    }
  ).SelectStmt?.targetList?.[0]?.ResTarget?.val?.TypeCast?.typeName
  if (!target) throw new Error(`Unparsable catalog type name ${typeName}`)
  return target
}
const cast = (arg: Node, typeName: Node): Node => ({ TypeCast: { arg, typeName } }) as Node
const qualifiedType = (type: readonly string[]): Node =>
  ({ names: names(...type), typemod: -1 }) as unknown as Node
const typed = (text: string, type: readonly string[]): Node =>
  cast({ A_Const: { sval: { sval: text } } } as Node, qualifiedType(type))
const numeric = (value: bigint): Node => typed(value.toString(), ['pg_catalog', 'numeric'])
const int8 = (value: bigint): Node => typed(value.toString(), ['pg_catalog', 'int8'])

// The parser's tree leaves out a field at its zero value, such as a remainder of 0.
type BoundSpec = {
  strategy?: string
  is_default?: boolean
  listdatums?: Node[]
  lowerdatums?: Node[]
  upperdatums?: Node[]
  modulus?: number
  remainder?: number
}

// A partition's bound as declared, which the server deparses as a partition's clause.
const boundSpec = (spec: string): BoundSpec => {
  const statement = parseSync(`CREATE TABLE _pgsid_partition PARTITION OF _pgsid_parent ${spec}`)
    .stmts?.[0]?.stmt as { CreateStmt?: { partbound?: BoundSpec } } | undefined
  const bound = statement?.CreateStmt?.partbound
  if (!bound) throw new Error(`Unparsable partition bound ${spec}`)
  return bound
}

const isNullConstant = (node: Node): boolean =>
  (node as { A_Const?: { isnull?: boolean } }).A_Const?.isnull === true
// MINVALUE or MAXVALUE in a range bound, which the grammar reads as a column name.
const rangeInfinity = (node: Node): 'minvalue' | 'maxvalue' | null => {
  const fields = (node as { ColumnRef?: { fields?: Node[] } }).ColumnRef?.fields
  const name = (fields?.[0] as { String?: { sval?: string } } | undefined)?.String?.sval
  return fields?.length === 1 && (name === 'minvalue' || name === 'maxvalue') ? name : null
}

// hash_combine64's constant and the seed compute_partition_hash_value hashes each key with.
const HASH_COMBINE_CONSTANT = 0x49a0f4dd15e5a8e3n
const HASH_PARTITION_SEED = 0x7a5b22367996dcfdn
const TWO_64 = 1n << 64n
const TWO_63 = 1n << 63n

// A key's value under the collation its comparisons run in, and the value as computed, which the
// collation only labels.
type Key = {
  readonly value: Node
  readonly computed: Node
  readonly typeName: Node
  readonly support: readonly string[]
}

// The expression keys of a partitioned table, in key order, as the parser reads their list.
const keyExpressions = (expressions: string): Node[] => {
  const statement = parseSync(`SELECT ${expressions}`).stmts?.[0]?.stmt as
    { SelectStmt?: { targetList?: { ResTarget?: { val?: Node } }[] } } | undefined
  const values = statement?.SelectStmt?.targetList?.map((target) => target.ResTarget?.val)
  if (!values || values.some((value) => value === undefined))
    throw new Error(`Unparsable partition key expressions ${expressions}`)
  return values as Node[]
}

// The keys of a partitioned table as routing reads them, as FormPartitionKeyDatum computes them
// from the row: a column's value, or an expression's over the row, with the type the bound's
// datums were coerced to. Null where a key's support function is not captured.
const routingKeys = (table: TableInfo, key: PartitionKeyInfo): Key[] | null => {
  const keys: Key[] = []
  const expressions = key.expressions === null ? [] : keyExpressions(key.expressions)
  for (const part of key.keys) {
    if (!part.support) return null
    if (part.column === null) {
      const expression = expressions.shift()
      if (!expression) throw new Error(`Missing partition key expression of ${table.name}`)
      keys.push({
        value: collate(expression, part.collation),
        computed: expression,
        typeName: typeNameNode(part.expressionType),
        support: [part.support.schema, part.support.name],
      })
      continue
    }
    const source = table.columns.find((item) => item.name === part.column)
    if (!source) return null
    keys.push({
      value: collate(column(source.name), part.collation),
      computed: column(source.name),
      typeName: typeNameNode(source.typeName),
      support: [part.support.schema, part.support.name],
    })
  }
  return keys
}

// FormPartitionKeyDatum computes every key, in key order, before any bound is compared, so a key
// whose expression raises an error fails the row whichever bound it meets. The count of NULLs
// among them computes each and is never false.
const computed = (keys: readonly Key[]): Node =>
  operator(
    '>=',
    call(
      ['pg_catalog', 'num_nulls'],
      keys.map((item) => item.computed),
    ),
    integer(0),
  )

// A test reading the keys first raises a key's error wherever a bound's comparisons would stop
// short of that key.
const computedFirst = (key: PartitionKeyInfo, keys: readonly Key[], test: Node): Node =>
  key.expressions === null ? test : logic('AND_EXPR', [computed(keys), test])

// The support function's comparison of a bound datum with the row's key value, in the order
// FunctionCall2Coll passes them: the datum first.
const compare = (key: Key, datum: Node): Node =>
  call(key.support, [cast(datum, key.typeName), key.value])

// A list partition holds the row where its key is NULL and the partition accepts NULL, else where
// one of its datums compares equal, as partition_list_bsearch finds it.
const listTest = (key: Key, datums: readonly Node[]): Node =>
  datums.length === 0
    ? boolean(false)
    : logic('OR_EXPR', [
        ...(datums.some(isNullConstant) ? [nullTest(key.value, 'IS_NULL')] : []),
        ...datums
          .filter((datum) => !isNullConstant(datum))
          .map((datum) => operator('=', compare(key, datum), integer(0))),
      ])

// partition_rbound_datum_cmp of a bound with the row's key, as a test of its sign: the first key
// column whose bound is MINVALUE or MAXVALUE, or whose comparison is not zero, decides.
const rangeBoundTest = (
  keys: readonly Key[],
  datums: readonly Node[],
  sign: 'nonpositive' | 'positive',
  from = 0,
): Node | boolean => {
  if (from === keys.length) return sign === 'nonpositive'
  const infinity = rangeInfinity(datums[from]!)
  if (infinity) return (infinity === 'minvalue') === (sign === 'nonpositive')
  const comparison = compare(keys[from]!, datums[from]!)
  const rest = rangeBoundTest(keys, datums, sign, from + 1)
  const decided = operator(sign === 'nonpositive' ? '<' : '>', comparison, integer(0))
  if (rest === false) return decided
  const equal = operator('=', compare(keys[from]!, datums[from]!), integer(0))
  return logic('OR_EXPR', [decided, rest === true ? equal : logic('AND_EXPR', [equal, rest])])
}

// A range partition holds a row whose key has no NULL, at or above its lower bound and below its
// upper bound, as partition_range_datum_bsearch finds it.
const rangeTest = (keys: readonly Key[], lower: readonly Node[], upper: readonly Node[]): Node => {
  const tests = [
    rangeBoundTest(keys, lower, 'nonpositive'),
    rangeBoundTest(keys, upper, 'positive'),
  ]
  if (tests.includes(false)) return boolean(false)
  return logic('AND_EXPR', [
    ...keys.map((key) => nullTest(key.value, 'IS_NOT_NULL')),
    ...tests.filter((test): test is Node => test !== true),
  ])
}

// An int8 holding a uint64's bits as the value they make in numeric, and back: C's unsigned
// arithmetic wraps where numeric does not, so each result is taken modulo 2^64.
const unsigned = (value: Node): Node =>
  call(
    ['pg_catalog', 'mod'],
    [
      operator('+', cast(value, qualifiedType(['pg_catalog', 'numeric'])), numeric(TWO_64)),
      numeric(TWO_64),
    ],
  )
const signed = (sum: Node): Node =>
  cast(
    operator(
      '-',
      call(['pg_catalog', 'mod'], [operator('+', sum, numeric(TWO_64 + TWO_63)), numeric(TWO_64)]),
      numeric(TWO_63),
    ),
    qualifiedType(['pg_catalog', 'int8']),
  )

// compute_partition_hash_value: each key that is not NULL hashed by its support function with
// the partition seed, and folded into the row's hash with hash_combine64, whose
// `a ^= b + 0x49a0f4dd15e5a8e3 + (a << 54) + (a >> 7)` runs on uint64s.
const rowHash = (keys: readonly Key[]): Node | null => {
  let hash: Node | null = null
  for (const key of keys) {
    const value = call(key.support, [key.value, int8(HASH_PARTITION_SEED)])
    const terms: Node = hash
      ? operator(
          '+',
          operator(
            '+',
            operator(
              '+',
              cast(value, qualifiedType(['pg_catalog', 'numeric'])),
              numeric(HASH_COMBINE_CONSTANT),
            ),
            call(
              ['pg_catalog', 'mod'],
              [operator('*', unsigned(hash), numeric(1n << 54n)), numeric(TWO_64)],
            ),
          ),
          call(['pg_catalog', 'div'], [unsigned(hash), numeric(1n << 7n)]),
        )
      : operator(
          '+',
          cast(value, qualifiedType(['pg_catalog', 'numeric'])),
          numeric(HASH_COMBINE_CONSTANT),
        )
    const combined = hash ? operator('#', hash, signed(terms)) : signed(terms)
    hash = caseWhen(nullTest(key.value, 'IS_NULL'), hash ?? int8(0n), combined)
  }
  return hash
}

// A hash partition holds the row whose hash leaves its remainder modulo its modulus; the server's
// index of the greatest modulus' remainders gives the same partition, as every modulus divides it.
const hashTest = (keys: readonly Key[], modulus: number, remainder: number): Node =>
  operator(
    '=',
    call(['pg_catalog', 'mod'], [unsigned(rowHash(keys) ?? int8(0n)), numeric(BigInt(modulus))]),
    numeric(BigInt(remainder)),
  )

// Whether every row has a partition among hash bounds: each remainder of the greatest modulus is
// some partition's.
const hashCovers = (bounds: readonly { modulus: number; remainder: number }[]): boolean => {
  const greatest = Math.max(0, ...bounds.map((bound) => bound.modulus))
  if (greatest === 0) return false
  for (let index = 0; index < greatest; index++)
    if (!bounds.some((bound) => index % bound.modulus === bound.remainder)) return false
  return true
}

const relationOf = (table: TableInfo): Relation => ({ schema: table.schema, name: table.name })
const same = (left: Relation, right: Relation): boolean =>
  left.schema === right.schema && left.name === right.name

const quoted = (name: string): string => `"${name}"`

// The route of a row written through `target`, or null where `target` routes nothing. A target
// that is itself a partition first meets its ancestors' routing, as ExecFindPartition checks the
// target's partition constraint before it routes: a row that routing from the top does not bring
// to the target fails that constraint. `test` makes a partition's test of its bound, null where
// the evaluator does not read the key, and, given the partitioned table as its partition, the
// computation of the table's expression keys; `checks` makes the checks of a relation. A route
// without a check anywhere is null too.
export function partitionRoute<Predicate, Checks>(
  target: TableInfo,
  tables: readonly TableInfo[],
  test: (table: TableInfo, partition: TableInfo, expression: Node | null) => Predicate,
  checks: (table: TableInfo) => Checks,
  hasChecks: (checks: Checks) => boolean,
): RouteNode<Predicate, Checks> | null {
  if (target.relkind !== 'p') return null
  const find = (relation: Relation) => tables.find((table) => same(relationOf(table), relation))
  const partitionsOf = (table: TableInfo) =>
    tables.filter(
      (item) => item.partitionBound && same(item.partitionBound.parent, relationOf(table)),
    )
  const constraint: RouteNode<Predicate, Checks> = {
    kind: 'rejected',
    relation: relationOf(target),
    message: `new row for relation ${quoted(target.name)} violates partition constraint`,
  }
  // The levels below a partitioned table, with whether a partition failure is possible in them.
  const level = (
    table: TableInfo,
    branch: (partition: TableInfo) => RouteNode<Predicate, Checks> | null,
    none: RouteNode<Predicate, Checks>,
  ): { route: RouteNode<Predicate, Checks>; rejects: boolean } => {
    const key = table.partitionKey
    const partitions = partitionsOf(table)
    if (!key || partitions.length !== key.partitionCount)
      return { route: { kind: 'unknown', relation: relationOf(table) }, rejects: true }
    const keys = routingKeys(table, key)
    let rejects = false
    const routes = partitions.map((partition) => {
      const own = branch(partition)
      if (own) return { partition, route: own, rejects: own.kind === 'rejected' }
      return { partition, ...descend(partition) }
    })
    rejects = rejects || routes.some((route) => route.rejects)
    const fallback = routes.find(({ partition }) => partition.partitionBound!.isDefault)
    const bounds = routes.flatMap(({ partition, route }) =>
      partition.partitionBound!.isDefault
        ? []
        : [{ partition, route, spec: boundSpec(partition.partitionBound!.spec) }],
    )
    let otherwise: RouteNode<Predicate, Checks>
    if (fallback) otherwise = fallback.route
    else if (
      key.strategy === 'hash' &&
      hashCovers(
        bounds.map(({ spec }) => ({ modulus: spec.modulus ?? 0, remainder: spec.remainder ?? 0 })),
      )
    )
      otherwise = none
    else {
      otherwise = none
      rejects = rejects || none.kind === 'rejected'
    }
    const expression = (spec: BoundSpec): Node | null => {
      if (!keys) return null
      if (key.strategy === 'list')
        return computedFirst(key, keys, listTest(keys[0]!, spec.listdatums ?? []))
      if (key.strategy === 'range')
        return computedFirst(
          key,
          keys,
          rangeTest(keys, spec.lowerdatums ?? [], spec.upperdatums ?? []),
        )
      return computedFirst(key, keys, hashTest(keys, spec.modulus ?? 0, spec.remainder ?? 0))
    }
    const own = checks(table)
    return {
      route: {
        kind: 'level',
        relation: relationOf(table),
        keys: key.expressions === null ? null : test(table, table, keys && computed(keys)),
        partitions: bounds.map(({ partition, route, spec }) => ({
          accepts: test(table, partition, expression(spec)),
          route,
        })),
        otherwise,
        // A foreign partition below shares no check: the server checks no row it routes there.
        // An expression key whose computation is undecided here leaves its test undecided too,
        // where the server may fail the row before any check.
        undecided: rejects || table.foreignInTree || key.expressions !== null ? null : own,
      },
      rejects,
    }
  }
  const descend = (table: TableInfo): { route: RouteNode<Predicate, Checks>; rejects: boolean } =>
    table.relkind === 'p'
      ? level(table, () => null, {
          kind: 'rejected',
          relation: relationOf(table),
          message: `no partition of relation ${quoted(table.name)} found for row`,
        })
      : {
          route: { kind: 'leaf', relation: relationOf(table), checks: checks(table) },
          rejects: false,
        }
  // The ancestors of the target, the topmost first.
  const ancestors: TableInfo[] = []
  for (let bound = target.partitionBound; bound;) {
    const parent = find(bound.parent)
    if (!parent) return { kind: 'unknown', relation: relationOf(target) }
    ancestors.unshift(parent)
    bound = parent.partitionBound
  }
  const routed = descend(target).route
  // Whether a route may meet a check, as a relation outside the capture may.
  const anyChecks = (route: RouteNode<Predicate, Checks>): boolean => {
    if (route.kind === 'leaf') return hasChecks(route.checks)
    if (route.kind === 'unknown') return true
    if (route.kind !== 'level') return false
    return (
      route.partitions.some((partition) => anyChecks(partition.route)) || anyChecks(route.otherwise)
    )
  }
  if (!anyChecks(routed)) return null
  return ancestors.reduceRight<RouteNode<Predicate, Checks>>((inner, ancestor, index) => {
    const toward = ancestors[index + 1] ?? target
    return level(
      ancestor,
      (partition) => (same(relationOf(partition), relationOf(toward)) ? inner : constraint),
      constraint,
    ).route
  }, routed)
}

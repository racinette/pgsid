import type { TsqueryConstantStorage } from '../catalog/tsquery-constant-storage.js'
import type { ArrayConstantStorage } from '../catalog/array-constant-storage.js'
import type { TsvectorConstantStorage } from '../catalog/tsvector-constant-storage.js'
import type {
  SqlCallableExpression,
  SqlExpression,
  ScalarType,
  ArrayType,
  ArrayElementType,
  OidType,
  SnapshotType,
  RangeType,
  MultirangeType,
  EnumDefinition,
} from './expressions.js'
import type { EvalBoolExpression, Wait } from './check-expressions.js'
import type { RangeCallInfo } from '../catalog/types.js'

// Facts of PostgreSQL's parse tree that evaluation does not read, recorded only when the binder is
// asked for them.

// The collation parse analysis assigns to a node.
export type CollationFact =
  // InvalidOid: the type has no collation, or implicit collations conflict.
  | { readonly form: 'none' }
  // The collation of that name, schema first where one is written.
  | { readonly form: 'named'; readonly names: readonly string[] }
  // A collation the catalog gives by OID.
  | { readonly form: 'oid'; readonly oid: number }
  // A column's collation, of which the catalog says nothing more.
  | { readonly form: 'column'; readonly column: string }

// A node's type modifier and collation, as exprTypmod and exprCollation report them.
export type ModifierFacts = { readonly typmod: number; readonly collation: CollationFact }

// A node of the parse tree directly above a bound node, which the bound tree leaves out because
// evaluation reads the same value without it.
export type OmittedNode =
  // A CollateExpr.
  | { readonly form: 'collate'; readonly collation: CollationFact }
  // A RelabelType to the node's own type that changes only the type modifier.
  | { readonly form: 'relabel'; readonly typmod: number; readonly collation: CollationFact }
  // A CoerceToDomain to a domain that has no constraints, named as a domain element type, with
  // the collation the domain declares where it is not the default, which then replaces the
  // input's, and null where the domain's is the default, which lets the input's through.
  | {
      readonly form: 'domain'
      readonly domain: string
      readonly collation?: CollationFact | null
    }
  // Whatever the parser builds here, or the error it raises, which the binder does not tell.
  | { readonly form: 'unknown' }

// What the parser built where the bound tree has a cast or a length coercion.
export type CastForm =
  // Nothing: the operand is the parser's node.
  | { readonly form: 'none' }
  | { readonly form: 'relabel'; readonly typmod: number; readonly collation: CollationFact }
  // A FuncExpr in cast form that coerces to this type modifier.
  | { readonly form: 'length'; readonly typmod: number }
  // A FuncExpr in cast form over the operand as it is.
  | { readonly form: 'function' }
  // One CoerceViaIO from the input of the operand's conversion to text, which the parser does not
  // build, or over an operand of type unknown to the parser.
  | { readonly form: 'coerce-via-io' }
  // One of these, depending on a fact the binder does not have.
  | { readonly form: 'unknown' }

// Whether the parser computed a text input's value itself, which it does for an untyped literal,
// or left a CoerceViaIO to run; 'operand-io' where that CoerceViaIO reads the operand of the
// bound conversion to text, which the parser does not build.
export type InputForm = 'constant' | 'coerce-via-io' | 'operand-io'

// The omitted nodes above a bound node, innermost first; and exprCollation of a CASE, COALESCE,
// GREATEST or LEAST, NULLIF and an array constructor, which parse analysis fixed from their
// inputs.
export type ParseFacts = {
  readonly omitted?: readonly OmittedNode[]
  readonly parsedCollation?: CollationFact
}

export type EvalExpression = EvalNode & ParseFacts

type EvalNode =
  | {
      kind: 'range-constant'
      type: RangeType
      empty: boolean
      lowerInclusive: boolean
      upperInclusive: boolean
      operands: readonly EvalExpression[]
    }
  | { kind: 'multirange-constant'; type: MultirangeType; operands: readonly EvalExpression[] }
  | {
      kind: 'xml-constructor'
      type: 'pg_catalog.xml'
      operation: 'concat' | 'root' | 'pi' | 'element' | 'forest'
      operands: readonly EvalExpression[]
      name?: string
      mapped?: boolean
      standalone?: number
      named?: readonly { name: string; mapped: boolean; implicit: boolean }[]
      inputEnums?: readonly EnumDefinition[]
    }
  | {
      kind: 'xml-operation'
      type: 'pg_catalog.xml' | 'pg_catalog.text' | 'pg_catalog.bool'
      operation: 'parse' | 'cast' | 'text' | 'document' | 'serialize'
      operand: EvalExpression
      mode?: 'document' | 'content'
      indent?: boolean
    }
  | {
      kind: 'text-to-composite'
      arrayStorage?: readonly ArrayConstantStorage[]
      tsvectorStorage?: readonly TsvectorConstantStorage[]
      tsqueryStorage?: readonly TsqueryConstantStorage[]
      xmlStorage?: true
      type: ScalarType
      operand: EvalExpression
      conversions: readonly EvalExpression[]
      literal?: true
      origin?: 'source' | 'stored'
      anonymous?: true
      // Among parse facts: whether the parser computed the value or left a CoerceViaIO.
      parsed?: InputForm
    }
  | { kind: 'composite-to-text'; type: 'pg_catalog.text'; operand: EvalExpression }
  | { kind: 'composite-field'; type: ScalarType; operand: EvalExpression; index: number }
  | {
      kind: 'composite-coerce'
      type: ScalarType
      operand: EvalExpression
      mapping: readonly number[] | null
    }
  | { kind: 'composite-null'; type: ScalarType }
  | {
      kind: 'composite-constructor'
      type: ScalarType
      anonymousIdentity?: string
      wholeRow?: true
      physical?: { operands: readonly EvalExpression[]; discarded: readonly number[] }
      operands: readonly EvalExpression[]
      projectable: readonly (boolean | null)[]
      // Among parse facts, for a whole row: the parser's node, a whole-row Var of the table the
      // expression reads or a Const of the row type the stored expression holds.
      parsedNode?: 'var' | 'const'
    }
  | {
      kind: 'captured-range-call'
      type: RangeType | MultirangeType
      callable: RangeCallInfo
      operands: readonly EvalExpression[]
      expanded: boolean
    }
  | { kind: 'check'; type: 'pg_catalog.bool'; expression: EvalBoolExpression }
  // A value computed under the settings a SQL function's SET clauses give, each "name=value" as
  // pg_proc.proconfig holds it, applied over those the node is reached under.
  | {
      kind: 'routine-settings'
      type: ScalarType
      settings: readonly string[]
      operand: EvalExpression
    }
  // A value computed under the settings the innermost routine-settings node around it is reached
  // under: an argument of the call whose body that node computes.
  | { kind: 'caller-settings'; type: ScalarType; operand: EvalExpression }
  // A date or time of the current transaction (SQLValueFunction), read where the node runs: its
  // value belongs to the session, and it is never computed while planning.
  | {
      kind: 'session-value'
      type:
        | 'pg_catalog.date'
        | 'pg_catalog.timestamptz'
        | 'pg_catalog."timestamp"'
        | 'pg_catalog.timetz'
        | 'pg_catalog."time"'
      operation:
        'current_date' | 'current_timestamp' | 'localtimestamp' | 'current_time' | 'localtime'
    }
  | {
      kind: 'input'
      type: ScalarType
      name: string
      enum?: EnumDefinition
      // A table column's, where the catalog gives them.
      facts?: ModifierFacts
      // The domain a column is declared with, which its Var has as its type where the bound tree
      // reads the base type.
      nominalType?: string
      // The input is a parameter of the statement, which the parser builds as a Param, not a Var.
      parameter?: true
    }
  | {
      kind: 'certain'
      expression: SqlExpression
      // A literal the parser leaves of type unknown, passed to a parameter of type "any".
      untyped?: true
      // A value the server computes where the node runs, never while planning, though it is known
      // here: the current user's name where the role it runs as is.
      executed?: true
    }
  | {
      kind: 'uncertain'
      type: string
      // 'constant': a constant the server computes while it plans; 'runtime': a value computed
      // only where the node runs, never while planning.
      preparation?: 'constant' | 'runtime'
      reason?: 'context'
      // A non-NULL constant the server holds whose value the database decides: computing it
      // cannot fail, and only where it is read is it not known.
      literal?: true
      // What leaves the value to the database, where it is known.
      waits?: readonly Wait[]
      // Where it is left to the database, the requirement code of the execution settings whose
      // declaration would tell it, where one is named.
      requirement?: number
    }
  | {
      kind: 'domain-cast'
      type: ScalarType
      schema: string
      name: string
      printedName?: string
      quotedName?: string
      notNull: boolean
      checks: readonly { name: string; expression: EvalBoolExpression }[]
      operand: EvalExpression
    }
  | {
      kind: 'text-to-enum'
      type: ScalarType
      enum: EnumDefinition
      literal: boolean
      operand: EvalExpression
    }
  | { kind: 'text-to-boolean'; type: 'pg_catalog.bool'; literal?: boolean; operand: EvalExpression }
  | {
      kind: 'boolean-logic'
      type: 'pg_catalog.bool'
      operation: 'and' | 'or' | 'not'
      operands: readonly EvalExpression[]
    }
  | {
      kind: 'array-quantifier'
      type: 'pg_catalog.bool'
      elementType: ArrayElementType
      operands: readonly [EvalExpression, EvalExpression]
      comparison: SqlCallableExpression
      any: boolean
    }
  | {
      kind: 'membership'
      type: 'pg_catalog.bool'
      subject: EvalExpression
      groups: readonly (readonly EvalExpression[])[]
      comparison: SqlCallableExpression
      // One per group when the groups compare under different collations.
      groupComparisons?: readonly SqlCallableExpression[]
      operation: 'and' | 'or'
    }
  | {
      kind: 'null-test'
      type: 'pg_catalog.bool'
      negated: boolean
      datum?: true
      operand: EvalExpression
    }
  | {
      kind: 'distinct'
      type: 'pg_catalog.bool'
      negated: boolean
      operands: readonly [EvalExpression, EvalExpression]
      comparison: SqlCallableExpression
    }
  | {
      kind: 'input-null-test'
      type: 'pg_catalog.bool'
      negated: boolean
      name: string
      // The column's enum, whose labels a reader of the value checks it against.
      enum?: EnumDefinition
    }
  | {
      kind: 'nullif'
      type: ScalarType
      operands: readonly [EvalExpression, EvalExpression]
      comparison: SqlCallableExpression
    }
  | { kind: 'coalesce'; type: ScalarType; operands: readonly EvalExpression[] }
  | {
      kind: 'array-subscript'
      type: ScalarType
      elementType: ArrayElementType
      operand: EvalExpression
      slice: boolean
      upper: readonly (EvalExpression | null)[]
      lower: readonly (EvalExpression | null)[]
      // Among parse facts: the modifier the parser stores on the SubscriptingRef, where the bound
      // tree establishes it.
      containerTypmod?: number
    }
  | {
      kind: 'array-text-literal'
      arrayStorage?: readonly ArrayConstantStorage[]
      tsvectorStorage?: readonly TsvectorConstantStorage[]
      tsqueryStorage?: readonly TsqueryConstantStorage[]
      xmlStorage?: true
      inputConversion?: EvalExpression
      storedInputConversion?: EvalExpression
      conversion?: EvalExpression
      moneyLiterals?: readonly { text: string; units: string }[]
      type: ArrayType
      elementType: ArrayElementType
      value: string
      enum?: EnumDefinition
      origin?: 'source' | 'stored'
    }
  | {
      kind: 'array-to-text'
      type: 'pg_catalog.text'
      elementType: ArrayElementType
      operand: EvalExpression
      output: string
      enum?: EnumDefinition
    }
  | {
      kind: 'text-to-array'
      inputConversion?: EvalExpression
      storedInputConversion?: EvalExpression
      conversion?: EvalExpression
      type: ArrayType
      elementType: ArrayElementType
      operand: EvalExpression
      enum?: EnumDefinition
      // Among parse facts: whether the parser computed the value or left a CoerceViaIO, and the
      // input function the array type has.
      parsed?: InputForm
      parsedInput?: string
    }
  | {
      kind: 'array-io-coerce'
      inputConversion?: EvalExpression
      type: ArrayType
      sourceElementType: ArrayElementType
      elementType: ArrayElementType
      input: string
      output: string
      sourceEnum?: EnumDefinition
      enum?: EnumDefinition
      modifier: number
      operand: EvalExpression
    }
  | {
      kind: 'array-coerce'
      type: ArrayType
      sourceElementType: ArrayElementType
      elementType: ArrayElementType
      conversion: SqlCallableExpression
      explicit: boolean
      modifier: number
      operand: EvalExpression
    }
  | {
      kind: 'array-domain-coerce'
      type: ArrayType
      sourceElementType: ArrayElementType
      elementType: ArrayElementType
      conversion: EvalExpression
      operand: EvalExpression
    }
  | {
      kind: 'array-typmod'
      type: ArrayType
      elementType: ArrayElementType
      modifier: number
      operand: EvalExpression
    }
  | {
      kind: 'array-constructor'
      dimensions?: readonly { lower: number; length: number }[]
      arrayStorage?: readonly ArrayConstantStorage[]
      type: ArrayType | 'pg_catalog.int2vector' | 'pg_catalog.oidvector'
      elementType: ArrayElementType
      multidimensional: boolean
      operands: readonly EvalExpression[]
    }
  | {
      kind: 'row-compare'
      type: 'pg_catalog.bool'
      strategy: 1 | 2 | 4 | 5
      pairs: readonly {
        operands: readonly [EvalExpression, EvalExpression]
        comparison: SqlCallableExpression
      }[]
    }
  | {
      kind: 'minmax'
      type: ScalarType
      operation: 'greatest' | 'least'
      operands: readonly EvalExpression[]
      comparison: SqlCallableExpression
    }
  | {
      kind: 'text-to-network'
      type: 'pg_catalog.inet' | 'pg_catalog.cidr'
      operand: EvalExpression
    }
  | {
      kind: 'text-to-mac'
      type: 'pg_catalog.macaddr' | 'pg_catalog.macaddr8'
      operand: EvalExpression
    }
  | {
      kind: 'refcursor-text-coercion'
      type: 'pg_catalog.refcursor' | 'pg_catalog.text'
      operand: EvalExpression
    }
  | { kind: 'mac-to-text'; type: 'pg_catalog.text'; operand: EvalExpression }
  | {
      kind: 'io-to-text'
      type: 'pg_catalog.text'
      operand: EvalExpression
      output: string
      enum?: EnumDefinition
    }
  | {
      kind: 'text-to-float'
      type: 'pg_catalog.float4' | 'pg_catalog.float8'
      operand: EvalExpression
      parsed?: InputForm
    }
  | {
      kind: 'text-to-integer'
      type: 'pg_catalog.int2' | 'pg_catalog.int4' | 'pg_catalog.int8'
      operand: EvalExpression
      literal?: true
    }
  | {
      kind: 'text-to-numeric'
      type: 'pg_catalog."numeric"'
      operand: EvalExpression
      literal?: true
    }
  | { kind: 'text-to-point'; type: 'pg_catalog.point'; operand: EvalExpression }
  | { kind: 'text-to-line'; type: 'pg_catalog.line'; operand: EvalExpression }
  | { kind: 'text-to-lseg'; type: 'pg_catalog.lseg'; operand: EvalExpression }
  | {
      kind: 'text-to-money'
      type: 'pg_catalog.money'
      operand: EvalExpression
      moneyLiterals?: readonly { text: string; units: string }[]
    }
  | { kind: 'text-to-tsvector'; type: 'pg_catalog.tsvector'; operand: EvalExpression }
  | { kind: 'text-to-tsquery'; type: 'pg_catalog.tsquery'; operand: EvalExpression }
  | { kind: 'text-to-aclitem'; type: 'pg_catalog.aclitem'; operand: EvalExpression }
  | { kind: 'text-to-xid'; type: 'pg_catalog.xid'; operand: EvalExpression }
  | { kind: 'text-to-cid'; type: 'pg_catalog.cid'; operand: EvalExpression }
  | { kind: 'text-to-pg_lsn'; type: 'pg_catalog.pg_lsn'; operand: EvalExpression }
  | { kind: 'text-to-tid'; type: 'pg_catalog.tid'; operand: EvalExpression }
  | { kind: 'text-to-xid8'; type: 'pg_catalog.xid8'; operand: EvalExpression }
  | { kind: 'text-to-snapshot'; type: SnapshotType; operand: EvalExpression }
  | {
      kind: 'text-to-json'
      type: 'pg_catalog."json"' | 'pg_catalog.jsonb' | 'pg_catalog.jsonpath'
      operand: EvalExpression
    }
  | { kind: 'text-to-oid'; type: OidType; operand: EvalExpression }
  | { kind: 'text-to-polygon'; type: 'pg_catalog.polygon'; operand: EvalExpression }
  | { kind: 'text-to-path'; type: 'pg_catalog.path'; operand: EvalExpression }
  | {
      kind: 'text-to-vector'
      type: 'pg_catalog.int2vector' | 'pg_catalog.oidvector'
      operand: EvalExpression
      literal?: true
      parsed?: InputForm
    }
  | {
      kind: 'text-to-range'
      arrayStorage?: readonly ArrayConstantStorage[]
      tsvectorStorage?: readonly TsvectorConstantStorage[]
      tsqueryStorage?: readonly TsqueryConstantStorage[]
      type: RangeType
      operand: EvalExpression
      conversion?: EvalExpression
      literal?: true
      origin?: 'source' | 'stored'
      parsed?: InputForm
    }
  | {
      kind: 'text-to-multirange'
      arrayStorage?: readonly ArrayConstantStorage[]
      tsvectorStorage?: readonly TsvectorConstantStorage[]
      tsqueryStorage?: readonly TsqueryConstantStorage[]
      type: MultirangeType
      operand: EvalExpression
      conversion?: EvalExpression
      literal?: true
      origin?: 'source' | 'stored'
      parsed?: InputForm
    }
  | { kind: 'text-to-circle'; type: 'pg_catalog.circle'; operand: EvalExpression }
  | { kind: 'text-to-box'; type: 'pg_catalog.box'; operand: EvalExpression }
  | { kind: 'text-to-uuid'; type: 'pg_catalog.uuid'; operand: EvalExpression }
  | { kind: 'text-to-bytea'; type: 'pg_catalog.bytea'; operand: EvalExpression; parsed?: InputForm }
  | { kind: 'uuid-to-text'; type: 'pg_catalog.text'; operand: EvalExpression }
  | { kind: 'bit-to-text'; type: 'pg_catalog.text'; operand: EvalExpression }
  | {
      kind: 'text-to-bit'
      type: 'pg_catalog."bit"' | 'pg_catalog.varbit'
      inputModifier?: number
      operand: EvalExpression
      parsed?: InputForm
    }
  | {
      kind: 'text-to-clock'
      type: 'pg_catalog."time"' | 'pg_catalog.timetz'
      operand: EvalExpression
    }
  | {
      kind: 'text-to-interval'
      type: 'pg_catalog."interval"'
      operand: EvalExpression
      inputModifier?: number
    }
  | { kind: 'interval-literal'; type: 'pg_catalog."interval"'; value: string; modifier: number }
  | { kind: 'clock-to-text'; type: 'pg_catalog.text'; operand: EvalExpression }
  | { kind: 'text-to-date'; type: 'pg_catalog.date'; operand: EvalExpression; parsed?: InputForm }
  | {
      kind: 'text-to-timestamp'
      type: 'pg_catalog."timestamp"'
      operand: EvalExpression
      parsed?: InputForm
    }
  | {
      kind: 'text-to-timestamptz'
      type: 'pg_catalog.timestamptz'
      operand: EvalExpression
      parsed?: InputForm
    }
  | {
      kind: 'case'
      type: ScalarType
      // The test value as the comparisons read it, and, among parse facts, as written.
      scrutinee?: { expression: EvalExpression; binding?: string; parsedOperand?: EvalExpression }
      // Among parse facts: the call this CASE stands for, which the parser builds instead.
      parsedCall?: EvalExpression
      branches: readonly {
        when: EvalExpression
        then: EvalExpression
        equality?: SqlCallableExpression
      }[]
      otherwise: EvalExpression
    }
  | {
      // A subquery over rows the query's text writes out, consumed as the executor consumes a
      // subplan: rows are produced in order, each reading only its own columns, and the consumer
      // stops where PostgreSQL stops scanning.
      kind: 'sublink'
      type: ScalarType
      // 'rowcompare': a row compared through an operator with the one row a subquery yields,
      // NULL for none, a second row failing as EXPR's does.
      sublink: 'exists' | 'expr' | 'array' | 'any' | 'all' | 'rowcompare'
      rows: RowSet
      // A ROWCOMPARE over rows that read no value of a query around them is an initplan: its
      // rows are all read when the comparison first reads one of their values, and it compares
      // the first row's values, NULLs where there is none. Otherwise each row is compared as it
      // is read, before the next.
      initPlan?: true
      // ANY, ALL and ROWCOMPARE: the combining comparison, reading each row's targets as these
      // inputs.
      combine?: {
        inputs: readonly string[]
        comparison: EvalExpression
        // ANY the server may run by hashing every row before it compares, where the plan that
        // compares row by row stops at the first match, which a failure in a later row tells
        // apart. 'plan': the planner hashes by its estimate of the rows' size against a memory
        // setting, and a context that declares the evaluator's own choice takes the hashed plan,
        // otherwise the result is unknown. 'unmodelled': whether it may hash at all turns on the
        // compared type's hash support, which this does not model, and the result is not
        // computed in any context.
        hashed?: 'plan' | 'unmodelled'
      }
    }
  | {
      kind: 'call'
      call: SqlCallableExpression
      operands: readonly EvalExpression[]
      inputConversion?: EvalExpression
      strictNull?: true
      // A jsonb subscript the call fetches as a SubscriptingRef: the container is computed first and
      // the subscripts only where it is not NULL, and no NULL constant folds it while planning.
      subscript?: true
      parsed?: CastForm
      // Among parse facts: the arguments as the parser passes them, where the bound operands
      // are their conversions to the text the call reads.
      parsedOperands?: readonly EvalExpression[]
      // A call the parser built as written, as a function or an operator.
      facts?: ModifierFacts
    }

// The rows of a table-free query. Each source row's values are bound to the column inputs, in
// order, before the filter reads them; a set-returning call among the outputs then expands each
// row that passes into one row per value it returns, bound to its own column; the targets are
// what each resulting row yields. An EXISTS sublink has none, since PostgreSQL drops them before
// planning it.
export type RowSet = {
  columns: readonly { name: string; type: ScalarType }[]
  source: RowSource
  // Pseudoconstant WHERE clauses (reading no column of this query and non-volatile), evaluated
  // once before scanning `source` when `columns.length > 0` (Result One-Time Filter).
  oneTimeFilter?: EvalExpression
  filter: EvalExpression | null
  expand?: { column: { name: string; type: ScalarType }; source: FunctionRows }
  // Aggregates over the rows that pass the filter: the query then yields one row, whose targets
  // read the aggregates' results as these inputs.
  aggregates?: readonly Aggregation[]
  // LIMIT and OFFSET as int8 counts, NULL for none, applied to the rows the targets yield.
  limit?: { offset: EvalExpression | null; count: EvalExpression | null }
  // UNION / UNION ALL: the rows of each arm in turn, whose targets yield this set's rows.
  union?: readonly RowSet[]
  // UNION without ALL: deduplicate rows across arms.
  unionDistinct?: true
  // UNION without ALL where at least one arm coerced an output to a wider union column type,
  // preventing MergeAppend from reading arms lazily.
  unionCoerced?: true
  // INTERSECT or EXCEPT, with or without ALL: the rows of the first arm grouped with the rows of
  // the second arm equal to them on every column, each group yielding its first row of the first
  // arm as many times as the operation counts. Each arm's rows are all read before the
  // operation yields any, the second's only where the first has one. Each key compares one
  // column, ascending with NULLs last, and so tells the groups apart and orders them.
  setOperation?: {
    operation: 'intersect' | 'except'
    all: boolean
    arms: readonly [RowSet, RowSet]
    keys: readonly SortKey[]
  }
  // ORDER BY: every row is read before any reaches the limit or the consumer, sorted by each key
  // in turn. A key reads one of the row's cells: its targets, then the extra values computed
  // after them for keys no target yields. Two rows' keys are compared by reading them as the
  // two inputs of the key type's btree comparison.
  order?: {
    extras: readonly EvalExpression[]
    keys: readonly SortKey[]
    // DISTINCT, or a UNION without ALL: the keys then cover every output but those that are
    // one value across the rows, and rows equal on every key are one row, the first of them in
    // the sorted order. The first `written` keys are the ones ORDER BY wrote; the order among
    // rows that share them is left open. DISTINCT ON: rows equal on the first `on` keys are one
    // row, the first of them in the order every key sorts them in.
    distinct?: { written: number; on?: number }
    // Target indices (0..targets.length-1) that carried a sortgroupref in the written ORDER BY or
    // DISTINCT clause, so make_sort_input_target knows which outputs may be postponed.
    referencedTargets?: readonly number[]
  }
  // Where the server may stop reading these rows after the first that passes the filter, or
  // read them all, which a failure in a later row tells apart: cost picks between such plans,
  // and a context that declares the evaluator's own choice takes one, otherwise the result is
  // unknown.
  lazy?: 'plan'
  // DISTINCT whose every output is one value across the rows: the first row is the one row, and
  // the evaluator's own choice is the plan that stops there, which the planner always offers.
  firstOnly?: true
  // Target indices (0..targets.length-1) postponed by make_sort_input_target until after the sort.
  postponed?: readonly number[]
  // A set-returning output no sort key names, expanded only once the rows are sorted.
  expandAfterSort?: true
  // Values computed for each row after its targets and then dropped: the ORDER BY expressions
  // of a body whose every key is one value across the rows, which the server leaves unsorted
  // but still computes.
  junk?: readonly EvalExpression[]
  targets: readonly EvalExpression[]
}

// One sort key: a cell of the row compared by its type's btree comparison, which reads two rows'
// cells as its inputs.
export type SortKey = {
  cell: number
  type: ScalarType
  descending: boolean
  nullsFirst: boolean
  inputs: readonly [string, string]
  comparison: EvalExpression
}

// One aggregate as the executor advances it: its state starts from the initial value, or NULL
// with no value yet, and each row's arguments advance it through the transition function; a
// strict one skips a row with a NULL argument and takes the first argument as a state that has
// no value yet. The final function, if any, turns the last state into the result.
export type Aggregation = {
  name: string
  type: ScalarType
  state: ScalarType
  initial: EvalExpression | null
  arguments: readonly EvalExpression[]
  transition: { call: SqlCallableExpression; strict: boolean }
  final: { call: SqlCallableExpression; strict: boolean } | null
}

export type RowSource =
  { kind: 'rows'; rows: readonly (readonly EvalExpression[])[] } | FunctionRows

// The rows of a set-returning call, whose arguments are evaluated once, when it is first fetched.
export type FunctionRows =
  | {
      kind: 'series'
      type: 'pg_catalog.int4' | 'pg_catalog.int8'
      start: EvalExpression
      finish: EvalExpression
      step: EvalExpression
    }
  | { kind: 'unnest'; array: EvalExpression; elementType: ScalarType }

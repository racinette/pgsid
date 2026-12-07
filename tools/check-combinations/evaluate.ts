import type { PGlite } from '@electric-sql/pglite'
import { parseSync } from 'libpg-query'
import { snapshotCatalog } from '../../src/catalog/snapshot.js'
import type { CatalogSnapshot, TableInfo } from '../../src/catalog/types.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { buildNullabilityCatalog } from '../../src/query/catalog-adapter.js'
import type { EvaluatorEngine } from '../../src/query/constant-engine.js'
import {
  computedResult,
  evaluateBound,
  planBound,
  valueBinding,
  type EvaluatedResult,
} from '../../src/query/expression-evaluation.js'
import { evaluatedExpression } from '../../src/query/planned-expression.js'
import { catalogCheckGroups, checkEngine } from '../../src/sql-semantics/catalog-checks.js'
import { snapshotRoutineResolver } from '../../src/sql-semantics/sql-function-bodies.js'
import type { EvalBoolExpression } from '../../src/sql-semantics/check-expressions.js'
import { messageOf, type Entry } from './run-entries.js'

// How many expressions are planned together: the constants of all of them are computed as one
// module, whose making takes more than its share of memory the larger it is.
const plannedAtOnce = 150
const text = 'pg_catalog.text'
const bool = 'pg_catalog.bool'

// An expression as the public lowering leaves it for the evaluator: what computes it as text, or a
// truth that tells whether it is the `expected` text.
export type Lowered =
  | {
      readonly kind: 'value' | 'comparison'
      readonly entry: Entry
      // What computing the entry gives, where the lowering computed all of it.
      readonly computed?: EvaluatedResult
    }
  | { readonly kind: 'unbound'; readonly reason: string }
  | { readonly kind: 'refused'; readonly code: string }
  | { readonly kind: 'threw'; readonly message: string }

// The expression a CHECK compares with the expected text, where the lowering left the comparison
// itself standing. Computing it alone gives its text, and is the same computation.
function compared(expression: EvalBoolExpression): EvalBoolExpression | null {
  if (expression.kind !== 'eval-scalar' || expression.expression.kind !== 'call') return null
  const { call, operands } = expression.expression
  const [value, expected] = operands
  return call.kind === 'operator' &&
    call.signature === 'operator:["pg_catalog","="](pg_catalog.text,pg_catalog.text)' &&
    expected?.kind === 'input' &&
    expected.name === 'expected' &&
    value !== undefined &&
    !readsExpected(value)
    ? { kind: 'eval-scalar', expression: value }
    : null
}

function readsExpected(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const { kind, name } = value as { kind?: unknown; name?: unknown }
  if ((kind === 'input' || kind === 'input-null-test') && name === 'expected') return true
  return Object.values(value).some(readsExpected)
}

// Why the binder takes no part of an expression: the part it leaves uncertain is all it says.
// Why a lowered CHECK is not taken: an undecided expression that keeps no reason is one the
// binder gave up on, not one the database decides.
export const unboundReason = (expression: EvalBoolExpression): string | undefined =>
  expression.kind === 'uncertain' && expression.reason === undefined
    ? 'the binder does not take it'
    : undefined

function lowered(expression: EvalBoolExpression): Lowered {
  const unbound = unboundReason(expression)
  if (unbound !== undefined) return { kind: 'unbound', reason: unbound }
  const value = compared(expression)
  return value === null
    ? { kind: 'comparison', entry: { expression, type: bool } }
    : { kind: 'value', entry: { expression: value, type: text } }
}

// Whether the text of an expression is the `expected` one.
export const comparison = (expression: string): string => `((${expression}) COLLATE "C") = expected`

export const storedDefinition = (expression: string): string => `CHECK (${comparison(expression)})`

// Our side of a batch over one set of columns: the expressions as written, through the lowering
// an SQL expression of a query has, and as the catalog stores them, through that of a CHECK.
export class Lowerings {
  private readonly engine: EvaluatorEngine

  private constructor(
    private readonly context: CheckExecutionContext,
    private readonly snapshot: CatalogSnapshot,
    private readonly table: TableInfo,
    private readonly names: Awaited<ReturnType<typeof buildNullabilityCatalog>>,
    // The SQLSTATE the server refuses each expression in a CHECK with.
    private readonly refused: ReadonlyMap<number, string>,
  ) {
    // The CHECKs' own, so that what one form's lowering computes the others' need not.
    this.engine = checkEngine(context)
  }

  // `columns` are the columns' definitions; each expression is put in a CHECK of its own. One the
  // server takes in no CHECK, though it computes it, has none.
  static async over(
    pg: PGlite,
    context: CheckExecutionContext,
    columns: readonly string[],
    expressions: readonly string[],
  ): Promise<Lowerings> {
    const create = (checks: readonly number[]): Promise<unknown> =>
      pg.exec(
        `DROP TABLE IF EXISTS stored; CREATE TABLE stored(${[
          ...columns,
          'expected text',
          ...checks.map((at) => `CONSTRAINT s${at} ${storedDefinition(expressions[at]!)}`),
        ].join(',')})`,
      )
    const refused = new Map<number, string>()
    const taken = async (checks: readonly number[]): Promise<number[]> => {
      try {
        await create(checks)
        return [...checks]
      } catch (cause) {
        if (checks.length === 1) {
          refused.set(checks[0]!, (cause as { code: string }).code)
          return []
        }
        const middle = checks.length >> 1
        return [...(await taken(checks.slice(0, middle))), ...(await taken(checks.slice(middle)))]
      }
    }
    const checks = await taken([...expressions.keys()])
    if (refused.size > 0) await create(checks)
    const snapshot = await snapshotCatalog(pg)
    return new Lowerings(
      context,
      snapshot,
      snapshot.tables.find((item) => item.name === 'stored')!,
      await buildNullabilityCatalog(snapshot),
      refused,
    )
  }

  // The written lowering over a table a snapshot already holds, for a caller that has taken one
  // for many tables at once.
  static ofTable(
    context: CheckExecutionContext,
    snapshot: CatalogSnapshot,
    table: TableInfo,
    names: Awaited<ReturnType<typeof buildNullabilityCatalog>>,
  ): Lowerings {
    return new Lowerings(context, snapshot, table, names, new Map())
  }

  stored(): Lowered[] {
    const { tables: _, domains, enums, rangeTypes, compositeTypeGraph, functions } = this.snapshot
    const [group] = catalogCheckGroups(
      [this.table],
      domains,
      [],
      enums,
      rangeTypes,
      compositeTypeGraph,
      this.context,
      functions,
    )
    const result: Lowered[] = []
    for (const [at, code] of this.refused) result[at] = { kind: 'refused', code }
    for (const { plan } of group?.checks ?? [])
      result[Number(plan.name.slice(1))] = lowered(plan.expression)
    return result
  }

  written(expressions: readonly string[]): Lowered[] {
    const { functions } = this.snapshot
    const { bind, bindWithFacts } = valueBinding(
      this.table.columns,
      functions.length > 0 ? snapshotRoutineResolver(functions, ['public']) : undefined,
    )
    const bound = expressions.map((expression) => {
      const node = (
        parseSync(`SELECT ${expression}`).stmts![0]!.stmt as {
          SelectStmt: { targetList: { ResTarget: { val: unknown } }[] }
        }
      ).SelectStmt.targetList[0]!.ResTarget.val
      try {
        const value = bind(node, this.names)
        // A call of a routine of the deployment's only the binding with parse facts resolves.
        const withFacts =
          value.expression.kind === 'uncertain' || value.type === null
            ? bindWithFacts(node, this.names)
            : null
        if (withFacts !== null) {
          if (withFacts.expression.kind === 'uncertain' || withFacts.type === null)
            return { kind: 'unbound' as const, reason: 'the binder does not take it' }
          return {
            kind: 'bound' as const,
            type: withFacts.type,
            expression: value.expression,
            withFacts: withFacts.expression,
          }
        }
        return {
          kind: 'bound' as const,
          type: value.type!,
          expression: value.expression,
          withFacts: bindWithFacts(node, this.names).expression,
        }
      } catch (cause) {
        return { kind: 'threw' as const, message: messageOf(cause) }
      }
    })
    const items = bound.flatMap((item) => (item.kind === 'bound' ? [item] : []))
    const { domains, enums, rangeTypes, compositeTypeGraph } = this.snapshot
    const planned: ReturnType<typeof planBound> = []
    for (let from = 0; from < items.length; from += plannedAtOnce)
      planned.push(
        ...planBound(
          this.engine,
          items.slice(from, from + plannedAtOnce),
          domains,
          'target',
          true,
          {
            enums,
            rangeTypes,
            functions,
            ...(compositeTypeGraph ? { compositeGraph: compositeTypeGraph } : {}),
          },
        ),
      )
    let next = 0
    return bound.map((item): Lowered => {
      if (item.kind !== 'bound') return item
      const { planned: plan, simplification } = planned[next++]!
      const computed =
        simplification === null ? undefined : computedResult(this.engine, simplification)
      return {
        kind: 'value',
        entry: {
          expression: evaluatedExpression(plan, item.type, this.engine.requirement),
          type: item.type,
        },
        ...(plan.kind === 'run' && computed !== undefined ? { computed } : {}),
      }
    })
  }

  // The values of literals in the evaluator's own form, as the columns' values are given to the
  // entries; none where the evaluator does not read one.
  values(literals: readonly string[]): (EvaluatedResult | undefined)[] {
    const entries = this.written(literals)
    const left = entries.flatMap((item) =>
      item.kind === 'value' && item.computed === undefined ? [item.entry] : [],
    )
    // One that no module can be built for takes its module with it, so each half is tried by itself.
    const evaluated = (given: readonly Entry[]): (EvaluatedResult | undefined)[] => {
      const own = evaluateBound(given, this.context)
      if (own !== null || given.length === 1) return given.map((_, at) => own?.[at])
      const middle = given.length >> 1
      return [...evaluated(given.slice(0, middle)), ...evaluated(given.slice(middle))]
    }
    const results: (EvaluatedResult | undefined)[] = []
    for (let from = 0; from < left.length; from += plannedAtOnce)
      results.push(...evaluated(left.slice(from, from + plannedAtOnce)))
    let next = 0
    return entries.map((item) =>
      item.kind === 'value' ? (item.computed ?? results[next++]) : undefined,
    )
  }
}

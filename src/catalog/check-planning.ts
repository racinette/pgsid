import type { PGlite } from '@electric-sql/pglite'
import { PG18_BUILTIN_CASTS } from '../postgres/builtins/casts.generated.js'
import { scalar, treeOrNull, type Tree, type Value } from './expression-tree.js'
import { catalogIdentifierSql as identifier } from '../postgres/catalog-identities.js'
import type { CheckPlanningFacts } from './types.js'
import type { StoredCheck } from './check-execution.js'

const oid = (node: Tree, name: string): number | null => {
  const text = scalar(node, name)
  return text !== null && /^\d+$/u.test(text) && text !== '0' ? Number(text) : null
}

function* nodes(value: Value | null | undefined): Generator<Tree> {
  if (value === null || value === undefined || typeof value === 'string') return
  if (Array.isArray(value)) {
    for (const item of value) yield* nodes(item)
    return
  }
  yield value
  for (const field of Object.values(value.fields)) for (const item of field) yield* nodes(item)
}

// The type a cast names, as the builtin inventory names one: its schema and name, each quoted as
// needed.
const typeIdentity = (value: string): string =>
  `(SELECT ${identifier('n.nspname')}||'.'||${identifier('t.typname')} FROM pg_catalog.pg_type t
    JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace WHERE t.oid = ${value})`

// The coercion form a node stored as an implicit cast carries (CoercionForm's
// COERCE_IMPLICIT_CAST).
const implicitCast = '2'
// The form a FuncExpr spelled as a call carries (COERCE_EXPLICIT_CALL).
const explicitCall = '0'

// What planning each CHECK reads of the deployment's own objects, from its stored tree: the domains
// it coerces to, whose CHECKs preparing the coercion plans (load_domaintype_info); whether it calls
// a function, an operator's or a negator's function (negate_clause), or one a coercion calls that
// is the deployment's and that simplify_function may expand in place (inline_function's
// conditions on pg_proc: SQL, a plain function, not SECURITY DEFINER, no SET clause, no set or
// record result) or rewrite through its planner support function, apart from the calls it spells of
// functions that may be expanded, which it names; and the deployment's own casts its implicit
// coercions apply, those pg_cast holds that PostgreSQL 18.6's does not. Undefined for a CHECK whose
// tree is not read.
export async function readCheckPlanning(
  pg: PGlite,
  checks: readonly StoredCheck[],
): Promise<(CheckPlanningFacts | undefined)[]> {
  const parsed = checks.map((check) => (check.tree === null ? null : treeOrNull(check.tree)))
  const functionIds = new Set<number>()
  const operatorIds = new Set<number>()
  const castFunctions = new Set<string>()
  const ioTargets = new Set<number>()
  for (const node of nodes(parsed.filter((value): value is Value => value !== null))) {
    for (const field of ['funcid', 'opfuncid']) {
      const id = oid(node, field)
      if (id !== null) functionIds.add(id)
    }
    const operator = oid(node, 'opno')
    if (operator !== null) operatorIds.add(operator)
    const list = node.fields['opnos']?.[0]
    if (Array.isArray(list))
      for (const item of list.slice(1))
        if (typeof item === 'string' && /^\d+$/u.test(item)) operatorIds.add(Number(item))
    if (node.kind === 'FUNCEXPR' && scalar(node, 'funcformat') === implicitCast) {
      const id = oid(node, 'funcid'),
        target = oid(node, 'funcresulttype')
      if (id !== null && target !== null) castFunctions.add(`${id}:${target}`)
    }
    if (node.kind === 'COERCEVIAIO' && scalar(node, 'coerceformat') === implicitCast) {
      const target = oid(node, 'resulttype')
      if (target !== null) ioTargets.add(target)
    }
  }
  // The functions an operator and its negator call.
  const operatorFunctions = new Map<number, number[]>()
  if (operatorIds.size)
    for (const row of (
      await pg.query<{ oid: number; code: number; negator: number | null }>(
        `SELECT o.oid::int8 AS oid, o.oprcode::oid::int8 AS code, n.oprcode::oid::int8 AS negator
         FROM pg_catalog.pg_operator o
         LEFT JOIN pg_catalog.pg_operator n ON n.oid = o.oprnegate
         WHERE o.oid = ANY($1::oid[])`,
        [[...operatorIds]],
      )
    ).rows) {
      const called = [Number(row.code), ...(row.negator === null ? [] : [Number(row.negator)])]
      operatorFunctions.set(
        Number(row.oid),
        called.filter((id) => id !== 0),
      )
      for (const id of called) if (id !== 0) functionIds.add(id)
    }
  // The functions that may be expanded or rewritten, each with its name where it has no planner
  // support function.
  const expanding = new Map<number, { schema: string; name: string } | null>()
  if (functionIds.size)
    for (const row of (
      await pg.query<{ oid: number; schema: string; name: string; support: boolean }>(
        `SELECT p.oid::int8 AS oid, n.nspname AS schema, p.proname AS name,
           p.prosupport <> 0 AS support
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
         JOIN pg_catalog.pg_language l ON l.oid = p.prolang
         WHERE p.oid = ANY($1::oid[]) AND n.nspname <> 'pg_catalog'
           AND (p.prosupport <> 0
             OR (l.lanname = 'sql' AND p.prokind = 'f' AND NOT p.prosecdef AND NOT p.proretset
                 AND p.prorettype <> 'pg_catalog.record'::pg_catalog.regtype
                 AND p.proconfig IS NULL))`,
        [[...functionIds]],
      )
    ).rows)
      expanding.set(Number(row.oid), row.support ? null : { schema: row.schema, name: row.name })
  type Cast = {
    key: string
    source: string
    target: string
    context: 'i' | 'a'
    array: boolean
  }
  const casts: Cast[] =
    castFunctions.size || ioTargets.size
      ? (
          await pg.query<Cast>(
            `SELECT c.castfunc::int8 || ':' || c.casttarget::int8 AS key,
               ${typeIdentity('c.castsource')} AS source, ${typeIdentity('c.casttarget')} AS target,
               c.castcontext AS context,
               EXISTS(SELECT 1 FROM pg_catalog.pg_type t
                      WHERE t.oid IN (c.castsource, c.casttarget) AND t.typcategory = 'A'
                        AND t.typelem <> 0) AS array
             FROM pg_catalog.pg_cast c
             WHERE c.castcontext IN ('i', 'a')
               AND ((c.castfunc::int8 || ':' || c.casttarget::int8) = ANY($1::text[])
                 OR (c.castmethod = 'i' AND c.casttarget = ANY($2::oid[])))`,
            [[...castFunctions], [...ioTargets]],
          )
        ).rows.filter((cast) => !(JSON.stringify([cast.source, cast.target]) in PG18_BUILTIN_CASTS))
      : []
  return parsed.map((root) => {
    if (root === null) return undefined
    const domains = new Set<number>()
    let expands = false
    const expanded: { schema: string; name: string }[] = []
    const applied: Cast[] = []
    for (const node of nodes(root)) {
      if (node.kind === 'COERCETODOMAIN') {
        const id = oid(node, 'resulttype')
        if (id !== null) domains.add(id)
      }
      const spelled =
        node.kind === 'FUNCEXPR' && scalar(node, 'funcformat') === explicitCall
          ? expanding.get(oid(node, 'funcid') ?? 0)
          : undefined
      if (spelled) {
        if (!expanded.some((item) => item.schema === spelled.schema && item.name === spelled.name))
          expanded.push(spelled)
      }
      const called = [spelled ? null : oid(node, 'funcid'), oid(node, 'opfuncid')]
      const operators = [oid(node, 'opno')]
      const list = node.fields['opnos']?.[0]
      if (Array.isArray(list))
        for (const item of list.slice(1))
          if (typeof item === 'string' && /^\d+$/u.test(item)) operators.push(Number(item))
      for (const operator of operators)
        if (operator !== null) called.push(...(operatorFunctions.get(operator) ?? []))
      if (called.some((id) => id !== null && expanding.has(id))) expands = true
      const coercion =
        node.kind === 'FUNCEXPR' && scalar(node, 'funcformat') === implicitCast
          ? (cast: Cast) => cast.key === `${oid(node, 'funcid')}:${oid(node, 'funcresulttype')}`
          : node.kind === 'COERCEVIAIO' && scalar(node, 'coerceformat') === implicitCast
            ? (cast: Cast) => cast.key === `0:${oid(node, 'resulttype')}`
            : null
      if (coercion)
        for (const cast of casts.filter(coercion)) {
          if (cast.array) expands = true
          else if (!applied.includes(cast)) applied.push(cast)
        }
    }
    return {
      domains: [...domains].sort((left, right) => left - right),
      expands,
      expanded,
      casts: applied.map(({ source, target, context }) => ({ source, target, context })),
    }
  })
}

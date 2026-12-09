import type { PGlite } from '@electric-sql/pglite'
import { catalogIdentifierSql } from '../postgres/catalog-identities.js'
import { parseIfSql } from '../sql-parser.js'
import { scalar, treeOrNull, type Tree, type Value } from './expression-tree.js'
import type { CheckExecution, ExecuteRequirement } from './types.js'

// A CHECK's stored tree, and the relation whose columns its Vars read; null for a domain's.
export type StoredCheck = { readonly tree: string | null; readonly relation: number | null }

type Routine = {
  readonly sql: boolean
  readonly body: Value | null
  readonly source: string | null
  readonly defaults: Value | null
  readonly definer: boolean
  readonly owner: string
  readonly support: boolean
  readonly nargs: number
  // An aggregate's support functions, which run as its owner.
  readonly aggregated: readonly number[]
}

type Operator = { readonly code: number; readonly negator: number | null }

const oid = (node: Tree, name: string): number | null => {
  const text = scalar(node, name)
  return text !== null && /^\d+$/u.test(text) && text !== '0' ? Number(text) : null
}

// Every node of a stored tree, each before its children, in the order the server's walkers meet
// them.
function* nodes(value: Value | null | undefined): Generator<Tree> {
  if (value === null || value === undefined || typeof value === 'string') return
  if (Array.isArray(value)) {
    for (const item of value) yield* nodes(item)
    return
  }
  yield value
  for (const field of Object.values(value.fields)) for (const item of field) yield* nodes(item)
}

const callNodes = new Set(['OPEXPR', 'DISTINCTEXPR', 'NULLIFEXPR', 'SCALARARRAYOPEXPR'])

// The names a SQL body kept as text calls functions and operators by, as the parser reads them.
function sourceNames(source: string): { functions: Set<string>; operators: Set<string> } {
  const functions = new Set<string>()
  const operators = new Set<string>()
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit)
    if (!value || typeof value !== 'object') return
    const record = value as Record<string, unknown>
    const last = (list: unknown): string | undefined => {
      const item = Array.isArray(list) ? list.at(-1) : undefined
      const text = (item as { String?: { sval?: unknown } } | undefined)?.String?.sval
      return typeof text === 'string' ? text : undefined
    }
    const call = record['FuncCall'] as { funcname?: unknown } | undefined
    const name = call && last(call.funcname)
    if (name !== undefined) functions.add(name)
    const operation = record['A_Expr'] as { name?: unknown } | undefined
    const symbol = operation && last(operation.name)
    if (symbol !== undefined) operators.add(symbol)
    Object.values(record).forEach(visit)
  }
  visit(parseIfSql(source)?.stmts ?? [])
  return { functions, operators }
}

// What preparing each CHECK asks of the role that runs it: EXECUTE on every function it may call
// that PUBLIC may not execute (ExecInitFunc's object_aclcheck as the CHECK is prepared, and
// evaluate_expr's as its planning computes a call), with which roles of the catalog hold it as
// has_function_privilege decides. Planning may expand a SQL function in place, whose body's calls
// are then checked as the CHECK's, or the function runs its body as the session's user or, where
// it is SECURITY DEFINER, its owner, and an aggregate it calls runs its support functions as the
// aggregate's owner; it inserts a function's default arguments; NOT turns an
// operator into its negator; a cast to a domain prepares the domain's checks; a virtual generated
// column is replaced by its expression. A body kept as text is resolved only when it runs, so
// every function and operator of a name it calls is taken, and every function an operator, a
// cast or an operator class calls through. Undefined for a CHECK that asks for none.
export async function readCheckExecutions(
  pg: PGlite,
  checks: readonly StoredCheck[],
): Promise<(CheckExecution | undefined)[]> {
  const restricted = new Map(
    (
      await pg.query<{
        oid: number
        schema: string
        name: string
        identity_args: string[] | null
        granted: string[]
        refused: string[]
        database_owner: boolean
        implicit: boolean
      }>(
        `SELECT p.oid, n.nspname::text AS schema, p.proname::text AS name,
           (SELECT array_agg(${catalogIdentifierSql('itn.nspname')} || '.' || ${catalogIdentifierSql('it.typname')} ORDER BY u.ord)
              FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, ord)
              JOIN pg_catalog.pg_type it ON it.oid = u.t
              JOIN pg_catalog.pg_namespace itn ON itn.oid = it.typnamespace) AS identity_args,
           ARRAY(SELECT r.rolname::text FROM pg_catalog.pg_roles r
                 WHERE pg_catalog.has_function_privilege(r.oid, p.oid, 'EXECUTE') ORDER BY 1) AS granted,
           ARRAY(SELECT r.rolname::text FROM pg_catalog.pg_roles r
                 WHERE NOT pg_catalog.has_function_privilege(r.oid, p.oid, 'EXECUTE') ORDER BY 1) AS refused,
           pg_catalog.has_function_privilege('pg_database_owner', p.oid, 'EXECUTE') AS database_owner,
           p.oid IN (SELECT oprcode FROM pg_catalog.pg_operator
                     UNION SELECT castfunc FROM pg_catalog.pg_cast
                     UNION SELECT amproc FROM pg_catalog.pg_amproc) AS implicit
         FROM pg_catalog.pg_proc p
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
         WHERE NOT pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')`,
      )
    ).rows.map((row) => [row.oid, row] as const),
  )
  const parsed = checks.map((check) => (check.tree === null ? null : treeOrNull(check.tree)))
  if (restricted.size === 0) return checks.map(() => undefined)

  const routines = new Map<number, Routine>()
  const operators = new Map<number, Operator>()
  // A domain's checks and the domain it is over, where that is one.
  const domains = new Map<number, { checks: Value[]; base: number | null }>()
  const virtual = new Map<string, Value | null>()
  const named = new Map<string, number[]>()
  const symbols = new Map<string, number[]>()

  // Reads the catalog facts a set of trees and texts reaches, until nothing new is reached.
  const gather = async (trees: readonly Value[], relations: readonly number[]): Promise<void> => {
    let pendingTrees = [...trees]
    const pendingSources: string[] = []
    if (relations.length)
      for (const row of (
        await pg.query<{ relation: number; attnum: number; expression: string }>(
          `SELECT a.attrelid AS relation, a.attnum, d.adbin::text AS expression
           FROM pg_catalog.pg_attribute a
           JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
           WHERE a.attgenerated = 'v' AND a.attrelid = ANY($1::oid[])`,
          [relations],
        )
      ).rows) {
        const expression = treeOrNull(row.expression)
        virtual.set(`${row.relation}:${row.attnum}`, expression)
        if (expression !== null) pendingTrees.push(expression)
      }
    // An aggregate's support functions, read in the round after the aggregate.
    const supports = new Set<number>()
    while (pendingTrees.length || pendingSources.length || supports.size) {
      const functionIds = new Set<number>(supports)
      supports.clear()
      const operatorIds = new Set<number>()
      const typeIds = new Set<number>()
      const functionNames = new Set<string>()
      const operatorNames = new Set<string>()
      for (const node of nodes(pendingTrees)) {
        for (const field of ['funcid', 'aggfnoid', 'winfnoid', 'opfuncid']) {
          const id = oid(node, field)
          if (id !== null && !routines.has(id)) functionIds.add(id)
        }
        for (const field of ['opno', 'eqop', 'sortop']) {
          const id = oid(node, field)
          if (id !== null && !operators.has(id)) operatorIds.add(id)
        }
        const list = node.fields['opnos']?.[0]
        if (Array.isArray(list))
          for (const item of list.slice(1))
            if (typeof item === 'string' && /^\d+$/u.test(item) && !operators.has(Number(item)))
              operatorIds.add(Number(item))
        if (node.kind === 'COERCETODOMAIN') {
          const id = oid(node, 'resulttype')
          if (id !== null && !domains.has(id)) typeIds.add(id)
        }
      }
      for (const source of pendingSources) {
        const names = sourceNames(source)
        for (const name of names.functions) if (!named.has(name)) functionNames.add(name)
        for (const name of names.operators) if (!symbols.has(name)) operatorNames.add(name)
      }
      pendingTrees = []
      pendingSources.length = 0
      if (functionNames.size)
        for (const row of (
          await pg.query<{ name: string; ids: number[] }>(
            `SELECT proname::text AS name, array_agg(oid::int8) AS ids FROM pg_catalog.pg_proc
             WHERE proname = ANY($1::text[]) GROUP BY proname`,
            [[...functionNames]],
          )
        ).rows) {
          named.set(row.name, row.ids.map(Number))
          for (const id of row.ids.map(Number)) if (!routines.has(id)) functionIds.add(id)
        }
      for (const name of functionNames) if (!named.has(name)) named.set(name, [])
      if (operatorNames.size)
        for (const row of (
          await pg.query<{ name: string; ids: number[] }>(
            `SELECT oprname::text AS name, array_agg(oid::int8) AS ids FROM pg_catalog.pg_operator
             WHERE oprname = ANY($1::text[]) GROUP BY oprname`,
            [[...operatorNames]],
          )
        ).rows) {
          symbols.set(row.name, row.ids.map(Number))
          for (const id of row.ids.map(Number)) if (!operators.has(id)) operatorIds.add(id)
        }
      for (const name of operatorNames) if (!symbols.has(name)) symbols.set(name, [])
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
          const operator = {
            code: Number(row.code),
            negator: row.negator === null || Number(row.negator) === 0 ? null : Number(row.negator),
          }
          operators.set(Number(row.oid), operator)
          for (const id of [operator.code, operator.negator])
            if (id !== null && id !== 0 && !routines.has(id)) functionIds.add(id)
        }
      if (typeIds.size) {
        const found = new Set<number>()
        let pendingTypes = [...typeIds]
        while (pendingTypes.length) {
          const rows = (
            await pg.query<{ oid: number; base: number; base_domain: boolean; checks: string[] }>(
              `SELECT t.oid::int8 AS oid, t.typbasetype::int8 AS base,
                 b.typtype = 'd' AS base_domain,
                 ARRAY(SELECT c.conbin::text FROM pg_catalog.pg_constraint c
                       WHERE c.contypid = t.oid AND c.contype = 'c') AS checks
               FROM pg_catalog.pg_type t
               LEFT JOIN pg_catalog.pg_type b ON b.oid = t.typbasetype
               WHERE t.oid = ANY($1::oid[]) AND t.typtype = 'd'`,
              [pendingTypes],
            )
          ).rows
          pendingTypes = []
          for (const row of rows) {
            const checks = row.checks.flatMap((text) => {
              const value = treeOrNull(text)
              return value === null ? [] : [value]
            })
            const base = row.base_domain ? Number(row.base) : null
            domains.set(Number(row.oid), { checks, base })
            found.add(Number(row.oid))
            pendingTrees.push(...checks)
            if (base !== null && !domains.has(base) && !found.has(base)) pendingTypes.push(base)
          }
        }
        for (const id of typeIds) if (!domains.has(id)) domains.set(id, { checks: [], base: null })
      }
      if (functionIds.size)
        for (const row of (
          await pg.query<{
            oid: number
            sql: boolean
            body: string | null
            source: string | null
            defaults: string | null
            definer: boolean
            owner: string
            support: boolean
            nargs: number
            aggregated: number[]
          }>(
            `SELECT p.oid::int8 AS oid, l.lanname = 'sql' AS sql,
               CASE WHEN l.lanname = 'sql' THEN p.prosqlbody::text END AS body,
               CASE WHEN l.lanname = 'sql' AND p.prosqlbody IS NULL THEN p.prosrc END AS source,
               p.proargdefaults::text AS defaults, p.prosecdef AS definer,
               pg_catalog.pg_get_userbyid(p.proowner)::text AS owner,
               p.prosupport <> 0 AS support, p.pronargs::int4 AS nargs,
               ARRAY(SELECT f::int8 FROM pg_catalog.pg_aggregate a,
                       unnest(ARRAY[a.aggtransfn, a.aggfinalfn, a.aggcombinefn, a.aggserialfn,
                                    a.aggdeserialfn, a.aggmtransfn, a.aggminvtransfn,
                                    a.aggmfinalfn]::oid[]) f
                     WHERE a.aggfnoid = p.oid AND f <> 0) AS aggregated
             FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang
             WHERE p.oid = ANY($1::oid[])`,
            [[...functionIds]],
          )
        ).rows) {
          const body = row.body === null ? null : treeOrNull(row.body)
          const defaults = row.defaults === null ? null : treeOrNull(row.defaults)
          routines.set(Number(row.oid), {
            sql: row.sql,
            body,
            source: row.source,
            defaults,
            definer: row.definer,
            owner: row.owner,
            support: row.support,
            nargs: row.nargs,
            aggregated: row.aggregated.map(Number),
          })
          for (const id of row.aggregated.map(Number)) if (!routines.has(id)) supports.add(id)
          if (body !== null) pendingTrees.push(body)
          if (defaults !== null) pendingTrees.push(defaults)
          if (row.source !== null) pendingSources.push(row.source)
        }
    }
  }
  await gather(
    parsed.filter((value): value is Value => value !== null),
    [...new Set(checks.flatMap((check) => (check.relation === null ? [] : [check.relation])))],
  )

  // The restricted functions a body kept as text may reach without naming them.
  const implicit = [...restricted.values()].filter((row) => row.implicit).map((row) => row.oid)

  const requirement = (id: number, runsAs: string | null): ExecuteRequirement => {
    const row = restricted.get(id)!
    return {
      function: row.name,
      identity: `function:${JSON.stringify([row.schema, row.name])}(${(row.identity_args ?? []).join(',')})`,
      granted: row.granted,
      refused: row.refused,
      databaseOwner: row.database_owner,
      runsAs,
    }
  }

  // The restricted functions reached from a tree, as the given role runs it (null: the session's
  // current user), each with the role once, in the order first reached.
  const reached = (root: Value, relation: number | null): ExecuteRequirement[] => {
    const found = new Map<string, ExecuteRequirement>()
    const visited = new Set<string>()
    const need = (id: number, runsAs: string | null): void => {
      const key = `${id}:${runsAs ?? ''}`
      if (restricted.has(id) && !found.has(key)) found.set(key, requirement(id, runsAs))
    }
    const callRoutine = (id: number, runsAs: string | null): void => {
      need(id, runsAs)
      const key = `${id}:${runsAs ?? ''}`
      if (visited.has(key)) return
      visited.add(key)
      const routine = routines.get(id)
      if (routine === undefined) return
      if (routine.defaults !== null) walk(routine.defaults, runsAs, null)
      // ExecInitAgg checks an aggregate's support functions as the aggregate's owner.
      for (const support of routine.aggregated) callRoutine(support, routine.owner)
      if (!routine.sql) return
      const runner = routine.definer ? routine.owner : runsAs
      if (routine.body !== null) walk(routine.body, runner, null)
      if (routine.source !== null) {
        const names = sourceNames(routine.source)
        for (const name of names.functions)
          for (const callee of named.get(name) ?? []) callRoutine(callee, runner)
        for (const name of names.operators)
          for (const operator of symbols.get(name) ?? []) callOperator(operator, runner)
        for (const callee of implicit) need(callee, runner)
      }
    }
    const callOperator = (id: number, runsAs: string | null): void => {
      const operator = operators.get(id)
      if (operator === undefined) return
      callRoutine(operator.code, runsAs)
      if (operator.negator !== null) callRoutine(operator.negator, runsAs)
    }
    const walk = (value: Value, runsAs: string | null, columns: number | null): void => {
      for (const node of nodes(value)) {
        for (const field of ['funcid', 'aggfnoid', 'winfnoid', 'opfuncid']) {
          const id = oid(node, field)
          if (id !== null) callRoutine(id, runsAs)
        }
        for (const field of ['opno', 'eqop', 'sortop']) {
          const id = oid(node, field)
          if (id !== null) callOperator(id, runsAs)
        }
        const list = node.fields['opnos']?.[0]
        if (Array.isArray(list))
          for (const item of list.slice(1))
            if (typeof item === 'string' && /^\d+$/u.test(item)) callOperator(Number(item), runsAs)
        if (node.kind === 'COERCETODOMAIN') {
          const seen = new Set<number>()
          for (
            let id = oid(node, 'resulttype');
            id !== null && !seen.has(id);
            id = domains.get(id)?.base ?? null
          ) {
            seen.add(id)
            const key = `domain:${id}:${runsAs ?? ''}`
            if (visited.has(key)) continue
            visited.add(key)
            for (const check of domains.get(id)?.checks ?? []) walk(check, runsAs, null)
          }
        }
        if (node.kind === 'VAR' && columns !== null && scalar(node, 'varlevelsup') === '0') {
          const expression = virtual.get(`${columns}:${scalar(node, 'varattno')}`)
          const key = `column:${columns}:${scalar(node, 'varattno')}:${runsAs ?? ''}`
          if (expression && !visited.has(key)) {
            visited.add(key)
            walk(expression, runsAs, columns)
          }
        }
      }
    }
    walk(root, null, relation)
    return [...found.values()]
  }

  // Whether planning leaves a CHECK's tree as stored, so that ExecInitExpr meets its calls in the
  // tree's order: every node but a column, a domain's value or a constant reads one of those, so
  // nothing is computed and no AND, OR or strict call is decided by a constant; no NOT turns an
  // operator into its negator, no boolean constant is compared; no call is expanded in place,
  // rewritten by a planner support function or given default arguments; no cast to a domain
  // prepares the domain's checks; and no column is a virtual generated one.
  const unchanged = (root: Value, relation: number | null): boolean => {
    const reads = (value: Value): boolean => {
      for (const node of nodes(value))
        if (node.kind === 'VAR' || node.kind === 'COERCETODOMAINVALUE') return true
      return false
    }
    const plain = (id: number | null): boolean => {
      const routine = id === null ? undefined : routines.get(id)
      return routine !== undefined && !routine.sql && !routine.support
    }
    for (const node of nodes(root)) {
      switch (node.kind) {
        case 'VAR':
          if (
            relation === null ||
            scalar(node, 'varlevelsup') !== '0' ||
            virtual.has(`${relation}:${scalar(node, 'varattno')}`)
          )
            return false
          continue
        case 'COERCETODOMAINVALUE':
          if (relation !== null) return false
          continue
        case 'CONST':
          if (scalar(node, 'constisnull') !== 'false' || scalar(node, 'consttype') === '16')
            return false
          continue
        case 'FUNCEXPR': {
          const id = oid(node, 'funcid')
          const args = node.fields['args']?.[0]
          if (
            !plain(id) ||
            !Array.isArray(args) ||
            args.length !== routines.get(id!)!.nargs ||
            !reads(node)
          )
            return false
          continue
        }
        case 'OPEXPR':
        case 'SCALARARRAYOPEXPR': {
          const opno = oid(node, 'opno')
          const code = oid(node, 'opfuncid') ?? (opno === null ? null : operators.get(opno)?.code)
          if (!plain(code ?? null) || !reads(node)) return false
          continue
        }
        case 'BOOLEXPR':
          if (scalar(node, 'boolop') === 'not' || !reads(node)) return false
          continue
        case 'RELABELTYPE':
        case 'COERCEVIAIO':
        case 'NULLTEST':
        case 'BOOLEANTEST':
          if (!reads(node)) return false
          continue
        default:
          return false
      }
    }
    return true
  }

  // The calls of an unchanged tree in the order ExecInitExpr checks them: each before its
  // arguments.
  const ordered = (root: Value): ExecuteRequirement[] => {
    const found: ExecuteRequirement[] = []
    for (const node of nodes(root)) {
      const id =
        node.kind === 'FUNCEXPR'
          ? oid(node, 'funcid')
          : callNodes.has(node.kind)
            ? (oid(node, 'opfuncid') ?? operators.get(oid(node, 'opno') ?? 0)?.code ?? null)
            : null
      if (id !== null && restricted.has(id)) found.push(requirement(id, null))
    }
    return found
  }

  return checks.map((check, index) => {
    const root = parsed[index]
    if (check.tree === null) return undefined
    // A tree not read here may call any of them.
    if (root === null || root === undefined)
      return {
        ordered: false,
        functions: [...restricted.keys()].map((id) => requirement(id, null)),
      }
    if (unchanged(root, check.relation)) {
      const functions = ordered(root)
      return functions.length ? { ordered: true, functions } : undefined
    }
    const functions = reached(root, check.relation)
    return functions.length ? { ordered: false, functions } : undefined
  })
}

// What ExecPartitionCheck asks for each partitioned table's bound operators when a row is written
// directly to a child partition: for list and range, the comparison operators (=, <, >=) in each
// partition key's operator family; for hash, pg_catalog.satisfies_hash_partition. Returns an empty
// map when PUBLIC holds EXECUTE on every relevant function.
export async function readPartitionBoundExecutions(
  pg: PGlite,
  relations: readonly number[],
): Promise<Map<number, CheckExecution>> {
  const result = new Map<number, CheckExecution>()
  if (relations.length === 0) return result
  const rows = (
    await pg.query<{
      relation: number
      schema: string
      name: string
      identity_args: string[] | null
      granted: string[]
      refused: string[]
      database_owner: boolean
    }>(
      `WITH bound_procs AS (
         SELECT DISTINCT pt.partrelid AS relation, o.oprcode::oid AS proc_oid
         FROM pg_catalog.pg_partitioned_table pt
         CROSS JOIN LATERAL unnest(pt.partclass) AS opc(oid)
         JOIN pg_catalog.pg_opclass oc ON oc.oid = opc.oid
         JOIN pg_catalog.pg_amop amop
           ON amop.amopfamily = oc.opcfamily
          AND ((pt.partstrat = 'l' AND amop.amopstrategy = 3)
            OR (pt.partstrat = 'r' AND amop.amopstrategy IN (1, 3, 4)))
         JOIN pg_catalog.pg_operator o ON o.oid = amop.amopopr
         WHERE pt.partrelid = ANY($1::oid[]) AND pt.partstrat IN ('l', 'r')
         UNION
         SELECT DISTINCT pt.partrelid AS relation, p.oid AS proc_oid
         FROM pg_catalog.pg_partitioned_table pt
         JOIN pg_catalog.pg_proc p ON p.proname = 'satisfies_hash_partition'
         JOIN pg_catalog.pg_namespace pn ON pn.oid = p.pronamespace AND pn.nspname = 'pg_catalog'
         WHERE pt.partrelid = ANY($1::oid[]) AND pt.partstrat = 'h'
       )
       SELECT bp.relation::int8 AS relation, n.nspname::text AS schema, p.proname::text AS name,
         (SELECT array_agg(${catalogIdentifierSql('itn.nspname')} || '.' || ${catalogIdentifierSql('it.typname')} ORDER BY u.ord)
            FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, ord)
            JOIN pg_catalog.pg_type it ON it.oid = u.t
            JOIN pg_catalog.pg_namespace itn ON itn.oid = it.typnamespace) AS identity_args,
         ARRAY(SELECT r.rolname::text FROM pg_catalog.pg_roles r
               WHERE pg_catalog.has_function_privilege(r.oid, p.oid, 'EXECUTE') ORDER BY 1) AS granted,
         ARRAY(SELECT r.rolname::text FROM pg_catalog.pg_roles r
               WHERE NOT pg_catalog.has_function_privilege(r.oid, p.oid, 'EXECUTE') ORDER BY 1) AS refused,
         pg_catalog.has_function_privilege('pg_database_owner', p.oid, 'EXECUTE') AS database_owner
       FROM bound_procs bp
       JOIN pg_catalog.pg_proc p ON p.oid = bp.proc_oid
       JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
       WHERE NOT pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE')
       ORDER BY bp.relation, p.oid`,
      [relations],
    )
  ).rows
  for (const row of rows) {
    const relation = Number(row.relation)
    const entry = result.get(relation) ?? { ordered: false, functions: [] }
    ;(entry.functions as ExecuteRequirement[]).push({
      function: row.name,
      identity: `function:${JSON.stringify([row.schema, row.name])}(${(row.identity_args ?? []).join(',')})`,
      granted: row.granted,
      refused: row.refused,
      databaseOwner: row.database_owner,
      runsAs: null,
    })
    result.set(relation, entry)
  }
  return result
}

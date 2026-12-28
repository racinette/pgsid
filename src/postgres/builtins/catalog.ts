import type { PGlite } from '@electric-sql/pglite'
import type { BuiltinFunctionSignature, BuiltinOperatorSignature } from '../../catalog/types.js' // espalier-debt: import_against_direction (the signatures of builtins are declared with the snapshot; they are facts of the server)
import { assertUniqueRustCallableNames, rustCallableName } from './rust-name.js'
import { readRangeTypes, type RangeTypeMetadata } from '../range-types.js'
import { withRolledBackProbe } from '../rolled-back-probe.js'

export interface CallableMetadata {
  kind: 'function' | 'aggregate' | 'window' | 'operator'
  schema: string
  name: string
  args: readonly string[]
  result: string
  strict: boolean
  volatility: 'i' | 's' | 'v'
  returnsSet: boolean
}

export interface FunctionMetadata extends CallableMetadata {
  kind: 'function' | 'aggregate' | 'window'
  rustName: string
  sqlBody?: true
  // pg_proc.prosupport: the planner support function, absent for none.
  plannerSupport?: string
  cost: number
  variadic: string | null
  numArgDefaults: number
  defaultArguments?: string
  aggKind: 'n' | 'o' | 'h' | null
  numDirectArgs: number | null
  // An aggregate's pg_aggregate row: how its state starts, advances and ends.
  aggregate?: AggregateSupport
}

export interface AggregateSupport {
  transition: string
  transitionType: string
  initialValue: string | null
  final: string | null
  finalExtra: boolean
}

export interface OperatorMetadata extends CallableMetadata {
  kind: 'operator'
  left: string | null
  right: string | null
  implementation: string
  negator: string | null
  canHash: boolean
  canMerge: boolean
}

export interface BuiltinCatalog {
  serverVersion: number
  functions: { metadata: FunctionMetadata; signature: BuiltinFunctionSignature }[]
  operators: { metadata: OperatorMetadata; signature: BuiltinOperatorSignature }[]
  casts: BuiltinCastMetadata[]
  types: BuiltinTypeResolution[]
  btreeComparisons: BuiltinBtreeComparison[]
  hashComparisons: BuiltinHashComparison[]
  sqlFunctions: BuiltinSqlFunction[]
  typeIO: BuiltinTypeIO[]
  rangeTypes: RangeTypeMetadata[]
}

export interface BuiltinTypeIO {
  identity: string
  input: string | null
  output: string | null
  send: string | null
  receive: string | null
  // pg_type.typmodin: the function typenameTypeMod calls on a type modifier, null for a type that
  // takes none.
  modifierInput: string | null
}

export interface BuiltinBtreeComparison {
  operator: string
  family: string
  strategy: 1 | 2 | 3 | 4 | 5
  comparator: string | null
}

// A hash operator family's equality row with the family's support function 1 at the operator's
// left input type and at its right input type; either is null where the family has none.
export interface BuiltinHashComparison {
  operator: string
  family: string
  leftHash: string | null
  rightHash: string | null
}

// A routine written in SQL: its stored source (empty when the body is stored parsed), the
// definition PostgreSQL renders for it, and the pg_proc columns the planner reads before it will
// expand a call in place.
export interface BuiltinSqlFunction {
  identity: string
  source: string
  definition: string
  securityDefiner: boolean
  config: readonly string[] | null
}

export interface BuiltinTypeResolution {
  identity: string
  // The type's OID, which the catalog fixes for a built-in type and binary output writes.
  oid: number
  category: string
  preferred: boolean
  // typlen and typalign: how a value is stored, an array's elements each at the next multiple of
  // the alignment's bytes.
  length: number
  alignment: 'c' | 's' | 'i' | 'd'
  // typsubscript: the function that analyses a subscript of the type, null where it takes none.
  subscript: string | null
}

export interface BuiltinCastMetadata {
  source: string
  target: string
  implementation: string | null
  context: 'i' | 'a' | 'e'
  method: 'f' | 'b' | 'i'
}

const typeIdentity = `SELECT quote_ident(n.nspname) || '.' || quote_ident(t.typname)
  FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.oid =`

export function callableIdentity(metadata: FunctionMetadata | OperatorMetadata): string {
  const name = JSON.stringify([metadata.schema, metadata.name])
  if (metadata.kind === 'operator') {
    return `${metadata.kind}:${name}(${metadata.left ?? ''},${metadata.right ?? ''})`
  }
  return `${metadata.kind}:${name}(${metadata.args.join(',')})`
}

async function finishCatalogReads<T extends readonly unknown[] | []>(
  reads: T,
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  try {
    return await Promise.all(reads)
  } catch (error) {
    await Promise.allSettled(reads)
    throw error
  }
}

export async function readBuiltinCatalog(pg: PGlite): Promise<BuiltinCatalog> {
  const [version, functions, operators, casts, types, btree, hash, typeIO, rangeTypes] =
    await finishCatalogReads([
      pg.query<{ server_version_num: string }>('SHOW server_version_num'),
      pg.query<{
        schema: string
        name: string
        args: string[] | null
        canonical_args: string[] | null
        returns: string
        result: string
        strict: boolean
        volatility: 'i' | 's' | 'v'
        kind: 'f' | 'a' | 'w'
        language: string
        returns_set: boolean
        cost: number
        variadic: string | null
        canonical_variadic: string | null
        num_arg_defaults: number
        argument_defaults: string | null
        agg_kind: 'n' | 'o' | 'h' | null
        num_direct_args: number | null
        transition_schema: string | null
        transition_name: string | null
        transition_args: string[] | null
        transition_type: string | null
        initial_value: string | null
        final_schema: string | null
        final_name: string | null
        final_args: string[] | null
        final_extra: boolean | null
        support_schema: string | null
        support_name: string | null
        support_args: string[] | null
      }>(`SELECT n.nspname AS schema, p.proname AS name,
      (SELECT array_agg(format_type(t, null) ORDER BY o)
        FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, o)) AS args,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY o)
        FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, o)) AS canonical_args,
      format_type(p.prorettype, null) AS returns,
      (${typeIdentity} p.prorettype) AS result,
      p.proisstrict AS strict, p.provolatile AS volatility, p.prokind AS kind,
      l.lanname AS language,
      p.proretset AS returns_set, p.procost AS cost,
      CASE WHEN p.provariadic <> 0 THEN format_type(p.provariadic, null) END AS variadic,
      (${typeIdentity} p.provariadic) AS canonical_variadic,
      p.pronargdefaults::int AS num_arg_defaults,
      pg_get_expr(p.proargdefaults, 0) AS argument_defaults,
      a.aggkind AS agg_kind, a.aggnumdirectargs::int AS num_direct_args,
      tn.nspname AS transition_schema, tp.proname AS transition_name,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY o)
        FROM unnest(tp.proargtypes) WITH ORDINALITY AS u(t, o)) AS transition_args,
      (${typeIdentity} a.aggtranstype) AS transition_type, a.agginitval AS initial_value,
      fn.nspname AS final_schema, fp.proname AS final_name,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY o)
        FROM unnest(fp.proargtypes) WITH ORDINALITY AS u(t, o)) AS final_args,
      a.aggfinalextra AS final_extra,
      sn.nspname AS support_schema, sp.proname AS support_name,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY o)
        FROM unnest(sp.proargtypes) WITH ORDINALITY AS u(t, o)) AS support_args
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_language l ON l.oid = p.prolang
      LEFT JOIN pg_proc sp ON sp.oid = p.prosupport
      LEFT JOIN pg_namespace sn ON sn.oid = sp.pronamespace
      LEFT JOIN pg_aggregate a ON a.aggfnoid = p.oid
      LEFT JOIN pg_proc tp ON tp.oid = a.aggtransfn
      LEFT JOIN pg_namespace tn ON tn.oid = tp.pronamespace
      LEFT JOIN pg_proc fp ON fp.oid = a.aggfinalfn
      LEFT JOIN pg_namespace fn ON fn.oid = fp.pronamespace
      WHERE n.nspname = 'pg_catalog' AND p.prokind IN ('f', 'a', 'w')
      ORDER BY p.proname, 3`),
      pg.query<{
        schema: string
        name: string
        left_type: string | null
        right_type: string | null
        left: string | null
        right: string | null
        returns: string
        result: string
        strict: boolean
        volatility: 'i' | 's' | 'v'
        returns_set: boolean
        implementation_schema: string
        implementation_name: string
        implementation_args: string[] | null
        negator_schema: string | null
        negator_name: string | null
        negator_left: string | null
        negator_right: string | null
        can_hash: boolean
        can_merge: boolean
      }>(`SELECT n.nspname AS schema, o.oprname AS name,
      CASE WHEN o.oprleft <> 0 THEN format_type(o.oprleft, null) END AS left_type,
      CASE WHEN o.oprright <> 0 THEN format_type(o.oprright, null) END AS right_type,
      (${typeIdentity} o.oprleft) AS left,
      (${typeIdentity} o.oprright) AS right,
      format_type(o.oprresult, null) AS returns,
      (${typeIdentity} o.oprresult) AS result,
      p.proisstrict AS strict, p.provolatile AS volatility, p.proretset AS returns_set,
      pn.nspname AS implementation_schema, p.proname AS implementation_name,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY o)
        FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, o)) AS implementation_args,
      gn.nspname AS negator_schema, g.oprname AS negator_name,
      (${typeIdentity} g.oprleft) AS negator_left, (${typeIdentity} g.oprright) AS negator_right,
      o.oprcanhash AS can_hash, o.oprcanmerge AS can_merge
      FROM pg_operator o JOIN pg_proc p ON p.oid = o.oprcode
      JOIN pg_namespace n ON n.oid = o.oprnamespace
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      LEFT JOIN pg_operator g ON g.oid = o.oprnegate
      LEFT JOIN pg_namespace gn ON gn.oid = g.oprnamespace
      WHERE n.nspname = 'pg_catalog' ORDER BY o.oprname, 3, 4`),
      pg.query<{
        source: string
        target: string
        implementation_schema: string | null
        implementation_name: string | null
        implementation_args: string[] | null
        context: 'i' | 'a' | 'e'
        method: 'f' | 'b' | 'i'
      }>(`SELECT (${typeIdentity} c.castsource) AS source,
      (${typeIdentity} c.casttarget) AS target,
      pn.nspname AS implementation_schema, p.proname AS implementation_name,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY o)
        FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, o)) AS implementation_args,
      c.castcontext AS context, c.castmethod AS method
      FROM pg_cast c JOIN pg_type s ON s.oid = c.castsource
      JOIN pg_namespace sn ON sn.oid = s.typnamespace
      JOIN pg_type t ON t.oid = c.casttarget
      JOIN pg_namespace tn ON tn.oid = t.typnamespace
      LEFT JOIN pg_proc p ON p.oid = c.castfunc
      LEFT JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE sn.nspname = 'pg_catalog' AND tn.nspname = 'pg_catalog'
      ORDER BY 1, 2`),
      pg.query<BuiltinTypeResolution>(`SELECT quote_ident(n.nspname) || '.' || quote_ident(t.typname) AS identity,
      t.oid::integer AS oid, t.typcategory AS category, t.typispreferred AS preferred,
      t.typlen::integer AS length, t.typalign AS alignment,
      (SELECT p.proname FROM pg_proc p WHERE p.oid = t.typsubscript) AS subscript
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'pg_catalog' ORDER BY 1`),
      pg.query<BtreeComparisonRow>(
        btreeComparisonQuery(`onsp.nspname = 'pg_catalog' AND fnsp.nspname = 'pg_catalog'
        AND (p.oid IS NULL OR pnsp.nspname = 'pg_catalog')`),
      ),
      pg.query<HashComparisonRow>(
        hashComparisonQuery(`onsp.nspname = 'pg_catalog' AND fnsp.nspname = 'pg_catalog'`),
      ),
      pg.query<{
        identity: string
        input_schema: string | null
        input_name: string | null
        input_args: string[] | null
        output_schema: string | null
        output_name: string | null
        output_args: string[] | null
        send_schema: string | null
        send_name: string | null
        send_args: string[] | null
        receive_schema: string | null
        receive_name: string | null
        receive_args: string[] | null
        modifier_input_schema: string | null
        modifier_input_name: string | null
        modifier_input_args: string[] | null
      }>(`SELECT quote_ident(n.nspname) || '.' || quote_ident(t.typname) AS identity,
      ins.nspname AS input_schema, ip.proname AS input_name,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY u.ord)
        FROM unnest(ip.proargtypes) WITH ORDINALITY u(t, ord)) AS input_args,
      outs.nspname AS output_schema, op.proname AS output_name,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY u.ord)
        FROM unnest(op.proargtypes) WITH ORDINALITY u(t, ord)) AS output_args,
      sends.nspname AS send_schema, sp.proname AS send_name,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY u.ord)
        FROM unnest(sp.proargtypes) WITH ORDINALITY u(t, ord)) AS send_args,
      receives.nspname AS receive_schema, rp.proname AS receive_name,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY u.ord)
        FROM unnest(rp.proargtypes) WITH ORDINALITY u(t, ord)) AS receive_args,
      modifiers.nspname AS modifier_input_schema, mp.proname AS modifier_input_name,
      (SELECT array_agg((${typeIdentity} u.t) ORDER BY u.ord)
        FROM unnest(mp.proargtypes) WITH ORDINALITY u(t, ord)) AS modifier_input_args
      FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      LEFT JOIN pg_proc ip ON ip.oid = t.typinput
      LEFT JOIN pg_namespace ins ON ins.oid = ip.pronamespace
      LEFT JOIN pg_proc op ON op.oid = t.typoutput
      LEFT JOIN pg_namespace outs ON outs.oid = op.pronamespace
      LEFT JOIN pg_proc sp ON sp.oid = t.typsend
      LEFT JOIN pg_namespace sends ON sends.oid = sp.pronamespace
      LEFT JOIN pg_proc rp ON rp.oid = t.typreceive
      LEFT JOIN pg_namespace receives ON receives.oid = rp.pronamespace
      LEFT JOIN pg_proc mp ON mp.oid = t.typmodin
      LEFT JOIN pg_namespace modifiers ON modifiers.oid = mp.pronamespace
      WHERE n.nspname = 'pg_catalog' ORDER BY 1`),
      readRangeTypes(pg, 'pg_catalog'),
    ])
  assertUniqueRustCallableNames([
    ...functions.rows.map((row) => ({
      schema: row.schema,
      name: row.name,
      args: row.canonical_args ?? [],
    })),
    ...operators.rows.map((row) => ({
      schema: row.implementation_schema,
      name: row.implementation_name,
      args: row.implementation_args ?? [],
    })),
  ])
  const functionsByIdentity = new Set(
    functions.rows
      .filter((row) => row.kind === 'f')
      .map(
        (row) =>
          `function:${JSON.stringify([row.schema, row.name])}(${(row.canonical_args ?? []).join(',')})`,
      ),
  )
  for (const row of operators.rows) {
    const identity = `function:${JSON.stringify([row.implementation_schema, row.implementation_name])}(${(row.implementation_args ?? []).join(',')})`
    if (!functionsByIdentity.has(identity))
      throw new Error(`Operator implementation is absent from the function inventory: ${identity}`)
  }
  return {
    serverVersion: Number(version.rows[0]!.server_version_num),
    types: types.rows,
    rangeTypes,
    typeIO: typeIO.rows.map((row) => ({
      identity: row.identity,
      input:
        row.input_name === null
          ? null
          : `function:${JSON.stringify([row.input_schema, row.input_name])}(${(row.input_args ?? []).join(',')})`,
      output:
        row.output_name === null
          ? null
          : `function:${JSON.stringify([row.output_schema, row.output_name])}(${(row.output_args ?? []).join(',')})`,
      send:
        row.send_name === null
          ? null
          : `function:${JSON.stringify([row.send_schema, row.send_name])}(${(row.send_args ?? []).join(',')})`,
      receive:
        row.receive_name === null
          ? null
          : `function:${JSON.stringify([row.receive_schema, row.receive_name])}(${(row.receive_args ?? []).join(',')})`,
      modifierInput:
        row.modifier_input_name === null
          ? null
          : `function:${JSON.stringify([row.modifier_input_schema, row.modifier_input_name])}(${(row.modifier_input_args ?? []).join(',')})`,
    })),
    btreeComparisons: btree.rows.map(btreeComparison),
    hashComparisons: hash.rows.map(hashComparison),
    sqlFunctions: await readSqlFunctions(pg),
    casts: casts.rows.map((row) => ({
      source: row.source,
      target: row.target,
      implementation:
        row.implementation_name === null
          ? null
          : `function:${JSON.stringify([row.implementation_schema, row.implementation_name])}(${(row.implementation_args ?? []).join(',')})`,
      context: row.context,
      method: row.method,
    })),
    functions: functions.rows.map((r) => ({
      metadata: {
        kind: r.kind === 'f' ? 'function' : r.kind === 'a' ? 'aggregate' : 'window',
        schema: r.schema,
        name: r.name,
        rustName: rustCallableName({
          schema: r.schema,
          name: r.name,
          args: r.canonical_args ?? [],
        }),
        args: r.canonical_args ?? [],
        result: r.result,
        strict: r.strict,
        ...(r.language === 'sql' ? { sqlBody: true as const } : {}),
        ...(r.support_name !== null
          ? { plannerSupport: functionIdentity(r.support_schema!, r.support_name, r.support_args) }
          : {}),
        volatility: r.volatility,
        returnsSet: r.returns_set,
        cost: r.cost,
        variadic: r.canonical_variadic,
        numArgDefaults: r.num_arg_defaults,
        ...(r.argument_defaults === null ? {} : { defaultArguments: r.argument_defaults }),
        aggKind: r.agg_kind,
        numDirectArgs: r.num_direct_args,
        ...(r.transition_schema !== null && r.transition_name !== null && r.transition_type !== null
          ? {
              aggregate: {
                transition: `function:${JSON.stringify([r.transition_schema, r.transition_name])}(${(r.transition_args ?? []).join(',')})`,
                transitionType: r.transition_type,
                initialValue: r.initial_value,
                final:
                  r.final_schema !== null && r.final_name !== null
                    ? `function:${JSON.stringify([r.final_schema, r.final_name])}(${(r.final_args ?? []).join(',')})`
                    : null,
                finalExtra: r.final_extra === true,
              },
            }
          : {}),
      },
      signature: {
        name: r.name,
        args: r.args ?? [],
        returns: r.returns,
        strict: r.strict,
        kind: r.kind,
        aggKind: r.agg_kind,
        numDirectArgs: r.num_direct_args,
        variadic: r.variadic,
        numArgDefaults: r.num_arg_defaults,
      },
    })),
    operators: operators.rows.map((r) => ({
      metadata: {
        kind: 'operator',
        schema: r.schema,
        name: r.name,
        implementation: `function:${JSON.stringify([r.implementation_schema, r.implementation_name])}(${(r.implementation_args ?? []).join(',')})`,
        args: [r.left, r.right].filter((t): t is string => t !== null),
        left: r.left,
        right: r.right,
        result: r.result,
        strict: r.strict,
        volatility: r.volatility,
        returnsSet: r.returns_set,
        negator:
          r.negator_name === null
            ? null
            : `operator:${JSON.stringify([r.negator_schema, r.negator_name])}(${r.negator_left ?? ''},${r.negator_right ?? ''})`,
        canHash: r.can_hash,
        canMerge: r.can_merge,
      },
      signature: {
        name: r.name,
        leftType: r.left_type,
        rightType: r.right_type,
        returns: r.returns,
        strict: r.strict,
      },
    })),
  }
}

const functionIdentity = (schema: string, name: string, args: readonly string[] | null): string =>
  `function:${JSON.stringify([schema, name])}(${(args ?? []).join(',')})`

const argumentIdentities = (
  oids: string,
) => `(SELECT array_agg((${typeIdentity} u.t) ORDER BY u.ord)
        FROM unnest(${oids}) WITH ORDINALITY u(t, ord))`

export type BtreeComparisonRow = {
  operator_schema: string
  operator_name: string
  left: string
  right: string
  family: string
  strategy: 1 | 2 | 3 | 4 | 5
  comparator_schema: string | null
  comparator_name: string | null
  comparator_args: string[] | null
}

// Every B-tree row of the operators and families `where` selects, over the aliases `onsp` (the
// operator's schema), `fnsp` (the family's schema) and `p`/`pnsp` (the comparator and its schema).
export function btreeComparisonQuery(where: string): string {
  return `SELECT onsp.nspname AS operator_schema, o.oprname AS operator_name,
      (${typeIdentity} o.oprleft) AS left, (${typeIdentity} o.oprright) AS right,
      quote_ident(fnsp.nspname) || '.' || quote_ident(f.opfname) AS family,
      a.amopstrategy::int AS strategy,
      pnsp.nspname AS comparator_schema, p.proname AS comparator_name,
      ${argumentIdentities('p.proargtypes')} AS comparator_args
      FROM pg_amop a JOIN pg_am am ON am.oid = a.amopmethod AND am.amname = 'btree'
      JOIN pg_opfamily f ON f.oid = a.amopfamily
      JOIN pg_namespace fnsp ON fnsp.oid = f.opfnamespace
      JOIN pg_operator o ON o.oid = a.amopopr
      JOIN pg_namespace onsp ON onsp.oid = o.oprnamespace
      LEFT JOIN pg_amproc ap ON ap.amprocfamily = f.oid AND ap.amproclefttype = a.amoplefttype
        AND ap.amprocrighttype = a.amoprighttype AND ap.amprocnum = 1
      LEFT JOIN pg_proc p ON p.oid = ap.amproc
      LEFT JOIN pg_namespace pnsp ON pnsp.oid = p.pronamespace
      WHERE ${where}
      ORDER BY 1, 2, 3, 4, 5, 6`
}

export function btreeComparison(row: BtreeComparisonRow): BuiltinBtreeComparison {
  return {
    operator: `operator:${JSON.stringify([row.operator_schema, row.operator_name])}(${row.left},${row.right})`,
    family: row.family,
    strategy: row.strategy,
    comparator:
      row.comparator_name === null
        ? null
        : functionIdentity(row.comparator_schema!, row.comparator_name, row.comparator_args),
  }
}

export type HashComparisonRow = {
  operator_schema: string
  operator_name: string
  left: string | null
  right: string | null
  family: string
  left_hash_schema: string | null
  left_hash_name: string | null
  left_hash_args: string[] | null
  right_hash_schema: string | null
  right_hash_name: string | null
  right_hash_args: string[] | null
}

// Every hash-family equality row (strategy 1) of the operators and families `where` selects, over
// the aliases `onsp` and `fnsp`. Each side's support function is the family's function 1
// registered for that side's type paired with itself.
export function hashComparisonQuery(where: string): string {
  return `SELECT onsp.nspname AS operator_schema, o.oprname AS operator_name,
      (${typeIdentity} o.oprleft) AS left, (${typeIdentity} o.oprright) AS right,
      quote_ident(fnsp.nspname) || '.' || quote_ident(f.opfname) AS family,
      lnsp.nspname AS left_hash_schema, lp.proname AS left_hash_name,
      ${argumentIdentities('lp.proargtypes')} AS left_hash_args,
      rnsp.nspname AS right_hash_schema, rp.proname AS right_hash_name,
      ${argumentIdentities('rp.proargtypes')} AS right_hash_args
      FROM pg_amop a JOIN pg_am am ON am.oid = a.amopmethod AND am.amname = 'hash'
      JOIN pg_opfamily f ON f.oid = a.amopfamily
      JOIN pg_namespace fnsp ON fnsp.oid = f.opfnamespace
      JOIN pg_operator o ON o.oid = a.amopopr
      JOIN pg_namespace onsp ON onsp.oid = o.oprnamespace
      LEFT JOIN pg_amproc la ON la.amprocfamily = f.oid AND la.amproclefttype = a.amoplefttype
        AND la.amprocrighttype = a.amoplefttype AND la.amprocnum = 1
      LEFT JOIN pg_proc lp ON lp.oid = la.amproc
      LEFT JOIN pg_namespace lnsp ON lnsp.oid = lp.pronamespace
      LEFT JOIN pg_amproc ra ON ra.amprocfamily = f.oid AND ra.amproclefttype = a.amoprighttype
        AND ra.amprocrighttype = a.amoprighttype AND ra.amprocnum = 1
      LEFT JOIN pg_proc rp ON rp.oid = ra.amproc
      LEFT JOIN pg_namespace rnsp ON rnsp.oid = rp.pronamespace
      WHERE a.amopstrategy = 1 AND ${where}
      ORDER BY 1, 2, 3, 4, 5`
}

export function hashComparison(row: HashComparisonRow): BuiltinHashComparison {
  return {
    operator: `operator:${JSON.stringify([row.operator_schema, row.operator_name])}(${row.left ?? ''},${row.right ?? ''})`,
    family: row.family,
    leftHash:
      row.left_hash_name === null
        ? null
        : functionIdentity(row.left_hash_schema!, row.left_hash_name, row.left_hash_args),
    rightHash:
      row.right_hash_name === null
        ? null
        : functionIdentity(row.right_hash_schema!, row.right_hash_name, row.right_hash_args),
  }
}

// A B-tree operator class: its family, the type it is registered with, and the in_range support
// functions (number 3) its family registers for that type, by the offset type each takes, in the
// order of that type's OID, which is the order a catalog cache list of them holds.
export interface BuiltinBtreeInRange {
  opclass: string
  family: string
  input: string
  inRange: readonly { right: string; rightName: readonly [string, string]; support: string }[]
}

export async function readBtreeInRange(pg: Pick<PGlite, 'query'>): Promise<BuiltinBtreeInRange[]> {
  const rows = await pg.query<{
    opclass: string
    family: string
    input: string
    in_range: {
      right: string
      right_schema: string
      right_name: string
      schema: string
      name: string
      args: string[]
    }[]
  }>(
    `SELECT quote_ident(n.nspname) || '.' || quote_ident(c.opcname) AS opclass,
      quote_ident(fn.nspname) || '.' || quote_ident(f.opfname) AS family,
      (${typeIdentity} c.opcintype) AS input,
      coalesce((SELECT json_agg(json_build_object(
          'right', (${typeIdentity} ap.amprocrighttype),
          'right_schema', (SELECT rn.nspname FROM pg_type r JOIN pg_namespace rn
            ON rn.oid = r.typnamespace WHERE r.oid = ap.amprocrighttype),
          'right_name', (SELECT r.typname FROM pg_type r WHERE r.oid = ap.amprocrighttype),
          'schema', pn.nspname, 'name', p.proname,
          'args', ${argumentIdentities('p.proargtypes')})
          ORDER BY ap.amprocrighttype)
        FROM pg_amproc ap JOIN pg_proc p ON p.oid = ap.amproc
        JOIN pg_namespace pn ON pn.oid = p.pronamespace
        WHERE ap.amprocfamily = c.opcfamily AND ap.amproclefttype = c.opcintype
          AND ap.amprocnum = 3), '[]') AS in_range
      FROM pg_opclass c JOIN pg_am am ON am.oid = c.opcmethod AND am.amname = 'btree'
      JOIN pg_namespace n ON n.oid = c.opcnamespace
      JOIN pg_opfamily f ON f.oid = c.opcfamily
      JOIN pg_namespace fn ON fn.oid = f.opfnamespace
      WHERE n.nspname = 'pg_catalog'
      ORDER BY 1`,
  )
  return rows.rows.map((row) => ({
    opclass: row.opclass,
    family: row.family,
    input: row.input,
    inRange: row.in_range.map((entry) => ({
      right: entry.right,
      rightName: [entry.right_schema, entry.right_name] as const,
      support: functionIdentity(entry.schema, entry.name, entry.args),
    })),
  }))
}

// The definition is rendered under an empty search path, which qualifies every name outside
// pg_catalog, so that it reads back the same whatever path the session had.
async function readSqlFunctions(pg: PGlite): Promise<BuiltinSqlFunction[]> {
  type Row = {
    schema: string
    name: string
    args: string[] | null
    source: string
    definition: string
    security_definer: boolean
    config: string[] | null
  }
  let rows: Row[] = []
  await withRolledBackProbe(pg, async (tx) => {
    await tx.query(`SELECT set_config('search_path', '', true)`)
    rows = (
      await tx.query<Row>(`SELECT n.nspname AS schema, p.proname AS name,
      ${argumentIdentities('p.proargtypes')} AS args,
      p.prosrc AS source,
      pg_get_functiondef(p.oid) AS definition,
      p.prosecdef AS security_definer, p.proconfig AS config
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_language l ON l.oid = p.prolang
      WHERE l.lanname = 'sql' AND n.nspname = 'pg_catalog'
      ORDER BY p.proname, 3`)
    ).rows
  })
  return rows.map((row) => ({
    identity: functionIdentity(row.schema, row.name, row.args),
    source: row.source,
    definition: row.definition,
    securityDefiner: row.security_definer,
    config: row.config,
  }))
}

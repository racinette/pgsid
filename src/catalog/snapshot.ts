import { readStoredRowFunctions } from './stored-row-functions.js'
import { readCheckPlanning } from './check-planning.js'
import type { StoredRowExpressionInput } from './stored-row-expressions.js'
import { tsqueryContainerTypes } from './tsquery-container-constants.js'
import { tsqueryConstantTypes } from './tsquery-constant-storage.js'
import { arrayStorageContainerTypes } from './array-constant-storage.js'
import { storageRowIdentities } from './container-constant-storage.js'
import { tsvectorConstantTypes } from './tsvector-container-constants.js'
import { readConstantStorageTypes } from '../postgres/constant-storage-types.js'
import { readCatalogRangeTypes } from '../postgres/range-types.js'
import { xmlStorageContainerTypes } from './xml-container-constants.js'
import { readCatalogCompositeTypes } from '../postgres/composite-types.js'
import {
  catalogIdentifierSql,
  collationByCodePointSql,
  collationCtypeSql,
  collationOrderSql,
} from '../postgres/catalog-identities.js'
import {
  captureDomainCoercionContext,
  captureRowCoercionContext,
  captureArrayConstructorContext,
  captureArrayConstantContext,
  captureArrayDefaultContexts,
  captureTsvectorConstantContext,
  captureTsqueryConstantContext,
  captureTsqueryDefaultContexts,
  captureTsvectorDefaultContexts,
  captureXmlConstantContext,
  type DomainCoercionIdentity,
} from './coercion-context.js'
import { captureMoneyLiterals } from './money-literals.js'
import {
  btreeComparison,
  btreeComparisonQuery,
  hashComparison,
  hashComparisonQuery,
  readBuiltinCatalog,
  type BtreeComparisonRow,
  type BuiltinCatalog,
  type HashComparisonRow,
} from '../postgres/builtins/catalog.js'
import {
  builtinCatalogFingerprint,
  readPrebuiltBuiltinCatalog,
} from '../postgres/builtins/prebuilt-catalog.js'
import type { PGlite } from '@electric-sql/pglite'
import { parseSql } from '../ast.js'
import { admittedDimensions } from './array-dimensions.js'
import type {
  NotedFacts,
  BuiltinSignature,
  ImplicitCastInfo,
  BuiltinCast,
  CatalogSnapshot,
  CollationName,
  LocaleCollation,
  ColumnInfo,
  CompositeTypeInfo,
  CompositeTypeAttrInfo,
  ConstraintInfo,
  ConstraintType,
  DomainInfo,
  EnumInfo,
  ExtensionInfo,
  ExternalTypeInfo,
  FunctionArgInfo,
  FunctionInfo,
  ArgMode,
  IndexInfo,
  PartitionBoundInfo,
  PartitionKeyInfo,
  NamespaceUsage,
  SchemaInfo,
  SequenceInfo,
  TableInfo,
  ViewInfo,
  StoredTsvectorConstantContext,
  StoredTsqueryConstantContext,
  StoredArrayConstantContext,
  Volatility,
  WriteRewriteInfo,
} from './types.js'
import {
  ALWAYS_NOT_NULL_BUILTINS,
  FIRST_ARG_BUILTINS,
  STRICT_TOTAL_BUILTINS,
  STRICT_TOTAL_BUILTIN_SIGNATURES,
  SWEPT_TOTAL_SIGNATURES,
  NON_NULL_OVER_NONEMPTY_AGGREGATES,
  NEVER_NULL_WINDOW_SIGNATURES,
  STRICT_TOTAL_WINDOW_SIGNATURES,
} from '../query/nullability-walk.js' // espalier-debt: import_against_direction (the snapshot captures the functions these tables make claims about; the tables could lie below the walk)
import { TOTAL_OPERATORS, STRICT_OPERATORS, TOTAL_OPERATOR_SIGNATURES } from '../query/operators.js' // espalier-debt: import_against_direction (the snapshot captures the operators these tables make claims about; the tables could lie below the walk)

// ---------------------------------------------------------------------------
// The names the engine's curated tables make claims about — the scope of the
// two signature captures below. Imported from
// the tables themselves so the scope cannot drift from the claims. The
// import direction (catalog ← query) carries no cycle: nothing under
// src/query imports this module, and the walk's own catalog imports are
// type-only or side modules.
// ---------------------------------------------------------------------------

const CLAIMED_FUNCTION_NAMES = [
  ...new Set([
    ...ALWAYS_NOT_NULL_BUILTINS,
    ...FIRST_ARG_BUILTINS,
    ...STRICT_TOTAL_BUILTINS,
    ...NON_NULL_OVER_NONEMPTY_AGGREGATES,
    ...[...NEVER_NULL_WINDOW_SIGNATURES].map((k) => k.slice(0, k.indexOf('('))),
    ...[...STRICT_TOTAL_WINDOW_SIGNATURES].map((k) => k.slice(0, k.indexOf('('))),
    // The WITHIN GROUP classes scope themselves — the capture's WHERE adds
    // every aggkind 'h'/'o' row, since those verdicts are class claims.
    // A SIGNATURE-keyed claim covers a name no table holds — `lower(text)`
    // after lower's removal — and its rows must be captured for the typed
    // dispatch to resolve against.
    ...[...STRICT_TOTAL_BUILTIN_SIGNATURES].map((k) => k.slice(0, k.indexOf('('))),
    // The machine-swept rows scope themselves the same way.
    ...[...SWEPT_TOTAL_SIGNATURES].map((k) => k.slice(0, k.indexOf('('))),
  ]),
]
const CLAIMED_OPERATOR_NAMES = [
  ...new Set([
    ...TOTAL_OPERATORS,
    ...STRICT_OPERATORS,
    // A SIGNATURE-keyed operator claim covers a symbol no name table holds —
    // `tsvector @@ tsquery` under a name `jsonb @@ jsonpath` disqualifies —
    // and its rows must be captured for the typed dispatch to resolve them.
    ...[...TOTAL_OPERATOR_SIGNATURES].map((k) => k.slice(0, k.indexOf('('))),
  ]),
]
const VALUE_LINEAGE_OPERATOR_NAMES = ['->', '->>', '#>', '#>>']

// ---------------------------------------------------------------------------
// User-schema filter (excludes system + temp schemas).
// Mirrors the filter used by SchemaBuilder so the snapshot covers exactly the
// same set of user entities that the apply/validate pipeline tracks.
// ---------------------------------------------------------------------------

const USER_SCHEMA_EXCLUDE = `('pg_catalog', 'information_schema', 'pg_toast')`
const NOT_TEMP = `n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast_temp_%'`
const USER_NS = `n.nspname NOT IN ${USER_SCHEMA_EXCLUDE} AND ${NOT_TEMP}`

// A temporary relation is one of the session's, named by `pg_temp` in every session. Those that a
// file of declarations made are captured, and no other.
const SCHEMA = `CASE WHEN n.oid = pg_my_temp_schema() THEN 'pg_temp' ELSE n.nspname END`
const userRelations = (declared: ReadonlySet<number> | undefined): string =>
  declared?.size ? `(${USER_NS} OR c.oid = ANY('{${[...declared].join()}}'::oid[]))` : USER_NS

const TYPE_SHAPES = `WITH RECURSIVE type_shapes AS (
  SELECT oid, (typtype = 'c' OR (typtype = 'p' AND typname = 'record')) AS is_row_type
  FROM pg_type WHERE typtype <> 'd'
  UNION ALL
  SELECT t.oid, base.is_row_type
  FROM pg_type t JOIN type_shapes base ON base.oid = t.typbasetype
  WHERE t.typtype = 'd'
)`

// ---------------------------------------------------------------------------
// Row types (internal — the raw shape returned by each catalog query).
// ---------------------------------------------------------------------------

interface TableRow {
  oid: number
  schema: string
  name: string
  relkind: string
  reloptions: string[] | null
}

interface ColumnRow {
  attrelid: number
  name: string
  attnum: number
  type_oid: number
  type_name: string
  is_row_type: boolean
  type_mod: number | null
  not_null: boolean
  not_null_written: boolean
  has_default: boolean
  default_expr: string | null
  generated: string // 'a' | 's' | ''
  identity: string // 'a' | 'd' | ''
  collation_deterministic: boolean | null
  collation: CollationName | null
  collation_is_default: boolean | null
  collation_by_code_point: boolean | null
}

interface ConstraintRow {
  coercion_tree: string | null
  name: string
  contype: string // 'p' | 'u' | 'f' | 'c' | 'x'
  conrelid: number
  /** The referenced relation for a foreign key; 0 for every other type. */
  confrelid: number
  foreign_schema: string | null
  foreign_table: string | null
  conkey: number[] | string | null
  confkey: number[] | string | null
  definition: string
  validated: boolean
  enforced: boolean
  noinherit: boolean
  deferrable: boolean
  /** `conparentid <> 0`: a row PostgreSQL cloned, not one the author wrote. */
  inherited_clone: boolean
}

interface ViewRow {
  schemaname: string
  viewname: string
  definition: string
  check_option: 'local' | 'cascaded' | null
}

interface IndexRow {
  oid: number
  schema: string
  name: string
  table_schema: string
  table_name: string
  indkey: number[] | string
  indisunique: boolean
  indisprimary: boolean
  partial: string | null
  amname: string
  definition: string
}

interface FunctionRow {
  oid: number
  schema: string
  name: string
  arg_types: string
  /** NULL for a procedure — see the mapping, which renders it empty. */
  return_type: string | null
  return_type_oid: number
  language: string
  prokind: string
  proretset: boolean
  prosecdef: boolean
  owner: string
  proisstrict: boolean
  provolatile: string
  procost: number
  prorows: number
  proconfig: string[] | null
  namespaces: NamespaceUsage[] | null
  support_schema: string | null
  support_name: string | null
  support_args: string[] | null
  identity_args: string[] | null
  prosrc: string
  definition: string
  // Raw argument arrays:
  proallargtypes: number[] | null
  proargtypes: string | null // oidvector → text
  proargnames: string[] | null
  proargmodes: string[] | null
  pronargs: number
  pronargdefaults: number
  /** One rendered default expression per argument POSITION (null where the
   *  argument has none), aligned with `proallargtypes`/`proargtypes`; null
   *  for a function with no defaults at all. */
  argdefaults: (string | null)[] | null
  defaults_tree: string | null
  /** `pg_aggregate.agginitval` for aggregates; null otherwise (and null when
   *  the aggregate has no initial condition). */
  agg_init_val: string | null
  /** `pg_aggregate.aggtransfn` rendered as the key `fnBodyAsts` is keyed by,
   *  `schema.name(identity args)`. Null for non-aggregates. */
  agg_trans_fn: string | null
  /** `pg_aggregate.aggfinalfn` in the same rendering. Null for
   *  non-aggregates AND for an aggregate declared without a FINALFUNC, where
   *  the accumulated state IS the result — `aggfinalfn` is oid 0 there, which
   *  the LEFT JOIN drops. The two nulls mean different things and the walk
   *  distinguishes them by `isAggregate`. */
  agg_final_fn: string | null
}

interface EnumTypeRow {
  oid: number
  schema: string
  name: string
  output_schema: string
  output_name: string
  output_args: string[]
  input_schema: string
  input_name: string
  input_args: string[]
  input_sources: string[]
  json_conversion: 'label' | 'cast'
}

interface EnumValueRow {
  oid: number
  enumtypid: number
  enumlabel: string
  enumsortorder: number
}

interface DomainRow {
  array_type_oid: number
  oid: number
  schema: string
  name: string
  quoted_name: string
  printed_name: string
  base_type_oid: number
  base_type_name: string
  base_type_mod: number
  is_row_type: boolean
  collation_by_code_point: boolean | null
  collation_deterministic: boolean | null
  collation_is_default: boolean | null
  collation: CollationName | null
  value_collation_by_code_point: boolean | null
  value_collation_deterministic: boolean | null
  value_collation_is_default: boolean | null
  value_collation: CollationName | null
  not_null: boolean
  default_expr: string | null
  check_exprs: { name: string; definition: string; coercion_tree: string | null }[] | null
}

interface InheritsRow {
  inhrelid: number
  inhparent: number
}

interface TriggerRow {
  tgrelid: number
  tgtype: number
}

interface RewriteRuleRow {
  ev_class: number
  ev_type: string
  is_instead: boolean
}

interface CompositeTypeRow {
  oid: number
  typrelid: number
  schema: string
  name: string
}

interface CompositeAttrRow {
  typrelid: number
  name: string
  type_oid: number
  type_name: string
  attnum: number
}

interface SequenceRow {
  oid: number
  schema: string
  name: string
  type_oid: number
  type_name: string
  /** `int8` — PGlite returns number (small values) or bigint (large values). */
  start: number | bigint
  increment: number | bigint
  min: number | bigint
  max: number | bigint
  cache: number | bigint
  cycle: boolean
  owned_by_schema: string | null
  owned_by_table: string | null
  owned_by_column: string | null
}

interface ExtensionRow {
  name: string
  version: string
  schema: string
}

interface SchemaRow {
  name: string
  owner: string
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Parse an oidvector / int2vector value (returned by PGlite as either a
 * space-delimited string like "1 2 3" or already a number[]) into a number[].
 * OID arrays are 32-bit unsigned → safe to coerce to `number`.
 */
function toNumArray(v: number[] | string | null | undefined): number[] {
  if (v == null) return []
  if (Array.isArray(v)) return (v as (number | bigint)[]).map(Number)
  if (typeof v === 'string') {
    const s = v.trim()
    if (s === '') return []
    return s.split(/\s+/).map((n) => Number(n))
  }
  return []
}

/**
 * Map `attgenerated` char to the ColumnInfo `generated` enum. The chars are
 * 's' (STORED) and, from PG18, 'v' (VIRTUAL) — the always/byDefault pair
 * belongs to `attidentity`, and an earlier version of this mapping wrongly
 * borrowed it.
 */
function mapGenerated(c: string): ColumnInfo['generated'] {
  if (c === 's') return 'stored'
  if (c === 'v') return 'virtual'
  return 'none'
}

/** Map `attidentity` char to the ColumnInfo `identity` enum (or null). */
function mapIdentity(c: string): ColumnInfo['identity'] {
  if (c === 'a') return 'always'
  if (c === 'd') return 'byDefault'
  return null
}

/** Map `contype` char to the ConstraintInfo `type` enum. */
function mapConstraintType(c: string): ConstraintType {
  switch (c) {
    case 'p':
      return 'primaryKey'
    case 'u':
      return 'unique'
    case 'f':
      return 'foreign'
    case 'c':
      return 'check'
    case 'x':
      return 'exclusion'
    default:
      return 'check'
  }
}

/** Map `proargmodes` char to the ArgMode enum. */
function mapArgMode(c: string): ArgMode {
  switch (c) {
    case 'i':
      return 'in'
    case 'o':
      return 'out'
    case 'b':
      return 'inout'
    case 'v':
      return 'variadic'
    case 't':
      return 'table'
    default:
      return 'in'
  }
}

/** Map `provolatile` char to the Volatility enum. */
function mapVolatility(c: string): Volatility {
  if (c === 'i') return 'immutable'
  if (c === 's') return 'stable'
  return 'volatile'
}

/** Parse `reloptions` (text[] like ["fillfactor=80"]) into a record. */
function parseStorageParams(reloptions: string[] | null): Record<string, string> {
  const out: Record<string, string> = {}
  if (!reloptions) return out
  for (const opt of reloptions) {
    const eq = opt.indexOf('=')
    if (eq >= 0) {
      out[opt.slice(0, eq)] = opt.slice(eq + 1)
    } else {
      out[opt] = ''
    }
  }
  return out
}

/**
 * Build a `(relid, attnum) → column-name` map from the column rows. Used to
 * resolve `conkey`/`confkey`/`indkey` integer attnums back to column names.
 */
function buildAttnumIndex(columnRows: ColumnRow[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const c of columnRows) {
    m.set(`${c.attrelid}:${c.attnum}`, c.name)
  }
  return m
}

/** Resolve an array of attnums for a given relid to column names (skip 0s). */
function resolveAttnums(relid: number, attnums: number[], idx: Map<string, string>): string[] {
  const out: string[] = []
  for (const a of attnums) {
    if (a === 0) continue // 0 = expression, not a column reference
    const name = idx.get(`${relid}:${a}`)
    if (name) out.push(name)
  }
  return out
}

/**
 * Resolve a function's arguments from the raw pg_proc arrays into a typed
 * `FunctionArgInfo[]`, using the type-name map for OID→name resolution.
 *
 * - `proallargtypes` (oid[]) is present when any arg is not plain IN; it
 *   carries the full type list. Otherwise `proargtypes` (oidvector) holds the
 *   all-IN types.
 * - `proargmodes` (char[]) is null when all args are IN.
 * - `proargnames` (text[]) is null when all args are unnamed.
 * - The last `pronargdefaults` INPUT args have defaults (PG stores trailing
 *   defaults). Counting over input args is what makes this right when an OUT
 *   parameter sits between them: `(a int, OUT x int, b int DEFAULT 5, OUT y
 *   int)` defaults its THIRD position, not its fourth (measured), and the
 *   count-everything reading marked `y` and left `b` required — which put a
 *   legal one-argument call outside the arity window `resolveFunctionCandidates`
 *   computes from these flags.
 */
function resolveFunctionArgs(
  row: FunctionRow,
  typeNames: Map<number, string>,
  tsvectorConstants: readonly (StoredTsvectorConstantContext | null)[],
  arrayConstants: readonly (StoredArrayConstantContext | null)[],
  tsqueryConstants: readonly (StoredTsqueryConstantContext | null)[],
): FunctionArgInfo[] {
  const allTypes = row.proallargtypes
  let typeOids: number[]
  let modes: string[]

  if (allTypes && allTypes.length > 0) {
    typeOids = allTypes
    modes = row.proargmodes ?? allTypes.map(() => 'i')
  } else {
    typeOids = toNumArray(row.proargtypes)
    modes = row.proargmodes ?? typeOids.map(() => 'i')
  }

  const names = row.proargnames ?? typeOids.map(() => '')
  const nargs = typeOids.length
  const nDefaults = row.pronargdefaults ?? 0
  const isInput = (m: ArgMode): boolean => m !== 'out' && m !== 'table'
  const inputCount = modes.slice(0, nargs).filter((m) => isInput(mapArgMode(m))).length
  const firstDefaultInput = inputCount - nDefaults

  const args: FunctionArgInfo[] = []
  let inputIndex = 0
  for (let i = 0; i < nargs; i++) {
    const oid = typeOids[i]!
    const mode = mapArgMode(modes[i] ?? 'i')
    args.push({
      name: names[i] ?? '',
      typeOid: oid,
      typeName: typeNames.get(oid) ?? 'unknown',
      mode,
      hasDefault: isInput(mode) && inputIndex++ >= firstDefaultInput,
      defaultExpr: row.argdefaults?.[i] ?? null,
      ...(arrayConstants[i] ? { arrayConstants: arrayConstants[i]! } : {}),
      ...(tsvectorConstants[i] ? { tsvectorConstants: tsvectorConstants[i]! } : {}),
      ...(tsqueryConstants[i] ? { tsqueryConstants: tsqueryConstants[i]! } : {}),
    })
  }
  return args
}

/** Lexicographic comparator for `[a, b]` string tuples (schema, name). */
function bySchemaName<T extends { schema: string; name: string }>(a: T, b: T): number {
  return a.schema < b.schema
    ? -1
    : a.schema > b.schema
      ? 1
      : a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : 0
}

// ---------------------------------------------------------------------------
// snapshotCatalog
// ---------------------------------------------------------------------------

/** The functions and relations the scripts of extension stubs made, by their OIDs. */
export interface StubObjects {
  readonly functions: ReadonlySet<number>
  readonly relations: ReadonlySet<number>
}

const claimsOf = (
  claims: ReadonlyMap<number, readonly string[]> | undefined,
  oid: number | undefined,
): { claims?: readonly string[] } => {
  const own = oid === undefined ? undefined : claims?.get(oid)
  return own ? { claims: own } : {}
}

/** The numbers of dimensions that CHECK constraints leave the arrays of a relation's columns. */
export async function checkedDimensions(
  column: string,
  checks: readonly string[],
): Promise<readonly number[] | null> {
  let admitted: readonly number[] | undefined
  for (const check of checks) {
    if (!check.includes('array_ndims')) continue
    const parsed = await parseSql(`ALTER TABLE t ADD ${check}`)
    const stmt = parsed.stmts?.[0]?.stmt
    const command = stmt && 'AlterTableStmt' in stmt ? stmt.AlterTableStmt.cmds?.[0] : undefined
    const constraint = command && 'AlterTableCmd' in command ? command.AlterTableCmd.def : undefined
    const condition =
      constraint && 'Constraint' in constraint ? constraint.Constraint.raw_expr : undefined
    const own = condition ? admittedDimensions(condition, column) : null
    if (own) admitted = admitted ? admitted.filter((count) => own.includes(count)) : own
  }
  return admitted?.length ? admitted : null
}

async function readArrayDimensions(
  columns: readonly ColumnInfo[],
  checks: readonly string[],
): Promise<void> {
  for (const column of columns) {
    if (!column.typeName.endsWith('[]')) continue
    const checked = await checkedDimensions(column.name, checks)
    if (!checked) continue
    const both = column.arrayDimensions?.filter((count) => checked.includes(count))
    column.arrayDimensions = both?.length ? both : checked
  }
}

/**
 * Capture the full catalog state from a PGlite instance's system catalogs.
 *
 * Runs a set of parameterized catalog queries and assembles a typed
 * `CatalogSnapshot`. All arrays are sorted deterministically (schema, name,
 * attnum, enumsortorder) so two snapshots of identical schema state are
 * byte-identical — enabling stable diffing and future cache persistence.
 *
 * Call this after `SchemaBuilder.validate()` succeeds (or any time the schema
 * state is known-good). The snapshot is the single source of truth for
 * query typechecking, codegen, selective re-typecheck, and future linting.
 */
export async function snapshotCatalog(
  pg: PGlite,
  stubs?: StubObjects,
  noted?: NotedFacts,
): Promise<CatalogSnapshot> {
  return withCatalogRendering(pg, (utf8) => readCatalog(pg, utf8, stubs, noted))
}

/**
 * Render constants and identifiers with ISO dates/intervals, UTC, lossless floats, C money and minimal identifier quoting.
 * Restore the caller's settings after the read; these settings affect literal
 * values embedded in constraint and default expressions. The read's own SQL
 * writes backslashes as standard-conforming strings do.
 */
async function withCatalogRendering<T>(
  pg: PGlite,
  read: (utf8: boolean) => Promise<T>,
): Promise<T> {
  const saved = (
    await pg.query<{
      search_path: string
      date_style: string
      time_zone: string
      float_digits: string
      interval_style: string
      monetary_locale: string
      array_nulls: string
      quote_all_identifiers: string
      standard_conforming_strings: string
      server_encoding: string
    }>(
      `SELECT current_setting('search_path') AS search_path,
      current_setting('DateStyle') AS date_style,current_setting('TimeZone') AS time_zone,
      current_setting('extra_float_digits') AS float_digits, current_setting('IntervalStyle') AS interval_style, current_setting('lc_monetary') AS monetary_locale, current_setting('array_nulls') AS array_nulls, current_setting('quote_all_identifiers') AS quote_all_identifiers, current_setting('standard_conforming_strings') AS standard_conforming_strings, current_setting('server_encoding') AS server_encoding`,
    )
  ).rows[0]!
  await pg.query(`SELECT set_config('search_path','',false),
    set_config('DateStyle','ISO, MDY',false),set_config('TimeZone','UTC',false),
    set_config('extra_float_digits','3',false), set_config('IntervalStyle','iso_8601',false), set_config('lc_monetary','C',false), set_config('array_nulls','on',false), set_config('quote_all_identifiers','off',false), set_config('standard_conforming_strings','on',false)`)
  try {
    return await read(saved.server_encoding === 'UTF8')
  } finally {
    await pg.query(
      `SELECT set_config('search_path',$1,false),
      set_config('DateStyle',$2,false),set_config('TimeZone',$3,false),
      set_config('extra_float_digits',$4,false), set_config('IntervalStyle',$5,false), set_config('lc_monetary',$6,false), set_config('array_nulls',$7,false), set_config('quote_all_identifiers',$8,false), set_config('standard_conforming_strings',$9,false)`,
      [
        saved.search_path,
        saved.date_style,
        saved.time_zone,
        saved.float_digits,
        saved.interval_style,
        saved.monetary_locale,
        saved.array_nulls,
        saved.quote_all_identifiers,
        saved.standard_conforming_strings,
      ],
    )
  }
}

/**
 * PostgreSQL's built-in catalog read as a snapshot reads it, with the digest of everything the
 * read consults.
 */
export async function readSnapshotBuiltinCatalog(
  pg: PGlite,
): Promise<{ postgres: string; fingerprint: string; catalog: BuiltinCatalog }> {
  return withCatalogRendering(pg, async () => ({
    ...(await builtinCatalogFingerprint(pg)),
    catalog: await readBuiltinCatalog(pg),
  }))
}

async function readCatalog(
  pg: PGlite,
  utf8: boolean,
  stubs: StubObjects | undefined,
  noted: NotedFacts | undefined,
): Promise<CatalogSnapshot> {
  const builtinCatalog = (await readPrebuiltBuiltinCatalog(pg)) ?? (await readBuiltinCatalog(pg))
  const functionSignatures = builtinCatalog.functions.map((row) => row.signature)
  const operatorSignatures = builtinCatalog.operators.map((row) => row.signature)
  // Run all independent catalog queries in parallel.
  const [
    typeRows,
    tableRows,
    columnRows,
    constraintRows,
    viewRows,
    matviewRows,
    indexRows,
    functionRows,
    operatorRows,
    enumTypeRows,
    enumValueRows,
    domainRows,
    compositeTypeRows,
    compositeAttrRows,
    compositeTypeGraph,
    sequenceRows,
    extensionRows,
    schemaRows,
    builtinStrictFunctions,
    builtinTableFunctions,
    builtinSetReturningFunctions,
    builtinAggregateFunctions,
    builtinFunctionNames,
    builtinPolymorphicFunctions,
    builtinPolymorphicArraySignatures,
    builtinFunctionSignatures,
    builtinOperatorSignatures,
    builtinValueOperatorSignatures,
    builtinImplicitCasts,
    builtinCasts,
    builtinTypeKinds,
    builtinTypeNameAliases,
    builtinImmutableIoTypes,
    builtinFunctionVolatilities,
    builtinOperatorVolatilities,
    builtinBtreeStrategies,
    builtinEqualityNegators,
    operatorBtreeComparisons,
    operatorHashComparisons,
    inheritsRows,
    triggerRows,
    rewriteRuleRows,
    partitionBoundRows,
    partitionKeyRows,
    userTypeResolution,
    localeCollations,
    externalTypes,
  ] = await Promise.all([
    readConstantStorageTypes(pg),
    queryTables(pg, stubs?.relations),
    queryColumns(pg, stubs?.relations),
    queryConstraints(pg, stubs?.relations),
    queryViews(pg),
    queryMatViews(pg),
    queryIndexes(pg),
    queryFunctions(pg),
    queryOperators(pg),
    queryEnumTypes(pg),
    queryEnumValues(pg),
    queryDomains(pg),
    queryCompositeTypes(pg),
    queryCompositeAttrs(pg),
    readCatalogCompositeTypes(pg),
    querySequences(pg),
    queryExtensions(pg),
    querySchemas(pg),
    queryBuiltinStrictFunctions(pg),
    queryBuiltinTableFunctions(pg),
    queryBuiltinSetReturningFunctions(pg),
    queryBuiltinAggregateFunctions(pg),
    queryBuiltinFunctionNames(pg),
    queryBuiltinPolymorphicFunctions(pg),
    queryBuiltinPolymorphicArraySignatures(pg),
    Promise.resolve(
      functionSignatures.filter(
        (row) =>
          CLAIMED_FUNCTION_NAMES.includes(row.name) || row.aggKind === 'h' || row.aggKind === 'o',
      ),
    ),
    Promise.resolve(operatorSignatures.filter((row) => CLAIMED_OPERATOR_NAMES.includes(row.name))),
    Promise.resolve(
      operatorSignatures.filter((row) => VALUE_LINEAGE_OPERATOR_NAMES.includes(row.name)),
    ),
    queryBuiltinImplicitCasts(pg),
    queryBuiltinCasts(pg),
    queryBuiltinTypeKinds(pg),
    queryBuiltinTypeNameAliases(pg),
    queryBuiltinImmutableIoTypes(pg),
    Promise.resolve(
      builtinCatalog.functions.map(({ signature, metadata }) => ({
        name: signature.name,
        args: signature.args,
        returns: signature.returns,
        volatility: metadata.volatility,
        kind: signature.kind,
        returnsSet: metadata.returnsSet,
        variadic: signature.variadic,
        numArgDefaults: signature.numArgDefaults,
      })),
    ),
    Promise.resolve(
      builtinCatalog.operators.map(({ signature, metadata }) => ({
        name: signature.name,
        leftType: signature.leftType,
        rightType: signature.rightType,
        returns: signature.returns,
        volatility: metadata.volatility,
      })),
    ),
    queryBuiltinBtreeStrategies(pg),
    queryBuiltinEqualityNegators(pg),
    queryOperatorBtreeComparisons(pg),
    queryOperatorHashComparisons(pg),
    queryInherits(pg),
    queryTriggers(pg),
    queryRewriteRules(pg),
    queryPartitionBounds(pg),
    queryPartitionKeys(pg),
    queryUserTypeResolution(pg),
    queryLocaleCollations(pg),
    queryExternalTypes(pg),
  ])

  const rangeTypes = await readCatalogRangeTypes(
    pg,
    schemaRows.map((schema) => schema.name),
    new Map(typeRows.map((type) => [type.oid, type])),
  )

  // Global type-name map (oid → format_type name) for resolving arg OIDs.
  const typeNames = new Map<number, string>()
  for (const t of typeRows) typeNames.set(t.oid, t.name)

  // (relid, attnum) → column-name index for resolving conkey/confkey/indkey.
  const attnumIdx = buildAttnumIndex(columnRows)

  // --- Columns grouped by relid (sorted by attnum, which the query does). ---
  const columnsByRel = new Map<number, ColumnInfo[]>()
  for (const c of columnRows) {
    const ci: ColumnInfo = {
      name: c.name,
      typeOid: c.type_oid,
      typeName: c.type_name,
      isRowType: c.is_row_type,
      typeMod: c.type_mod,
      notNull: c.not_null,
      notNullTree: c.not_null,
      notNullWritten: c.not_null_written,
      notNullWrittenTree: c.not_null_written,
      hasDefault: c.has_default,
      defaultExpr: c.default_expr,
      generated: mapGenerated(c.generated),
      generationDivergesInTree: false,
      identity: mapIdentity(c.identity),
      collationDeterministic: c.collation_deterministic,
      collation: c.collation,
      collationIsDefault: c.collation_is_default,
      collationByCodePoint: c.collation_by_code_point,
    }
    Object.assign(ci, noted?.columns.get(`${c.attrelid}.${c.attnum}`))
    const arr = columnsByRel.get(c.attrelid)
    if (arr) arr.push(ci)
    else columnsByRel.set(c.attrelid, [ci])
  }

  // --- The inheritance closure, shared by the two relation-SET facts
  // below (notNullTree, writeRewritesTree). ---
  const childrenOf = new Map<number, number[]>()
  for (const ih of inheritsRows) {
    const arr = childrenOf.get(ih.inhparent)
    if (arr) arr.push(ih.inhrelid)
    else childrenOf.set(ih.inhparent, [ih.inhrelid])
  }

  // What a note says of a column holds of the rows of the relations that inherit it.
  if (noted?.columns.size) {
    const pass = (parent: number): void => {
      for (const child of childrenOf.get(parent) ?? []) {
        for (const { name, arrayDimensions, jsonSchema } of columnsByRel.get(parent) ?? []) {
          const column = columnsByRel.get(child)?.find((item) => item.name === name)
          if (!column) continue
          if (arrayDimensions) column.arrayDimensions ??= arrayDimensions
          if (jsonSchema !== undefined) column.jsonSchema ??= jsonSchema
        }
        pass(child)
      }
    }
    const children = new Set([...childrenOf.values()].flat())
    for (const parent of childrenOf.keys()) if (!children.has(parent)) pass(parent)
  }

  // --- The inheritance-tree conjunction for attnotnull. ---
  // `FROM p` scans the whole tree, and `ALTER TABLE ONLY p … SET NOT NULL`
  // is legal (measured): parent attnotnull=true, child false, and the
  // child's NULL comes back through the parent. So notNullTree weakens a
  // parent column to the conjunction over its descendants, matched by
  // column name (inherited columns share it). A descendant the column
  // capture did not see — a temp child, say — makes the conjunction false:
  // its rows are in the scan and nothing is known about them.
  {
    const descendantsHold = (
      relid: number,
      column: string,
      flag: 'notNull' | 'notNullWritten',
    ): boolean => {
      const kids = childrenOf.get(relid) ?? []
      return kids.every((kid) => {
        const col = columnsByRel.get(kid)?.find((c) => c.name === column)
        return (col?.[flag] ?? false) && descendantsHold(kid, column, flag)
      })
    }
    for (const parent of childrenOf.keys()) {
      for (const col of columnsByRel.get(parent) ?? []) {
        col.notNullTree = col.notNull && descendantsHold(parent, col.name, 'notNull')
        col.notNullWrittenTree =
          col.notNullWritten && descendantsHold(parent, col.name, 'notNullWritten')
      }
    }
  }

  // --- The inheritance-tree agreement for generation expressions. ---
  // A child may define its OWN generation expression for an inherited
  // column (measured — the only accepted divergence besides CHECK … NO
  // INHERIT), and a tree scan evaluating the parent's formula would then
  // describe rows never computed with it. The comparison is the rendered
  // (generated, defaultExpr) pair per descendant, an uncaptured descendant
  // diverging — the notNullTree conventions. Only generated parent columns
  // get the bit: DEFAULT divergence is legal, common, and never read
  // through a scan.
  {
    const descendantGenerationAgrees = (relid: number, parentCol: ColumnInfo): boolean => {
      const kids = childrenOf.get(relid) ?? []
      return kids.every((kid) => {
        const col = columnsByRel.get(kid)?.find((c) => c.name === parentCol.name)
        return (
          !!col &&
          col.generated === parentCol.generated &&
          col.defaultExpr === parentCol.defaultExpr &&
          descendantGenerationAgrees(kid, parentCol)
        )
      })
    }
    for (const parent of childrenOf.keys()) {
      for (const col of columnsByRel.get(parent) ?? []) {
        if (col.generated === 'none') continue
        col.generationDivergesInTree = !descendantGenerationAgrees(parent, col)
      }
    }
  }

  // --- Constraints grouped by conrelid. ---
  const domainIdentities = new Map<number, DomainCoercionIdentity>()
  for (const domain of domainRows) {
    domainIdentities.set(domain.oid, { schema: domain.schema, name: domain.name, array: false })
    if (domain.array_type_oid)
      domainIdentities.set(domain.array_type_oid, {
        schema: domain.schema,
        name: domain.name,
        array: true,
      })
  }
  const constraintsByRel = new Map<number, ConstraintInfo[]>()
  const typeIdentities = new Map(typeRows.map((t) => [t.oid, t.identity]))
  const typesByOid = new Map(typeRows.map((row) => [row.oid, row])),
    rowIdentities = storageRowIdentities(typesByOid)
  const coercionTrees = [
    ...constraintRows.map((c) => c.coercion_tree),
    ...domainRows.flatMap((d) => (d.check_exprs ?? []).map((c) => c.coercion_tree)),
  ].filter((source): source is string => !!source)
  const checkRows = constraintRows.filter((c) => c.contype === 'c'),
    domainCheckRows = domainRows.flatMap((d) => d.check_exprs ?? []),
    plannings = await readCheckPlanning(pg, [
      ...checkRows.map((c) => ({ tree: c.coercion_tree, relation: c.conrelid })),
      ...domainCheckRows.map((c) => ({ tree: c.coercion_tree, relation: null })),
    ]),
    checkPlannings = new Map<object, ConstraintInfo['planningFacts']>([
      ...checkRows.map((c, at) => [c, plannings[at]] as const),
      ...domainCheckRows.map((c, at) => [c, plannings[checkRows.length + at]] as const),
    ])
  const rowTrees = coercionTrees.filter((source) =>
    /\{(?:ROWEXPR|FUNCEXPR|ROWCOMPAREEXPR)\b/u.test(source),
  )
  const capturedRowFunctions = await readStoredRowFunctions(
      pg,
      rowTrees,
      typeIdentities,
      builtinCatalog,
    ),
    rowFunctions = capturedRowFunctions.functions
  rowTrees.push(...capturedRowFunctions.sources)
  const networkTypes = new Set(
      typeRows
        .filter((t) => t.identity === 'pg_catalog.inet' || t.identity === 'pg_catalog.cidr')
        .map((t) => t.oid),
    ),
    needsNetworkFamilies = (oid: number, seen = new Set<number>()): boolean => {
      if (networkTypes.has(oid)) return true
      if (seen.has(oid)) return false
      seen.add(oid)
      const type = typesByOid.get(oid)
      return type?.kind === 'd'
        ? needsNetworkFamilies(type.base, seen)
        : !!type?.element && needsNetworkFamilies(type.element, seen)
    },
    hasNetworkConstants = rowTrees.some((source) =>
      [...source.matchAll(/\{CONST\s+:consttype\s+(\d+)/gu)].some((match) =>
        needsNetworkFamilies(Number(match[1])),
      ),
    ),
    networkFamilies = hasNetworkConstants
      ? (
          await pg.query<{ ipv4: number; ipv6: number }>(
            "SELECT pg_catalog.get_byte(pg_catalog.inet_send('0.0.0.0'::pg_catalog.inet),0) ipv4,pg_catalog.get_byte(pg_catalog.inet_send('::'::pg_catalog.inet),0) ipv6",
          )
        ).rows[0]
      : undefined
  // Every captured scalar expression may carry a collation, including ones in trees with no
  // row, function or row comparison, and the captured function defaults.
  const rowCollationIds = [
    ...new Set(
      [...coercionTrees, ...capturedRowFunctions.sources].flatMap((source) =>
        [
          ...[
            ...source.matchAll(
              /:(?:varcollid|constcollid|inputcollid|funccollid|opcollid|resultcollid|collOid|casecollid|minmaxcollid|coalescecollid|array_collid|collation|refcollid)\s+(\d+)/gu,
            ),
          ].map((m) => Number(m[1])),
          ...[...source.matchAll(/:inputcollids\s+\(o\s+([\d\s]+)\)/gu)].flatMap((m) =>
            m[1]!.trim().split(/\s+/u).map(Number),
          ),
        ].filter((id) => id !== 0),
      ),
    ),
  ]
  const rowCollations = new Map(
    rowCollationIds.length
      ? (
          await pg.query<{
            oid: number
            schema: string
            name: string
            deterministic: boolean
            byCodePoint: boolean
            ctype: string | null
            order: string | null
          }>(
            `SELECT c.oid,n.nspname AS schema,c.collname AS name,c.collisdeterministic AS deterministic,
       ${collationByCodePointSql('c')} AS "byCodePoint",${collationCtypeSql('c')} AS ctype,
       ${collationOrderSql('c')} AS "order"
     FROM pg_collation c JOIN pg_namespace n ON n.oid=c.collnamespace WHERE c.oid=ANY($1::oid[])`,
            [rowCollationIds],
          )
        ).rows.map(
          ({ oid, ctype, order, ...identity }) =>
            [
              oid,
              {
                ...identity,
                ...(ctype === null ? {} : { ctype }),
                ...(order === null ? {} : { order }),
              },
            ] as const,
        )
      : [],
  )
  const rowArrayElements = new Map(
    typeRows.filter((type) => type.element).map((type) => [type.oid, type.element!]),
  )
  const isStoredContainer = (oid: number, seen = new Set<number>()): boolean => {
    if (rowArrayElements.has(oid)) return true
    if (seen.has(oid)) return false
    seen.add(oid)
    const type = typesByOid.get(oid)
    return (
      !!type &&
      (['c', 'r', 'm'].includes(type.kind) ||
        (type.kind === 'd' && isStoredContainer(type.base, seen)))
    )
  }
  const hasContainerConstants = rowTrees.some((source) =>
    [...source.matchAll(/\{CONST\s+:consttype\s+(\d+)/gu)].some((match) =>
      isStoredContainer(Number(match[1])),
    ),
  )
  const alignmentGap = hasContainerConstants
    ? (
        await pg.query<{ gap: number }>(
          'SELECT pg_catalog.pg_column_size(ROW(0::pg_catalog.int4,0::pg_catalog.float8))-pg_catalog.pg_column_size(ROW(0::pg_catalog.int4)) AS gap',
        )
      ).rows[0]?.gap
    : undefined
  const rowEnumLabels = new Map<number, Map<number, string>>(
    enumTypeRows.map((type) => [type.oid, new Map()]),
  )
  for (const value of enumValueRows) {
    let labels = rowEnumLabels.get(value.enumtypid)
    if (!labels) {
      labels = new Map()
      rowEnumLabels.set(value.enumtypid, labels)
    }
    labels.set(value.oid, value.enumlabel)
  }
  const rowExpressions = (relation?: number): StoredRowExpressionInput => ({
    types: typeIdentities,
    functions: rowFunctions,
    operators: capturedRowFunctions.operators,
    orderings: capturedRowFunctions.orderings,
    unavailableVariadics: capturedRowFunctions.unavailableVariadics,
    columns: new Map(
      columnRows
        .filter((c) => c.attrelid === relation)
        .map((c) => [c.attnum, { name: c.name, type: c.type_oid }]),
    ),
    byteOrder: 'little',
    utf8,
    collations: rowCollations,
    networkFamilies,
    arrayElements: rowArrayElements,
    storageTypes: typesByOid,
    storageDoubleAlign: alignmentGap === 12 ? 8 : alignmentGap === 8 ? 4 : undefined,
    enumLabels: rowEnumLabels,
  })
  const isXml = (oid: number, seen = new Set<number>()): boolean => {
    if (seen.has(oid)) return false
    seen.add(oid)
    const type = typesByOid.get(oid)
    return type?.identity === 'pg_catalog.xml' || (type?.kind === 'd' && isXml(type.base, seen))
  }
  const tsqueryTypes = tsqueryConstantTypes(typesByOid),
    tsqueryContainers = tsqueryContainerTypes(typesByOid, tsqueryTypes)
  const { scalars: tsvectorTypes, containers: tsvectorContainers } =
    tsvectorConstantTypes(typesByOid)
  const xmlTypes = new Set(typeRows.filter((type) => isXml(type.oid)).map((type) => type.oid))
  const xmlArrayElement = (oid: number, seen = new Set<number>()): number | undefined => {
    if (seen.has(oid)) return undefined
    seen.add(oid)
    const type = typesByOid.get(oid)
    return type?.kind === 'd'
      ? xmlArrayElement(type.base, seen)
      : type && type.element !== null && xmlTypes.has(type.element)
        ? type.element
        : undefined
  }
  const xmlArrays = new Map(
    typeRows.flatMap((type) => {
      const element = xmlArrayElement(type.oid)
      return element === undefined ? [] : [[type.oid, element] as const]
    }),
  )
  const xmlContainers = xmlStorageContainerTypes(typesByOid)
  for (const oid of xmlTypes) xmlContainers.delete(oid)
  for (const oid of xmlArrays.keys()) xmlContainers.delete(oid)
  const arrayStorage = { types: typesByOid, roots: arrayStorageContainerTypes(typesByOid) }
  for (const con of constraintRows) {
    const arrayConstants = captureArrayConstantContext(
      con.coercion_tree,
      con.definition,
      rowIdentities,
      arrayStorage,
    )
    const tsqueryConstants = captureTsqueryConstantContext(
      con.coercion_tree,
      con.definition,
      tsqueryTypes,
      rowIdentities,
      utf8,
      { types: typesByOid, roots: tsqueryContainers },
    )
    const tsvectorConstants = captureTsvectorConstantContext(
      con.coercion_tree,
      con.definition,
      tsvectorTypes,
      rowIdentities,
      { types: typesByOid, roots: tsvectorContainers },
    )
    const xmlConstants = captureXmlConstantContext(
      con.coercion_tree,
      con.definition,
      xmlTypes,
      rowIdentities,
      utf8,
      xmlArrays,
      { types: typesByOid, roots: xmlContainers },
    )
    const coercionContext = captureDomainCoercionContext(
      con.coercion_tree,
      con.definition,
      domainIdentities,
      rowIdentities,
    )
    const rowCoercionContext = captureRowCoercionContext(
      con.coercion_tree,
      con.definition,
      rowIdentities,
      rowExpressions(con.conrelid),
    )
    const arrayConstructorContext = captureArrayConstructorContext(
      con.coercion_tree,
      con.definition,
      typeIdentities,
      rowIdentities,
    )
    const planningFacts = checkPlannings.get(con)
    const ci: ConstraintInfo = {
      ...(planningFacts ? { planningFacts } : {}),
      ...(arrayConstants ? { arrayConstants } : {}),
      ...(tsvectorConstants ? { tsvectorConstants } : {}),
      ...(tsqueryConstants ? { tsqueryConstants } : {}),
      ...(xmlConstants ? { xmlConstants } : {}),
      ...(arrayConstructorContext ? { arrayConstructorContext } : {}),
      name: con.name,
      type: mapConstraintType(con.contype),
      columns: resolveAttnums(con.conrelid, toNumArray(con.conkey), attnumIdx),
      foreignSchema: con.foreign_schema,
      foreignTable: con.foreign_table,
      // `confkey` numbers columns of the *referenced* relation, so it resolves
      // against `confrelid`. Resolving it against `conrelid` yields the
      // referencing table's column at the same position, which is a plausible
      // name and the wrong one.
      foreignColumns:
        con.contype === 'f'
          ? resolveAttnums(con.confrelid, toNumArray(con.confkey), attnumIdx)
          : null,
      definition: con.definition,
      ...(coercionContext ? { coercionContext } : {}),
      ...(rowCoercionContext ? { rowCoercionContext } : {}),
      validated: con.validated,
      enforced: con.enforced,
      noInherit: con.noinherit,
      deferrable: con.deferrable,
      inheritedClone: con.inherited_clone,
    }
    const arr = constraintsByRel.get(con.conrelid)
    if (arr) arr.push(ci)
    else constraintsByRel.set(con.conrelid, [ci])
  }
  // Constraints aren't ordered by the query; sort by name for determinism.
  for (const arr of constraintsByRel.values()) {
    arr.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  // --- Write-path rewriting hooks per relation (finding 2). ---
  // tgtype bits and ev_type encodings are documented on the two queries.
  const writeRewritesByRel = new Map<number, WriteRewriteInfo>()
  const rewritesOf = (relid: number): WriteRewriteInfo => {
    let wr = writeRewritesByRel.get(relid)
    if (!wr) {
      wr = { beforeRow: [], insteadOf: [], insteadRules: [] }
      writeRewritesByRel.set(relid, wr)
    }
    return wr
  }
  const addSorted = (arr: string[], cmd: string): void => {
    if (!arr.includes(cmd)) {
      arr.push(cmd)
      arr.sort()
    }
  }
  for (const t of triggerRows) {
    if (!(t.tgtype & 1)) continue // statement-level: no row to rewrite
    const commands = [
      ...(t.tgtype & 4 ? ['insert'] : []),
      ...(t.tgtype & 8 ? ['delete'] : []),
      ...(t.tgtype & 16 ? ['update'] : []),
    ]
    const wr = rewritesOf(t.tgrelid)
    for (const cmd of commands) {
      if (t.tgtype & 64) addSorted(wr.insteadOf, cmd)
      else if (t.tgtype & 2) addSorted(wr.beforeRow, cmd)
    }
  }
  const RULE_COMMANDS: Record<string, string> = { '2': 'update', '3': 'insert', '4': 'delete' }
  for (const r of rewriteRuleRows) {
    const cmd = RULE_COMMANDS[r.ev_type]
    // DO ALSO leaves the original statement (and its RETURNING) in place.
    if (!cmd || !r.is_instead) continue
    addSorted(rewritesOf(r.ev_class).insteadRules, cmd)
  }
  const NO_REWRITES: WriteRewriteInfo = { beforeRow: [], insteadOf: [], insteadRules: [] }
  const writeRewritesFor = (relid: number | undefined): WriteRewriteInfo =>
    (relid !== undefined ? writeRewritesByRel.get(relid) : undefined) ?? NO_REWRITES

  // The relation-SET hooks: the trigger that rewrites a row is the trigger
  // of the relation the row LIVES in, so `beforeRow` unions over the
  // inheritance subtree — an INSERT through a partitioned parent fires the
  // PARTITION's BEFORE ROW trigger, an UPDATE through an inheritance parent
  // fires the CHILD's for child rows (both measured). Rules attach to the
  // named RTE and do not fire through a parent (measured), and INSTEAD OF
  // triggers live on views, which have no descendants — both stay the
  // relation's own.
  const writeRewritesTreeFor = (relid: number): WriteRewriteInfo => {
    const own = writeRewritesFor(relid)
    const beforeRow = new Set(own.beforeRow)
    const visit = (id: number): void => {
      for (const kid of childrenOf.get(id) ?? []) {
        for (const cmd of writeRewritesByRel.get(kid)?.beforeRow ?? []) beforeRow.add(cmd)
        visit(kid)
      }
    }
    visit(relid)
    return {
      beforeRow: [...beforeRow].sort(),
      insteadOf: own.insteadOf,
      insteadRules: own.insteadRules,
    }
  }

  // --- Tables. ---
  const PART_STRATEGIES: Record<string, PartitionBoundInfo['strategy']> = {
    r: 'range',
    l: 'list',
    h: 'hash',
  }
  const partitionBoundByRel = new Map<number, PartitionBoundInfo>()
  for (const b of partitionBoundRows) {
    const strategy = PART_STRATEGIES[b.strategy]
    // An unknown strategy or a NULL rendering on a non-DEFAULT partition
    // contributes no capture — an uncaptured bound is refused downstream, the
    // safe direction. A DEFAULT partition alone at its level has no partition
    // constraint (definition is NULL), while its spec is 'DEFAULT'.
    if (!strategy || (b.definition === null && !b.is_default)) continue
    partitionBoundByRel.set(b.oid, {
      strategy,
      isDefault: b.is_default,
      definition: b.definition,
      parent: { schema: b.parent_schema, name: b.parent_name },
      spec: b.spec,
    })
  }
  const partitionKeyByRel = new Map<number, PartitionKeyInfo>()
  const expressionTypes = await queryPartitionExpressionTypes(pg, partitionKeyRows)
  for (const k of partitionKeyRows) {
    const strategy = PART_STRATEGIES[k.strategy]
    if (!strategy) continue
    const key = partitionKeyByRel.get(k.oid) ?? {
      strategy,
      keys: [],
      expressions: k.expressions,
      partitionCount: childrenOf.get(k.oid)?.length ?? 0,
    }
    // An expression key computes the next of the table's expression types.
    const expressionsBefore = key.keys.filter((item) => item.column === null).length
    key.keys.push({
      ...(k.column_name === null
        ? {
            column: null,
            expressionType: expressionTypes.get(k.oid)![expressionsBefore]!,
          }
        : { column: k.column_name }),
      collation:
        k.collation_schema === null || k.collation_name === null
          ? null
          : { schema: k.collation_schema, name: k.collation_name },
      support:
        k.support_schema === null || k.support_name === null
          ? null
          : { schema: k.support_schema, name: k.support_name },
    })
    partitionKeyByRel.set(k.oid, key)
  }
  // A foreign relation in a subtree, where a descendant the capture did not see may be one.
  const kindOf = new Map(tableRows.map((t) => [t.oid, t.relkind]))
  const foreignInTree = (relid: number, seen: Set<number> = new Set()): boolean => {
    if (seen.has(relid)) return false
    seen.add(relid)
    const kind = kindOf.get(relid)
    if (kind === undefined || kind === 'f') return true
    return (childrenOf.get(relid) ?? []).some((kid) => foreignInTree(kid, seen))
  }
  const tables: TableInfo[] = tableRows
    .map((t) => ({
      schema: t.schema,
      name: t.name,
      relkind: t.relkind as TableInfo['relkind'],
      columns: columnsByRel.get(t.oid) ?? [],
      constraints: constraintsByRel.get(t.oid) ?? [],
      storageParams: parseStorageParams(t.reloptions),
      writeRewrites: writeRewritesFor(t.oid),
      writeRewritesTree: writeRewritesTreeFor(t.oid),
      hasDescendants: childrenOf.has(t.oid),
      foreignInTree: foreignInTree(t.oid),
      partitionBound: partitionBoundByRel.get(t.oid) ?? null,
      partitionKey: partitionKeyByRel.get(t.oid) ?? null,
    }))
    .sort(bySchemaName)

  for (const table of tables)
    await readArrayDimensions(
      table.columns,
      table.constraints
        .filter(
          (item) =>
            item.type === 'check' && item.validated && !(item.noInherit && table.hasDescendants),
        )
        .map((item) => item.definition),
    )

  // For views/matviews we need their column lists. The view-definition
  // queries (pg_views/pg_matviews) don't expose the OID, so look up the
  // relid per (schema, name, relkind) in a single query each.
  const viewRelIds = await queryRelIdsByKind(pg, 'v', stubs?.relations)
  const matviewRelIds = await queryRelIdsByKind(pg, 'm', undefined)

  const views: ViewInfo[] = viewRows
    .filter((v) => v.schemaname !== 'pg_temp' || viewRelIds.has(`pg_temp.${v.viewname}`))
    .map((v) => {
      const relid = viewRelIds.get(`${v.schemaname}.${v.viewname}`)
      return {
        schema: v.schemaname,
        name: v.viewname,
        columns: relid !== undefined ? (columnsByRel.get(relid) ?? []) : [],
        definition: relid !== undefined && stubs?.relations.has(relid) ? '' : v.definition,
        writeRewrites: writeRewritesFor(relid),
        ...claimsOf(noted?.relations, relid),
        ...(v.check_option ? { checkOption: v.check_option } : {}),
      }
    })
    .sort(bySchemaName)

  const materializedViews: ViewInfo[] = matviewRows
    .map((v) => {
      const relid = matviewRelIds.get(`${v.schemaname}.${v.viewname}`)
      const mode = relid === undefined ? undefined : noted?.modes.get(relid)
      return {
        schema: v.schemaname,
        name: v.viewname,
        columns: relid !== undefined ? (columnsByRel.get(relid) ?? []) : [],
        definition: relid !== undefined && stubs?.relations.has(relid) ? '' : v.definition,
        writeRewrites: writeRewritesFor(relid),
        ...claimsOf(noted?.relations, relid),
        ...(mode ? { mode } : {}),
      }
    })
    .sort(bySchemaName)

  for (const view of [...views, ...materializedViews])
    await readArrayDimensions(
      view.columns,
      (view.claims ?? []).map((claim) => `CHECK (${claim})`),
    )

  // --- Indexes. ---
  const indexes: IndexInfo[] = indexRows
    .map((ix) => ({
      schema: ix.schema,
      name: ix.name,
      tableSchema: ix.table_schema,
      tableName: ix.table_name,
      // indkey's attnums are relative to the *table* (indrelid), not the index.
      // We resolve via the table's columns. For the index we only know the
      // index relid; the table relid isn't returned, so resolve against the
      // table columns by matching table name. Simpler: resolve by looking up
      // the table's relid from tableRows.
      columns: resolveIndexColumns(ix, tableRows, attnumIdx),
      unique: ix.indisunique,
      primary: ix.indisprimary,
      partial: ix.partial,
      method: ix.amname,
      definition: ix.definition,
    }))
    .sort((a, b) =>
      a.schema < b.schema
        ? -1
        : a.schema > b.schema
          ? 1
          : a.name < b.name
            ? -1
            : a.name > b.name
              ? 1
              : 0,
    )

  // --- Functions. ---
  const functions: FunctionInfo[] = functionRows
    // A stub's function is one pgsid cannot read, as the extension's own is: its body is no fact.
    .map((f) =>
      stubs?.functions.has(f.oid)
        ? { ...f, language: 'c', prosrc: '', definition: '', namespaces: null }
        : f,
    )
    .map((f) => ({
      schema: f.schema,
      name: f.name,
      argTypes: f.arg_types,
      args: resolveFunctionArgs(
        f,
        typeNames,
        captureTsvectorDefaultContexts(
          f.defaults_tree,
          f.argdefaults ?? [],
          tsvectorTypes,
          rowIdentities,
          { types: typesByOid, roots: tsvectorContainers },
        ),
        captureArrayDefaultContexts(
          f.defaults_tree,
          f.argdefaults ?? [],
          rowIdentities,
          arrayStorage,
        ),
        captureTsqueryDefaultContexts(
          f.defaults_tree,
          f.argdefaults ?? [],
          tsqueryTypes,
          rowIdentities,
          utf8,
          { types: typesByOid, roots: tsqueryContainers },
        ),
      ),
      // `pg_get_function_result` answers NULL for a PROCEDURE — it returns no
      // rows, so there is no result to render — while `FunctionInfo.returnType`
      // is declared `string` and eight readers do prefix or regex work on it.
      // The empty rendering is the honest one (a procedure's result shape is
      // nothing) and it matches none of them, where the raw NULL crashed the
      // first caller to meet a procedure.
      returnType: f.return_type ?? '',
      returnTypeOid: f.return_type_oid,
      returnsSet: f.proretset,
      ...claimsOf(noted?.functions, f.oid),
      language: f.language,
      isProcedure: f.prokind === 'p',
      isAggregate: f.prokind === 'a',
      aggInitVal: f.agg_init_val ?? null,
      aggTransFn: f.agg_trans_fn ?? null,
      aggFinalFn: f.agg_final_fn ?? null,
      isWindow: f.prokind === 'w',
      securityDefiner: f.prosecdef,
      owner: f.owner,
      strict: f.proisstrict,
      volatile: mapVolatility(f.provolatile),
      cost: f.procost,
      rows: f.prorows,
      config: f.proconfig,
      namespaces: f.namespaces,
      identity: `function:${JSON.stringify([f.schema, f.name])}(${(f.identity_args ?? []).join(',')})`,
      support:
        f.support_name === null
          ? null
          : `function:${JSON.stringify([f.support_schema, f.support_name])}(${(f.support_args ?? []).join(',')})`,
      body: f.prosrc,
      definition: f.definition,
    }))
    .sort(bySchemaName)

  // --- Enums. ---
  const enumValuesByType = new Map<number, string[]>()
  const enumOidsByType = new Map<number, number[]>()
  for (const ev of enumValueRows) {
    const arr = enumValuesByType.get(ev.enumtypid)
    if (arr) arr.push(ev.enumlabel)
    else enumValuesByType.set(ev.enumtypid, [ev.enumlabel])
    const oids = enumOidsByType.get(ev.enumtypid)
    if (oids) oids.push(ev.oid)
    else enumOidsByType.set(ev.enumtypid, [ev.oid])
  }
  const enums: EnumInfo[] = enumTypeRows
    .map((e) => ({
      schema: e.schema,
      name: e.name,
      values: enumValuesByType.get(e.oid) ?? [],
      valueOids: enumOidsByType.get(e.oid) ?? [],
      oid: e.oid,
      outputFunction: `function:${JSON.stringify([e.output_schema, e.output_name])}(${e.output_args.join(',')})`,
      inputFunction: `function:${JSON.stringify([e.input_schema, e.input_name])}(${e.input_args.join(',')})`,
      inputSources: e.input_sources,
      jsonConversion: e.json_conversion,
    }))
    .sort(bySchemaName)

  // --- Domains. ---
  const dimensionsOfDomain = new Map<number, readonly number[]>()
  const domainsByOid = new Map(domainRows.map((d) => [d.oid, d]))
  const domainDimensions = async (oid: number): Promise<readonly number[] | undefined> => {
    const row = domainsByOid.get(oid)
    if (!row) return undefined
    const known = dimensionsOfDomain.get(oid)
    if (known) return known
    const checks = (row.check_exprs ?? [])
      .map(({ definition }) => definition)
      .filter((definition) => !definition.endsWith(' NOT VALID'))
    let left: readonly number[] | undefined
    for (const own of [
      await domainDimensions(row.base_type_oid),
      await checkedDimensions('value', checks),
      noted?.domains.get(oid),
    ])
      if (own) left = left ? left.filter((count) => own.includes(count)) : own
    if (!left?.length) return undefined
    dimensionsOfDomain.set(oid, left)
    return left
  }
  for (const { oid } of domainRows) await domainDimensions(oid)
  const domains: DomainInfo[] = domainRows
    .map((d) => ({
      schema: d.schema,
      name: d.name,
      quotedName: d.quoted_name,
      printedName: d.printed_name,
      oid: d.oid,
      baseTypeOid: d.base_type_oid,
      baseTypeName: d.base_type_name,
      baseTypeMod: d.base_type_mod,
      isRowType: d.is_row_type,
      collationByCodePoint: d.collation_by_code_point,
      collationDeterministic: d.collation_deterministic,
      collationIsDefault: d.collation_is_default,
      collation: d.collation,
      valueCollation: {
        collation: d.value_collation,
        collationByCodePoint: d.value_collation_by_code_point,
        collationDeterministic: d.value_collation_deterministic,
        collationIsDefault: d.value_collation_is_default,
      },
      notNull: d.not_null,
      ...(dimensionsOfDomain.has(d.oid) ? { arrayDimensions: dimensionsOfDomain.get(d.oid)! } : {}),
      default: d.default_expr,
      checks: (d.check_exprs ?? []).map((check) => {
        const arrayConstants = captureArrayConstantContext(
          check.coercion_tree,
          check.definition,
          rowIdentities,
          arrayStorage,
        )
        const tsqueryConstants = captureTsqueryConstantContext(
          check.coercion_tree,
          check.definition,
          tsqueryTypes,
          rowIdentities,
          utf8,
          { types: typesByOid, roots: tsqueryContainers },
        )
        const tsvectorConstants = captureTsvectorConstantContext(
          check.coercion_tree,
          check.definition,
          tsvectorTypes,
          rowIdentities,
          { types: typesByOid, roots: tsvectorContainers },
        )
        const xmlConstants = captureXmlConstantContext(
          check.coercion_tree,
          check.definition,
          xmlTypes,
          rowIdentities,
          utf8,
          xmlArrays,
          { types: typesByOid, roots: xmlContainers },
        )
        const coercionContext = captureDomainCoercionContext(
          check.coercion_tree,
          check.definition,
          domainIdentities,
          rowIdentities,
        )
        const rowCoercionContext = captureRowCoercionContext(
          check.coercion_tree,
          check.definition,
          rowIdentities,
          rowExpressions(),
        )
        const arrayConstructorContext = captureArrayConstructorContext(
          check.coercion_tree,
          check.definition,
          typeIdentities,
          rowIdentities,
        )
        const planningFacts = checkPlannings.get(check)
        return {
          name: check.name,
          definition: check.definition,
          ...(planningFacts ? { planningFacts } : {}),
          ...(arrayConstants ? { arrayConstants } : {}),
          ...(tsvectorConstants ? { tsvectorConstants } : {}),
          ...(tsqueryConstants ? { tsqueryConstants } : {}),
          ...(xmlConstants ? { xmlConstants } : {}),
          ...(arrayConstructorContext ? { arrayConstructorContext } : {}),
          ...(coercionContext ? { coercionContext } : {}),
          ...(rowCoercionContext ? { rowCoercionContext } : {}),
        }
      }),
    }))
    .sort(bySchemaName)

  await captureMoneyLiterals(pg, tables, domains, rangeTypes)

  for (const check of [
    ...tables.flatMap((table) => table.constraints.filter((c) => c.type === 'check')),
    ...domains.flatMap((domain) => domain.checks),
  ]) {
    const named = localeCollations.filter(({ name }) =>
      check.definition.includes(name.replaceAll('"', '""')),
    )
    if (/\bCOLLATE\b/u.test(check.definition) && named.length) check.localeCollations = named
  }

  // --- Composite types (user-defined CREATE TYPE AS (...), not table row types). ---
  const attrsByRel = new Map<number, CompositeTypeAttrInfo[]>()
  for (const a of compositeAttrRows) {
    const ai: CompositeTypeAttrInfo = {
      name: a.name,
      typeOid: a.type_oid,
      typeName: a.type_name,
    }
    const arr = attrsByRel.get(a.typrelid)
    if (arr) arr.push(ai)
    else attrsByRel.set(a.typrelid, [ai])
  }
  const compositeTypes: CompositeTypeInfo[] = compositeTypeRows
    .map((t) => ({
      schema: t.schema,
      name: t.name,
      attributes: attrsByRel.get(t.typrelid) ?? [],
    }))
    .sort(bySchemaName)

  // --- Sequences. ---
  const sequences: SequenceInfo[] = sequenceRows
    .map((s) => {
      const ownedTable =
        s.owned_by_schema && s.owned_by_table ? `${s.owned_by_schema}.${s.owned_by_table}` : null
      return {
        schema: s.schema,
        name: s.name,
        typeOid: s.type_oid,
        typeName: s.type_name,
        start: s.start,
        increment: s.increment,
        min: s.min,
        max: s.max,
        cache: s.cache,
        cycle: s.cycle,
        ownedByTable: ownedTable,
        ownedByColumn: s.owned_by_column,
      }
    })
    .sort(bySchemaName)

  // --- Extensions. ---
  const extensions: ExtensionInfo[] = extensionRows
    .map((e) => ({
      name: e.name,
      version: e.version,
      schema: e.schema,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  // --- Schemas. ---
  const schemas: SchemaInfo[] = schemaRows
    .map((s) => ({
      name: s.name,
      owner: s.owner,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  const operators = operatorRows.map((o) => ({
    schema: o.schema,
    name: o.name,
    leftType: o.left_type,
    rightType: o.right_type,
    functionSchema: o.function_schema,
    functionName: o.function_name,
    strict: o.strict,
    resultType: o.result_type,
    volatility: o.volatility,
    identity: operatorIdentity(o.schema, o.name, o.left, o.right),
    negator:
      o.negator_name === null
        ? null
        : operatorIdentity(o.negator_schema!, o.negator_name, o.negator_left, o.negator_right),
    cost: o.cost,
    canHash: o.can_hash,
    canMerge: o.can_merge,
  }))

  const permanent = (relation: { schema: string }) => relation.schema !== 'pg_temp'
  const temporary = {
    tables: tables.filter((table) => !permanent(table)),
    views: views.filter((view) => !permanent(view)),
  }

  return {
    tables: tables.filter(permanent),
    views: views.filter(permanent),
    ...(temporary.tables.length || temporary.views.length ? { temporary } : {}),
    materializedViews,
    indexes,
    functions,
    operators,
    enums,
    domains,
    compositeTypes,
    compositeTypeGraph,
    externalTypes,
    ...(localeCollations.length ? { localeCollations } : {}),
    rangeTypes,
    sequences,
    extensions,
    schemas,
    builtinStrictFunctions,
    builtinTableFunctions,
    builtinSetReturningFunctions,
    builtinAggregateFunctions,
    builtinFunctionNames,
    builtinPolymorphicFunctions,
    builtinPolymorphicArraySignatures,
    builtinFunctionSignatures,
    builtinOperatorSignatures,
    builtinValueOperatorSignatures,
    builtinImplicitCasts,
    builtinCasts,
    builtinTypeKinds,
    builtinTypeNameAliases,
    builtinImmutableIoTypes,
    builtinFunctionVolatilities,
    builtinOperatorVolatilities,
    builtinBtreeStrategies,
    builtinEqualityNegators,
    operatorBtreeComparisons,
    operatorHashComparisons,
    userTypeResolution,
  }
}

/**
 * Resolve an index's key column names. `indkey` attnums are relative to the
 * *table* (indrelid); we look up the table relid by (schema, name) from the
 * table rows, then resolve attnums via the global attnum index.
 */
function resolveIndexColumns(
  ix: IndexRow,
  tableRows: TableRow[],
  attnumIdx: Map<string, string>,
): string[] {
  // Find the table's relid by matching schema + table name.
  let tableOid: number | undefined
  for (const t of tableRows) {
    if (t.schema === ix.table_schema && t.name === ix.table_name) {
      tableOid = t.oid
      break
    }
  }
  if (tableOid === undefined) return []
  return resolveAttnums(tableOid, toNumArray(ix.indkey), attnumIdx)
}

/**
 * Look up `pg_class.oid` for every (schema, name) of a given relkind in user
 * schemas, in a single query. Used to attach the right column list to each
 * view/matview (the view-definition queries don't expose the OID).
 */
async function queryRelIdsByKind(
  pg: PGlite,
  relkind: string,
  declared: ReadonlySet<number> | undefined,
): Promise<Map<string, number>> {
  const res = await pg.query<{ oid: number; schema: string; name: string }>(
    `SELECT c.oid, ${SCHEMA} AS schema, c.relname AS name
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind = $1 AND ${userRelations(declared)};`,
    [relkind],
  )
  const out = new Map<string, number>()
  for (const r of res.rows) out.set(`${r.schema}.${r.name}`, r.oid)
  return out
}

// ---------------------------------------------------------------------------
// Individual catalog queries
// ---------------------------------------------------------------------------

/** All type OIDs → canonical names (format_type). Used for arg-type resolution. */
/**
 * Plain tables ('r'), partitioned tables ('p' — the parents; their
 * partitions arrive as 'r'), and foreign tables ('f'). A relation absent
 * here is one the nullability walk REFUSES rather than resolves — star
 * expansion over an unknown relation would silently drop its columns — so
 * the capture set is the resolution set.
 */
async function queryTables(
  pg: PGlite,
  declared: ReadonlySet<number> | undefined,
): Promise<TableRow[]> {
  const res = await pg.query<TableRow>(
    `SELECT c.oid, ${SCHEMA} AS schema, c.relname AS name, c.relkind, c.reloptions
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p', 'f', 'S') AND ${userRelations(declared)}
     ORDER BY n.nspname, c.relname;`,
  )
  return res.rows
}

interface PartitionBoundRow {
  oid: number
  strategy: string
  is_default: boolean
  definition: string | null
  parent_schema: string
  parent_name: string
  spec: string
}

/**
 * One row per PARTITION (relispartition): how its immediate parent
 * partitions, whether it is the parent's DEFAULT partition
 * (pg_partitioned_table.partdefid), and the bound as the boolean
 * expression PostgreSQL enforces. Captured for every strategy; the
 * adapter gates which become facts. pg_get_partition_constraintdef
 * returns NULL for non-partitions and for a DEFAULT partition alone at
 * its level (no sibling bounds to negate).
 */
async function queryPartitionBounds(pg: PGlite): Promise<PartitionBoundRow[]> {
  const res = await pg.query<PartitionBoundRow>(
    `SELECT c.oid, pt.partstrat AS strategy,
            c.oid = pt.partdefid AS is_default,
            pg_get_partition_constraintdef(c.oid) AS definition,
            pn.nspname AS parent_schema, p.relname AS parent_name,
            pg_get_expr(c.relpartbound, c.oid) AS spec
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_inherits i ON i.inhrelid = c.oid
     JOIN pg_partitioned_table pt ON pt.partrelid = i.inhparent
     JOIN pg_class p ON p.oid = i.inhparent
     JOIN pg_namespace pn ON pn.oid = p.relnamespace
     WHERE c.relispartition AND c.relkind IN ('r', 'p', 'f') AND ${USER_NS};`,
  )
  return res.rows
}

interface PartitionKeyRow {
  oid: number
  strategy: string
  column_name: string | null
  collation_schema: string | null
  collation_name: string | null
  support_schema: string | null
  support_name: string | null
  expressions: string | null
  expressions_select: string | null
}

/**
 * One row per partition key column of a partitioned table, in key order,
 * with the support function tuple routing calls as RelationBuildPartitionKey
 * finds it: the operator class's procedure number 1 (the btree comparison)
 * for list and range, number 2 (the seeded hash) for hash, between the
 * class's input type and itself. The table's expression keys come as their
 * deparsed list, and as a select of that list from the table.
 */
async function queryPartitionKeys(pg: PGlite): Promise<PartitionKeyRow[]> {
  const res = await pg.query<PartitionKeyRow>(
    `SELECT pt.partrelid AS oid, pt.partstrat AS strategy,
            a.attname AS column_name,
            cn.nspname AS collation_schema, co.collname AS collation_name,
            fn.nspname AS support_schema, f.proname AS support_name,
            pg_get_expr(pt.partexprs, pt.partrelid) AS expressions,
            CASE WHEN pt.partexprs IS NOT NULL THEN
              format('SELECT %s FROM ONLY %I.%I',
                     pg_get_expr(pt.partexprs, pt.partrelid), n.nspname, c.relname)
            END AS expressions_select
     FROM pg_partitioned_table pt
     JOIN pg_class c ON c.oid = pt.partrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     CROSS JOIN LATERAL generate_series(0, pt.partnatts - 1) AS k(position)
     JOIN pg_opclass oc ON oc.oid = pt.partclass[k.position]
     LEFT JOIN pg_attribute a
       ON a.attrelid = pt.partrelid AND a.attnum = pt.partattrs[k.position]
     LEFT JOIN pg_collation co ON co.oid = pt.partcollation[k.position]
     LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace
     LEFT JOIN pg_amproc ap
       ON ap.amprocfamily = oc.opcfamily
      AND ap.amproclefttype = oc.opcintype
      AND ap.amprocrighttype = oc.opcintype
      AND ap.amprocnum = CASE pt.partstrat WHEN 'h' THEN 2 ELSE 1 END
     LEFT JOIN pg_proc f ON f.oid = ap.amproc
     LEFT JOIN pg_namespace fn ON fn.oid = f.pronamespace
     WHERE ${USER_NS}
     ORDER BY pt.partrelid, k.position;`,
  )
  return res.rows
}

/**
 * The types a partitioned table's expression keys compute, in key order, by
 * table: the result types of a select of those expressions from the table,
 * which the server describes without running it, as format_type names them.
 */
async function queryPartitionExpressionTypes(
  pg: PGlite,
  rows: readonly PartitionKeyRow[],
): Promise<Map<number, string[]>> {
  const types = new Map<number, string[]>()
  for (const row of rows) {
    if (row.expressions_select === null || types.has(row.oid)) continue
    const described = await pg.describeQuery(row.expressions_select)
    const named = await pg.query<{ name: string }>(
      `SELECT format_type(t.oid, NULL) AS name
       FROM unnest($1::oid[]) WITH ORDINALITY AS t(oid, position)
       ORDER BY t.position;`,
      [described.resultFields.map((field) => field.dataTypeID)],
    )
    types.set(
      row.oid,
      named.rows.map((type) => type.name),
    )
  }
  return types
}

// The collations of another encoding than the database's cannot be named in it.
async function queryLocaleCollations(pg: PGlite): Promise<LocaleCollation[]> {
  const usable = (row: string): string =>
    `${row}.collencoding IN (-1, (SELECT encoding FROM pg_database WHERE datname = current_database()))`
  return (
    await pg.query<LocaleCollation & { ctype: string | null; order: string | null }>(
      `SELECT n.nspname AS schema, c.collname AS name, ${collationCtypeSql('c')} AS ctype,
              ${collationOrderSql('c')} AS "order", ${collationByCodePointSql('c')} AS "byCodePoint",
              NOT EXISTS (SELECT 1 FROM pg_collation o
                WHERE o.collname = c.collname AND o.oid <> c.oid AND ${usable('o')}) AS sole
         FROM pg_collation c JOIN pg_namespace n ON n.oid = c.collnamespace
        WHERE c.collprovider IN ('b', 'c') AND ${usable('c')}
          AND NOT (n.nspname = 'pg_catalog' AND c.collname IN ('C', 'POSIX'))
        ORDER BY n.nspname COLLATE "C", c.collname COLLATE "C"`,
    )
  ).rows.map(({ ctype, order, ...collation }) => ({
    ...collation,
    ...(ctype === null ? {} : { ctype }),
    ...(order === null ? {} : { order }),
  }))
}

// What a row of pg_collation says of a collation, each NULL where the outer join found no row.
const collationColumns = (row: string, prefix = ''): string =>
  `${row}.collisdeterministic AS ${prefix}collation_deterministic,
            CASE WHEN ${row}.oid IS NOT NULL THEN json_strip_nulls(json_build_object('schema',
              (SELECT ns.nspname FROM pg_namespace ns WHERE ns.oid = ${row}.collnamespace),
              'name', ${row}.collname, 'ctype', ${collationCtypeSql(row)},
              'order', ${collationOrderSql(row)})) END AS ${prefix}collation,
            ${row}.oid = 'pg_catalog."default"'::regcollation AS ${prefix}collation_is_default,
            ${collationByCodePointSql(row)} AS ${prefix}collation_by_code_point`

/**
 * Columns for tables (relkind 'r'/'p'/'f' — the same set queryTables
 * captures), views ('v'), and materialized views ('m'). One row per
 * (relid, attnum). Sorted by relid then attnum so grouping preserves
 * column order.
 */
async function queryColumns(
  pg: PGlite,
  declared: ReadonlySet<number> | undefined,
): Promise<ColumnRow[]> {
  const res = await pg.query<ColumnRow>(
    `${TYPE_SHAPES}
     SELECT a.attrelid, a.attname AS name, a.attnum,
            a.atttypid AS type_oid,
            format_type(a.atttypid, a.atttypmod) AS type_name,
            shape.is_row_type,
            a.atttypmod AS type_mod,
            a.attnotnull AND NOT EXISTS (SELECT 1 FROM pg_constraint nn
              WHERE nn.conrelid = a.attrelid AND nn.contype = 'n' AND nn.conkey = ARRAY[a.attnum]
                AND NOT nn.convalidated) AS not_null,
            a.attnotnull AS not_null_written,
            (ad.adbin IS NOT NULL) AS has_default,
            pg_get_expr(ad.adbin, ad.adrelid) AS default_expr,
            a.attgenerated AS generated,
            a.attidentity AS identity,
            ${collationColumns('co')}
     FROM pg_attribute a
     JOIN type_shapes shape ON shape.oid = a.atttypid
     JOIN pg_class c ON c.oid = a.attrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
     LEFT JOIN pg_collation co ON co.oid = a.attcollation
     WHERE c.relkind IN ('r', 'p', 'f', 'v', 'm', 'S')
       AND ${userRelations(declared)}
       AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY a.attrelid, a.attnum;`,
  )
  return res.rows
}

/**
 * Every inheritance edge, unfiltered by namespace: a child outside the
 * captured namespaces (a temp child, say) still contributes rows to a tree
 * scan of its parent, and the conjunction must know it exists even when its
 * columns were not captured.
 */
async function queryInherits(pg: PGlite): Promise<InheritsRow[]> {
  const res = await pg.query<InheritsRow>(`SELECT inhrelid, inhparent FROM pg_inherits;`)
  return res.rows
}

/**
 * User triggers (tgisinternal excludes the FK/constraint machinery), with the
 * packed tgtype: bit 0 ROW, bit 1 BEFORE, bits 2/3/4 INSERT/DELETE/UPDATE,
 * bit 6 INSTEAD (encodings measured against real triggers).
 *
 * Deliberately unfiltered by namespace: `writeRewritesTree` unions a parent's
 * hooks over its inheritance subtree, and a descendant outside the captured
 * namespaces (a temp child, say) still rewrites rows written through the
 * parent. System relations contribute nothing — their machinery is
 * tgisinternal.
 */
async function queryTriggers(pg: PGlite): Promise<TriggerRow[]> {
  const res = await pg.query<TriggerRow>(
    `SELECT t.tgrelid, t.tgtype
     FROM pg_trigger t
     WHERE NOT t.tgisinternal;`,
  )
  return res.rows
}

/**
 * Rewrite rules other than a view's own `_RETURN` SELECT rule. ev_type is a
 * CmdType character: '1' SELECT, '2' UPDATE, '3' INSERT, '4' DELETE
 * (measured — pg_settings' update rules carry '2').
 */
async function queryRewriteRules(pg: PGlite): Promise<RewriteRuleRow[]> {
  const res = await pg.query<RewriteRuleRow>(
    `SELECT r.ev_class, r.ev_type, r.is_instead
     FROM pg_rewrite r
     JOIN pg_class c ON c.oid = r.ev_class
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE r.rulename <> '_RETURN' AND ${USER_NS};`,
  )
  return res.rows
}

async function queryConstraints(
  pg: PGlite,
  declared: ReadonlySet<number> | undefined,
): Promise<ConstraintRow[]> {
  const res = await pg.query<ConstraintRow>(
    `SELECT con.conname AS name, con.contype, con.conrelid, con.confrelid,
            CASE WHEN tn.oid = pg_my_temp_schema() THEN 'pg_temp' ELSE tn.nspname END AS foreign_schema,
            tc.relname AS foreign_table,
            con.conkey, con.confkey,
            pg_get_constraintdef(con.oid) AS definition, con.conbin::text AS coercion_tree,
            con.convalidated AS validated,
            con.conenforced AS enforced,
            con.connoinherit AS noinherit,
            con.condeferrable AS deferrable,
            con.conparentid <> 0 AS inherited_clone
     FROM pg_constraint con
     JOIN pg_class c ON c.oid = con.conrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_class tc ON tc.oid = con.confrelid
     LEFT JOIN pg_namespace tn ON tn.oid = tc.relnamespace
     WHERE ${userRelations(declared)}
       -- A constraint trigger's row names a trigger and states no condition on rows.
       AND con.contype <> 't';`,
  )
  return res.rows
}

async function queryViews(pg: PGlite): Promise<ViewRow[]> {
  const res = await pg.query<ViewRow>(
    `SELECT CASE WHEN schemaname = t.nspname THEN 'pg_temp' ELSE schemaname END AS schemaname,
            viewname, definition,
            (SELECT lower(option_value)
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace,
             LATERAL pg_options_to_table(c.reloptions)
             WHERE n.nspname = schemaname AND c.relname = viewname
               AND option_name = 'check_option') AS check_option
     FROM pg_views LEFT JOIN pg_namespace t ON t.oid = pg_my_temp_schema()
     WHERE schemaname NOT IN ${USER_SCHEMA_EXCLUDE}
       AND (schemaname NOT LIKE 'pg_temp_%' OR schemaname = t.nspname)
       AND schemaname NOT LIKE 'pg_toast_temp_%'
     ORDER BY schemaname, viewname;`,
  )
  return res.rows
}

async function queryMatViews(pg: PGlite): Promise<ViewRow[]> {
  const res = await pg.query<ViewRow>(
    `SELECT schemaname, matviewname AS viewname, definition
     FROM pg_matviews
     WHERE schemaname NOT IN ${USER_SCHEMA_EXCLUDE}
       AND schemaname NOT LIKE 'pg_temp_%'
       AND schemaname NOT LIKE 'pg_toast_temp_%'
     ORDER BY schemaname, matviewname;`,
  )
  return res.rows
}

/**
 * One row per index the schema author DECLARED.
 *
 * `relkind = 'i'` alone captured the wrong set on a partitioned table:
 * `CREATE INDEX` there creates the declared index as relkind 'I' plus one
 * relkind 'i' CLONE per partition, so the declaration was dropped and its
 * clones — named after the partitions, which no migration mentions —
 * registered in its place. Both halves are fixed here: 'I' joins the capture,
 * and `relispartition` (true only for an index that is part of a partitioned
 * index) removes the clones.
 *
 * An index written directly on a partition keeps its row: `relispartition` is
 * false until a parent partitioned index adopts it, at which point it IS a
 * clone of that declaration (measured).
 */
async function queryIndexes(pg: PGlite): Promise<IndexRow[]> {
  const res = await pg.query<IndexRow>(
    `SELECT c.oid, n.nspname AS schema, c.relname AS name,
            tn.nspname AS table_schema, tc.relname AS table_name,
            i.indkey, i.indisunique, i.indisprimary,
            pg_get_expr(i.indpred, i.indrelid) AS partial,
            am.amname,
            pg_get_indexdef(c.oid) AS definition
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_index i ON i.indexrelid = c.oid
     JOIN pg_class tc ON tc.oid = i.indrelid
     JOIN pg_namespace tn ON tn.oid = tc.relnamespace
     JOIN pg_am am ON am.oid = c.relam
     WHERE c.relkind IN ('i', 'I') AND NOT c.relispartition AND ${USER_NS}
     ORDER BY n.nspname, c.relname;`,
  )
  return res.rows
}

/**
 * Functions/procedures in user schemas. Extension functions (deptype='e') are
 * INCLUDED — they're part of the schema state even though the validate
 * pipeline skips them. Aggregates are included too (prokind='a') for the
 * snapshot; the diff handles them like any function.
 */
async function queryFunctions(pg: PGlite): Promise<FunctionRow[]> {
  const res = await pg.query<FunctionRow>(
    `SELECT p.oid, n.nspname AS schema, p.proname AS name,
            pg_get_function_identity_arguments(p.oid) AS arg_types,
            pg_get_function_result(p.oid) AS return_type,
            p.prorettype AS return_type_oid,
            l.lanname AS language,
            p.prokind,
            p.proretset,
            p.prosecdef,
            pg_get_userbyid(p.proowner) AS owner,
            p.proisstrict,
            p.provolatile,
            p.procost,
            p.prorows,
            p.proconfig,
            CASE WHEN l.lanname = 'sql' THEN (
              SELECT coalesce(json_agg(json_build_object(
                       'name', ns.nspname,
                       'types', ARRAY(
                         SELECT t.typname::text FROM pg_type t
                         WHERE t.typnamespace = ns.oid ORDER BY 1))
                     ORDER BY ns.nspname), '[]'::json)
              FROM pg_namespace ns
              WHERE ns.nspname NOT LIKE 'pg\\_temp\\_%'
                AND ns.nspname NOT LIKE 'pg\\_toast\\_temp\\_%')
            END AS namespaces,
            sn.nspname AS support_schema, sp.proname AS support_name,
            (SELECT array_agg(${catalogIdentifierSql('stn.nspname')} || '.' || ${catalogIdentifierSql('st.typname')} ORDER BY u.ord)
               FROM unnest(sp.proargtypes) WITH ORDINALITY AS u(t, ord)
               JOIN pg_type st ON st.oid = u.t JOIN pg_namespace stn ON stn.oid = st.typnamespace)
              AS support_args,
            (SELECT array_agg(${catalogIdentifierSql('itn.nspname')} || '.' || ${catalogIdentifierSql('it.typname')} ORDER BY u.ord)
               FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, ord)
               JOIN pg_type it ON it.oid = u.t JOIN pg_namespace itn ON itn.oid = it.typnamespace)
              AS identity_args,
            p.prosrc,
            -- pg_get_functiondef raises "is an aggregate function" (42809,
            -- ruleutils.c) for prokind 'a' — it supports only functions and
            -- procedures — so aggregates snapshot with a NULL definition.
            CASE WHEN p.prokind != 'a'
                 THEN pg_get_functiondef(p.oid)
                 ELSE NULL
            END AS definition,
            p.proallargtypes,
            p.proargtypes::text AS proargtypes,
            p.proargnames,
            p.proargmodes,
            p.pronargs,
            p.pronargdefaults,
            -- One default expression per argument POSITION. The second
            -- argument of pg_get_function_arg_default indexes the FULL
            -- argument list (it maps that position to the input-argument
            -- number itself, and answers NULL for an OUT position —
            -- measured), so the array lines up with proallargtypes and needs
            -- no mode arithmetic on this side. Skipped entirely for the
            -- functions that have no defaults, which is nearly all of them.
            CASE WHEN p.pronargdefaults > 0
                 THEN ARRAY(SELECT pg_get_function_arg_default(p.oid, i)
                            FROM generate_series(
                                   1,
                                   coalesce(array_length(p.proallargtypes, 1), p.pronargs)
                                 ) i)
                 ELSE NULL
            END AS argdefaults,p.proargdefaults::text AS defaults_tree,
            a.agginitval AS agg_init_val,
            -- The aggregate's transition and final functions, rendered as the
            -- key fnBodyAsts is keyed by, so the walk can reach a body it
            -- already holds. Built from the same
            -- pg_get_function_identity_arguments the key uses, rather than
            -- from regprocedure, which renders a DIFFERENT argument list
            -- (no parameter names) and would match nothing.
            tn.nspname || '.' || tf.proname
              || '(' || pg_get_function_identity_arguments(tf.oid) || ')'
              AS agg_trans_fn,
            fn.nspname || '.' || ff.proname
              || '(' || pg_get_function_identity_arguments(ff.oid) || ')'
              AS agg_final_fn
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     JOIN pg_language l ON l.oid = p.prolang
     LEFT JOIN pg_aggregate a ON a.aggfnoid = p.oid
     LEFT JOIN pg_proc tf ON tf.oid = a.aggtransfn
     LEFT JOIN pg_namespace tn ON tn.oid = tf.pronamespace
     LEFT JOIN pg_proc ff ON ff.oid = a.aggfinalfn
     LEFT JOIN pg_namespace fn ON fn.oid = ff.pronamespace
     LEFT JOIN pg_proc sp ON sp.oid = p.prosupport
     LEFT JOIN pg_namespace sn ON sn.oid = sp.pronamespace
     WHERE ${USER_NS}
     ORDER BY n.nspname, p.proname;`,
  )
  return res.rows
}

/**
 * pg_catalog function names whose EVERY plain-function overload is declared
 * STRICT — the source of truth the strict-expression closures consult,
 * replacing hand-curated measurement. Name-level bool_and is what makes the
 * unknown-overload policy sound: whichever overload PostgreSQL resolves, it
 * is strict. prokind = 'f' excludes aggregates and window functions, whose
 * NULL semantics are not per-row strictness.
 */
/**
 * pg_catalog functions that emit MORE THAN A BARE SCALAR in FROM position,
 * as `TABLE(col type, …)` — the rendering `columnsForReturnType` already
 * consumes.
 *
 * `pg_get_function_result` is useless for these: a builtin declared with OUT
 * parameters renders as `SETOF record` (measured — json_each, jsonb_each,
 * pg_get_keywords all do), while the column names and types live in
 * proargnames/proallargtypes. So the shape is reassembled here from the
 * output-mode arguments ('o' OUT, 't' TABLE, 'b' INOUT).
 *
 * Without it the walk falls to its unknown-function guess — ONE column named
 * after the function — which is right for `generate_series` and wrong for
 * every builtin with named output columns: `SELECT * FROM json_each(...)`
 * has two (`key`, `value`), and `jsonb_array_elements` has one named
 * `value`, the same arity as the guess and a different name.
 *
 * A name whose overloads disagree on the rendered shape is EXCLUDED and
 * keeps the guess — no such name exists in PG18 (measured), but the
 * consensus rule is what makes name-level capture sound at all.
 *
 * ENVIRONMENT, not schema, exactly like `builtinStrictFunctions`: it
 * describes the PostgreSQL version, never changes with a migration, and is
 * absent from the diff's comparable states.
 */
async function queryBuiltinTableFunctions(pg: PGlite): Promise<Record<string, string>> {
  const res = await pg.query<{ name: string; shape: string }>(
    `WITH outs AS (
       SELECT p.oid, p.proname AS name,
              string_agg(
                quote_ident(a.argname) || ' ' || format_type(a.argtype, NULL),
                ', ' ORDER BY a.ord
              ) AS cols
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       CROSS JOIN LATERAL unnest(p.proallargtypes, p.proargmodes, p.proargnames)
            WITH ORDINALITY AS a(argtype, argmode, argname, ord)
       WHERE n.nspname = 'pg_catalog'
         AND p.prokind = 'f'
         AND a.argmode IN ('o', 't', 'b')
         AND a.argname IS NOT NULL
       GROUP BY p.oid, p.proname
     )
     SELECT name, min(cols) AS shape
     FROM outs
     GROUP BY name
     HAVING count(DISTINCT cols) = 1
     ORDER BY name;`,
  )
  const out: Record<string, string> = {}
  for (const row of res.rows) out[row.name] = `TABLE(${row.shape})`
  return out
}

/**
 * pg_catalog function names with at least one SET-RETURNING overload — the
 * measured replacement for a hand-curated table of 21 names (adversarial-3
 * finding 1). See CatalogSnapshot.builtinSetReturningFunctions for why the
 * quantifier is bool_or and why this is ENVIRONMENT rather than schema.
 */
async function queryBuiltinSetReturningFunctions(pg: PGlite): Promise<string[]> {
  const res = await pg.query<{ name: string }>(
    `SELECT p.proname AS name
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'pg_catalog' AND p.prokind = 'f'
     GROUP BY p.proname
     HAVING bool_or(p.proretset)
     ORDER BY p.proname;`,
  )
  return res.rows.map((r) => r.name)
}

/**
 * Every pg_catalog function name — the set PostgreSQL searches implicitly
 * and FIRST (adversarial-3 finding 6). See
 * CatalogSnapshot.builtinFunctionNames.
 */
async function queryBuiltinFunctionNames(pg: PGlite): Promise<string[]> {
  const res = await pg.query<{ name: string }>(
    `SELECT DISTINCT p.proname AS name
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'pg_catalog' AND p.prokind = 'f'
     ORDER BY p.proname;`,
  )
  return res.rows.map((r) => r.name)
}

/**
 * pg_catalog function names with a POLYMORPHIC return type, where the type
 * a call actually yields comes from its arguments. See
 * CatalogSnapshot.builtinPolymorphicFunctions.
 *
 * The predicate is the `any…` type NAMES, not `typtype = 'p'`. Those are not
 * the same question and the difference is 572 names against 65: `'p'` is
 * PSEUDO-type, which also covers `trigger`, `void`, `cstring`, `record`,
 * `internal` and the handler types, none of which is polymorphic. The
 * direction was safe — the only consumer concludes `scalar` from a builtin
 * being NON-polymorphic, so over-capture refuses where PostgreSQL would have
 * answered — but it made a documented 68-name set silently nine times wider
 * than its own comment. Found by the catalog-feature census while
 * classifying `pg_type.typtype`.
 */
async function queryBuiltinPolymorphicFunctions(pg: PGlite): Promise<string[]> {
  const res = await pg.query<{ name: string }>(
    `SELECT DISTINCT p.proname AS name
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     JOIN pg_type rt ON rt.oid = p.prorettype
     WHERE n.nspname = 'pg_catalog' AND rt.typname LIKE 'any%'
     ORDER BY p.proname;`,
  )
  return res.rows.map((r) => r.name)
}

/**
 * The pg_catalog signatures whose return type is a polymorphic ARRAY. See
 * CatalogSnapshot.builtinPolymorphicArraySignatures for the resolution rule
 * they exist to answer.
 *
 * `proargtypes` rather than `proallargtypes` deliberately: it is the INPUT
 * list, which is what a call's own argument list lines up against, and none
 * of these declares an OUT parameter. Aggregates are included — `array_agg`
 * is one, and it is the shape that made this capture necessary.
 */
async function queryBuiltinPolymorphicArraySignatures(pg: PGlite): Promise<BuiltinSignature[]> {
  const res = await pg.query<{ name: string; args: string[] | null; returns: string }>(
    `SELECT p.proname AS name,
            (SELECT array_agg(format_type(t, null) ORDER BY o)
               FROM unnest(p.proargtypes) WITH ORDINALITY AS u(t, o)) AS args,
            format_type(p.prorettype, null) AS returns
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'pg_catalog'
       AND p.prokind IN ('f', 'a')
       AND format_type(p.prorettype, null) IN ('anyarray', 'anycompatiblearray')
       AND EXISTS (
         SELECT 1 FROM unnest(p.proargtypes) t
         WHERE format_type(t, null) IN ('anyarray', 'anycompatiblearray', 'anyelement',
                                        'anynonarray', 'anycompatible', 'anyenum')
       )
     ORDER BY p.proname, 2;`,
  )
  return res.rows.map((r) => ({ name: r.name, args: r.args ?? [], returns: r.returns }))
}

/**
 * What PostgreSQL's routine selection reads about every type outside
 * pg_catalog. See CatalogSnapshot.userTypeResolution.
 */
async function queryUserTypeResolution(
  pg: PGlite,
): Promise<NonNullable<CatalogSnapshot['userTypeResolution']>> {
  const res = await pg.query<NonNullable<CatalogSnapshot['userTypeResolution']>[number]>(
    `SELECT format_type(t.oid, null) AS identity,
            CASE WHEN t.typtype = 'd' THEN format_type(t.typbasetype, null) END AS base,
            NULL::text AS element,
            t.typcategory AS category,
            t.typispreferred AS preferred
     FROM pg_type t
     JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
       AND n.nspname NOT LIKE 'pg\\_temp\\_%'
       AND n.nspname NOT LIKE 'pg\\_toast\\_temp\\_%'
       AND NOT (t.typcategory = 'A' AND t.typelem <> 0)
     ORDER BY 1;`,
  )
  return res.rows
}

/**
 * The pg_cast implicit rows. See CatalogSnapshot.builtinImplicitCasts;
 * IMPLICIT only because function arguments never use assignment casts —
 * the elimination rule's fifth clause.
 */
async function queryBuiltinImplicitCasts(pg: PGlite): Promise<ImplicitCastInfo[]> {
  const res = await pg.query<{
    source: string
    target: string
    binary: boolean
    volatility: 'i' | 's' | 'v' | null
  }>(
    `SELECT format_type(c.castsource, null) AS source,
            format_type(c.casttarget, null) AS target,
            c.castmethod = 'b' AS binary,
            p.provolatile AS volatility
     FROM pg_cast c
     LEFT JOIN pg_proc p ON p.oid = c.castfunc
     WHERE c.castcontext = 'i'
     ORDER BY 1, 2;`,
  )
  return res.rows.map((r) => ({
    source: r.source,
    target: r.target,
    binary: r.binary,
    volatility: r.volatility,
  }))
}

/**
 * EVERY pg_cast row with its implementation function's signature. See
 * CatalogSnapshot.builtinCasts for why the walk needs it: a cast does NOT
 * preserve its argument's nullability, and the counterexamples
 * (`'infinity'::timestamp::time`, `'null'::jsonb::int4`) are ordinary values.
 */
async function queryBuiltinCasts(pg: PGlite): Promise<BuiltinCast[]> {
  const res = await pg.query<{ source: string; target: string; func: string | null }>(
    `SELECT format_type(c.castsource, null) AS source,
            format_type(c.casttarget, null) AS target,
            CASE WHEN c.castfunc = 0 THEN NULL ELSE
              p.proname || '(' ||
              COALESCE((SELECT string_agg(format_type(t, null), ',' ORDER BY o)
                          FROM unnest(p.proargtypes) WITH ORDINALITY AS z(t, o)), '')
              || ')' END AS func
     FROM pg_cast c
     LEFT JOIN pg_proc p ON p.oid = c.castfunc
     ORDER BY 1, 2;`,
  )
  return res.rows.map((r) => ({ source: r.source, target: r.target, func: r.func }))
}

/**
 * Every pg_catalog type's typtype, keyed by rendered name. See
 * CatalogSnapshot.builtinTypeKinds for the both-directions reading the
 * polymorphic predicate makes of it.
 */
async function queryBuiltinTypeKinds(pg: PGlite): Promise<Record<string, string>> {
  const res = await pg.query<{ name: string; kind: string }>(
    `SELECT format_type(t.oid, null) AS name, t.typtype AS kind
     FROM pg_type t
     JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'pg_catalog'
     ORDER BY 1;`,
  )
  const out: Record<string, string> = {}
  for (const r of res.rows) out[r.name] = r.kind
  return out
}

/**
 * typname → format_type for the pg_catalog types where they differ. See
 * CatalogSnapshot.builtinTypeNameAliases; array spellings (`_int4`) are
 * excluded because a cast's array-ness arrives as `arrayBounds`, not in the
 * name.
 */
async function queryBuiltinTypeNameAliases(pg: PGlite): Promise<Record<string, string>> {
  const res = await pg.query<{ alias: string; name: string }>(
    `SELECT t.typname AS alias, format_type(t.oid, null) AS name
     FROM pg_type t
     JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'pg_catalog'
       AND t.typname NOT LIKE '\\_%'
       AND t.typname <> format_type(t.oid, null)
     ORDER BY 1;`,
  )
  const out: Record<string, string> = {}
  for (const r of res.rows) out[r.alias] = r.name
  return out
}

/**
 * The immutable-I/O type set and the reachability exemption, shared by the
 * subtree-evaluator captures below. See
 * CatalogSnapshot.builtinImmutableIoTypes for what the set means. Measured
 * 2026-08-11; the I/O volatilities themselves are pinned in
 * param-mechanism.test.ts.
 *
 * Two sibling captures — `builtinImmutableFunctionArities` and
 * `builtinImmutableOperators` — were removed 2026-08-20 along with the
 * `UNREACHABLE_TYPE` helper they shared. They fed `isImmutableFunction` and
 * `isImmutableOperator`, which the evaluator stopped consulting once it
 * asked the closure question by SIGNATURE (`closedFunctionTypes`,
 * `closedOperatorTypes`) instead of by bare name.
 */
const IMMUTABLE_IO_TYPES = `
  SELECT t.oid FROM pg_type t
  JOIN pg_proc pi ON pi.oid = t.typinput
  JOIN pg_proc po ON po.oid = t.typoutput
  WHERE pi.provolatile = 'i' AND po.provolatile = 'i'
    AND t.typnamespace = 'pg_catalog'::regnamespace`

async function queryBuiltinImmutableIoTypes(pg: PGlite): Promise<string[]> {
  const res = await pg.query<{ name: string }>(
    `WITH immutable_io AS (${IMMUTABLE_IO_TYPES})
     SELECT t.typname AS name FROM pg_type t
     WHERE t.oid IN (SELECT oid FROM immutable_io)
       AND t.typtype = 'b'
       AND NOT (t.typelem <> 0 AND t.typlen = -1)
     ORDER BY t.typname;`,
  )
  return res.rows.map((r) => r.name)
}

/**
 * Btree strategy numbers by CONSENSUS. See
 * CatalogSnapshot.builtinBtreeStrategies: the HAVING clause drops any name
 * whose rows disagree across families, so a captured entry is the shape of
 * EVERY btree row of that name.
 */
async function queryBuiltinBtreeStrategies(pg: PGlite): Promise<Record<string, number>> {
  const res = await pg.query<{ name: string; strategy: number }>(
    `SELECT o.oprname AS name, min(a.amopstrategy)::int AS strategy
     FROM pg_amop a
     JOIN pg_operator o ON o.oid = a.amopopr
     JOIN pg_opfamily f ON f.oid = a.amopfamily
     JOIN pg_am am ON am.oid = f.opfmethod
     WHERE am.amname = 'btree'
       AND o.oprnamespace = 'pg_catalog'::regnamespace
     GROUP BY o.oprname
     HAVING count(DISTINCT a.amopstrategy) = 1
     ORDER BY 1;`,
  )
  const out: Record<string, number> = {}
  for (const r of res.rows) out[r.name] = r.strategy
  return out
}

/**
 * Names whose every row negates equality. See
 * CatalogSnapshot.builtinEqualityNegators: a negator with a btree strategy
 * must have strategy 3; negators outside btree (`~=`) are tolerated because
 * their operand types never produce evaluable anchors.
 */
async function queryBuiltinEqualityNegators(pg: PGlite): Promise<string[]> {
  const res = await pg.query<{ name: string }>(
    `WITH neg AS (
       SELECT o.oprname AS name,
              (SELECT min(a.amopstrategy)::int
               FROM pg_amop a
               JOIN pg_opfamily f ON f.oid = a.amopfamily
               JOIN pg_am am ON am.oid = f.opfmethod
               WHERE am.amname = 'btree' AND a.amopopr = n.oid) AS negstrat,
              n.oid IS NOT NULL AS has_negator
       FROM pg_operator o
       LEFT JOIN pg_operator n ON n.oid = o.oprnegate
       WHERE o.oprnamespace = 'pg_catalog'::regnamespace
     )
     SELECT name FROM neg
     GROUP BY name
     HAVING bool_and(has_negator)
        AND bool_and(negstrat IS NULL OR negstrat = 3)
        AND bool_or(negstrat = 3)
     ORDER BY 1;`,
  )
  return res.rows.map((r) => r.name)
}

/**
 * pg_catalog aggregate names. See CatalogSnapshot.builtinAggregateFunctions
 * for the three ways the hand-curated table it replaces had drifted.
 */
async function queryBuiltinAggregateFunctions(pg: PGlite): Promise<string[]> {
  const res = await pg.query<{ name: string }>(
    `SELECT DISTINCT p.proname AS name
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'pg_catalog' AND p.prokind = 'a'
     ORDER BY p.proname;`,
  )
  return res.rows.map((r) => r.name)
}

async function queryBuiltinStrictFunctions(pg: PGlite): Promise<string[]> {
  const res = await pg.query<{ name: string }>(
    `SELECT p.proname AS name
     FROM pg_proc p
     JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'pg_catalog' AND p.prokind = 'f'
     GROUP BY p.proname
     HAVING bool_and(p.proisstrict)
     ORDER BY p.proname;`,
  )
  return res.rows.map((r) => r.name)
}

interface OperatorRow {
  schema: string
  name: string
  left_type: string | null
  right_type: string | null
  function_schema: string
  function_name: string
  strict: boolean
  result_type: string
  volatility: 'i' | 's' | 'v'
  left: string | null
  right: string | null
  negator_schema: string | null
  negator_name: string | null
  negator_left: string | null
  negator_right: string | null
  cost: number
  can_hash: boolean
  can_merge: boolean
}

const typeIdentity = (
  oid: string,
) => `(SELECT ${catalogIdentifierSql('tn.nspname')} || '.' || ${catalogIdentifierSql('t.typname')}
  FROM pg_type t JOIN pg_namespace tn ON tn.oid = t.typnamespace WHERE t.oid = ${oid})`

const operatorIdentity = (
  schema: string,
  name: string,
  left: string | null,
  right: string | null,
): string => `operator:${JSON.stringify([schema, name])}(${left ?? ''},${right ?? ''})`

/**
 * User-defined operators, with the strictness of their backing function.
 * Only user namespaces — builtin operator semantics live in the curated
 * TOTAL_STRICT_OPERATORS set, and a user operator shadowing a builtin NAME
 * over custom types is the documented blind spot of that policy.
 */
async function queryOperators(pg: PGlite): Promise<OperatorRow[]> {
  const res = await pg.query<OperatorRow>(
    `SELECT n.nspname AS schema, o.oprname AS name,
            CASE WHEN o.oprleft = 0 THEN NULL
                 ELSE format_type(o.oprleft, NULL) END AS left_type,
            CASE WHEN o.oprright = 0 THEN NULL
                 ELSE format_type(o.oprright, NULL) END AS right_type,
            fn.nspname AS function_schema, p.proname AS function_name,
            p.proisstrict AS strict,
            format_type(o.oprresult, NULL) AS result_type,
            p.provolatile AS volatility,
            ${typeIdentity('o.oprleft')} AS left, ${typeIdentity('o.oprright')} AS right,
            gn.nspname AS negator_schema, g.oprname AS negator_name,
            ${typeIdentity('g.oprleft')} AS negator_left,
            ${typeIdentity('g.oprright')} AS negator_right,
            p.procost AS cost, o.oprcanhash AS can_hash, o.oprcanmerge AS can_merge
     FROM pg_operator o
     JOIN pg_namespace n ON n.oid = o.oprnamespace
     JOIN pg_proc p ON p.oid = o.oprcode
     JOIN pg_namespace fn ON fn.oid = p.pronamespace
     LEFT JOIN pg_operator g ON g.oid = o.oprnegate
     LEFT JOIN pg_namespace gn ON gn.oid = g.oprnamespace
     WHERE ${USER_NS}
     ORDER BY n.nspname, o.oprname, left_type, right_type;`,
  )
  return res.rows
}

// The operator-family rows the builtin inventory does not hold: a user operator's, or any
// operator's in a user family.
const USER_FAMILY_ROW = `(o.oprnamespace IN (SELECT n.oid FROM pg_namespace n WHERE ${USER_NS})
  OR f.opfnamespace IN (SELECT n.oid FROM pg_namespace n WHERE ${USER_NS}))`

async function queryOperatorBtreeComparisons(pg: PGlite) {
  return (await pg.query<BtreeComparisonRow>(btreeComparisonQuery(USER_FAMILY_ROW))).rows.map(
    btreeComparison,
  )
}

async function queryOperatorHashComparisons(pg: PGlite) {
  return (await pg.query<HashComparisonRow>(hashComparisonQuery(USER_FAMILY_ROW))).rows.map(
    hashComparison,
  )
}

// A base type is an array's where another type names it as the type of its arrays. An extension put in
// pg_catalog leaves its types there, with OIDs the server gives after its own.
async function queryExternalTypes(pg: PGlite): Promise<ExternalTypeInfo[]> {
  const res = await pg.query<ExternalTypeInfo>(
    `SELECT n.nspname AS schema, t.typname AS name, t.oid,
       t.typsend <> 0 AS "binaryOutput", t.typdelim AS delimiter
     FROM pg_type t
     JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE t.typtype = 'b' AND t.typisdefined
       AND NOT EXISTS (SELECT 1 FROM pg_type item WHERE item.typarray = t.oid)
       AND (${USER_NS} OR n.nspname = 'pg_catalog' AND t.oid >= 16384);`,
  )
  return [...res.rows].sort(bySchemaName)
}

async function queryEnumTypes(pg: PGlite): Promise<EnumTypeRow[]> {
  const res = await pg.query<EnumTypeRow>(
    `SELECT t.oid, n.nspname AS schema, t.typname AS name,
       pn.nspname AS output_schema, p.proname AS output_name,
       (SELECT array_agg(${catalogIdentifierSql('an.nspname')} || '.' || ${catalogIdentifierSql('a.typname')} ORDER BY u.ord)
        FROM unnest(p.proargtypes) WITH ORDINALITY u(oid, ord)
        JOIN pg_type a ON a.oid = u.oid JOIN pg_namespace an ON an.oid = a.typnamespace) AS output_args,
       pin.nspname AS input_schema, pi.proname AS input_name,
       (SELECT array_agg(${catalogIdentifierSql('an.nspname')} || '.' || ${catalogIdentifierSql('a.typname')} ORDER BY u.ord)
        FROM unnest(pi.proargtypes) WITH ORDINALITY u(oid, ord)
        JOIN pg_type a ON a.oid = u.oid JOIN pg_namespace an ON an.oid = a.typnamespace) AS input_args,
       ARRAY(SELECT source.name FROM (VALUES
         ('pg_catalog.text','pg_catalog.text'::regtype::oid),
         ('pg_catalog."varchar"','pg_catalog.varchar'::regtype::oid),
         ('pg_catalog.bpchar','pg_catalog.bpchar'::regtype::oid),
         ('pg_catalog.name','pg_catalog.name'::regtype::oid)
       ) AS source(name,oid)
       WHERE NOT EXISTS(SELECT 1 FROM pg_cast c WHERE c.castsource=source.oid AND c.casttarget=t.oid)
       ORDER BY source.name COLLATE "C") AS input_sources,
       CASE WHEN EXISTS(SELECT 1 FROM pg_cast c
         WHERE c.castsource=t.oid AND c.casttarget='pg_catalog.json'::regtype
           AND c.castmethod='f') THEN 'cast' ELSE 'label' END AS json_conversion
     FROM pg_type t
     JOIN pg_namespace n ON n.oid = t.typnamespace
     JOIN pg_proc p ON p.oid = t.typoutput
     JOIN pg_namespace pn ON pn.oid = p.pronamespace
     JOIN pg_proc pi ON pi.oid = t.typinput
     JOIN pg_namespace pin ON pin.oid = pi.pronamespace
     WHERE t.typtype = 'e' AND ${USER_NS}
     ORDER BY n.nspname, t.typname;`,
  )
  return res.rows
}

async function queryEnumValues(pg: PGlite): Promise<EnumValueRow[]> {
  // All enum values (filtered to user enums at assembly time via the type map).
  const res = await pg.query<EnumValueRow>(
    `SELECT e.oid, e.enumtypid, e.enumlabel, e.enumsortorder
     FROM pg_enum e
     ORDER BY e.enumtypid, e.enumsortorder;`,
  )
  return res.rows
}

async function queryDomains(pg: PGlite): Promise<DomainRow[]> {
  const res = await pg.query<DomainRow>(
    `${TYPE_SHAPES}
     SELECT t.oid, t.typarray AS array_type_oid, n.nspname AS schema, t.typname AS name,
            quote_ident(n.nspname) || '.' || quote_ident(t.typname) AS quoted_name,
            format_type(t.oid, NULL) AS printed_name,
            t.typbasetype AS base_type_oid,
            format_type(t.typbasetype, null) AS base_type_name,
            t.typtypmod AS base_type_mod,
            shape.is_row_type,
            ${collationColumns('co')},
            ${collationColumns('vo', 'value_')},
            t.typnotnull AS not_null,
            pg_get_expr(t.typdefaultbin, 0) AS default_expr,
            -- EVERY check, ordered by name. A domain may declare any number
            -- of them; this was LIMIT 1 with no ORDER BY, which kept one
            -- arbitrarily — the rest were invisible to the diff, and the one
            -- kept depended on catalog row order, so the same domain could
            -- compare unequal to itself across a replay.
            (SELECT json_agg(json_build_object('name', con.conname,
                                               'definition', pg_get_constraintdef(con.oid), 'coercion_tree', con.conbin::text)
                             ORDER BY con.conname)
               FROM pg_constraint con
              WHERE con.contypid = t.oid AND con.contype = 'c') AS check_exprs
     FROM pg_type t
     JOIN pg_namespace n ON n.oid = t.typnamespace
     JOIN type_shapes shape ON shape.oid = t.oid
     LEFT JOIN pg_collation co ON co.oid = t.typcollation
     LEFT JOIN pg_type base ON base.oid = t.typbasetype
     LEFT JOIN pg_collation vo ON vo.oid = base.typcollation
     WHERE t.typtype = 'd' AND ${USER_NS}
     ORDER BY n.nspname, t.typname;`,
  )
  return res.rows
}

/** User-defined composite types (CREATE TYPE AS (...)), excluding table row types. */
async function queryCompositeTypes(pg: PGlite): Promise<CompositeTypeRow[]> {
  const res = await pg.query<CompositeTypeRow>(
    `SELECT t.oid, t.typrelid, n.nspname AS schema, t.typname AS name
     FROM pg_type t
     JOIN pg_namespace n ON n.oid = t.typnamespace
     JOIN pg_class c ON c.oid = t.typrelid
     WHERE t.typtype = 'c' AND c.relkind = 'c' AND ${USER_NS}
     ORDER BY n.nspname, t.typname;`,
  )
  return res.rows
}

async function queryCompositeAttrs(pg: PGlite): Promise<CompositeAttrRow[]> {
  const res = await pg.query<CompositeAttrRow>(
    `SELECT a.attrelid AS typrelid, a.attname AS name,
            a.atttypid AS type_oid,
            format_type(a.atttypid, a.atttypmod) AS type_name,
            a.attnum
     FROM pg_attribute a
     JOIN pg_type t ON t.typrelid = a.attrelid
     JOIN pg_class c ON c.oid = t.typrelid
     JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE t.typtype = 'c' AND c.relkind = 'c' AND ${USER_NS}
       AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY a.attrelid, a.attnum;`,
  )
  return res.rows
}

async function querySequences(pg: PGlite): Promise<SequenceRow[]> {
  const res = await pg.query<SequenceRow>(
    `SELECT c.oid, n.nspname AS schema, c.relname AS name,
            s.seqtypid AS type_oid,
            format_type(s.seqtypid, null) AS type_name,
            s.seqstart AS start, s.seqincrement AS increment,
            s.seqmin AS min, s.seqmax AS max,
            s.seqcache AS cache, s.seqcycle AS cycle,
            own_ns.nspname AS owned_by_schema,
            own_tbl.relname AS owned_by_table,
            own_att.attname AS owned_by_column
     FROM pg_class c
     JOIN pg_namespace n ON n.oid = c.relnamespace
     JOIN pg_sequence s ON s.seqrelid = c.oid
     LEFT JOIN pg_depend d ON d.objid = c.oid AND d.deptype IN ('a', 'i')
     LEFT JOIN pg_attribute own_att
            ON own_att.attrelid = d.refobjid AND own_att.attnum = d.refobjsubid
     LEFT JOIN pg_class own_tbl ON own_tbl.oid = own_att.attrelid
     LEFT JOIN pg_namespace own_ns ON own_ns.oid = own_tbl.relnamespace
     WHERE c.relkind = 'S' AND ${USER_NS}
     ORDER BY n.nspname, c.relname;`,
  )
  return res.rows
}

async function queryExtensions(pg: PGlite): Promise<ExtensionRow[]> {
  const res = await pg.query<ExtensionRow>(
    `SELECT e.extname AS name, e.extversion AS version, n.nspname AS schema
     FROM pg_extension e
     JOIN pg_namespace n ON n.oid = e.extnamespace
     ORDER BY e.extname;`,
  )
  return res.rows
}

async function querySchemas(pg: PGlite): Promise<SchemaRow[]> {
  const res = await pg.query<SchemaRow>(
    `SELECT n.nspname AS name, r.rolname AS owner
     FROM pg_namespace n
     JOIN pg_roles r ON r.oid = n.nspowner
     WHERE n.nspname NOT IN ${USER_SCHEMA_EXCLUDE}
       AND n.nspname NOT LIKE 'pg_temp_%'
       AND n.nspname NOT LIKE 'pg_toast_temp_%'
     ORDER BY n.nspname;`,
  )
  return res.rows
}

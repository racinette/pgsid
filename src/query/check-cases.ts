import { splitQualifiedName } from '../catalog/qualified-name.js'
import type { Node } from 'libpg-query'
import { cover, distinctTuples, independentColumns, type Tuple } from './case-cover.js'
import { litOf, type Lit } from './check-entailment.js'
import { nullTestOf, type NullTest, type NullTestKind } from './null-tests.js'
import type { DomainCheckFacts } from './domain-check-facts.js'
import type { CheckCaseCatalog, ColumnOrigin, OutputNullability } from './types.js'

// ---------------------------------------------------------------------------
// CHECK case derivation: which combinations of values a table's CHECKs admit.
//
// Each column a CHECK tests takes a small abstract state: NULL, one of the
// literals the CHECKs compare it with, or OTHER (any non-NULL value equal to
// none of them). An enum column takes its labels instead of OTHER, a
// boolean column true and false and one of a domain the literals the domain
// admits; a column only tested for NULL takes NULL or OTHER. A column of a row
// type takes, instead of OTHER, a value whose fields are all NULL, some of
// them, or none: `IS NULL` is TRUE of the first and `IS NOT NULL` of the last
// alone, and none is the NULL value. Every CHECK is evaluated over each combination in three-valued
// logic on SETS of truth values: an atom the derivation cannot read is any of
// TRUE, FALSE and NULL, so the sets only ever widen. A combination survives
// when every CHECK may come out TRUE or NULL for it, since PostgreSQL accepts
// a row whose CHECK is NULL. The surviving combinations are a superset of the
// rows the CHECKs admit, which is what makes types built from them sound:
//
//   - a column whose OTHER state never survives holds only its literals, a
//     literal union, and one whose NULL state never survives is non-null;
//   - combinations that are not the product of those per-column sets are a
//     case union: `kind = 'paid'` rows have `paid_at`, the others do not.
//     Columns that vary independently are in no union together, and the
//     members of a union cover its combinations exactly, in few members.
//
// Literal comparisons decide FALSE only where unequal literals are unequal
// values: enum labels, integers, booleans and text under a deterministic
// collation (`resolveLiteralDistinctnessSound`). Anywhere else the atom is
// unread and the column keeps OTHER.
// ---------------------------------------------------------------------------

/** How a column's literals are spelled in the target language. */
export type CheckCaseLiteralKind = 'string' | 'number' | 'bigint' | 'boolean'

/** One column's values in a case: NULL or not, and its literals or any value. */
export interface CheckColumnCase {
  null: boolean
  /** The non-NULL values, as literal texts of the column's kind; null for any value. */
  values: readonly string[] | null
}

export interface CheckCaseGroup {
  columns: readonly string[]
  /** Each case is one member of the union, aligned with `columns`. */
  cases: readonly (readonly CheckColumnCase[])[]
  /**
   * What tells the members apart: a column whose value fixes the other columns' shapes, or which
   * columns are NULL, where a member may leave some columns either way. Without one the members
   * are merged combinations, which may overlap.
   */
  discriminant?: { column: string } | { nullness: true }
  /** With a discriminant, each member's label, aligned with `cases`. */
  labels?: readonly CheckCaseLabel[]
  /** The same combinations in members that may overlap, where members that do not are more. */
  overlapping?: readonly (readonly CheckColumnCase[])[]
}

/**
 * A member's label: one value of the discriminant, the values the CHECKs never mention (which
 * behave alike; null for any value of an open type), NULL, or the columns that are set.
 */
export type CheckCaseLabel =
  | { kind: 'value'; value: string }
  | { kind: 'other'; values: readonly string[] | null }
  | { kind: 'null' }
  | { kind: 'set'; columns: readonly string[] }

export interface CheckCaseColumn {
  kind: CheckCaseLiteralKind | null
  /** Every value of a closed type (enum labels, booleans); null for an open one. */
  domain: readonly string[] | null
  /** What every admitted row holds in the column. */
  summary: CheckColumnCase
  /** The literals the CHECKs compare the column with, as they first meet them. */
  written: readonly string[]
}

/** The combinations of states a set of columns the CHECKs tie together takes. */
export interface CheckCaseRows {
  columns: readonly string[]
  spaces: readonly ColumnSpace[]
  tuples: readonly Tuple[]
}

export interface TableCheckCases {
  columns: ReadonlyMap<string, CheckCaseColumn>
  /** Unions over two or more columns, one per set of columns that vary independently of others. */
  groups: readonly CheckCaseGroup[]
  /** What the groups are drawn from, for a union over some of the columns. */
  rows: readonly CheckCaseRows[]
  /** Sets of columns whose CHECKs admit more combinations than are read; nothing is said of them. */
  unread: readonly (readonly string[])[]
}

/**
 * Stored rows satisfy the validated CHECKs of the table and its inheritance
 * tree; written rows the enforced CHECKs of the written relation.
 */
export type CheckCaseReading = 'stored' | 'written'

const TRUE = 1
const FALSE = 2
const NULL = 4
const ANY = TRUE | FALSE | NULL

/** Beyond this many admitted combinations a set of CHECKs is left unread. */
const MAX_COMBINATIONS = 4096
/** The assignments, whole or partial, tried in the search for them. */
const MAX_ASSIGNMENTS = 65536

const NULL_STATE = -1
const OTHER_STATE = -2
// A value of a row type, by its fields: all of them NULL, some, or none.
const EMPTY_ROW_STATE = -3
const PARTIAL_ROW_STATE = -4
const FULL_ROW_STATE = -5
const ROW_STATES = [EMPTY_ROW_STATE, PARTIAL_ROW_STATE, FULL_ROW_STATE]

export interface ColumnSpace {
  kind: CheckCaseLiteralKind | null
  /** The type whose values the column holds, beneath its domains. */
  typeName: string
  /** Whether literal comparisons decide: unequal literals are unequal values. */
  distinct: boolean
  notNull: boolean
  /** What `IS [NOT] NULL` asks of a value. */
  nullTest: NullTestKind
  /** Whether the type holds a literal at all: one past its range or its length equals no value. */
  held: (literal: string) => boolean
  /** Enumerated non-NULL values (enum labels, booleans, a domain's list), or the mentioned literals. */
  literals: string[]
  closed: boolean
  /** The values the CHECKs compare the column with. */
  mentioned: Set<string>
}

const cache = new WeakMap<CheckCaseCatalog, Map<string, TableCheckCases>>()

export function tableCheckCases(
  catalog: CheckCaseCatalog,
  schema: string,
  table: string,
  reading: CheckCaseReading,
): TableCheckCases {
  let tables = cache.get(catalog)
  if (!tables) cache.set(catalog, (tables = new Map()))
  const key = `${reading}\0${schema}\0${table}`
  let result = tables.get(key)
  if (!result) tables.set(key, (result = deriveCases(catalog, schema, table, reading)))
  return result
}

/** What derivation reads of one column. */
export interface CaseColumnFacts {
  typeName: string
  /** The type modifier the type's name does not tell. */
  typeMod?: number | null
  labels: readonly string[] | null
  /** The literals the CHECKs of the column's domain admit, or null for another column. */
  admitted?: OutputLiterals | null
  /** Unequal text literals are unequal values. */
  distinctText: boolean
  notNull: boolean
  nullTest: NullTestKind
}

function deriveCases(
  catalog: CheckCaseCatalog,
  schema: string,
  table: string,
  reading: CheckCaseReading,
): TableCheckCases {
  return deriveFrom(
    reading === 'stored'
      ? catalog.resolveCheckConstraintsTree(schema, table)
      : catalog.resolveEnforcedCheckConstraints(schema, table),
    (column) => {
      const typeName = catalog.resolveColumnTypeName(schema, table, column)
      if (typeName === null) return null
      // A column of a domain compares its literals at the domain's base type. The type is named as
      // the snapshot prints it: a domain qualified by its schema, an unqualified name pg_catalog's.
      const printed = splitQualifiedName(typeName)
      const domain =
        printed.schema === undefined
          ? null
          : (catalog.resolveDomainCheckFacts(printed.schema, printed.name) ?? null)
      if (domain)
        return {
          ...domainFacts(catalog, typeName, domain),
          notNull:
            reading === 'stored'
              ? catalog.resolveColumnNotNullTree(schema, table, column)
              : domain.notNull || catalog.resolveWrittenColumnNotNull(schema, table, column, false),
        }
      return {
        typeName,
        labels: catalog.resolveColumnEnumLabels(schema, table, column),
        distinctText: catalog.resolveLiteralDistinctnessSound(schema, table, column),
        nullTest: catalog.nullTestKind(typeName),
        notNull:
          reading === 'stored'
            ? catalog.resolveColumnNotNullTree(schema, table, column)
            : catalog.resolveWrittenColumnNotNull(schema, table, column, false),
      }
    },
  )
}

/** What is known of a column of a domain by the domain. */
export const domainFacts = (
  catalog: Pick<CheckCaseCatalog, 'nullTestKind'>,
  typeName: string,
  domain: DomainCheckFacts,
): Omit<CaseColumnFacts, 'notNull'> => ({
  typeName: domain.baseTypeName,
  typeMod: domain.baseTypeMod,
  labels: domain.labels,
  admitted: domainCheckLiterals(domain),
  distinctText: domain.distinctColumnText,
  nullTest: catalog.nullTestKind(typeName),
})

/** The combinations conditions admit of the columns they tie together, each a tuple of states. */
export const readCheckRows = (
  checks: readonly Node[],
  facts: (column: string) => CaseColumnFacts | null,
): readonly {
  readonly columns: readonly string[]
  readonly tuples: readonly Tuple[]
  readonly isNull: (state: number) => boolean
  /** The one value a state is of, or null where it may be any. */
  readonly literal: (column: number, state: number) => string | null
}[] =>
  deriveFrom(checks, facts).rows.map(({ columns, spaces, tuples }) => ({
    columns,
    tuples,
    isNull: (state) => state === NULL_STATE,
    literal: (column, state) => (state >= 0 ? spaces[column]!.literals[state]! : null),
  }))

/**
 * The literals a domain's values hold: its validated CHECKs and its base
 * domains', with VALUE read as a column of the base type.
 */
export function domainCheckLiterals(domain: DomainCheckFacts): OutputLiterals | null {
  const facts: CaseColumnFacts = {
    typeName: domain.baseTypeName,
    typeMod: domain.baseTypeMod,
    labels: domain.labels,
    distinctText: domain.distinctText,
    notNull: domain.notNull,
    // Only literals are read of the result, and a row type has none.
    nullTest: literalKind(domain.baseTypeName, domain.labels) === null ? 'either' : 'value',
  }
  const column = deriveFrom(domain.checks, (column) =>
    column === 'value' ? facts : null,
  ).columns.get('value')
  return columnLiterals(column)
}

/** The only values the CHECKs admit of a column, or null where it may hold any. */
export function columnLiterals(column: CheckCaseColumn | undefined): OutputLiterals | null {
  const values = column?.summary.values
  return column?.kind && values
    ? {
        kind: column.kind,
        values,
        written: column.written.filter((value) => values.includes(value)),
      }
    : null
}

function deriveFrom(
  checks: readonly Node[],
  facts: (column: string) => CaseColumnFacts | null,
): TableCheckCases {
  const spaces = new Map<string, ColumnSpace>()
  const space = (column: string): ColumnSpace | null => {
    const existing = spaces.get(column)
    if (existing) return existing
    const found = facts(column)
    if (found === null) return null
    const { typeName, labels } = found
    const kind = literalKind(typeName, labels)
    const listed =
      found.admitted?.values ?? labels ?? (kind === 'boolean' ? ['true', 'false'] : null)
    const created: ColumnSpace = {
      kind,
      typeName,
      held: heldLiteral(typeName, found.typeMod ?? null),
      distinct:
        kind === 'number' ||
        kind === 'bigint' ||
        kind === 'boolean' ||
        (kind === 'string' && (labels !== null || found.distinctText)),
      notNull: found.notNull,
      nullTest: found.nullTest,
      literals: [...(listed ?? [])],
      closed: listed !== null,
      mentioned: new Set(),
    }
    spaces.set(column, created)
    return created
  }
  const reader: Reader = {
    column: (node) => {
      const read = columnRead(node)
      if (read === null) return null
      const found = space(read.name)
      return found && read.casts.every((cast) => sameValue(found.typeName, cast))
        ? { name: read.name, space: found }
        : null
    },
  }
  // The first pass collects the columns each CHECK reads and the literals
  // they are compared with; the second evaluates.
  const collected = checks.flatMap(conjuncts).map((check) => {
    const columns = new Set<string>()
    collect(check, reader, columns)
    return { check, columns }
  })
  // One that excludes nothing ties no columns to one another.
  const reads = collected.flatMap((read) =>
    read.columns.size < 2 || excludes(read.check, [...read.columns], spaces, reader)
      ? [read]
      : [...read.columns].map((column) => ({ check: read.check, columns: new Set([column]) })),
  )
  const columns = new Map<string, CheckCaseColumn>()
  const groups: CheckCaseGroup[] = []
  const rows: CheckCaseRows[] = []
  const unread: string[][] = []
  for (const component of connected(reads.filter((read) => read.columns.size > 0))) {
    const names = [...component.columns].sort()
    const own = names.map((name) => spaces.get(name)!)
    const tuples = admittedTuples(names, own, component.checks, reader)
    if (!tuples) {
      unread.push(names)
      continue
    }
    names.forEach((name, index) => {
      const space = own[index]!
      const domain = closedDomain(space)
      const taken = [...new Set(tuples.map((tuple) => tuple[index]!))]
      columns.set(name, {
        kind: space.kind,
        domain,
        summary: whole(joinCases(taken.map((state) => stateCase(space, state))), domain),
        written: space.literals,
      })
    })
    const taken: CheckCaseRows = { columns: names, spaces: own, tuples }
    rows.push(taken)
    groups.push(...caseGroups(taken))
  }
  return { columns, groups, rows, unread }
}

/** A CHECK that is an AND holds, or is NULL, exactly where each of its parts does. */
function conjuncts(check: Node): Node[] {
  const expr = record(check)['BoolExpr'] as { boolop?: string; args?: Node[] } | undefined
  return expr?.boolop === 'AND_EXPR' ? (expr.args ?? []).flatMap(conjuncts) : [check]
}

const closedDomain = (space: ColumnSpace): string[] | null =>
  space.closed ? [...space.literals].sort() : null

/** Whether a CHECK refuses some combination of its columns, or has too many to try them all. */
function excludes(
  check: Node,
  names: readonly string[],
  spaces: ReadonlyMap<string, ColumnSpace>,
  reader: Reader,
): boolean {
  const assignment = new Map<string, number>()
  let tried = 0
  const visit = (index: number): boolean => {
    if (++tried > MAX_ASSIGNMENTS) return true
    const truth = evaluate(check, reader, assignment)
    if ((truth & FALSE) === 0) return false
    if (truth === FALSE) return true
    const name = names[index]
    if (name === undefined) return false
    for (const state of statesOf(spaces.get(name)!)) {
      assignment.set(name, state)
      if (visit(index + 1)) return true
    }
    assignment.delete(name)
    return false
  }
  return visit(0)
}

/**
 * The combinations the CHECKs admit, or null where they are too many. An unassigned column leaves
 * what reads it undecided, so a CHECK that is FALSE of some columns' states already is FALSE
 * whatever the others hold.
 */
function admittedTuples(
  names: readonly string[],
  spaces: readonly ColumnSpace[],
  checks: readonly Node[],
  reader: Reader,
): Tuple[] | null {
  const states = spaces.map(statesOf)
  const assignment = new Map<string, number>()
  const tuples = new Map<string, Tuple>()
  let tried = 0
  const visit = (index: number, current: readonly number[]): boolean => {
    if (index === names.length) {
      // The fields of a row type decide the CHECKs and are told apart no further.
      const tuple = current.map((state) => (ROW_STATES.includes(state) ? OTHER_STATE : state))
      tuples.set(tuple.join(','), tuple)
      return tuples.size <= MAX_COMBINATIONS
    }
    for (const state of states[index]!) {
      if (++tried > MAX_ASSIGNMENTS) return false
      assignment.set(names[index]!, state)
      const admitted = checks.every(
        (check) => (evaluate(check, reader, assignment) & (TRUE | NULL)) !== 0,
      )
      if (admitted && !visit(index + 1, [...current, state])) return false
    }
    assignment.delete(names[index]!)
    return true
  }
  return visit(0, []) ? [...tuples.values()] : null
}

/**
 * The unions over the columns at `positions`, all of them by default: one per set of columns that
 * vary independently of the others, and none for a column no other is tied to.
 */
export function caseGroups(
  rows: CheckCaseRows,
  positions: readonly number[] = rows.columns.map((_, index) => index),
): CheckCaseGroup[] {
  const selected = distinctTuples(
    rows.tuples.map((tuple) => positions.map((position) => tuple[position]!)),
  )
  return independentColumns(selected, positions.length).flatMap((block): CheckCaseGroup[] => {
    if (block.length < 2) return []
    const columns = block.map((index) => rows.columns[positions[index]!]!)
    const spaces = block.map((index) => rows.spaces[positions[index]!]!)
    const tuples = distinctTuples(selected.map((tuple) => block.map((index) => tuple[index]!)))
    const split = discriminate(columns, spaces, tuples)
    return [{ columns, ...(split ?? { cases: coverCases(spaces, tuples) }) }]
  })
}

/** Members that hold exactly the tuples and may overlap. */
function coverCases(
  spaces: readonly ColumnSpace[],
  tuples: readonly Tuple[],
): (readonly CheckColumnCase[])[] {
  return cover(tuples, { disjoint: false }).map((member) =>
    member.map((states, index) => {
      const space = spaces[index]!
      return whole(
        joinCases([...states].map((state) => stateCase(space, state))),
        closedDomain(space),
      )
    }),
  )
}

/**
 * Members told apart by one column's value, or else by which columns are NULL: within each
 * member the other columns must vary independently, so the member says exactly what its rows
 * hold. Values the CHECKs mention get a member each; unmentioned values of a closed type behave
 * alike and share one, and an open type's other values are one more. Where the sets of NULL columns
 * are more than the columns and one, a member may stand for several of them.
 */
function discriminate(
  names: readonly string[],
  spaces: readonly ColumnSpace[],
  surviving: readonly (readonly number[])[],
): Omit<CheckCaseGroup, 'columns'> | null {
  const exact = (tuples: readonly (readonly number[])[], skip: (index: number) => boolean) =>
    tuples.length ===
    names.reduce(
      (product, _, index) =>
        skip(index) ? product : product * new Set(tuples.map((tuple) => tuple[index])).size,
      1,
    )
  const memberOf = (tuples: readonly (readonly number[])[]): CheckColumnCase[] =>
    names.map((_, index) =>
      joinCases(tuples.map((tuple) => stateCase(spaces[index]!, tuple[index]!))),
    )
  const rank = (space: ColumnSpace) =>
    space.closed && space.kind === 'string' ? 0 : space.kind === 'boolean' ? 1 : 2
  const candidates = names
    .map((name, index) => ({ name, index, space: spaces[index]! }))
    .filter(({ space }) => space.distinct && space.literals.length > 0)
    .flatMap(({ name, index, space }) => {
      const byState = new Map<number, (readonly number[])[]>()
      for (const tuple of surviving) {
        const list = byState.get(tuple[index]!) ?? []
        list.push(tuple)
        byState.set(tuple[index]!, list)
      }
      if (![...byState.values()].every((tuples) => exact(tuples, (other) => other === index)))
        return []
      const labels: CheckCaseLabel[] = []
      const cases: CheckColumnCase[][] = []
      const unmentioned: (readonly number[])[] = []
      let nulls: (readonly number[])[] | undefined
      for (const [state, tuples] of [...byState].sort(([left], [right]) => order(left, right))) {
        if (state === NULL_STATE) {
          nulls = tuples
          continue
        }
        const label: CheckCaseLabel | null =
          state === OTHER_STATE
            ? { kind: 'other', values: null }
            : space.kind === 'boolean' ||
                !space.closed ||
                space.mentioned.has(space.literals[state]!)
              ? { kind: 'value', value: space.literals[state]! }
              : null
        if (label === null) {
          unmentioned.push(...tuples)
          continue
        }
        labels.push(label)
        cases.push(memberOf(tuples))
      }
      if (unmentioned.length) {
        labels.push({
          kind: 'other',
          values: [...new Set(unmentioned.map((tuple) => space.literals[tuple[index]!]!))].sort(),
        })
        cases.push(memberOf(unmentioned))
      }
      if (nulls) {
        labels.push({ kind: 'null' })
        cases.push(memberOf(nulls))
      }
      return [{ name, rank: rank(space), labels, cases }]
    })
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        left.labels.length - right.labels.length ||
        compare(left.name, right.name),
    )
  const chosen = candidates[0]
  if (chosen && chosen.labels.length > 1)
    return { cases: chosen.cases, discriminant: { column: chosen.name }, labels: chosen.labels }
  // Which columns are NULL.
  const byPattern = new Map<string, (readonly number[])[]>()
  for (const tuple of surviving) {
    const key = tuple.map((state) => (state === NULL_STATE ? '0' : '1')).join('')
    const list = byPattern.get(key) ?? []
    list.push(tuple)
    byPattern.set(key, list)
  }
  if (byPattern.size < 2 || ![...byPattern.values()].every((tuples) => exact(tuples, () => false)))
    return null
  const patterns = [...byPattern]
    .sort(([left], [right]) => compare(right, left))
    .map(([, tuples]) => memberOf(tuples))
  const many = patterns.length > names.length + 1
  const cases = many ? coverPatterns(patterns, true) : patterns
  return {
    cases,
    discriminant: { nullness: true },
    labels: cases.map((member) => ({
      kind: 'set' as const,
      columns: names.filter((_, index) => !member[index]!.null),
    })),
    ...(many ? { overlapping: coverPatterns(patterns, false) } : {}),
  }
}

/**
 * Members that hold together what the given ones do, each of which has its own set of NULL
 * columns: a member may leave a column NULL or not where the rest is the same either way.
 */
function coverPatterns(
  patterns: readonly (readonly CheckColumnCase[])[],
  disjoint: boolean,
): (readonly CheckColumnCase[])[] {
  const forms: CheckColumnCase[] = []
  const tuples = patterns.map((member) =>
    member.map((item) => {
      if (item.null) return NULL_STATE
      const known = forms.findIndex((form) => sameCase(form, item))
      return known < 0 ? forms.push(item) - 1 : known
    }),
  )
  return cover(tuples, {
    disjoint,
    joins: (states, state) => states.size === 1 && (state === NULL_STATE || states.has(NULL_STATE)),
  }).map((member) =>
    member.map((states) => {
      const form = [...states].find((state) => state !== NULL_STATE)
      return {
        null: states.has(NULL_STATE),
        values: form === undefined ? [] : forms[form]!.values,
      }
    }),
  )
}

// Literals in the order the CHECKs mention them, then any other value, then NULL.
const order = (left: number, right: number): number => position(left) - position(right)
const position = (state: number): number =>
  state === OTHER_STATE
    ? Number.MAX_SAFE_INTEGER - 1
    : state === NULL_STATE
      ? Number.MAX_SAFE_INTEGER
      : state

const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

function literalKind(
  typeName: string,
  labels: readonly string[] | null,
): CheckCaseLiteralKind | null {
  if (labels) return 'string'
  if (typeName === 'text' || /^character varying(?:\(\d+\))?$/u.test(typeName)) return 'string'
  if (typeName === 'integer' || typeName === 'smallint') return 'number'
  if (typeName === 'bigint') return 'bigint'
  if (typeName === 'boolean') return 'boolean'
  return null
}

// The bounds of the integer types, by their names in the catalog and in a parsed cast.
const integerBits: Readonly<Record<string, number>> = {
  smallint: 16,
  int2: 16,
  integer: 32,
  int4: 32,
  bigint: 64,
  int8: 64,
}

/**
 * Whether a type holds a literal. A text of more characters than a varchar's length is none of its
 * values: under SQL_ASCII, whose characters are bytes, it is longer still.
 */
function heldLiteral(typeName: string, typeMod: number | null): (literal: string) => boolean {
  const bits = integerBits[typeName]
  if (bits !== undefined)
    return (literal) =>
      /^-?\d+$/u.test(literal) && BigInt.asIntN(bits, BigInt(literal)) === BigInt(literal)
  const varying = /^character varying(?:\((\d+)\))?$/u.exec(typeName)
  // A varchar's type modifier counts the four bytes of its header.
  const length = varying?.[1]
    ? Number(varying[1])
    : varying && typeMod !== null && typeMod >= 4
      ? typeMod - 4
      : null
  return length === null ? () => true : (literal) => [...literal].length <= length
}

/**
 * Whether a cast gives the value a column of a type holds as it is: a cast of a domain's value to the
 * type beneath it, of a varchar to text, or of an integer to one as wide or wider.
 */
function sameValue(typeName: string, cast: string): boolean {
  const type = splitQualifiedName(typeName.replace(/\(\d+\)$/u, ''))
  const bits = integerBits[type.name]
  if (cast === 'text') return true
  if (type.schema === undefined && bits !== undefined) return (integerBits[cast] ?? 0) >= bits
  return type.schema === undefined
    ? type.name === 'character varying' && cast === 'varchar'
    : cast === JSON.stringify([type.schema, type.name])
}

function statesOf(space: ColumnSpace): number[] {
  const states = space.literals.map((_, index) => index)
  if (space.nullTest === 'fields') states.push(...ROW_STATES)
  else if (!space.closed) states.push(OTHER_STATE)
  if (!space.notNull) states.push(NULL_STATE)
  return states
}

function stateCase(space: ColumnSpace, state: number): CheckColumnCase {
  if (state === NULL_STATE) return { null: true, values: [] }
  if (state === OTHER_STATE || ROW_STATES.includes(state)) return { null: false, values: null }
  return { null: false, values: [space.literals[state]!] }
}

function joinCases(cases: readonly CheckColumnCase[]): CheckColumnCase {
  let nullable = false
  let values: Set<string> | null = new Set()
  for (const item of cases) {
    nullable ||= item.null
    if (item.values === null) values = null
    else if (values) for (const value of item.values) values.add(value)
  }
  return { null: nullable, values: values ? [...values].sort() : null }
}

/** Every value of a closed type is any value: the type says it already. */
function whole(item: CheckColumnCase, domain: readonly string[] | null): CheckColumnCase {
  return domain && item.values?.length === domain.length ? { ...item, values: null } : item
}

function sameCase(left: CheckColumnCase, right: CheckColumnCase): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function connected(
  reads: readonly { check: Node; columns: Set<string> }[],
): { columns: Set<string>; checks: Node[] }[] {
  const components: { columns: Set<string>; checks: Node[] }[] = []
  for (const read of reads) {
    const union = { columns: new Set(read.columns), checks: [read.check] }
    for (const component of [...components]) {
      if (![...component.columns].some((column) => union.columns.has(column))) continue
      for (const column of component.columns) union.columns.add(column)
      union.checks.unshift(...component.checks)
      components.splice(components.indexOf(component), 1)
    }
    components.push(union)
  }
  return components
}

// ---------------------------------------------------------------------------
// Reading CHECK expressions.
// ---------------------------------------------------------------------------

interface Reader {
  column(node: Node): { name: string; space: ColumnSpace } | null
}

type Assignment = ReadonlyMap<string, number>

const record = (node: Node): Record<string, unknown> => node as unknown as Record<string, unknown>

/**
 * The column a CHECK reads: a bare reference, or one under casts, as PostgreSQL stores a comparison of a
 * varchar column with a literal and one of a domain's value. A cast is named by pg_catalog's name for the
 * type, or by the schema and the name of another's as JSON.
 */
function columnRead(node: Node): { name: string; casts: string[] } | null {
  const casts: string[] = []
  let current = record(node)
  while ('TypeCast' in current) {
    const { arg, typeName } = current['TypeCast'] as {
      arg?: Node
      typeName?: { names?: Node[]; typmods?: Node[]; arrayBounds?: Node[] }
    }
    if (!arg || typeName?.typmods?.length || typeName?.arrayBounds?.length) return null
    const names = nameParts(typeName?.names)
    if (names === null || names.length > 2) return null
    casts.push(names.length === 1 ? names[0]! : JSON.stringify(names))
    current = record(arg)
  }
  const fields = (current['ColumnRef'] as { fields?: Node[] } | undefined)?.fields
  if (fields?.length !== 1) return null
  const name = (fields[0] as { String?: { sval?: string } }).String?.sval
  return name === undefined ? null : { name, casts }
}

// The name of a pg_catalog type, operator or function a stored CHECK names, or null for one of the
// deployment's: the server prints the CHECK under an empty search path, so a name it leaves
// unqualified is pg_catalog's, and any other keeps its schema.
function castName(names: Node[] | undefined): string | null {
  const parts = nameParts(names)
  return parts?.length === 1 ? parts[0]! : null
}

// The parts of a name, without pg_catalog.
function nameParts(names: Node[] | undefined): string[] | null {
  const parts = (names ?? []).map((name) => (name as { String?: { sval?: string } }).String?.sval)
  if (!parts.length || parts.some((part) => part === undefined)) return null
  return (parts[0] === 'pg_catalog' ? parts.slice(1) : parts) as string[]
}

/** A literal read as a value of the column, or null when it cannot be read exactly. */
function literalValue(space: ColumnSpace, node: Node): string | null {
  // An integer literal compared at a wider integer type is stored cast twice.
  if (space.kind === 'number' || space.kind === 'bigint')
    for (;;) {
      const cast = record(node)['TypeCast'] as
        { arg?: Node; typeName?: { names?: Node[] } } | undefined
      if (!cast?.arg || !INTEGER_CASTS.has(castName(cast.typeName?.names) ?? '')) break
      if (!record(cast.arg)['TypeCast']) break
      node = cast.arg
    }
  const negated = negatedConstant(node)
  const lit: Lit | null = negated ?? litOf(node)
  if (!lit) return null
  // A cast to a type of the deployment's keeps its schema, so it is no built-in type's whatever
  // its name.
  const cast =
    lit.cast === null
      ? null
      : lit.cast.schema === null
        ? lit.cast.name
        : `${lit.cast.schema}.${lit.cast.name}`
  switch (space.kind) {
    case 'string': {
      if (lit.kind !== 'sval') return null
      const value = String(lit.value)
      if (space.closed) return space.literals.includes(value) ? value : null
      return cast === null || cast === 'text' || cast === 'character varying' ? value : null
    }
    case 'number':
    case 'bigint': {
      if (cast !== null && !['integer', 'smallint', 'bigint'].includes(cast)) return null
      const text =
        lit.kind === 'ival' ? String(lit.value) : lit.kind === 'sval' ? String(lit.value) : null
      if (text === null || !/^[+-]?\d+$/u.test(text.trim())) return null
      return BigInt(text.trim()).toString()
    }
    case 'boolean':
      return lit.kind === 'boolval' && cast === null ? String(lit.value) : null
    default:
      return null
  }
}

const INTEGER_CASTS = new Set(['int2', 'int4', 'int8', 'smallint', 'integer', 'bigint'])

/** `- 1`, as a CHECK may store a negative integer. */
function negatedConstant(node: Node): Lit | null {
  const expr = record(node)['A_Expr'] as
    { kind?: string; name?: Node[]; lexpr?: Node; rexpr?: Node } | undefined
  if (!expr || expr.kind !== 'AEXPR_OP' || expr.lexpr || !expr.rexpr) return null
  if (castName(expr.name) !== '-') return null
  const lit = litOf(expr.rexpr)
  if (!lit || lit.kind !== 'ival' || lit.cast) return null
  return { ...lit, value: -(lit.value as number) }
}

/** The literals of `ARRAY[...]`, an IN list, or a cast of either. */
function literalList(node: Node | undefined): Node[] | null {
  if (!node) return null
  let current = record(node)
  if ('TypeCast' in current) current = record((current['TypeCast'] as { arg: Node }).arg)
  if ('A_ArrayExpr' in current)
    return (current['A_ArrayExpr'] as { elements?: Node[] }).elements ?? []
  if ('List' in current) return (current['List'] as { items?: Node[] }).items ?? []
  if (Array.isArray(node)) return node as Node[]
  return null
}

/** Records the columns a CHECK reads through forms the evaluation decides, and their literals. */
function collect(node: Node, reader: Reader, columns: Set<string>): void {
  const current = record(node)
  const note = (operand: Node | undefined, literals: (Node | undefined)[]): boolean => {
    const column = operand ? reader.column(operand) : null
    if (!column) return false
    columns.add(column.name)
    if (column.space.distinct)
      for (const literal of literals) {
        const value = literal ? literalValue(column.space, literal) : null
        if (value === null) continue
        column.space.mentioned.add(value)
        if (
          !column.space.closed &&
          column.space.held(value) &&
          !column.space.literals.includes(value)
        )
          column.space.literals.push(value)
      }
    return true
  }
  const nullTest = nullTestOf(node)
  if (nullTest) note(nullTest.arg, [])
  if ('A_Expr' in current) {
    const expr = current['A_Expr'] as ExprNode
    const op = castName(expr.name)
    if (expr.kind === 'AEXPR_OP' && (op === '=' || op === '<>' || op === '!=')) {
      if (!note(expr.lexpr, [expr.rexpr])) note(expr.rexpr, [expr.lexpr])
    } else if (
      expr.kind === 'AEXPR_OP_ANY' ||
      expr.kind === 'AEXPR_OP_ALL' ||
      expr.kind === 'AEXPR_IN'
    ) {
      const list = literalList(expr.rexpr)
      if (list) note(expr.lexpr, list)
    } else if (
      !nullTest &&
      (expr.kind === 'AEXPR_DISTINCT' || expr.kind === 'AEXPR_NOT_DISTINCT')
    ) {
      if (!note(expr.lexpr, [expr.rexpr])) note(expr.rexpr, [expr.lexpr])
    }
  }
  if ('CaseExpr' in current) {
    const expr = current['CaseExpr'] as CaseNode
    note(
      expr.arg,
      (expr.args ?? []).map((branch) => (branch as { CaseWhen?: { expr?: Node } }).CaseWhen?.expr),
    )
  }
  for (const arg of nullCounter(node)?.args ?? []) note(arg, [])
  // A boolean column is itself a truth value.
  if ('ColumnRef' in current && reader.column(node)?.space.kind === 'boolean') note(node, [])
  for (const value of Object.values(current)) {
    if (Array.isArray(value)) for (const item of value) descend(item, reader, columns)
    else descend(value, reader, columns)
  }
}

function descend(value: unknown, reader: Reader, columns: Set<string>): void {
  if (value && typeof value === 'object') collect(value as Node, reader, columns)
}

const not = (set: number): number =>
  (set & TRUE ? FALSE : 0) | (set & FALSE ? TRUE : 0) | (set & NULL ? NULL : 0)

function combine(left: number, right: number, op: (a: number, b: number) => number): number {
  let result = 0
  for (const a of [TRUE, FALSE, NULL]) {
    if (!(left & a)) continue
    for (const b of [TRUE, FALSE, NULL]) if (right & b) result |= op(a, b)
  }
  return result
}

const and = (a: number, b: number): number =>
  a === FALSE || b === FALSE ? FALSE : a === NULL || b === NULL ? NULL : TRUE
const or = (a: number, b: number): number =>
  a === TRUE || b === TRUE ? TRUE : a === NULL || b === NULL ? NULL : FALSE

/** Whether a column in a state is what a test asks for: NULL, or of a row type with fields so. */
function passesNullTest(state: number, test: NullTest, kind: NullTestKind): number {
  const truth = (passes: boolean) => (passes ? TRUE : FALSE)
  if (state === NULL_STATE) return truth(!test.isNotNull)
  if (test.ofValue || kind === 'value') return truth(test.isNotNull)
  if (kind === 'either') return TRUE | FALSE
  return truth(state === (test.isNotNull ? FULL_ROW_STATE : EMPTY_ROW_STATE))
}

/** The truth values a boolean expression may take under an assignment of column states. */
function evaluate(node: Node, reader: Reader, assignment: Assignment): number {
  const current = record(node)
  if ('BoolExpr' in current) {
    const expr = current['BoolExpr'] as { boolop?: string; args?: Node[] }
    const args = (expr.args ?? []).map((arg) => evaluate(arg, reader, assignment))
    if (expr.boolop === 'NOT_EXPR') return args.length === 1 ? not(args[0]!) : ANY
    const op = expr.boolop === 'AND_EXPR' ? and : expr.boolop === 'OR_EXPR' ? or : null
    if (!op || args.length === 0) return ANY
    return args.slice(1).reduce((left, right) => combine(left, right, op), args[0]!)
  }
  const nullTest = nullTestOf(node)
  if (nullTest) {
    const column = reader.column(nullTest.arg)
    const state = column ? assignment.get(column.name) : undefined
    return state === undefined
      ? TRUE | FALSE
      : passesNullTest(state, nullTest, column!.space.nullTest)
  }
  if ('BooleanTest' in current) {
    const test = current['BooleanTest'] as { arg?: Node; booltesttype?: string }
    if (!test.arg) return ANY
    const inner = evaluate(test.arg, reader, assignment)
    const map = (value: number): number => {
      switch (test.booltesttype) {
        case 'IS_TRUE':
          return value === TRUE ? TRUE : FALSE
        case 'IS_NOT_TRUE':
          return value === TRUE ? FALSE : TRUE
        case 'IS_FALSE':
          return value === FALSE ? TRUE : FALSE
        case 'IS_NOT_FALSE':
          return value === FALSE ? FALSE : TRUE
        case 'IS_UNKNOWN':
          return value === NULL ? TRUE : FALSE
        case 'IS_NOT_UNKNOWN':
          return value === NULL ? FALSE : TRUE
        default:
          return TRUE | FALSE
      }
    }
    let result = 0
    for (const value of [TRUE, FALSE, NULL]) if (inner & value) result |= map(value)
    return result
  }
  if ('CaseExpr' in current)
    return evaluateCase(current['CaseExpr'] as CaseNode, reader, assignment)
  if ('A_Const' in current) {
    const constant = current['A_Const'] as { isnull?: boolean; boolval?: { boolval?: boolean } }
    if (constant.isnull) return NULL
    if (constant.boolval) return constant.boolval.boolval ? TRUE : FALSE
    return ANY
  }
  if ('ColumnRef' in current) {
    const column = reader.column(node)
    const state = column ? assignment.get(column.name) : undefined
    if (state === undefined || column!.space.kind !== 'boolean') return ANY
    if (state === NULL_STATE) return NULL
    return column!.space.literals[state] === 'true' ? TRUE : FALSE
  }
  if ('A_Expr' in current)
    return evaluateComparison(current['A_Expr'] as ExprNode, reader, assignment)
  return ANY
}

interface ExprNode {
  kind?: string
  name?: Node[]
  lexpr?: Node
  rexpr?: Node
}

interface CaseNode {
  arg?: Node
  args?: Node[]
  defresult?: Node
}

/** Whether the column's state equals a literal: TRUE, FALSE, NULL, or undecided. */
function equalsLiteral(
  column: { name: string; space: ColumnSpace },
  state: number,
  literal: Node,
): number {
  if (state === NULL_STATE) return NULL
  const value = literalValue(column.space, literal)
  if (value === null || !column.space.distinct || ROW_STATES.includes(state)) return TRUE | FALSE
  if (state === OTHER_STATE) return FALSE
  return column.space.literals[state] === value ? TRUE : FALSE
}

function evaluateComparison(expr: ExprNode, reader: Reader, assignment: Assignment): number {
  const op = castName(expr.name)
  const left = expr.lexpr ? reader.column(expr.lexpr) : null
  const right = expr.rexpr ? reader.column(expr.rexpr) : null
  const leftState = left ? assignment.get(left.name) : undefined
  const rightState = right ? assignment.get(right.name) : undefined
  switch (expr.kind) {
    case 'AEXPR_OP': {
      if (op === '=' || op === '<>' || op === '!=') {
        const negate = op !== '='
        if (left && leftState !== undefined && expr.rexpr && !right) {
          const equal = equalsLiteral(left, leftState, expr.rexpr)
          return negate ? not(equal) : equal
        }
        if (right && rightState !== undefined && expr.lexpr && !left) {
          const equal = equalsLiteral(right, rightState, expr.lexpr)
          return negate ? not(equal) : equal
        }
        // Booleans compared with each other: `(a IS NULL) = (b IS NULL)`.
        if (
          expr.lexpr &&
          expr.rexpr &&
          booleanForm(expr.lexpr, reader) &&
          booleanForm(expr.rexpr, reader)
        ) {
          const equal = combine(
            evaluate(expr.lexpr, reader, assignment),
            evaluate(expr.rexpr, reader, assignment),
            (a, b) => (a === NULL || b === NULL ? NULL : a === b ? TRUE : FALSE),
          )
          return negate ? not(equal) : equal
        }
      }
      const counted = compareCounts(expr.lexpr, op, [expr.rexpr], true, reader, assignment)
      if (counted !== null) return counted
      // A comparison is strict: a NULL operand makes it NULL.
      if (leftState === NULL_STATE || rightState === NULL_STATE) return NULL
      return ANY
    }
    case 'AEXPR_OP_ANY':
    case 'AEXPR_OP_ALL':
    case 'AEXPR_IN': {
      const literals = literalList(expr.rexpr)
      const any = expr.kind === 'AEXPR_OP_ANY' || (expr.kind === 'AEXPR_IN' && op === '=')
      const all = expr.kind === 'AEXPR_OP_ALL' || (expr.kind === 'AEXPR_IN' && op === '<>')
      const counted =
        literals && (any || all)
          ? compareCounts(expr.lexpr, op, literals, any, reader, assignment)
          : null
      if (counted !== null) return counted
      if (!left || leftState === undefined || !literals) return ANY
      if (leftState === NULL_STATE) return NULL
      if (!(any && op === '=') && !(all && (op === '<>' || op === '!='))) return ANY
      let result = any ? FALSE : TRUE
      for (const literal of literals) {
        const equal = equalsLiteral(left, leftState, literal)
        result = any ? combine(result, equal, or) : combine(result, not(equal), and)
      }
      return result
    }
    case 'AEXPR_DISTINCT':
    case 'AEXPR_NOT_DISTINCT': {
      // Counts are never NULL, so they are distinct where they are unequal.
      const counted = compareCounts(
        expr.lexpr,
        expr.kind === 'AEXPR_DISTINCT' ? '<>' : '=',
        [expr.rexpr],
        true,
        reader,
        assignment,
      )
      if (counted !== null) return counted
      const column = left ?? right
      const state = left ? leftState : rightState
      const literal = left ? expr.rexpr : expr.lexpr
      if (!column || state === undefined || !literal) return ANY
      const distinct =
        state === NULL_STATE
          ? litOf(literal)
            ? TRUE
            : TRUE | FALSE
          : not(equalsLiteral(column, state, literal))
      return expr.kind === 'AEXPR_DISTINCT' ? distinct : not(distinct)
    }
    default:
      return ANY
  }
}

/** The counts an integer expression may have under an assignment of column states. */
interface Count {
  low: number
  high: number
}

/** A call that counts the NULLs, or the others, of its arguments; of an array's elements none. */
function nullCounter(node: Node): { nulls: boolean; args: readonly Node[] } | null {
  const call = record(node)['FuncCall'] as FuncNode | undefined
  const name = castName(call?.funcname)
  return call && !call.func_variadic && (name === 'num_nulls' || name === 'num_nonnulls')
    ? { nulls: name === 'num_nulls', args: call.args ?? [] }
    : null
}

/** What `num_nulls(a, b)` or an integer literal is, or null for any other expression. */
function countOf(node: Node, reader: Reader, assignment: Assignment): Count | null {
  const cast = record(node)['TypeCast'] as { arg?: Node; typeName?: { names?: Node[] } } | undefined
  if (cast?.arg && INTEGER_CASTS.has(castName(cast.typeName?.names) ?? ''))
    return countOf(cast.arg, reader, assignment)
  const literal = negatedConstant(node) ?? litOf(node)
  if (literal)
    return literal.kind === 'ival' && !literal.cast
      ? { low: literal.value as number, high: literal.value as number }
      : null
  const counter = nullCounter(node)
  if (!counter) return null
  let low = 0
  let high = 0
  for (const arg of counter.args) {
    const column = reader.column(arg)
    const state = column ? assignment.get(column.name) : undefined
    const isNull = state !== undefined ? state === NULL_STATE : litOf(arg) ? false : undefined
    if (isNull !== undefined && isNull !== counter.nulls) continue
    high++
    if (isNull !== undefined) low++
  }
  return { low, high }
}

const comparisons: Readonly<Record<string, (left: number, right: number) => boolean>> = {
  '=': (left, right) => left === right,
  '<>': (left, right) => left !== right,
  '!=': (left, right) => left !== right,
  '<': (left, right) => left < right,
  '<=': (left, right) => left <= right,
  '>': (left, right) => left > right,
  '>=': (left, right) => left >= right,
}

/** A count compared with any or all of some: never NULL, as none of them is. */
function compareCounts(
  expr: Node | undefined,
  op: string | null,
  operands: readonly (Node | undefined)[],
  any: boolean,
  reader: Reader,
  assignment: Assignment,
): number | null {
  const compare = op === null ? undefined : comparisons[op]
  const [left, ...rights] = [expr, ...operands].map(
    (operand) => operand && countOf(operand, reader, assignment),
  )
  if (!left || !compare || !rights.every((right) => !!right)) return null
  let result = 0
  for (let count = left.low; count <= left.high; count++) {
    let truth = any ? FALSE : TRUE
    for (const right of rights) {
      let compared = 0
      for (let other = right.low; other <= right.high; other++)
        compared |= compare(count, other) ? TRUE : FALSE
      truth = combine(truth, compared, any ? or : and)
    }
    result |= truth
  }
  return result
}

interface FuncNode {
  funcname?: Node[]
  args?: Node[]
  func_variadic?: boolean
}

const COMPARISONS = new Set(['=', '<>', '!=', '<', '<=', '>', '>='])

/** Expressions whose value is a boolean: tests, connectives and comparisons. */
function booleanForm(node: Node, reader: Reader): boolean {
  const current = record(node)
  if ('A_Expr' in current) {
    const expr = current['A_Expr'] as ExprNode
    return expr.kind === 'AEXPR_OP'
      ? COMPARISONS.has(castName(expr.name) ?? '')
      : [
          'AEXPR_OP_ANY',
          'AEXPR_OP_ALL',
          'AEXPR_IN',
          'AEXPR_DISTINCT',
          'AEXPR_NOT_DISTINCT',
        ].includes(expr.kind ?? '')
  }
  if ('ColumnRef' in current) return reader.column(node)?.space.kind === 'boolean'
  return (
    'NullTest' in current ||
    'BooleanTest' in current ||
    'BoolExpr' in current ||
    ('A_Const' in current &&
      (current['A_Const'] as { boolval?: unknown; isnull?: boolean }).boolval !== undefined)
  )
}

function evaluateCase(node: CaseNode, reader: Reader, assignment: Assignment): number {
  const subject = node.arg ? reader.column(node.arg) : null
  const subjectState = subject ? assignment.get(subject.name) : undefined
  if (node.arg && subjectState === undefined) return ANY
  let result = 0
  // Whether control may still reach the next branch.
  let reaching = true
  for (const branch of node.args ?? []) {
    if (!reaching) break
    const when = (branch as { CaseWhen?: { expr?: Node; result?: Node } }).CaseWhen
    if (!when?.expr || !when.result) return ANY
    const condition = subject
      ? equalsLiteral(subject, subjectState!, when.expr)
      : evaluate(when.expr, reader, assignment)
    if (condition & TRUE) result |= evaluate(when.result, reader, assignment)
    reaching = (condition & (FALSE | NULL)) !== 0
  }
  if (reaching) result |= node.defresult ? evaluate(node.defresult, reader, assignment) : NULL
  return result
}

// ---------------------------------------------------------------------------
// Statement outputs.
// ---------------------------------------------------------------------------

export interface CheckLiterals {
  kind: CheckCaseLiteralKind
  values: readonly string[]
}

export interface OutputLiterals extends CheckLiterals {
  /** The same values in the order the CHECKs write them. */
  written: readonly string[]
}

export interface OutputCaseGroup {
  /** Ascending output-column indices. */
  columns: readonly number[]
  kinds: readonly (CheckCaseLiteralKind | null)[]
  cases: readonly (readonly CheckColumnCase[])[]
  /**
   * While what tells the members apart is selected: the output column holding it, or which
   * columns are NULL, and each member with its label, aligned with `columns`. An outer-joined
   * row's absence is not among them; `absent` says the row may be absent.
   */
  discriminant?: { column: number } | { nullness: true }
  members?: readonly { label: CheckCaseLabel; cases: readonly CheckColumnCase[] }[]
  absent?: boolean
}

/** A group over output columns: `indices` are its columns' in the output, ascending. */
function outputGroup(
  group: CheckCaseGroup,
  indices: readonly number[],
  table: TableCheckCases,
  { absent, written }: { absent: boolean; written: boolean },
): OutputCaseGroup {
  const { discriminant, labels } = group
  const cases = [...((written ? group.overlapping : undefined) ?? group.cases)]
  // A row that may be absent is NULL in every column.
  if (absent && !cases.some((member) => member.every((item) => item.null)))
    cases.push(indices.map(() => ({ null: true, values: [] })))
  return {
    columns: indices,
    kinds: group.columns.map((name) => table.columns.get(name)?.kind ?? null),
    cases,
    ...(discriminant && labels
      ? {
          discriminant:
            'column' in discriminant
              ? { column: indices[group.columns.indexOf(discriminant.column)]! }
              : discriminant,
          members: group.cases.map((member, index) => ({ label: labels[index]!, cases: member })),
        }
      : {}),
    ...(absent ? { absent: true } : {}),
  }
}

/**
 * The unions a table's CHECKs give the columns it passes to an output, each by its name and its
 * index there. Members of a row read do not overlap, so that a test of a column for NULL leaves
 * those it holds in; those of a `written` one may, so that a value which may be NULL fits where
 * the others allow it.
 */
export function outputGroups(
  table: TableCheckCases,
  passed: readonly { name: string; index: number }[],
  { absent = false, written = false }: { absent?: boolean; written?: boolean } = {},
): OutputCaseGroup[] {
  const inOrder = [...passed].sort((left, right) => left.index - right.index)
  return table.rows.flatMap((rows) => {
    const selected = inOrder.flatMap(({ name, index }) => {
      const position = rows.columns.indexOf(name)
      return position < 0 ? [] : [{ position, index }]
    })
    return caseGroups(
      rows,
      selected.map(({ position }) => position),
    ).map((group) => {
      const taken = new Set<number>()
      const indices = group.columns.map((name) => {
        const { index } = inOrder.find((item) => item.name === name && !taken.has(item.index))!
        taken.add(index)
        return index
      })
      return outputGroup(group, indices, table, { absent, written })
    })
  })
}

/** Columns a table's CHECKs tie in more combinations than are read, so that no type tells. */
export interface UnreadCases {
  schema: string
  table: string
  columns: readonly string[]
}

export const unreadCasesMessage = ({ schema, table, columns }: UnreadCases): string =>
  `The CHECKs of ${schema}.${table} over ${columns.join(', ')} admit more combinations of values than are read. The generated types say nothing of them: each column has its own nullability alone.`

export interface OutputCheckCases {
  /** Per output column, the only values its CHECKs admit; null where any value may appear. */
  literals: readonly (OutputLiterals | null)[]
  groups: readonly OutputCaseGroup[]
  /** What is left out, where the output has some of the columns. */
  unread?: readonly UnreadCases[]
}

/** What the CHECKs of a table leave unread of the columns named. */
export function unreadCases(
  { schema, table }: { schema: string; table: string },
  cases: TableCheckCases,
  names: readonly string[],
): UnreadCases[] {
  return cases.unread
    .filter((columns) => columns.some((column) => names.includes(column)))
    .map((columns) => ({ schema, table, columns }))
}

/** The parts together, or undefined where they say nothing. */
export function checkCases(
  literals: OutputCheckCases['literals'],
  groups: OutputCheckCases['groups'],
  unread: readonly UnreadCases[],
): OutputCheckCases | undefined {
  if (groups.length === 0 && unread.length === 0 && literals.every((item) => item === null))
    return undefined
  return { literals, groups, ...(unread.length > 0 ? { unread } : {}) }
}

/**
 * What the CHECKs of the stored rows a statement reads say about its output.
 * Only bare pass-throughs of one base row count: columns whose origin is the
 * same row instance (`rowPath`) of one table. A row reached through an outer
 * join may be absent, which adds the all-NULL member to its groups. Columns
 * of a set operation have one origin per branch: they take the union of the
 * branches' literals, and no case groups.
 */
export function outputCheckCases(
  outputs: readonly OutputNullability[],
  catalog: CheckCaseCatalog,
): OutputCheckCases | undefined {
  const rows = new Map<string, { origin: ColumnOrigin; indices: number[] }>()
  outputs.forEach((output, index) => {
    const origin = output.origins?.length === 1 ? output.origins[0] : null
    if (!origin) return
    const key = JSON.stringify([origin.rowPath, origin.schema, origin.table])
    const row = rows.get(key) ?? { origin, indices: [] }
    row.indices.push(index)
    rows.set(key, row)
  })
  const literals: (OutputLiterals | null)[] = outputs.map(() => null)
  const groups: OutputCaseGroup[] = []
  const unread: UnreadCases[] = []
  for (const { origin, indices } of rows.values()) {
    const cases = tableCheckCases(catalog, origin.schema, origin.table, 'stored')
    for (const index of indices) {
      literals[index] = columnLiterals(cases.columns.get(outputs[index]!.origins![0]!.column))
    }
    unread.push(
      ...unreadCases(
        origin,
        cases,
        indices.map((at) => outputs[at]!.origins![0]!.column),
      ),
    )
    groups.push(
      ...outputGroups(
        cases,
        indices.map((index) => ({ name: outputs[index]!.origins![0]!.column, index })),
        { absent: origin.optional ?? false },
      ),
    )
  }
  // A set operation's column holds a row from one of its branches: it takes
  // the union of the branches' literals when each branch passes a column with
  // literals through.
  outputs.forEach((output, index) => {
    if (!output.origins || output.origins.length < 2) return
    const sets = output.origins.map((origin) => {
      if (!origin) return null
      return columnLiterals(
        tableCheckCases(catalog, origin.schema, origin.table, 'stored').columns.get(origin.column),
      )
    })
    if (sets.some((set) => set === null || set.kind !== sets[0]!.kind)) return
    const written = [...new Set(sets.flatMap((set) => set!.written))]
    literals[index] = { kind: sets[0]!.kind, values: [...written].sort(), written }
  })
  return checkCases(literals, groups, unread)
}

/**
 * A table's own columns as a row type sees them: the literal sets and case
 * groups of its stored rows, or of the rows a write may store.
 */
export function tableColumnCases(
  catalog: CheckCaseCatalog,
  schema: string,
  table: string,
  columns: readonly string[],
  reading: CheckCaseReading,
): OutputCheckCases | undefined {
  const cases = tableCheckCases(catalog, schema, table, reading)
  const literals = columns.map((name) => columnLiterals(cases.columns.get(name)))
  const groups = outputGroups(
    cases,
    columns.map((name, index) => ({ name, index })),
    { written: reading === 'written' },
  )
  const unread = unreadCases({ schema, table }, cases, columns)
  return checkCases(literals, groups, unread)
}

import type { PGlite } from '@electric-sql/pglite'
import { catalogIdentifierSql as identifier } from './catalog-identities.js'

// PostgreSQL chooses how values of a type compare and hash from the type's default btree and
// hash operator classes, and its type cache then decides which of those comparisons work on
// the type. This applies the server's rules for both to the catalog rows they read.

/** One default operator class and the members PostgreSQL takes from its family. */
export interface ClassSupport {
  opclass: string
  equality: string | null
  equalityImplementation: string | null
  /** Support function 1: the btree comparator, or the hash function. */
  procedure: string | null
  /** Support function 2 of a hash class: the extended hash function. */
  extended: string | null
}

export interface DefaultComparison {
  btree: ClassSupport | null
  hash: ClassSupport | null
  equalityAvailable: boolean
  comparisonAvailable: boolean
  hashAvailable: boolean
  hashExtendedAvailable: boolean
}

interface TypeFacts {
  kind: string
  base: number
  category: string
  preferred: boolean
  /** The element of a true array type, else 0. */
  element: number
  /** Field types of a composite type, dropped attributes left out. */
  fields: number[]
  /** The subtype of a range type, or of a multirange type's range. */
  subtype: number
}

interface ClassRow {
  oid: number
  method: 'btree' | 'hash'
  intype: number
  equalityOid: number
  procedureOid: number
  extendedOid: number
  support: ClassSupport
}

interface Fixed {
  any: number
  anyelement: number
  anycompatible: number
  anyarray: number
  anycompatiblearray: number
  anynonarray: number
  anycompatiblenonarray: number
  anyenum: number
  anyrange: number
  anycompatiblerange: number
  anymultirange: number
  anycompatiblemultirange: number
  record: number
  recordArray: number
  arrayEq: number
  recordEq: number
  arrayCmp: number
  recordCmp: number
  hashArray: number
  hashRecord: number
  hashRange: number
  hashMultirange: number
  hashArrayExtended: number
  hashRecordExtended: number
  hashRangeExtended: number
  hashMultirangeExtended: number
}

const typeIdentity = `SELECT ${identifier('n.nspname')}||'.'||${identifier('t.typname')} FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE t.oid=`
const argumentIdentities = (args: string) =>
  `(SELECT array_agg((${typeIdentity} u.t) ORDER BY u.o) FROM unnest(${args}) WITH ORDINALITY u(t,o))`

/** Every default btree and hash operator class, with the members of its family it uses. */
async function readDefaultClasses(pg: Pick<PGlite, 'query'>): Promise<ClassRow[]> {
  type Row = {
    oid: number
    method: 'btree' | 'hash'
    intype: number
    opclass: string
    equality_oid: number | null
    equality_schema: string | null
    equality_name: string | null
    equality_left: string | null
    equality_right: string | null
    equality_function_schema: string | null
    equality_function_name: string | null
    equality_function_args: string[] | null
    procedure_oid: number | null
    procedure_schema: string | null
    procedure_name: string | null
    procedure_args: string[] | null
    extended_oid: number | null
    extended_schema: string | null
    extended_name: string | null
    extended_args: string[] | null
  }
  const rows = (
    await pg.query<Row>(
      `SELECT c.oid::integer AS oid,a.amname AS method,c.opcintype::integer AS intype,
    ${identifier('n.nspname')}||'.'||${identifier('c.opcname')} AS opclass,
    e.oid::integer AS equality_oid,en.nspname AS equality_schema,e.oprname AS equality_name,
    (${typeIdentity} e.oprleft) AS equality_left,(${typeIdentity} e.oprright) AS equality_right,
    efn.nspname AS equality_function_schema,ef.proname AS equality_function_name,
    ${argumentIdentities('ef.proargtypes')} AS equality_function_args,
    p.oid::integer AS procedure_oid,pn.nspname AS procedure_schema,p.proname AS procedure_name,
    ${argumentIdentities('p.proargtypes')} AS procedure_args,
    x.oid::integer AS extended_oid,xn.nspname AS extended_schema,x.proname AS extended_name,
    ${argumentIdentities('x.proargtypes')} AS extended_args
    FROM pg_opclass c JOIN pg_namespace n ON n.oid=c.opcnamespace
    JOIN pg_am a ON a.oid=c.opcmethod
    LEFT JOIN pg_amop o ON o.amopfamily=c.opcfamily AND o.amoplefttype=c.opcintype AND o.amoprighttype=c.opcintype AND o.amoppurpose='s' AND o.amopstrategy=CASE WHEN a.amname='btree' THEN 3 ELSE 1 END
    LEFT JOIN pg_operator e ON e.oid=o.amopopr LEFT JOIN pg_namespace en ON en.oid=e.oprnamespace
    LEFT JOIN pg_proc ef ON ef.oid=e.oprcode LEFT JOIN pg_namespace efn ON efn.oid=ef.pronamespace
    LEFT JOIN pg_amproc ap ON ap.amprocfamily=c.opcfamily AND ap.amproclefttype=c.opcintype AND ap.amprocrighttype=c.opcintype AND ap.amprocnum=1
    LEFT JOIN pg_proc p ON p.oid=ap.amproc LEFT JOIN pg_namespace pn ON pn.oid=p.pronamespace
    LEFT JOIN pg_amproc xp ON a.amname='hash' AND xp.amprocfamily=c.opcfamily AND xp.amproclefttype=c.opcintype AND xp.amprocrighttype=c.opcintype AND xp.amprocnum=2
    LEFT JOIN pg_proc x ON x.oid=xp.amproc LEFT JOIN pg_namespace xn ON xn.oid=x.pronamespace
    WHERE c.opcdefault AND a.amname IN ('btree','hash')`,
    )
  ).rows
  const fn = (schema: string | null, name: string | null, args: string[] | null) =>
    name ? `function:${JSON.stringify([schema, name])}(${(args ?? []).join(',')})` : null
  return rows.map((row) => ({
    oid: row.oid,
    method: row.method,
    intype: row.intype,
    equalityOid: row.equality_oid ?? 0,
    procedureOid: row.procedure_oid ?? 0,
    extendedOid: row.extended_oid ?? 0,
    support: {
      opclass: row.opclass,
      equality: row.equality_name
        ? `operator:${JSON.stringify([row.equality_schema, row.equality_name])}(${row.equality_left},${row.equality_right})`
        : null,
      equalityImplementation: fn(
        row.equality_function_schema,
        row.equality_function_name,
        row.equality_function_args,
      ),
      procedure: fn(row.procedure_schema, row.procedure_name, row.procedure_args),
      extended: fn(row.extended_schema, row.extended_name, row.extended_args),
    },
  }))
}

async function readFixed(pg: Pick<PGlite, 'query'>): Promise<Fixed> {
  const type = (name: string) => `'pg_catalog.${name}'::pg_catalog.regtype::integer`
  const operator = (sig: string) => `'pg_catalog.${sig}'::pg_catalog.regoperator::integer`
  const proc = (sig: string) => `'pg_catalog.${sig}'::pg_catalog.regprocedure::integer`
  return (
    await pg.query<Fixed>(`SELECT ${type('"any"')} AS "any",${type('anyelement')} AS anyelement,
    ${type('anycompatible')} AS anycompatible,${type('anyarray')} AS anyarray,
    ${type('anycompatiblearray')} AS anycompatiblearray,${type('anynonarray')} AS anynonarray,
    ${type('anycompatiblenonarray')} AS anycompatiblenonarray,${type('anyenum')} AS anyenum,
    ${type('anyrange')} AS anyrange,${type('anycompatiblerange')} AS anycompatiblerange,
    ${type('anymultirange')} AS anymultirange,
    ${type('anycompatiblemultirange')} AS anycompatiblemultirange,
    ${type('record')} AS record,${type('_record')} AS "recordArray",
    ${operator('=(anyarray,anyarray)')} AS "arrayEq",${operator('=(record,record)')} AS "recordEq",
    ${proc('btarraycmp(anyarray,anyarray)')} AS "arrayCmp",
    ${proc('btrecordcmp(record,record)')} AS "recordCmp",
    ${proc('hash_array(anyarray)')} AS "hashArray",${proc('hash_record(record)')} AS "hashRecord",
    ${proc('hash_range(anyrange)')} AS "hashRange",
    ${proc('hash_multirange(anymultirange)')} AS "hashMultirange",
    ${proc('hash_array_extended(anyarray,int8)')} AS "hashArrayExtended",
    ${proc('hash_record_extended(record,int8)')} AS "hashRecordExtended",
    ${proc('hash_range_extended(anyrange,int8)')} AS "hashRangeExtended",
    ${proc('hash_multirange_extended(anymultirange,int8)')} AS "hashMultirangeExtended"`)
  ).rows[0]!
}

/**
 * The facts of every type the rules can reach from the given types: their bases, elements,
 * subtypes and fields, and the input types of the default classes.
 */
async function readTypeFacts(
  pg: Pick<PGlite, 'query'>,
  roots: readonly number[],
): Promise<Map<number, TypeFacts>> {
  type Row = {
    oid: number
    kind: string
    base: number
    category: string
    preferred: boolean
    element: number
    fields: number[] | null
    subtype: number | null
  }
  const rows = (
    await pg.query<Row>(
      `WITH RECURSIVE reached(type) AS (
      SELECT unnest($1::integer[])::oid
      UNION SELECT c.opcintype FROM pg_opclass c JOIN pg_am a ON a.oid=c.opcmethod
        WHERE c.opcdefault AND a.amname IN ('btree','hash')
      UNION
      SELECT child.type FROM reached r JOIN pg_type t ON t.oid=r.type
      CROSS JOIN LATERAL (
        SELECT t.typbasetype WHERE t.typtype='d'
        UNION ALL SELECT t.typelem WHERE t.typelem<>0
        UNION ALL SELECT g.rngsubtype FROM pg_range g WHERE g.rngtypid=t.oid OR g.rngmultitypid=t.oid
        UNION ALL SELECT a.atttypid FROM pg_attribute a
          WHERE t.typtype='c' AND a.attrelid=t.typrelid AND a.attnum>0 AND NOT a.attisdropped
      ) child(type)
    )
    SELECT t.oid::integer AS oid,t.typtype AS kind,t.typbasetype::integer AS base,
      t.typcategory AS category,t.typispreferred AS preferred,
      CASE WHEN t.typelem<>0 AND t.typsubscript='pg_catalog.array_subscript_handler'::pg_catalog.regproc
        THEN t.typelem::integer ELSE 0 END AS element,
      CASE WHEN t.typtype='c' THEN ARRAY(SELECT a.atttypid::integer FROM pg_attribute a
        WHERE a.attrelid=t.typrelid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum) END AS fields,
      (SELECT g.rngsubtype::integer FROM pg_range g WHERE g.rngtypid=t.oid OR g.rngmultitypid=t.oid) AS subtype
    FROM reached r JOIN pg_type t ON t.oid=r.type`,
      [roots],
    )
  ).rows
  return new Map(
    rows.map((row) => [
      row.oid,
      {
        kind: row.kind,
        base: row.base,
        category: row.category,
        preferred: row.preferred,
        element: row.element,
        fields: row.fields ?? [],
        subtype: row.subtype ?? 0,
      },
    ]),
  )
}

interface CacheEntry {
  eq: number
  cmp: number
  hash: number
  hashExtended: number
}

class ComparisonRules {
  readonly #classes: Record<'btree' | 'hash', ClassRow[]>
  readonly #binaryCasts: Set<string>
  readonly #entries = new Map<number, CacheEntry>()

  constructor(
    classes: readonly ClassRow[],
    binaryCasts: readonly { source: number; target: number }[],
    readonly types: Map<number, TypeFacts>,
    readonly fixed: Fixed,
  ) {
    this.#classes = {
      btree: classes.filter((c) => c.method === 'btree'),
      hash: classes.filter((c) => c.method === 'hash'),
    }
    this.#binaryCasts = new Set(binaryCasts.map(({ source, target }) => `${source}:${target}`))
  }

  #facts(type: number): TypeFacts {
    const facts = this.types.get(type)
    if (!facts) throw new Error(`No catalog facts were read for type ${type}`)
    return facts
  }

  baseType(type: number): number {
    for (let facts = this.#facts(type); facts.kind === 'd'; facts = this.#facts(type))
      type = facts.base
    return type
  }

  #isComplex(type: number): boolean {
    return this.#facts(this.baseType(type)).kind === 'c'
  }

  // Whether a value of the source type reads as the target with no conversion; the target is
  // the input type of a default operator class.
  #isBinaryCoercible(source: number, target: number): boolean {
    const f = this.fixed
    if (source === target) return true
    if (target === f.any || target === f.anyelement || target === f.anycompatible) return true
    source = this.baseType(source)
    if (source === target) return true
    const facts = this.#facts(source)
    const isArray = facts.element !== 0
    if ((target === f.anyarray || target === f.anycompatiblearray) && isArray) return true
    if ((target === f.anynonarray || target === f.anycompatiblenonarray) && !isArray) return true
    if (target === f.anyenum && facts.kind === 'e') return true
    if ((target === f.anyrange || target === f.anycompatiblerange) && facts.kind === 'r')
      return true
    if ((target === f.anymultirange || target === f.anycompatiblemultirange) && facts.kind === 'm')
      return true
    if (target === f.record && facts.kind === 'c') return true
    if (target === f.recordArray && isArray && this.#isComplex(facts.element)) return true
    return this.#binaryCasts.has(`${source}:${target}`)
  }

  // An exact match wins; otherwise one binary-compatible class, the category's preferred type
  // breaking a tie.
  defaultClass(type: number, method: 'btree' | 'hash'): ClassRow | null {
    type = this.baseType(type)
    const category = this.#facts(type).category
    let result: ClassRow | null = null
    let exact = 0,
      compatible = 0,
      compatiblePreferred = 0
    for (const candidate of this.#classes[method]) {
      if (candidate.intype === type) {
        exact++
        result = candidate
      } else if (exact === 0 && this.#isBinaryCoercible(type, candidate.intype)) {
        const input = this.#facts(candidate.intype)
        if (input.category === category && input.preferred) {
          compatiblePreferred++
          result = candidate
        } else if (compatiblePreferred === 0) {
          compatible++
          result = candidate
        }
      }
    }
    if (exact > 1) throw new Error(`There are multiple default ${method} classes for type ${type}`)
    return exact === 1 ||
      compatiblePreferred === 1 ||
      (compatiblePreferred === 0 && compatible === 1)
      ? result
      : null
  }

  // What the type cache settles for a type: the equality operator, comparator and hash
  // functions, each left out when an element, field or subtype of the type lacks it.
  entry(type: number): CacheEntry {
    const cached = this.#entries.get(type)
    if (cached) return cached
    const f = this.fixed
    const btree = this.defaultClass(type, 'btree'),
      hash = this.defaultClass(type, 'hash')
    let eq = btree?.equalityOid ?? 0
    if (!eq && hash) eq = hash.equalityOid
    if (eq === f.arrayEq && !this.#elementHas(type, 'eq')) eq = 0
    else if (eq === f.recordEq && !this.#fieldsHave(type, 'eq')) eq = 0
    let cmp = btree?.procedureOid ?? 0
    if (cmp === f.arrayCmp && !this.#elementHas(type, 'cmp')) cmp = 0
    else if (cmp === f.recordCmp && !this.#fieldsHave(type, 'cmp')) cmp = 0
    const hashMatches = !!hash && (!eq || eq === hash.equalityOid)
    let hashProc = hashMatches ? hash.procedureOid : 0
    if (hashProc === f.hashArray && !this.#elementHas(type, 'hash')) hashProc = 0
    else if (hashProc === f.hashRecord && !this.#fieldsHave(type, 'hash')) hashProc = 0
    else if (
      (hashProc === f.hashRange || hashProc === f.hashMultirange) &&
      !this.#subtypeHas(type, 'hash')
    )
      hashProc = 0
    let extended = hashMatches ? hash.extendedOid : 0
    if (extended === f.hashArrayExtended && !this.#elementHas(type, 'hashExtended')) extended = 0
    else if (extended === f.hashRecordExtended && !this.#fieldsHave(type, 'hashExtended'))
      extended = 0
    else if (
      (extended === f.hashRangeExtended || extended === f.hashMultirangeExtended) &&
      !this.#subtypeHas(type, 'hashExtended')
    )
      extended = 0
    const result = { eq, cmp, hash: hashProc, hashExtended: extended }
    this.#entries.set(type, result)
    return result
  }

  #elementHas(type: number, property: keyof CacheEntry): boolean {
    const element = this.#facts(this.baseType(type)).element
    return element !== 0 && this.entry(element)[property] !== 0
  }

  #fieldsHave(type: number, property: keyof CacheEntry): boolean {
    if (type === this.fixed.record) return property === 'eq' || property === 'cmp'
    const facts = this.#facts(type)
    if (facts.kind === 'c') return facts.fields.every((field) => this.entry(field)[property] !== 0)
    if (facts.kind === 'd') {
      const base = this.baseType(type)
      return this.#facts(base).kind === 'c' && this.#fieldsHave(base, property)
    }
    return false
  }

  // Only a range or multirange type itself links its subtype; a domain over one does not.
  #subtypeHas(type: number, property: 'hash' | 'hashExtended'): boolean {
    const facts = this.#facts(type)
    return (
      (facts.kind === 'r' || facts.kind === 'm') &&
      facts.subtype !== 0 &&
      this.entry(facts.subtype)[property] !== 0
    )
  }
}

/** A type the server names by identity, or the enum PostgreSQL's anyenum stands for. */
export type ComparedType = string | { anyEnum: true }

export async function readDefaultComparisons(
  pg: Pick<PGlite, 'query'>,
  types: readonly ComparedType[],
): Promise<DefaultComparison[]> {
  const identities = types.filter((t): t is string => typeof t === 'string')
  const resolved = (
    await pg.query<{ identity: string; oid: number | null }>(
      `SELECT i.identity,pg_catalog.to_regtype(i.identity)::integer AS oid
       FROM unnest($1::text[]) i(identity)`,
      [identities],
    )
  ).rows
  const oids = new Map(resolved.map((row) => [row.identity, row.oid]))
  for (const identity of identities)
    if (!oids.get(identity)) throw new Error(`No type is named ${identity}`)
  const [classes, casts, fixed, facts] = await Promise.all([
    readDefaultClasses(pg),
    pg.query<{ source: number; target: number }>(
      `SELECT castsource::integer AS source,casttarget::integer AS target FROM pg_cast
       WHERE castmethod='b' AND castcontext='i' AND casttarget IN(SELECT opcintype FROM pg_opclass WHERE opcdefault)`,
    ),
    readFixed(pg),
    readTypeFacts(pg, [...oids.values()] as number[]),
  ])
  // An enum of no particular identity: what every enum type gets.
  const anyEnum = -1
  facts.set(anyEnum, {
    kind: 'e',
    base: 0,
    category: 'E',
    preferred: false,
    element: 0,
    fields: [],
    subtype: 0,
  })
  const rules = new ComparisonRules(classes, casts.rows, facts, fixed)
  return types.map((type) => {
    const oid = typeof type === 'string' ? oids.get(type)! : anyEnum
    const entry = rules.entry(oid)
    return {
      btree: rules.defaultClass(oid, 'btree')?.support ?? null,
      hash: rules.defaultClass(oid, 'hash')?.support ?? null,
      equalityAvailable: entry.eq !== 0,
      comparisonAvailable: entry.cmp !== 0,
      hashAvailable: entry.hash !== 0,
      hashExtendedAvailable: entry.hashExtended !== 0,
    }
  })
}

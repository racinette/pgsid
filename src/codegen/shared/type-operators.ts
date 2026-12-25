import { splitQualifiedName } from '../../catalog/qualified-name.js'
import type { CatalogSnapshot, DomainInfo } from '../../catalog/types.js'
import { catalogComposite } from './catalog-composites.js'
import { rangeSupport } from './range-support.js'
import { parsedUnderSettings } from './settings-read.js'

// What the values of a type do, by the catalog alone: which operators of PostgreSQL they have, and for a
// field of a composite, whether its constructor may refuse one and whether it reads the settings for it.

/** The operators the values of a type have, those of text being an order under a collation. */
export type TypeOperators = 'none' | 'equality' | 'order' | 'text'

/** The operators of the values of each built-in type, by its short name. */
export const builtinTypeOperators: ReadonlyMap<string, TypeOperators> = new Map([
  ...(
    'aclitem point line lseg box path polygon circle json jsonpath regclass regcollation regconfig ' +
    'regdictionary regnamespace regoper regoperator regproc regprocedure regrole regtype refcursor ' +
    'pg_snapshot txid_snapshot tsquery xml'
  )
    .split(' ')
    .map((name) => [name, 'none'] as const),
  ...['xid', 'cid', 'jsonb'].map((name) => [name, 'equality'] as const),
  ...(
    'bit varbit bool bytea date float4 float8 oid xid8 int2 int4 int8 interval macaddr macaddr8 money ' +
    'cidr inet numeric char pg_lsn tid int2vector oidvector tsvector time timetz timestamp timestamptz ' +
    'uuid int4range int8range numrange daterange tsrange tstzrange int4multirange int8multirange ' +
    'nummultirange datemultirange tsmultirange tstzmultirange'
  )
    .split(' ')
    .map((name) => [name, 'order'] as const),
  ...['bpchar', 'name', 'text', 'varchar'].map((name) => [name, 'text'] as const),
])

/** The built-in types the server applies a type modifier of, and whether the modifier may refuse a value. */
export const typeModifiers: ReadonlyMap<string, boolean> = new Map([
  ['bit', true],
  ['bpchar', true],
  ['interval', true],
  ['numeric', true],
  ['time', false],
  ['timestamp', true],
  ['timestamptz', true],
  ['timetz', false],
  ['varbit', true],
  ['varchar', true],
])

// Long SQL spellings of built-in types.
const spellings: Readonly<Record<string, string>> = {
  bigint: 'int8',
  boolean: 'bool',
  'character varying': 'varchar',
  character: 'bpchar',
  'double precision': 'float8',
  integer: 'int4',
  real: 'float4',
  smallint: 'int2',
  decimal: 'numeric',
  'bit varying': 'varbit',
  'timestamp with time zone': 'timestamptz',
  'timestamp without time zone': 'timestamp',
  'time with time zone': 'timetz',
  'time without time zone': 'time',
}

/**
 * The short name of a built-in type, of any of its spellings, and the name as it is of a type that another
 * schema holds. A type modifier may be inside a name, as in timestamp(3) with time zone, and an interval's
 * fields are part of its own.
 */
export function builtinTypeName(type: string): string {
  const { schema, name } = splitQualifiedName(unmodified(type).replace(/\s+/gu, ' '))
  if (schema !== undefined && schema !== 'pg_catalog') return unmodified(type)
  if (/^interval(?: |$)/u.test(name)) return 'interval'
  return spellings[name] ?? name
}

const unmodified = (type: string): string => type.replace(/\([^)]*\)/gu, '').trim()

/** What the rules of a type's values turn on beside its name. */
export interface TypeRules {
  readonly catalog: CatalogSnapshot
  /** Whether an array says which text type its elements are of, or one of any is given for each. */
  readonly textArrays: 'own' | 'any'
  /** Whether the checks of a domain, or of one it is over, read a setting. */
  readonly domainReadsSettings: (domain: DomainInfo) => boolean
}

function named(type: string, { catalog }: Pick<TypeRules, 'catalog'>) {
  const { schema, name } = splitQualifiedName(unmodified(type))
  const matches = (item: { schema: string; name: string }) =>
    item.schema === schema && item.name === name
  const enumeration = catalog.enums.some(matches)
  const domain = catalog.domains.find(matches)
  const composite = catalogComposite(schema, name, catalog)
  const known = enumeration || domain || composite
  return {
    enumeration,
    domain,
    composite,
    range: known ? null : rangeSupport(schema, name, catalog),
    builtin:
      known || (schema !== undefined && schema !== 'pg_catalog') ? null : builtinTypeName(type),
  }
}

/** The operators the values of a type have here. A type that is not known has none. */
export function typeOperators(
  type: string,
  rules: Pick<TypeRules, 'catalog'>,
  seen: ReadonlySet<string> = new Set(),
): TypeOperators {
  if (type.endsWith('[]')) {
    const operators = typeOperators(type.slice(0, -2), rules, seen)
    return operators === 'text' ? 'order' : operators
  }
  if (seen.has(type)) return 'none'
  const inner = new Set([...seen, type])
  const { enumeration, domain, composite, range, builtin } = named(type, rules)
  if (enumeration) return 'order'
  if (domain) return typeOperators(domain.baseTypeName, rules, inner)
  // A composite has the operators all of its fields have.
  if (composite) {
    const fields = composite.fields.map((field) => typeOperators(field.type, rules, inner))
    return fields.includes('none') ? 'none' : fields.includes('equality') ? 'equality' : 'order'
  }
  if (range) return range.unchecked === null ? 'order' : 'none'
  return (builtin !== null && builtinTypeOperators.get(builtin)) || 'none'
}

/** What a composite's constructor does with a field given as a value of the field's type. */
export interface FieldChecking {
  /** Whether it may refuse the value, or a NULL. */
  readonly refuses: boolean
  /** Whether it reads the settings. */
  readonly settings: boolean
}

/**
 * What a composite's constructor does with a value given for a field of a type under a type modifier: a plain
 * string is read as text is, and a container was made by its own constructor. A domain's constraints are
 * checked, of a NULL alone where a value of the domain has a type `domains` of its own, and of any where it
 * is one of its base type.
 */
export function fieldChecking(
  type: string,
  typeMod: number,
  rules: TypeRules,
  domains: 'own' | 'base',
): FieldChecking {
  if (type.endsWith('[]')) {
    // The settings tell how to cut the elements of an array of another text type to names.
    if (rules.textArrays === 'any' && bottomType(type.slice(0, -2), rules) === 'name')
      return { refuses: true, settings: true }
    const { builtin } = named(type.slice(0, -2), rules)
    const applied = typeMod >= 0 && builtin !== null
    return {
      refuses: applied && typeModifiers.get(builtin) === true,
      settings: applied && (builtin === 'varchar' || builtin === 'bpchar'),
    }
  }
  const { domain, builtin } = named(type, rules)
  if (domain) {
    const text = typeOperators(type, rules) === 'text'
    const base =
      domains === 'base'
        ? fieldChecking(domain.baseTypeName, domain.baseTypeMod ?? -1, rules, domains)
        : { refuses: text, settings: text }
    const chain = domainChain(domain, rules.catalog)
    return {
      refuses: base.refuses || chain.some((layer) => layer.notNull || layer.checks.length > 0),
      settings: base.settings || rules.domainReadsSettings(domain),
    }
  }
  if (builtin === null) return { refuses: false, settings: false }
  const text = builtinTypeOperators.get(builtin) === 'text'
  return {
    refuses: text || (typeMod >= 0 && typeModifiers.get(builtin) === true),
    settings: text,
  }
}

// The built-in type beneath each domain a type is, or null.
function bottomType(type: string, rules: Pick<TypeRules, 'catalog'>): string | null {
  const { domain } = named(type, rules)
  return named(domain ? domainChain(domain, rules.catalog).at(-1)!.baseTypeName : type, rules)
    .builtin
}

/** A domain, and each it is over. */
export function domainChain(
  domain: DomainInfo,
  catalog: Pick<CatalogSnapshot, 'domains'>,
): readonly DomainInfo[] {
  const chain: DomainInfo[] = []
  for (
    let layer: DomainInfo | undefined = domain;
    layer && !chain.includes(layer);
    layer = catalog.domains.find((item) => item.oid === layer!.baseTypeOid)
  )
    chain.push(layer)
  return chain
}

/** Whether reading the text of a value of a type turns on a setting. */
export function parsingReadsSettings(
  type: string,
  rules: TypeRules,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  // Whether NULL without quotes is a NULL element is a setting's.
  if (type.endsWith('[]')) return true
  if (seen.has(type)) return false
  const inner = new Set([...seen, type])
  const { enumeration, domain, composite, range, builtin } = named(type, rules)
  if (enumeration) return false
  if (domain)
    return (
      rules.domainReadsSettings(domain) || parsingReadsSettings(domain.baseTypeName, rules, inner)
    )
  if (composite)
    return composite.fields.some((field) => parsingReadsSettings(field.type, rules, inner))
  if (range) return range.collation !== null || parsingReadsSettings(range.subtype, rules, inner)
  return builtin !== null && parsedUnderSettings.has(builtin)
}

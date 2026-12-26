import type { CatalogSnapshot, DomainInfo } from '../../catalog/types.js'
import type { DescribedType } from '../../contract-gate.js'
import { go, type GoExpression } from './ast.js'
import { splitQualifiedName } from '../../catalog/qualified-name.js'
import { rangeSupport } from '../shared/range-support.js'
import { goMessageName } from './setting-parameter.js'
import {
  domainMessageName,
  hasRuntimePlanning,
  plannedFirst,
  serverCheckGroups,
} from '../shared/check-inputs.js'
import { PGX_DEFAULT_TYPES } from './pgx-types.generated.js'

// pg_catalog receive functions by what they do with the bytes pgx sends: convert them from the
// client's encoding as text (pq_getmsgtext) and refuse nothing more, or more past a type
// modifier's length, or more whatever the text; or read them with no refusal at all.
const textReceives: Readonly<Record<string, 'text' | 'limited' | 'refusing'>> = {
  textrecv: 'text',
  varcharrecv: 'limited',
  bpcharrecv: 'limited',
  namerecv: 'refusing',
}
const fixedReceives: ReadonlySet<string> = new Set([
  'int2recv',
  'int4recv',
  'int8recv',
  'float4recv',
  'float8recv',
  'boolrecv',
  'bytearecv',
  'oidrecv',
  'xidrecv',
  'cidrecv',
  'cash_recv',
  'xid8recv',
  'point_recv',
  'lseg_recv',
  'box_recv',
])
// The types of pgx's default map whose codec has no binary form: pgx's own codec has none, or for
// xml this package's. pgx sends an array or a composite in binary where every type in it has one,
// and a type outside its map, which it does not know, as text.
const pgxTextOnly: ReadonlySet<string> = new Set(['aclitem', 'jsonpath', 'xml'])
// The varlena header a character type's modifier counts beside its length (VARHDRSZ).
const varlenaHeader = 4

// The pg_catalog function a receive identity names.
const builtinReceive = (identity: string | null): string | null => {
  const prefix = 'function:'
  if (!identity?.startsWith(prefix)) return null
  const end = identity.indexOf('](')
  if (end < 0) return null
  const name = JSON.parse(identity.slice(prefix.length, end + 1)) as unknown
  return Array.isArray(name) && name.length === 2 && name[0] === 'pg_catalog'
    ? String(name[1])
    : null
}

const part = (name: string, args: GoExpression[] = []): GoExpression =>
  go.call(go.selector(go.ident('pgsidcheck'), name), args)

/**
 * How the server reads a parameter, as its receive functions read the binary form pgx sends, part
 * by part for an array or composite, and whether pgx sends that form; null for a parameter whose
 * type was not described. Of a parameter of a domain, `beneath` is how the value is read before the domain is asked
 * of it.
 */
export function goParameterParts(
  oid: number | undefined,
  types: readonly DescribedType[],
  catalog: CatalogSnapshot,
  settings: GoExpression,
): { part: GoExpression; beneath: GoExpression; binary: boolean; container: boolean } | null {
  const described = new Map(types.map((type) => [type.oid, type]))
  let container = false
  let binary = true
  const other = () => part('ParameterOther')
  // Whether the server may fail setting a domain's checks up, which it does before reading a
  // value of the domain: planning a check fails, or a check is not one the evaluator plans.
  const setupMayFail = (domain: DomainInfo, chain: readonly DomainInfo[]): boolean => {
    const declared = chain.reduce((count, layer) => count + layer.checks.length, 0)
    if (!declared) return false
    const groups = serverCheckGroups(
      [],
      catalog.domains,
      [domain],
      catalog.enums,
      catalog.rangeTypes,
      catalog.compositeTypeGraph,
      {},
      catalog.functions,
      catalog.tables,
    )
    const checks = groups.flatMap((group) => group.checks)
    return (
      checks.length !== declared ||
      checks.some((check) => plannedFirst(check.plan) || hasRuntimePlanning(check.plan))
    )
  }
  let beneath: GoExpression | undefined
  // A part of the type, under the type modifier its place gives it, null where that is not known.
  const read = (
    typeOid: number,
    typeMod: number | null,
    seen: ReadonlySet<number>,
  ): GoExpression => {
    const type = described.get(typeOid)
    if (!type || seen.has(typeOid)) {
      binary = false
      return other()
    }
    const inner = new Set([...seen, typeOid])
    // A catalog vector is sent as its text, which the type's input may refuse, as for too many
    // elements.
    if (type.receive === 'oidvectorrecv' || type.receive === 'int2vectorrecv') {
      binary = false
      return other()
    }
    switch (type.kind) {
      case 'array':
        container = true
        // array_recv reads each element under the array's own type modifier.
        return part('ParameterArray', [read(type.element, typeMod, inner)])
      case 'composite': {
        container = true
        const definition = catalog.compositeTypeGraph?.definitions.find(
          (item) => item.identity === type.name,
        )
        // record_recv reads each field under its attribute's type modifier.
        return part(
          'ParameterRecord',
          type.fields.map((field) =>
            read(
              field.type,
              definition?.fields.find((item) => item.name === field.name)?.typeMod ?? null,
              inner,
            ),
          ),
        )
      }
      case 'domain': {
        // domain_recv sets the domain's checks up, reads the bottom base type under the bottom
        // domain's type modifier, then checks NOT NULL and the CHECKs of every domain of the chain,
        // the bottom domain's first.
        const chain: DomainInfo[] = []
        let base: DescribedType | undefined = type
        while (base?.kind === 'domain') {
          const oid: number = base.oid
          const layer = catalog.domains.find((item) => item.oid === oid)
          if (!layer || chain.includes(layer)) return other()
          chain.push(layer)
          base = described.get(base.base)
        }
        if (!base) return other()
        const value = read(base.oid, chain.at(-1)!.baseTypeMod ?? null, inner)
        if (!seen.size) beneath = value
        const notNull = chain.some((layer) => layer.notNull)
        const checked = chain.some((layer) => layer.checks.length > 0)
        if (!notNull && !checked) return value
        return setupMayFail(chain[0]!, chain)
          ? part('ParameterUnread')
          : part('ParameterDomain', [
              go.string(chain[0]!.quotedName),
              goMessageName(
                domainMessageName(chain[0]!),
                domainMessageName(chain[0]!, true),
                settings,
              ),
              go.ident(notNull ? 'true' : 'false'),
              go.ident(checked ? 'true' : 'false'),
              value,
            ])
      }
      case 'enum':
        // enum_recv converts the label's text, then looks it up: a captured label is found, and
        // another may have been added since.
        return part(
          'ParameterLabel',
          type.labels.map((label) => go.string(label)),
        )
      case 'base': {
        const known = PGX_DEFAULT_TYPES.get(type.oid)
        if (known === undefined || pgxTextOnly.has(known)) binary = false
        const receive = builtinReceive(type.receive)
        if (receive && fixedReceives.has(receive)) return part('ParameterFixed')
        const text = receive ? textReceives[receive] : undefined
        if (text === 'text') return part('ParameterText', [go.number(-1)])
        if (text === 'limited' && typeMod !== null)
          return typeMod >= varlenaHeader
            ? part('ParameterCharacters', [
                go.number(typeMod - varlenaHeader),
                go.ident(receive === 'bpcharrecv' ? 'true' : 'false'),
              ])
            : part('ParameterText', [go.number(-1)])
        if (text) return part('ParameterChecked', [part('ParameterText', [go.number(-1)])])
        const unlimited = typeMod === -1
        switch (receive) {
          case 'date_recv':
            return part('ParameterDate')
          case 'timestamp_recv':
            return unlimited ? part('ParameterTimestamp', [go.ident('true')]) : other()
          case 'timestamptz_recv':
            return unlimited ? part('ParameterTimestamp', [go.ident('false')]) : other()
          case 'time_recv':
            return part('ParameterTime')
          case 'timetz_recv':
            return part('ParameterTimetz')
          case 'interval_recv':
            return unlimited ? part('ParameterInterval') : other()
          case 'numeric_recv':
            return unlimited ? part('ParameterNumeric') : other()
          case 'line_recv':
          case 'circle_recv':
          case 'path_recv':
          case 'poly_recv':
            return part('ParameterGeometry')
          case 'json_recv':
            return part('ParameterJson', [go.ident('false')])
          case 'jsonb_recv':
            return part('ParameterJson', [go.ident('true')])
          case 'uuid_recv':
            return part('ParameterUuid')
          case 'inet_recv':
            return part('ParameterNetwork', [go.ident('false')])
          case 'cidr_recv':
            return part('ParameterNetwork', [go.ident('true')])
          case 'macaddr_recv':
            return part('ParameterMacaddr', [go.ident('false')])
          case 'macaddr8_recv':
            return part('ParameterMacaddr', [go.ident('true')])
          case 'bit_recv':
          case 'varbit_recv':
            return unlimited ? part('ParameterBits') : other()
        }
        return other()
      }
      case 'range': {
        container = true
        if (PGX_DEFAULT_TYPES.get(type.oid) === undefined) binary = false
        const rangeCompare: Readonly<Record<string, string>> = {
          'pg_catalog.int4range': 'int4',
          'pg_catalog.int8range': 'int8',
          'pg_catalog.numrange': 'numeric',
          'pg_catalog.daterange': 'date',
          'pg_catalog.tsrange': 'timestamp',
          'pg_catalog.tstzrange': 'timestamptz',
        }
        // A project's range type whose bounds are ordered here is known by its value to be in order.
        const { schema, name } = splitQualifiedName(type.name)
        const ordered = rangeSupport(schema, name, catalog)?.unchecked === null
        return part('ParameterRange', [
          read(type.subtype, -1, inner),
          go.string(rangeCompare[type.name] ?? (ordered ? 'own' : '')),
        ])
      }
      case 'multirange': {
        container = true
        if (PGX_DEFAULT_TYPES.get(type.oid) === undefined) binary = false
        return part('ParameterMultirange', [read(type.range, -1, inner)])
      }
    }
    binary = false
    return other()
  }
  if (oid === undefined || !described.has(oid)) return null
  const result = read(oid, -1, new Set())
  return { part: result, beneath: beneath ?? result, binary, container }
}

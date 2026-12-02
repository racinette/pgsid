import type { builtinMetadata } from '../../postgres/builtins/inventory.js'
import { arrayElementFamily } from './check-array-types.js'
import { anonymousRecordProfile } from '../../sql-semantics/anonymous-records.js'
import { compositeProfile } from '../../sql-semantics/composite-profiles.js'
import {
  arrayElementBaseType,
  arrayLikeElementType,
  isArrayLikeType,
} from '../../sql-semantics/expressions.js'
import { multirangeTypeProfile, rangeTypeProfile } from '../../sql-semantics/range-profiles.js'

const jsonbConversionHelpers = new Map<string, string>(
  (
    [
      [['pg_catalog.bool'], 'bool'],
      [
        ['pg_catalog.int2', 'pg_catalog.int4', 'pg_catalog.int8', 'pg_catalog."numeric"'],
        'numeric',
      ],
      [
        [
          'pg_catalog.text',
          'pg_catalog."varchar"',
          'pg_catalog.bpchar',
          'pg_catalog.name',
          'pg_catalog.refcursor',
        ],
        'text',
      ],
      [['pg_catalog."json"'], 'json'],
      [['pg_catalog.jsonb'], 'jsonb'],
      [['pg_catalog.jsonpath'], 'jsonpath'],
      [['pg_catalog.xml'], 'xml'],
      [['pg_catalog.aclitem'], 'aclitem'],
      [['pg_catalog.tsvector'], 'tsvector'],
      [['pg_catalog.tsquery'], 'tsquery'],
      [['pg_catalog.float4'], 'float4'],
      [['pg_catalog.float8'], 'float8'],
      [['pg_catalog.uuid'], 'uuid'],
      [['pg_catalog.oid'], 'oid'],
      [['pg_catalog.inet'], 'inet'],
      [['pg_catalog.cidr'], 'cidr'],
      [['pg_catalog.macaddr'], 'macaddr'],
      [['pg_catalog.macaddr8'], 'macaddr8'],
      [['pg_catalog."bit"', 'pg_catalog.varbit'], 'bit'],
      [['pg_catalog."time"'], 'time'],
      [['pg_catalog.timetz'], 'timetz'],
      [['pg_catalog.date'], 'date'],
      [['pg_catalog."timestamp"'], 'timestamp'],
      [['pg_catalog.timestamptz'], 'timestamptz'],
      [['pg_catalog.xid'], 'xid'],
      [['pg_catalog.cid'], 'cid'],
      [['pg_catalog.xid8'], 'xid8'],
      [['pg_catalog.pg_lsn'], 'pg_lsn'],
      [['pg_catalog.tid'], 'tid'],
      [['pg_catalog.pg_snapshot', 'pg_catalog.txid_snapshot'], 'snapshot'],
      [['pg_catalog."char"'], 'internal_char'],
      [
        [
          'pg_catalog.regclass',
          'pg_catalog.regcollation',
          'pg_catalog.regconfig',
          'pg_catalog.regdictionary',
          'pg_catalog.regnamespace',
          'pg_catalog.regproc',
          'pg_catalog.regprocedure',
          'pg_catalog.regrole',
          'pg_catalog.regtype',
        ],
        'oid_alias',
      ],
      [['pg_catalog.regoper', 'pg_catalog.regoperator'], 'operator_alias'],
      [['pg_catalog.bytea'], 'bytea'],
      [['pg_catalog.money'], 'money'],
      [['pg_catalog."interval"'], 'interval'],
      [['pg_catalog.point'], 'point'],
      [['pg_catalog.line'], 'line'],
      [['pg_catalog.lseg'], 'lseg'],
      [['pg_catalog.box'], 'box'],
      [['pg_catalog.circle'], 'circle'],
      [['pg_catalog.path'], 'path'],
      [['pg_catalog.polygon'], 'polygon'],
    ] as const
  ).flatMap(([types, suffix]) =>
    types.map((type) => [type, 'jsonb_input_from_' + suffix] as const),
  ),
)

export const jsonbConversionHelper = (type: string): string | undefined =>
  type.startsWith('enum:')
    ? 'jsonb_input_from_enum'
    : rangeTypeProfile(type)
      ? 'jsonb_input_from_range'
      : multirangeTypeProfile(type)
        ? 'jsonb_input_from_multirange'
        : jsonbConversionHelpers.get(type)

export const supportsJsonbConversion = (type: string): boolean => {
  type = arrayElementBaseType(type)
  while (isArrayLikeType(type)) {
    const element = arrayLikeElementType(type)!
    if (arrayElementFamily(element) === null) return false
    type = arrayElementBaseType(element)
  }
  return (
    compositeProfile(type) !== null ||
    anonymousRecordProfile(type) !== null ||
    jsonbConversionHelper(type) !== undefined
  )
}

export const isCatalogVectorTypeNames = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'oidvectortypes' &&
  item.args.join(',') === 'pg_catalog.oidvector' &&
  item.result === 'pg_catalog.text' &&
  item.strict &&
  item.volatility === 's' &&
  !item.returnsSet

export const isJsonConversion = (
  item: ReturnType<typeof builtinMetadata>,
): item is ReturnType<typeof builtinMetadata> & {
  kind: 'function'
  name: 'to_json' | 'array_to_json' | 'row_to_json'
} =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.result === 'pg_catalog."json"' &&
  item.strict &&
  !item.returnsSet &&
  item.volatility === 's' &&
  ((item.name === 'to_json' && item.args.join(',') === 'pg_catalog.anyelement') ||
    (item.name === 'row_to_json' &&
      ['pg_catalog.record', 'pg_catalog.record,pg_catalog.bool'].includes(item.args.join(','))) ||
    (item.name === 'array_to_json' &&
      ['pg_catalog.anyarray', 'pg_catalog.anyarray,pg_catalog.bool'].includes(item.args.join(','))))

export const isJsonbBuilder = (
  item: ReturnType<typeof builtinMetadata>,
): item is ReturnType<typeof builtinMetadata> & {
  kind: 'function'
  name: 'jsonb_build_array' | 'jsonb_build_object'
} =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  ['jsonb_build_array', 'jsonb_build_object'].includes(item.name) &&
  item.result === 'pg_catalog.jsonb' &&
  !item.strict &&
  !item.returnsSet &&
  item.volatility === 's' &&
  ((item.args.length === 0 && item.variadic === null) ||
    (item.args.length === 1 &&
      item.args[0] === 'pg_catalog."any"' &&
      item.variadic === 'pg_catalog."any"'))

export const isJsonBuilder = (
  item: ReturnType<typeof builtinMetadata>,
): item is ReturnType<typeof builtinMetadata> & {
  kind: 'function'
  name: 'json_build_array' | 'json_build_object'
} =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  ['json_build_array', 'json_build_object'].includes(item.name) &&
  item.result === 'pg_catalog."json"' &&
  !item.strict &&
  !item.returnsSet &&
  item.volatility === 's' &&
  ((item.args.length === 0 && item.variadic === null) ||
    (item.args.length === 1 &&
      item.args[0] === 'pg_catalog."any"' &&
      item.variadic === 'pg_catalog."any"'))

export const isArrayStringIO = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  !item.returnsSet &&
  [2, 3].includes(item.args.length) &&
  item.args.slice(1).every((type) => type === 'pg_catalog.text') &&
  ((item.name === 'string_to_array' &&
    item.args[0] === 'pg_catalog.text' &&
    item.result === 'pg_catalog._text' &&
    !item.strict &&
    item.volatility === 'i') ||
    (item.name === 'array_to_string' &&
      item.args[0] === 'pg_catalog.anyarray' &&
      item.result === 'pg_catalog.text' &&
      item.strict === (item.args.length === 2) &&
      item.volatility === 's'))

export const isRecordBinarySend = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'record_send' &&
  item.strict &&
  item.volatility === 's' &&
  !item.returnsSet &&
  item.args.length === 1 &&
  item.args[0] === 'pg_catalog.record' &&
  item.result === 'pg_catalog.bytea'

export const isArrayBinarySend = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'array_send' &&
  item.strict &&
  item.volatility === 's' &&
  !item.returnsSet &&
  item.args.length === 1 &&
  item.args[0] === 'pg_catalog.anyarray' &&
  item.result === 'pg_catalog.bytea'

export const isRangeBinarySend = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'range_send' &&
  item.args.join(',') === 'pg_catalog.anyrange' &&
  item.result === 'pg_catalog.bytea' &&
  item.strict &&
  item.volatility === 's' &&
  !item.returnsSet

export const isMultirangeBinarySend = (item: ReturnType<typeof builtinMetadata>): boolean =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  item.name === 'multirange_send' &&
  item.args.join(',') === 'pg_catalog.anymultirange' &&
  item.result === 'pg_catalog.bytea' &&
  item.strict &&
  item.volatility === 's' &&
  !item.returnsSet

export const isJsonpathTimezoneCallable = (
  item: ReturnType<typeof builtinMetadata>,
): item is ReturnType<typeof builtinMetadata> & { kind: 'function' } =>
  item.kind === 'function' &&
  item.schema === 'pg_catalog' &&
  [
    'jsonb_path_exists_tz',
    'jsonb_path_match_tz',
    'jsonb_path_query_array_tz',
    'jsonb_path_query_first_tz',
  ].includes(item.name) &&
  item.volatility === 's' &&
  item.strict &&
  !item.returnsSet &&
  item.args.join(',') === 'pg_catalog.jsonb,pg_catalog.jsonpath,pg_catalog.jsonb,pg_catalog.bool'

import { settingArguments, type SettingArgument, type SettingName } from './check-settings.js'
import type { CheckExecutionContext } from './check-rust-evaluator.js'
import { UnsupportedCheckRustExpression } from './check-rust-unsupported.js'
import { anonymousRecordProfile } from '../../sql-semantics/anonymous-records.js'
import { compositeProfile } from '../../sql-semantics/composite-profiles.js'
import {
  arrayElementBaseType,
  isArrayLikeType,
  isCatalogVectorType,
  isMultirangeType,
  isOidAliasType,
  isOidType,
  isRangeType,
  isSnapshotType,
} from '../../sql-semantics/expressions.js'

export const rustValuePrefix = (kind: string): string =>
  kind
    .slice(0, -'Value'.length)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()

// The runtime's name grammars: 0 a qualified name, 1 a name with an argument list, 2 a type name
// and 3 a single unqualified name.
export const oidAliasGrammar = (type: string): { dash: boolean; grammar: number } => ({
  dash: !['pg_catalog.regoper', 'pg_catalog.regoperator'].includes(type),
  grammar:
    type === 'pg_catalog.regtype'
      ? 2
      : ['pg_catalog.regprocedure', 'pg_catalog.regoperator'].includes(type)
        ? 1
        : ['pg_catalog.regnamespace', 'pg_catalog.regrole'].includes(type)
          ? 3
          : 0,
})

// The runtime value type that holds a SQL type's values, or null where the runtime holds none.
export const checkRustValueTypeOrNull = (type: string): string | null => {
  type = arrayElementBaseType(type)
  if (compositeProfile(type) || anonymousRecordProfile(type)) return 'CompositeValue'
  if (type === 'pg_catalog."json"') return 'JsonValue'
  if (type === 'pg_catalog.jsonb') return 'JsonbValue'
  if (type === 'pg_catalog.xml') return 'XmlValue'
  if (type === 'pg_catalog.jsonpath') return 'JsonpathValue'
  if (isArrayLikeType(type)) return 'ArrayValue'
  if (type === 'pg_catalog."bit"' || type === 'pg_catalog.varbit') return 'BitValue'
  if (type === 'pg_catalog.uuid') return 'UuidValue'
  if (type === 'pg_catalog.bytea') return 'ByteaValue'
  if (type === 'pg_catalog.macaddr') return 'MacaddrValue'
  if (type === 'pg_catalog.macaddr8') return 'Macaddr8Value'
  if (type === 'pg_catalog.int2') return 'Int2Value'
  if (type === 'pg_catalog.inet' || type === 'pg_catalog.cidr') return 'NetworkValue'
  if (type === 'pg_catalog.int4') return 'Int4Value'
  if (type === 'pg_catalog.int8') return 'Int8Value'
  if (type === 'pg_catalog.float4') return 'Float4Value'
  if (type === 'pg_catalog.float8') return 'Float8Value'
  if (type === 'pg_catalog.point') return 'PointValue'
  if (type === 'pg_catalog.line') return 'LineValue'
  if (type === 'pg_catalog.lseg') return 'LsegValue'
  if (type === 'pg_catalog.money') return 'MoneyValue'
  if (type === 'pg_catalog.tsvector') return 'TsvectorValue'
  if (type === 'pg_catalog.tsquery') return 'TsqueryValue'
  if (type === 'pg_catalog.aclitem') return 'AclitemValue'
  if (type === 'pg_catalog.xid') return 'XidValue'
  if (type === 'pg_catalog.cid') return 'CidValue'
  if (type === 'pg_catalog.pg_lsn') return 'PgLsnValue'
  if (type === 'pg_catalog."char"') return 'InternalCharValue'
  if (type === 'pg_catalog.tid') return 'TidValue'
  if (type === 'pg_catalog.xid8') return 'Xid8Value'
  if (isSnapshotType(type)) return 'SnapshotValue'
  if (isMultirangeType(type)) return 'MultirangeValue'
  if (isRangeType(type)) return 'RangeValue'
  if (isOidType(type)) return 'OidValue'
  if (type === 'pg_catalog.polygon') return 'PolygonValue'
  if (type === 'pg_catalog.path') return 'PathValue'
  if (type === 'pg_catalog.circle') return 'CircleValue'
  if (type === 'pg_catalog.box') return 'BoxValue'
  if (type === 'pg_catalog."numeric"') return 'NumericValue'
  if (type === 'pg_catalog."time"') return 'TimeValue'
  if (type === 'pg_catalog.timetz') return 'TimetzValue'
  if (type === 'pg_catalog."interval"') return 'IntervalValue'
  if (type === 'pg_catalog.date') return 'DateValue'
  if (type === 'pg_catalog."timestamp"') return 'TimestampValue'
  if (type === 'pg_catalog.timestamptz') return 'TimestamptzValue'
  if (
    [
      'pg_catalog.refcursor',
      'pg_catalog.name',
      'pg_catalog.text',
      'pg_catalog."varchar"',
      'pg_catalog.bpchar',
    ].includes(type)
  )
    return 'TextValue'
  if (type === 'pg_catalog.bool') return 'BoolValue'
  if (type.startsWith('enum:')) return 'EnumValue'
  return null
}
// The runtime value type that holds a SQL type's values, which the runtime must have.
export const checkRustValueType = (type: string): string => {
  const valueType = checkRustValueTypeOrNull(type)
  if (valueType === null)
    throw new UnsupportedCheckRustExpression(
      `Unsupported Rust CHECK input type: ${arrayElementBaseType(type)}`,
    )
  return valueType
}
export const checkRustValuePrefix = (type: string): string =>
  rustValuePrefix(checkRustValueType(type))

// The input function a parameter of a type sent as text goes through, as array input calls it for
// each element: the runtime module holding it, its name and its arguments after the text, a
// setting it reads by the setting's name. Types whose input needs more than these have none.
export type TextInputArgument = boolean | number | { readonly setting: SettingName }
export type TextInput = {
  readonly module: 'operations' | 'runtime'
  readonly callable: string
  readonly args: readonly TextInputArgument[]
}
const utf8: TextInputArgument = { setting: 'server_utf8' }

// A jsonpath parameter's input also reads the default collation, since it compiles the path's
// regular expressions.
export const checkRustJsonpathTextInput = (): TextInput => ({
  module: 'operations',
  callable: 'jsonpath_from_text',
  args: [{ setting: 'default_collation_c' }, utf8],
})

// An input's arguments with the settings it reads as they are declared.
export const declaredTextInputArguments = (
  input: TextInput,
  declared: CheckExecutionContext = {},
): SettingArgument[] =>
  input.args.map((argument) =>
    typeof argument === 'object' ? settingArguments([argument.setting], declared)[0]! : argument,
  )

export function checkRustTextInput(type: string): TextInput | null {
  if (type === 'pg_catalog.tsvector')
    return { module: 'operations', callable: 'tsvector_from_text_context', args: [utf8] }
  if (type === 'pg_catalog.tsquery')
    return { module: 'operations', callable: 'tsquery_from_text_context', args: [utf8] }
  if (type === 'pg_catalog.aclitem')
    return {
      module: 'operations',
      callable: 'aclitem_from_text_context',
      args: [{ setting: 'identifier_limit' }, utf8],
    }
  if (type === 'pg_catalog.money')
    return {
      module: 'operations',
      callable: 'money_from_text_context',
      args: [{ setting: 'money_locale_c' }],
    }
  if (type === 'pg_catalog.pg_lsn')
    return { module: 'operations', callable: 'pg_lsn_from_text', args: [] }
  if (type === 'pg_catalog.tid')
    return { module: 'operations', callable: 'tid_from_text', args: [] }
  if (isSnapshotType(type))
    return { module: 'operations', callable: 'snapshot_from_text', args: [] }
  if (type === 'pg_catalog."json"')
    return { module: 'operations', callable: 'json_from_text', args: [] }
  if (type === 'pg_catalog.jsonb')
    return { module: 'runtime', callable: 'jsonb_from_text_context', args: [utf8] }
  if (type === 'pg_catalog.xml')
    return {
      module: 'operations',
      callable: 'xml_from_text_context',
      args: [{ setting: 'xml_option' }, utf8],
    }
  if (isCatalogVectorType(type))
    return {
      module: 'operations',
      callable: 'catalog_vector_from_text',
      args: [type === 'pg_catalog.oidvector'],
    }
  if (isOidAliasType(type)) {
    const { dash, grammar } = oidAliasGrammar(type)
    return { module: 'operations', callable: 'oid_alias_from_text', args: [dash, grammar] }
  }
  return null
}

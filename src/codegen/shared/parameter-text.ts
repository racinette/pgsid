import type { DescribedType } from '../../contract-gate.js'
import { builtinCallable, builtinTypeIO } from '../../postgres/builtins/inventory.js'
import { checkEvaluatorRuntime } from './check-evaluator-assets.js'
import type { SettingName } from './check-settings.js'

// The parameter names of a pg_catalog function the evaluator implements, or null.
export function evaluatorParameters(name: string): string[] | null {
  const item = checkEvaluatorRuntime().items.find(
    (candidate) =>
      candidate.kind === 'function' && candidate.module === 'pg_catalog' && candidate.name === name,
  )
  return item?.kind === 'function' ? item.parameters.map((parameter) => parameter.name) : null
}

// The types whose values the generated code writes as ASCII text itself. Any other type's value may
// be a text the program gives, an enum's too, which holds any character.
const asciiTypes: ReadonlySet<string> = new Set(
  (
    'bool int2 int4 int8 oid xid cid xid8 float4 float8 "numeric" date "time" timetz "timestamp" ' +
    'timestamptz "interval" uuid bytea inet cidr macaddr macaddr8 money "bit" varbit point line lseg box ' +
    'path polygon circle'
  )
    .split(' ')
    .map((name) => `pg_catalog.${name}`),
)

// Whether a parameter's text may hold a character other than an ASCII one, which the server
// converts from the client's encoding to its own.
export function textReadsEncoding(
  oid: number,
  types: ReadonlyMap<number, DescribedType>,
  within: ReadonlySet<number> = new Set(),
): boolean {
  const type = types.get(oid)
  if (type === undefined || within.has(oid)) return true
  const inside = new Set([...within, oid])
  const reads = (part: number): boolean => textReadsEncoding(part, types, inside)
  switch (type.kind) {
    case 'base':
      return !asciiTypes.has(type.name)
    case 'enum':
      return true
    case 'domain':
      return reads(type.base)
    case 'array':
      return reads(type.element)
    case 'range':
      return reads(type.subtype)
    case 'multirange':
      return reads(type.range)
    case 'composite':
      return type.fields.some((field) => reads(field.type))
    case 'pseudo':
      return true
  }
}

// The evaluator's port of the conversion the server applies to a parameter's text from the
// client's encoding before the type's input function reads it (exec_bind_message calls
// pg_client_to_server, as textrecv does through pq_getmsgtext), with the encoding settings it
// takes after the text's bytes; or why there is none.
export function parameterTextConversion():
  { rustName: string; settings: readonly SettingName[] } | string {
  const receive = builtinTypeIO('pg_catalog.text')?.receive
  const callable = receive ? builtinCallable(receive) : undefined
  if (callable?.kind !== 'function' || callable.schema !== 'pg_catalog')
    return 'the catalog names no pg_catalog function converting a text the server receives'
  const parameters = evaluatorParameters(callable.rustName)
  if (!parameters) return `the evaluator has no ${callable.name} to convert a parameter's text`
  const settings: SettingName[] = []
  for (const parameter of parameters.slice(1)) {
    if (parameter === 'client_utf8' || parameter === 'server_utf8') settings.push(parameter)
    else return `the evaluator's ${callable.name} takes ${parameter}, which no setting gives`
  }
  return { rustName: callable.rustName, settings }
}

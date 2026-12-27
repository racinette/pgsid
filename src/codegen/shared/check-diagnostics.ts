import { isIdentifierQuote } from '../../sql-semantics/identifier-quote.js'
import {
  arrayElementBaseType,
  arrayLikeElementType,
  isArrayLikeType,
  isOidType,
} from '../../sql-semantics/expressions.js'
import { anonymousRecordProfile } from '../../sql-semantics/anonymous-records.js'
import { rangeTypeProfile, multirangeTypeProfile } from '../../sql-semantics/range-profiles.js'
import { compositeProfile, compositeFieldType } from '../../sql-semantics/composite-profiles.js'
import type { EvalBoolExpression } from '../../sql-semantics/check-expressions.js'
import type { CheckExecutionContext } from './check-rust-evaluator.js'
import { settingArguments, type SettingArgument, type SettingName } from './check-settings.js'
import { textCollationWait, type TextCollationWait } from './check-text-collation.js'
import { isCatalogVectorTypeNames } from './check-callable-shapes.js'
import { identifierReadAlike, tidReadAlike } from './check-identifier-input.js'
import { arrayElementFamily } from './check-array-types.js'
import {
  floatMathLibrary,
  buildDependentComparator,
  checkRustRuntimeParameters,
  clipsIdentifier,
  memcmpMagnitude,
  numericMathLibrary,
  trigonometryContext,
} from './check-trigonometry-context.js'
import {
  builtinCallable,
  builtinCallables,
  builtinMetadata,
  builtinTypeComparisons,
  builtinTypeIOs,
} from '../../postgres/builtins/inventory.js'
import { callableIdentity } from '../../postgres/builtins/catalog.js'
import {
  isCollationMetadataCallable,
  isTypeFormatCallable,
} from '../../sql-semantics/metadata-callables.js'
import {
  isTemporalContextArithmetic,
  isTemporalContextCast,
  isTemporalContextComparison,
  isTemporalLocalTimezone,
  isTemporalInstantConstructor,
  isTemporalInstantPeriod,
  isTemporalInstantAge,
  isTemporalCurrentAge,
  isTemporalDatePart,
  isTemporalTimestampFormatting,
  isNumberFormatting,
  isTemporalTemplateParsing,
  isTemporalSessionTruncation,
  isTemporalSessionExtraction,
  isTemporalClockZoneLookup,
  isTemporalExplicitZoneLookup,
} from '../../sql-semantics/temporal-casts.js'

const temporalCasts = new Set(
  builtinCallables()
    .filter(
      (item) =>
        isTemporalContextCast(item) ||
        isTemporalContextComparison(item) ||
        isTemporalLocalTimezone(item) ||
        isTemporalInstantConstructor(item) ||
        isTemporalInstantPeriod(item) ||
        isTemporalInstantAge(item) ||
        isTemporalTemplateParsing(item) ||
        (isTemporalTimestampFormatting(item) && item.args[0] === 'pg_catalog.timestamptz') ||
        isTemporalContextArithmetic(item) ||
        isTemporalSessionTruncation(item) ||
        isTemporalSessionExtraction(item) ||
        isTemporalExplicitZoneLookup(item),
    )
    .map(callableIdentity),
)
const catalogMetadata = new Set(
  builtinCallables()
    .filter(
      (item) =>
        isTypeFormatCallable(item) ||
        isCollationMetadataCallable(item) ||
        isCatalogVectorTypeNames(item),
    )
    .map(callableIdentity),
)
// The lookups of an object by its name, which read a number as an oid's text.
const oidLookups = new Set(
  builtinCallables()
    .filter(
      (item) =>
        item.kind === 'function' &&
        checkRustRuntimeParameters(item.rustName).includes('identifier_input'),
    )
    .map(callableIdentity),
)
// The casts of a text to a byte of it, in the server's encoding.
const firstBytes = new Set(
  builtinCallables()
    .filter(
      (item) =>
        item.kind === 'function' &&
        checkRustRuntimeParameters(item.rustName).includes('character_utf8'),
    )
    .map(callableIdentity),
)
const temporalCurrentAge = new Set(
  builtinCallables().filter(isTemporalCurrentAge).map(callableIdentity),
)
const temporalTimestampFormats = new Set(
  builtinCallables()
    .filter((item) => isTemporalTimestampFormatting(item) || isTemporalTemplateParsing(item))
    .map(callableIdentity),
)
const numberFormats = new Set(builtinCallables().filter(isNumberFormatting).map(callableIdentity))
const temporalTemplateParsers = new Set(
  builtinCallables().filter(isTemporalTemplateParsing).map(callableIdentity),
)
const temporalExplicitZones = new Set(
  builtinCallables()
    .filter(
      (item) =>
        isTemporalExplicitZoneLookup(item) ||
        (isTemporalLocalTimezone(item) && item.args[0] === 'pg_catalog.timetz'),
    )
    .map(callableIdentity),
)
const temporalSessionUnits = new Set(
  builtinCallables()
    .filter((item) => isTemporalSessionTruncation(item) || isTemporalSessionExtraction(item))
    .map(callableIdentity),
)
const instantConstructorZones = new Set(
  builtinCallables()
    .filter((item) => isTemporalInstantConstructor(item) && item.args.length === 7)
    .map(callableIdentity),
)
// JSONB ordering compares object keys and strings under the database's default collation.
const jsonbOrderingFunctions = new Set(
  builtinCallables()
    .filter(
      (item) =>
        item.kind === 'function' &&
        item.schema === 'pg_catalog' &&
        ['jsonb_cmp', 'jsonb_lt', 'jsonb_le', 'jsonb_gt', 'jsonb_ge'].includes(item.name) &&
        item.args.length === 2 &&
        item.args.every((type) => type === 'pg_catalog.jsonb'),
    )
    .map(callableIdentity),
)
const jsonbOrdering = new Set([
  ...jsonbOrderingFunctions,
  ...builtinCallables()
    .filter((item) => item.kind === 'operator' && jsonbOrderingFunctions.has(item.implementation))
    .map(callableIdentity),
])
const clockZoneLookups = new Set(
  builtinCallables()
    .filter(
      (item) =>
        isTemporalClockZoneLookup(item) ||
        (isTemporalLocalTimezone(item) && item.args[0] === 'pg_catalog.timetz'),
    )
    .map(callableIdentity),
)
const clockTimezoneCasts = new Set(
  builtinCallables()
    .filter((item) => isTemporalContextCast(item) && item.args[0] === 'pg_catalog."time"')
    .map(callableIdentity),
)
const sessionNames: ReadonlySet<unknown> = new Set([
  'current_role',
  'current_user',
  'user',
  'session_user',
  'system_user',
  'current_catalog',
  'current_schema',
  'current_schemas',
])
// Whether the expression reads the transaction's date or time.
function readsSessionValue(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as { kind?: unknown; operation?: unknown }
  if (node.kind === 'session-value') return true
  if (node.kind === 'session-read' && !sessionNames.has(node.operation)) return true
  return Object.values(value).some(readsSessionValue)
}
// Whether the expression reads the session's user, role, catalog or schema name.
function readsSessionName(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as { kind?: unknown; operation?: unknown }
  if (node.kind === 'session-read' && sessionNames.has(node.operation)) return true
  return Object.values(value).some(readsSessionName)
}

// Whether the expression waits on the given state of the session a routine's run reads.
function waitsOnSession(value: unknown, state: string): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as { kind?: unknown; state?: unknown }
  if (node.kind === 'session-state' && node.state === state) return true
  return Object.values(value).some((item) => waitsOnSession(item, state))
}

function containsSignature(value: unknown, signatures: ReadonlySet<string>): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(
    ([key, item]) =>
      (key === 'signature' && typeof item === 'string' && signatures.has(item)) ||
      containsSignature(item, signatures),
  )
}

const identifierQuotes = new Set(builtinCallables().filter(isIdentifierQuote).map(callableIdentity))
function needsIdentifierQuote(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(
    ([key, item]) =>
      (key === 'signature' && typeof item === 'string' && identifierQuotes.has(item)) ||
      needsIdentifierQuote(item),
  )
}

const trigonometry = new Set(builtinCallables().filter(trigonometryContext).map(callableIdentity))
const mathLibrary = new Set(builtinCallables().filter(floatMathLibrary).map(callableIdentity))
const numericLibrary = new Set(builtinCallables().filter(numericMathLibrary).map(callableIdentity))
// Operators such as ^ and ||/ are bound by their implementing function's signature.
function needsMathLibrary(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(
    ([key, item]) =>
      (key === 'signature' && typeof item === 'string' && mathLibrary.has(item)) ||
      needsMathLibrary(item),
  )
}
// Whether a call in the expression is of a builtin whose runtime function the predicate selects.
function containsRuntimeCall(
  value: unknown,
  selects: (item: ReturnType<typeof builtinMetadata>) => boolean,
): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, item]) => {
    if (key === 'signature' && typeof item === 'string') {
      const metadata = builtinCallable(item)
      if (metadata !== null && selects(metadata)) return true
    }
    return containsRuntimeCall(item, selects)
  })
}
// What the calls in the expression under a collation the evaluator does not apply wait on.
function textCollationWaits(
  value: unknown,
  found = new Set<TextCollationWait>(),
): Set<TextCollationWait> {
  if (!value || typeof value !== 'object') return found
  const call = value as { kind?: unknown; signature?: unknown }
  // A routine of the deployment's is no text call of the server's.
  if (
    (call.kind === 'function' || call.kind === 'operator' || call.kind === 'cast') &&
    typeof call.signature === 'string' &&
    builtinCallable(call.signature) !== null
  ) {
    const wait = textCollationWait(call as Parameters<typeof textCollationWait>[0])
    if (wait !== null) found.add(wait)
  }
  for (const item of Object.values(value)) textCollationWaits(item, found)
  return found
}
const needsMemcmpLibrary = (value: unknown): boolean => containsRuntimeCall(value, memcmpMagnitude)
const needsBuildComparison = (value: unknown): boolean =>
  containsRuntimeCall(value, buildDependentComparator)
const needsUnitLimit = (value: unknown): boolean =>
  containsRuntimeCall(value, (item) => isTemporalDatePart(item) || clipsIdentifier(item))
function needsNumericLibrary(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(
    ([key, item]) =>
      (key === 'signature' && typeof item === 'string' && numericLibrary.has(item)) ||
      needsNumericLibrary(item),
  )
}
function needsTrigonometry(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(
    ([key, item]) =>
      (key === 'signature' && typeof item === 'string' && trigonometry.has(item)) ||
      needsTrigonometry(item),
  )
}

const jsonConversions = new Set(
  builtinCallables()
    .filter(
      (item) =>
        item.kind === 'function' &&
        item.schema === 'pg_catalog' &&
        [
          'to_json',
          'to_jsonb',
          'array_to_json',
          'row_to_json',
          'json_build_array',
          'jsonb_build_array',
          'json_build_object',
          'jsonb_build_object',
        ].includes(item.name),
    )
    .map(callableIdentity),
)
function rendersType(
  type: string,
  target: string | ((type: string) => boolean),
  seen = new Set<string>(),
): boolean {
  type = arrayElementBaseType(type)
  if (typeof target === 'string' ? type === target : target(type)) return true
  if (seen.has(type)) return false
  seen.add(type)
  if (isArrayLikeType(type)) return rendersType(arrayLikeElementType(type)!, target, seen)
  const range = rangeTypeProfile(type) ?? multirangeTypeProfile(type)
  if (range) return rendersType(range.elementType, target, seen)
  const anonymous = anonymousRecordProfile(type)
  if (anonymous)
    return anonymous.some((layout) =>
      layout.namedType
        ? rendersType(layout.namedType, target, seen)
        : layout.fields.some((field) => rendersType(field.type, target, seen)),
    )
  const profile = compositeProfile(type),
    root = profile?.graph.definitions.find((definition) => definition.identity === profile.identity)
  return !!(
    profile &&
    root?.fields.some((field) => {
      const type = compositeFieldType(profile, field.type)
      return type !== null && rendersType(type, target, seen)
    })
  )
}

function needsAclRoleCatalog(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as {
    kind?: string
    call?: { signature?: string | null }
    operands?: { type?: string }[]
  }
  if (
    node.kind === 'call' &&
    node.call?.signature &&
    jsonConversions.has(node.call.signature) &&
    node.operands?.some(
      (operand) => operand.type !== undefined && rendersType(operand.type, 'pg_catalog.aclitem'),
    )
  )
    return true
  if (
    'kind' in value &&
    (value.kind === 'text-to-aclitem' ||
      (value.kind === 'aclitem' && 'value' in value && typeof value.value === 'string') ||
      (value.kind === 'io-to-text' &&
        'operand' in value &&
        value.operand !== null &&
        typeof value.operand === 'object' &&
        'type' in value.operand &&
        value.operand.type === 'pg_catalog.aclitem'))
  )
    return true
  return Object.values(value).some(needsAclRoleCatalog)
}

// The hash support functions of the types' default hash classes, and with them the types' binary
// output functions.
const valueHashes = new Set(
  builtinTypeComparisons()
    .flatMap((comparison) => [comparison.hash, comparison.hashExtended])
    .filter((identity): identity is string => identity !== null),
)
const valueBytes = new Set([
  ...valueHashes,
  ...builtinTypeIOs().flatMap((io) => (io.send === null ? [] : [io.send])),
])
// Whether the expression calls one of the functions over a value that holds one of the types.
function readsHeld(
  value: unknown,
  signatures: ReadonlySet<string>,
  types: readonly string[],
): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as {
    kind?: string
    call?: { signature?: string | null }
    operands?: { type?: string; expression?: { type?: string }; call?: { type?: string } }[]
  }
  if (node.kind === 'call' && node.call?.signature && signatures.has(node.call.signature)) {
    const operand = node.operands?.[0]
    const type = operand?.type ?? operand?.expression?.type ?? operand?.call?.type
    if (type !== undefined && types.some((target) => rendersType(type, target))) return true
  }
  return Object.values(value).some((item) => readsHeld(item, signatures, types))
}

function needsByteaOutput(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as {
    kind?: string
    operand?: { type?: string; kind?: string; expression?: { type?: string } }
    elementType?: string
    call?: { signature?: string | null }
    operands?: { type?: string; kind?: string; expression?: { type?: string } }[]
  }
  if (['io-to-text', 'array-to-text', 'composite-to-text'].includes(node.kind ?? '')) {
    const type = node.elementType ?? node.operand?.type ?? node.operand?.expression?.type
    if (type && rendersType(type, 'pg_catalog.bytea')) return true
  }
  if (
    node.kind === 'call' &&
    node.call?.signature &&
    jsonConversions.has(node.call.signature) &&
    node.operands?.some((o) => {
      const type = o.type ?? o.expression?.type
      return type !== undefined && rendersType(type, 'pg_catalog.bytea')
    })
  )
    return true
  return Object.values(value).some(needsByteaOutput)
}

// float4out, float8out and the geometric outputs over float8out_internal render by
// extra_float_digits.
const floatOutput = (type: string): boolean => {
  const family = arrayElementFamily(type) ?? 0
  return family === 19 || family === 20 || (family >= 24 && family <= 30)
}

function needsFloatOutput(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as {
    kind?: string
    operand?: { type?: string; expression?: { type?: string }; call?: { type?: string } }
    elementType?: string
    call?: { signature?: string | null }
    operands?: { type?: string; expression?: { type?: string } }[]
  }
  if (['io-to-text', 'array-to-text', 'composite-to-text'].includes(node.kind ?? '')) {
    const type =
      node.elementType ??
      node.operand?.type ??
      node.operand?.expression?.type ??
      node.operand?.call?.type
    if (type && rendersType(type, floatOutput)) return true
  }
  if (
    node.kind === 'call' &&
    node.call?.signature &&
    jsonConversions.has(node.call.signature) &&
    node.operands?.some((o) => {
      const type = o.type ?? o.expression?.type
      return type !== undefined && rendersType(type, floatOutput)
    })
  )
    return true
  return Object.values(value).some(needsFloatOutput)
}

function needsCalendarOutput(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as {
    kind?: string
    elementType?: string
    operand?: { type?: string; expression?: { type?: string }; call?: { type?: string } }
  }
  if (['io-to-text', 'array-to-text', 'composite-to-text'].includes(node.kind ?? '')) {
    const type =
      node.elementType ??
      node.operand?.type ??
      node.operand?.expression?.type ??
      node.operand?.call?.type
    if (type) {
      const profile = rangeTypeProfile(type) ?? multirangeTypeProfile(type)
      const outputType = profile?.elementType ?? type
      if (
        rendersType(outputType, 'pg_catalog.date') ||
        rendersType(outputType, 'pg_catalog."timestamp"') ||
        rendersType(outputType, 'pg_catalog.timestamptz')
      )
        return true
    }
  }
  return Object.values(value).some(needsCalendarOutput)
}

function needsSessionTimezone(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as {
    kind?: string
    elementType?: string
    operand?: { type?: string; expression?: { type?: string }; call?: { type?: string } }
    call?: { signature?: string | null }
    operands?: { type?: string; expression?: { type?: string }; call?: { type?: string } }[]
  }
  if (['io-to-text', 'array-to-text', 'composite-to-text'].includes(node.kind ?? '')) {
    const type =
      node.elementType ??
      node.operand?.type ??
      node.operand?.expression?.type ??
      node.operand?.call?.type
    if (type && rendersType(type, 'pg_catalog.timestamptz')) return true
  }
  if (
    node.kind === 'call' &&
    node.call?.signature &&
    jsonConversions.has(node.call.signature) &&
    node.operands?.some((o) => {
      const type = o.type ?? o.expression?.type ?? o.call?.type
      return type !== undefined && rendersType(type, 'pg_catalog.timestamptz')
    })
  )
    return true
  return Object.values(value).some(needsSessionTimezone)
}

// Text input to date, timestamp and timestamptz reads the session DateStyle field order and,
// for timestamptz without an explicit zone, the session time zone.
function needsTemporalTextInput(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const kind = (value as { kind?: string }).kind
  if (kind === 'text-to-date' || kind === 'text-to-timestamp' || kind === 'text-to-timestamptz')
    return true
  return Object.values(value).some(needsTemporalTextInput)
}

function needsIntervalContext(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as {
    kind?: string
    elementType?: string
    operand?: { type?: string; expression?: { type?: string } }
    call?: { signature?: string | null }
    operands?: { type?: string; expression?: { type?: string } }[]
  }
  if (node.kind === 'text-to-interval' || node.kind === 'interval-literal') return true
  if (
    ['text-to-array', 'array-text-literal'].includes(node.kind ?? '') &&
    node.elementType &&
    rendersType(node.elementType, 'pg_catalog."interval"')
  )
    return true
  if (['io-to-text', 'array-to-text', 'composite-to-text'].includes(node.kind ?? '')) {
    const type = node.elementType ?? node.operand?.type ?? node.operand?.expression?.type
    if (type) {
      const profile = rangeTypeProfile(type) ?? multirangeTypeProfile(type)
      if (rendersType(profile?.elementType ?? type, 'pg_catalog."interval"')) return true
    }
  }
  if (
    node.kind === 'call' &&
    node.call?.signature &&
    jsonConversions.has(node.call.signature) &&
    node.operands?.some((o) => {
      const type = o.type ?? o.expression?.type
      return type !== undefined && rendersType(type, 'pg_catalog."interval"')
    })
  )
    return true
  return Object.values(value).some(needsIntervalContext)
}

// Whether a type's text input reads an identifier's number.
const readsIdentifier = (type: string): boolean =>
  isOidType(type) ||
  [
    'pg_catalog.xid',
    'pg_catalog.cid',
    'pg_catalog.xid8',
    'pg_catalog.tid',
    'pg_catalog.oidvector',
  ].includes(type)

function needsIdentifierInput(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const node = value as {
    kind?: string
    type?: unknown
    elementType?: string
    origin?: string
    operand?: { kind?: string; expression?: { kind?: string; value?: unknown } }
  }
  if (typeof node.type === 'string') {
    if (
      [
        'text-to-oid',
        'text-to-xid',
        'text-to-cid',
        'text-to-xid8',
        'text-to-tid',
        'text-to-vector',
      ].includes(node.kind ?? '') &&
      readsIdentifier(node.type)
    ) {
      const constant = node.operand?.kind === 'certain' ? node.operand.expression?.value : undefined
      if (
        typeof constant !== 'string' ||
        !(node.kind === 'text-to-tid'
          ? tidReadAlike(constant)
          : identifierReadAlike(constant, node.kind === 'text-to-vector'))
      )
        return true
    }
  }
  if (
    ['text-to-array', 'array-text-literal'].includes(node.kind ?? '') &&
    node.origin !== 'stored' &&
    node.elementType &&
    rendersType(node.elementType, readsIdentifier)
  )
    return true
  return Object.values(value).some(needsIdentifierInput)
}

export function checkUnknownMessage(
  expression: EvalBoolExpression,
  reason?: string,
  context: CheckExecutionContext = {},
): string {
  if (expression.kind === 'uncertain')
    return 'This CHECK expression is not supported by the local evaluator.'
  if (reason) return `Local evaluation is incomplete: ${reason}`
  const hints = checkDatabaseHints(expression, context)
  return (
    'A required input is unavailable, or its value or an evaluated expression is not supported.' +
    (hints ? ' ' + hints : '')
  )
}

/**
 * A setting's argument having a value, or not having it where the test says `not`: each list holds
 * where every one of its tests does.
 */
export type SettingTest = {
  readonly name: SettingName
  readonly value: SettingArgument
  readonly not?: true
}
export type SettingCondition = readonly (readonly SettingTest[])[]
export type CheckHintPart = { readonly text: string; readonly when: SettingCondition | null }

// Where the settings do not give any one of these arguments.
const unknown = (...names: SettingName[]): SettingCondition =>
  names.map((name) => [{ name, value: settingArguments([name])[0]! }])

/** The sentences left to say under the settings given. */
export function checkDatabaseHints(
  expression: EvalBoolExpression,
  context: CheckExecutionContext = {},
): string {
  return checkDatabaseHintParts(expression)
    .filter(
      ({ when }) =>
        when === null ||
        when.some((tests) =>
          tests.every(
            ({ name, value, not }) =>
              (settingArguments([name], context)[0] === value) !== (not === true),
          ),
        ),
    )
    .map(({ text }) => text)
    .join(' ')
}

// What a CHECK's expression reaches that the server's catalog, session or settings may decide, as
// sentences, each with the settings under which it is left to say.
export function checkDatabaseHintParts(expression: EvalBoolExpression): readonly CheckHintPart[] {
  const parts: CheckHintPart[] = []
  const say = (text: string, when: SettingCondition | null = null): void => {
    parts.push({ text, when })
  }
  if (containsSignature(expression, catalogMetadata))
    say(
      'Metadata name rendering can require the deployment catalog and search path; captured type and collation facts do not supply deployment names.',
    )
  if (readsSessionValue(expression))
    say(
      'The current date and time read the transaction current local date, start instant and session timezone, which a generated check does not have.',
    )
  if (readsSessionName(expression))
    say(
      "The current user, role, catalog and schema names are the session's, which a generated check does not have.",
    )
  if (waitsOnSession(expression, 'search-path'))
    say(
      "A SQL function body kept as text is parsed under the session's search path when the function is called, which a generated check does not have.",
    )
  if (waitsOnSession(expression, 'temporary-schema'))
    say(
      "A type name in a SQL function body kept as text is looked up first in the session's temporary schema, unless the function's search path places pg_temp later, which a generated check does not have.",
    )
  if (waitsOnSession(expression, 'constraint-order'))
    say(
      "The server plans a domain's CHECKs, each domain's apart, in the order the database stores them, which a generated check does not have, and two of them fail while planned with errors that differ.",
    )
  if (waitsOnSession(expression, 'plan-cache'))
    say(
      "A SQL function's query runs a custom plan or its generic plan as the session's plan cache chooses by the function's earlier calls, and the two may compute its value differently.",
    )
  if (containsSignature(expression, temporalCurrentAge))
    say(
      'Finite one-argument calendar age requires the transaction current local date and session timezone; static timezone settings alone do not supply that date.',
    )
  if (containsSignature(expression, numberFormats))
    say(
      'Number templates using D or G require numericLocale, and S or L require moneyLocale.',
      unknown('numeric_locale_c', 'money_locale_c'),
    )
  if (containsSignature(expression, temporalTimestampFormats)) {
    say('Localized temporal template names can require timeLocale.', unknown('time_locale_c'))
    say(
      'Localized temporal template casing can require defaultCtype or an explicit C input collation.',
      unknown('default_ctype'),
    )
  }
  if (containsSignature(expression, temporalTemplateParsers)) {
    say(
      'Temporal template abbreviation lookup can require timeZoneAbbreviations.',
      unknown('zone_abbreviations'),
    )
    say(
      'Fixed-width non-ASCII temporal template input can require serverEncoding.',
      unknown('server_known'),
    )
  }
  if (needsIdentifierQuote(expression))
    say(
      'Identifier quoting can require an explicit quoteAllIdentifiers setting.',
      unknown('quote_identifiers'),
    )
  if (needsIdentifierInput(expression) || containsSignature(expression, oidLookups))
    say(
      'Object and transaction identifier text input can require an explicit identifierInput setting.',
      unknown('identifier_input'),
    )
  if (containsSignature(expression, firstBytes))
    say(
      'The first byte of a text beyond ASCII can require serverEncoding: UTF8.',
      unknown('server_utf8'),
    )
  if (needsIntervalContext(expression))
    say(
      'Interval text input or output can require an explicit intervalStyle setting.',
      unknown('interval_style'),
    )
  if (needsTemporalTextInput(expression))
    say(
      'Date and timestamp text input with short leading fields can require an explicit dateStyle setting.',
      unknown('date_order'),
    )
  if (needsCalendarOutput(expression))
    say(
      'Calendar SQL text output can require an explicit dateStyle setting.',
      unknown('date_order'),
    )
  if (needsSessionTimezone(expression) || containsSignature(expression, temporalCasts))
    say(
      'Temporal casts, calendar arithmetic and timestamptz SQL and JSON text output can require an explicit timeZone setting.',
      unknown('time_zone'),
    )
  if (containsSignature(expression, temporalExplicitZones)) {
    say(
      'Timezone-name lookup can require timeZoneAbbreviations with matching abbreviation definitions.',
      unknown('zone_abbreviations'),
    )
    say('Timezone-name lookup can require maxIdentifierBytes.', unknown('identifier_limit'))
    say(
      'Unavailable timezone data, implicit POSIX rules and abbreviation-cache collisions can also defer lookup.',
    )
  }
  if (containsSignature(expression, instantConstructorZones))
    say('Non-ASCII constructor timezone names can require serverEncoding.', unknown('server_known'))
  if (containsSignature(expression, temporalSessionUnits) || needsUnitLimit(expression))
    say('Temporal unit decoding can require maxIdentifierBytes.', unknown('identifier_limit'))
  if (needsUnitLimit(expression))
    say('Non-ASCII temporal unit clipping can require serverEncoding.', unknown('server_known'))
  if (containsSignature(expression, clockZoneLookups))
    say(
      'Timezone conversion of timetz with a variable offset can require the transaction start instant.',
    )
  if (containsSignature(expression, clockTimezoneCasts))
    say(
      'Time-to-timetz conversion in a variable-offset zone can also require the transaction local date.',
    )
  if (containsSignature(expression, jsonbOrdering))
    say(
      'JSONB ordering requires a defaultCollation that orders text by code point, as C does, and serverEncoding: UTF8.',
      unknown('default_order_codepoint', 'server_utf8'),
    )
  const collationWaits = textCollationWaits(expression)
  const notOf = (...ctypes: string[]): SettingTest[] =>
    ctypes.map((value) => ({ name: 'default_ctype', value, not: true }))
  const profileAbsent: SettingTest = { name: 'regex_ranges', value: '' }
  const versionAbsent: SettingTest = { name: 'server_version', value: 0 }
  const builtinLocales = ['C.UTF-8 (builtin)', 'PG_UNICODE_FAST (builtin)']
  if (collationWaits.has('ctype'))
    say(
      "Case mapping, case-insensitive matching and regular expressions under the database's default collation depend on its character type, which defaultCtype declares.",
      unknown('default_ctype'),
    )
  if (collationWaits.has('ctype') || collationWaits.has('named'))
    say(
      "Under a character type other than C, characters are classified and mapped as the server's C library does, which regexCharacterProfile declares, and past ASCII as its version does.",
      [[...(collationWaits.has('named') ? [] : notOf('', 'C', ...builtinLocales)), profileAbsent]],
    )
  if (collationWaits.has('ctype') || collationWaits.has('named-builtin'))
    say(
      "PostgreSQL's builtin provider classifies and maps characters past ASCII by the server's version, which serverVersion declares.",
      collationWaits.has('named-builtin')
        ? [[versionAbsent]]
        : builtinLocales.map((value) => [{ name: 'default_ctype', value }, versionAbsent]),
    )
  if (collationWaits.has('ctype') || collationWaits.has('named'))
    say(
      'A locale that the C library has no UTF-8 character type of leaves every character open.',
      collationWaits.has('named') ? null : [notOf('', 'C', 'C.UTF-8', ...builtinLocales)],
    )
  if (collationWaits.has('ordering'))
    say(
      "Text ordering under the database's default collation is known where defaultCollation declares one that orders by code point: C, one of the builtin provider, or a locale that the library of regexCharacterProfile orders so.",
      unknown('default_order_codepoint'),
    )
  if (collationWaits.has('named-ordering'))
    say(
      'Text ordering under a libc collation is known where the library that regexCharacterProfile declares orders its locale by code point.',
      [[profileAbsent]],
    )
  if (collationWaits.has('declared'))
    say(
      'Text functions under an explicit collation depend on its provider and locale in the deployment catalog.',
    )
  if (needsFloatOutput(expression))
    say(
      'Float and geometric text output can require an explicit extraFloatDigits setting.',
      unknown('float_digits_known'),
    )
  if (needsByteaOutput(expression))
    say('Binary text output can require an explicit byteaOutput setting.', unknown('bytea_output'))
  if (needsAclRoleCatalog(expression))
    say('ACL text and JSON conversion can also depend on the deployment role catalog.')
  if (needsMathLibrary(expression))
    say(
      'Float8 exponentials, logarithms, roots, powers, hyperbolic, error and gamma functions also require mathLibrary: musl.',
      unknown('musl'),
    )
  if (needsMemcmpLibrary(expression))
    say(
      'A binary, text, bit, network, text search, JSONB or range comparison function result beyond its sign comes from the C library and also requires mathLibrary: musl.',
      unknown('musl'),
    )
  if (readsHeld(expression, valueBytes, ['pg_catalog.float4', 'pg_catalog.float8']))
    say(
      "The hash or binary output of a float NaN reads the NaN's bits, which the server's build and platform choose and no setting declares.",
    )
  if (readsHeld(expression, valueHashes, ['pg_catalog."char"']))
    say(
      'A hash of a "char" past ASCII reads it as the platform\'s signed or unsigned char, which no setting declares.',
    )
  if (needsBuildComparison(expression))
    say(
      'A fixed-length identifier comparison result beyond its sign depends on how the server was compiled, which no setting declares.',
    )
  if (needsNumericLibrary(expression))
    say(
      'A numeric logarithm or power whose precision estimate falls on a rounding boundary, and a text search rank normalised by document length, also require mathLibrary: musl.',
      unknown('musl'),
    )
  if (needsTrigonometry(expression))
    say(
      'Circle-to-polygon coordinate generation and float8 trigonometry also require trigonometry: fdlibm.',
      unknown('fdlibm'),
    )
  return parts
}

import { settingParameter, type SettingName } from './check-settings.js'
import { parseRust } from '../../../tools/check-transpiler/typescript/rust-wasm.js'
import type { DescribedType } from '../../contract-gate.js'
import { builtinCallable, builtinTypeIO } from '../../postgres/builtins/inventory.js'
import { printItem } from '../rust/ast.js' // espalier-debt: import_against_direction (generated evaluators are printed as Rust for every target, by the Rust target's printer)
import { checkEvaluatorBodies, checkEvaluatorRuntime } from './check-evaluator-assets.js'
import { checkRustAsset } from './check-rust-assets.js'
import type { CheckRustParts } from './check-rust-source.js'
import { checkRustValueType } from './check-rust-value-types.js'
import { parameterTextConversion } from './parameter-text.js'

// Transpiler JSON AST shapes (matching tools/check-transpiler/typescript/transpile.ts).
type TypeNode =
  | { kind: 'path'; segments: string[]; typeArguments?: TypeNode[] }
  | { kind: 'reference'; inner: TypeNode }
  | { kind: 'slice'; inner: TypeNode }

type Expr =
  | { kind: 'array'; elements: Expr[] }
  | { kind: 'path'; segments: string[] }
  | { kind: 'float'; digits: string }
  | { kind: 'index-from-signed'; value: Expr; fallback: Expr }
  | { kind: 'float-from-text'; value: Expr; fallback: Expr }
  | { kind: 'float-bits'; operation: string; value: Expr }
  | { kind: 'integer'; digits: string; integerType?: 'i64' }
  | { kind: 'character'; scalar: string }
  | { kind: 'character-from-codepoint'; value: Expr; fallback: Expr }
  | { kind: 'boolean'; state: boolean }
  | { kind: 'string'; text: string }
  | { kind: 'parenthesized'; inner: Expr }
  | { kind: 'borrow'; value: Expr }
  | { kind: 'unary'; operator: string; value: Expr }
  | { kind: 'cast'; value: Expr; targetType: TypeNode }
  | { kind: 'binary'; operator: string; left: Expr; right: Expr }
  | { kind: 'assign'; left: Expr; right: Expr }
  | { kind: 'field'; base: Expr; member: string }
  | { kind: 'index'; base: Expr; index: Expr }
  | { kind: 'method-call'; receiver: Expr; method: string; arguments: Expr[] }
  | { kind: 'struct-literal'; path: string[]; fields: { name: string; value: Expr }[] }
  | { kind: 'call'; callee: Expr; arguments: Expr[] }
  | { kind: 'if'; condition: Expr; body: Stmt[]; elseBody?: Stmt[] }
  | {
      kind: 'if-let'
      enumName: string
      variant: string
      payloadBinding: string | null
      source: Expr
      body: Stmt[]
    }
  | { kind: 'while'; condition: Expr; body: Stmt[] }
  | { kind: 'return'; value: Expr }
  | { kind: 'break' }

type Stmt =
  | {
      kind: 'local'
      binding: { name: string; mutable: boolean }
      type?: TypeNode
      initializer: Expr
    }
  | { kind: 'expression'; semicolon: boolean; value: Expr }

type ConstantItem = { kind: 'constant'; name: string; type: TypeNode; value: Expr }
type StructItem = { kind: 'struct'; name: string; fields: { name: string; type: TypeNode }[] }
type EnumItem = { kind: 'enum'; name: string; variants: { name: string; payload?: TypeNode }[] }
type FunctionItem = {
  kind: 'function'
  name: string
  parameters: { name: string; mutable: boolean; type: TypeNode }[]
  returnType: TypeNode
  body: Stmt[]
}
type Item = ConstantItem | StructItem | EnumItem | FunctionItem

/**
 * Sound format facts for text/bytea values emitted by a target language's parameter encoder.
 * Only assigned when the target's static type and encoder strictly guarantee the property.
 */
export type EncodedTextFact =
  | 'any'
  | 'ascii-bool'
  | 'ascii-int2'
  | 'ascii-int4'
  | 'ascii-int8'
  | 'ascii-safe-int'
  | 'ascii-bigint'
  | 'ascii-float4'
  | 'ascii-float8'
  | 'utf8'

const isAsciiNoNulFact = (fact: EncodedTextFact): boolean => fact !== 'any' && fact !== 'utf8'

type Val =
  | { kind: 'bottom' }
  | { kind: 'opaque' }
  | { kind: 'text'; fact: EncodedTextFact }
  | { kind: 'bool'; canTrue: boolean; canFalse: boolean }
  | { kind: 'int'; values: Set<bigint> | null; min: bigint | null; max: bigint | null }
  | { kind: 'enum'; name: string; variants: Map<string, Val> }
  | { kind: 'struct'; name: string; fields: Map<string, Val> }
  | { kind: 'vec'; elem: Val }

type BoolVal = { kind: 'bool'; canTrue: boolean; canFalse: boolean }
const BOTTOM: Val = { kind: 'bottom' }
const OPAQUE: Val = { kind: 'opaque' }
const BOOL_TRUE: BoolVal = { kind: 'bool', canTrue: true, canFalse: false }
const BOOL_FALSE: BoolVal = { kind: 'bool', canTrue: false, canFalse: true }
const BOOL_ANY: BoolVal = { kind: 'bool', canTrue: true, canFalse: true }
const INT_ANY: Val = { kind: 'int', values: null, min: null, max: null }

const INT_SET_ARITH_CAP = 12
const INT_SET_JOIN_CAP = 512

const SQLSTATE_NUMERIC_VALUE_OUT_OF_RANGE = 3452547n // "22003" in base36

const intOf = (n: bigint): Val => ({ kind: 'int', values: new Set([n]), min: n, max: n })
const intRange = (min: bigint, max: bigint): Val => ({ kind: 'int', values: null, min, max })

const intBoundsForType = (name: string): [bigint, bigint] | null => {
  switch (name) {
    case 'i8':
      return [-128n, 127n]
    case 'u8':
      return [0n, 255n]
    case 'i16':
      return [-32768n, 32767n]
    case 'u16':
      return [0n, 65535n]
    case 'i32':
      return [-2147483648n, 2147483647n]
    case 'u32':
      return [0n, 4294967295n]
    case 'i64':
      return [-9223372036854775808n, 9223372036854775807n]
    case 'u64':
      return [0n, 18446744073709551615n]
    default:
      return null
  }
}

const isIntTypeName = (name: string): boolean =>
  intBoundsForType(name) !== null || name === 'usize' || name === 'isize'

export function sqlstateFromU32(code: number): string {
  return code.toString(36).toUpperCase().padStart(5, '0')
}

export function sqlstateToU32(code: string): number {
  return Number.parseInt(code, 36)
}

export interface ExpressionOutcomeSummary {
  /** Whether the evaluator can return a non-NULL value. */
  readonly value: boolean
  /** Whether the evaluator can return SQL NULL. */
  readonly null: boolean
  /** Whether UndecidedDatabase can be returned. */
  readonly database: boolean
  /** Whether Unsupported can be returned. */
  readonly unsupported: boolean
  /** Whether ConversionError can be returned (input or output). */
  readonly conversion: boolean
  /** Sorted 5-character uppercase SQLSTATEs when `openSqlError` is false. */
  readonly sqlCodes: readonly string[]
  /** True when a SQL error could be raised with an unproven/unknown code. */
  readonly openSqlError: boolean
}

export const hasSqlError = (
  outcome: Pick<ExpressionOutcomeSummary, 'openSqlError' | 'sqlCodes'>,
): boolean => outcome.openSqlError || outcome.sqlCodes.length > 0

export const isFallibleOutcome = (outcome: ExpressionOutcomeSummary): boolean =>
  hasSqlError(outcome) || outcome.conversion

export const isFullyOpenOutcome = (outcome: ExpressionOutcomeSummary): boolean =>
  outcome.openSqlError && outcome.conversion

export const openExpressionOutcome = (): ExpressionOutcomeSummary => ({
  value: true,
  null: true,
  database: true,
  unsupported: true,
  conversion: true,
  sqlCodes: [],
  openSqlError: true,
})

interface BaseEvaluatorStore {
  readonly constants: ReadonlyMap<string, Val>
  readonly enums: ReadonlyMap<string, EnumItem>
  readonly structs: ReadonlyMap<string, StructItem>
  readonly functions: ReadonlyMap<string, FunctionItem>
  readonly cache: Map<string, Val>
}

let cachedBaseStore: BaseEvaluatorStore | undefined

function evalStaticConstant(expr: Expr, constants: ReadonlyMap<string, Val>): Val {
  if (expr.kind === 'integer') return intOf(BigInt(expr.digits))
  if (expr.kind === 'boolean') return expr.state ? BOOL_TRUE : BOOL_FALSE
  if (expr.kind === 'unary' && expr.operator === 'negate') {
    const inner = evalStaticConstant(expr.value, constants)
    if (inner.kind === 'int' && inner.values) {
      const vals = new Set([...inner.values].map((v) => -v))
      return {
        kind: 'int',
        values: vals,
        min: inner.max !== null ? -inner.max : null,
        max: inner.min !== null ? -inner.min : null,
      }
    }
  }
  if (expr.kind === 'parenthesized') return evalStaticConstant(expr.inner, constants)
  if (expr.kind === 'cast') return evalStaticConstant(expr.value, constants)
  if (expr.kind === 'path' && expr.segments.length === 1) {
    return constants.get(expr.segments[0]!) ?? OPAQUE
  }
  return OPAQUE
}

function getBaseEvaluatorStore(): BaseEvaluatorStore {
  if (cachedBaseStore) return cachedBaseStore
  const runtime = checkEvaluatorRuntime()
  const bodies = checkEvaluatorBodies()
  const constants = new Map<string, Val>()
  const enums = new Map<string, EnumItem>()
  const structs = new Map<string, StructItem>()
  const functions = new Map<string, FunctionItem>()

  for (const raw of runtime.items as unknown as Item[]) {
    if (raw.kind === 'enum') enums.set(raw.name, raw)
    else if (raw.kind === 'struct') structs.set(raw.name, raw)
    else if (raw.kind === 'function') {
      const body = (bodies[raw.name] as Stmt[] | undefined) ?? raw.body
      functions.set(raw.name, { ...raw, body })
    }
  }
  for (const raw of runtime.items as unknown as Item[]) {
    if (raw.kind === 'constant') {
      constants.set(raw.name, evalStaticConstant(raw.value, constants))
    }
  }
  cachedBaseStore = { constants, enums, structs, functions, cache: new Map() }
  return cachedBaseStore
}

// `loopScopes` is the depth of the scope stack where the innermost loop's body begins, so a break
// leaves every block opened inside that body.
type ExecCtx = { returned: Val; breaks: Map<string, Val>[]; loopScopes: number }

// A function call being analyzed. `reads` holds the stack positions of enclosing calls whose
// current approximation the result was computed from; such a result holds only while every one of
// them stays in the pass that `pass` numbers for the deepest of them. `unstable` marks a pass in
// which the approximation of a call inside this one's cycle still grew.
type ActiveCall = {
  readonly key: string
  readonly index: number
  approx: Val
  revisited: boolean
  readonly reads: Set<number>
  usesLocal: boolean
  pass: number
  iteration: number
  unstable: boolean
}

type MemoizedCall = {
  readonly val: Val
  readonly reads: readonly number[]
  readonly usesLocal: boolean
  readonly owner: number
  readonly pass: number
}

// A block's names declared by `let` (or bound by a pattern), each with the value the same name had
// before the block shadowed it, or undefined where it had none.
type Scope = Map<string, Val | undefined>

const FUNCTION_PASSES = 8
const LOOP_PASSES = 6

// Methods that leave their receiver as it was; any other method may change it.
const NON_MUTATING_METHODS = new Set([
  'abs',
  'as_str',
  'chars',
  'clone',
  'collect',
  'is_empty',
  'len',
  'sqrt',
  'to_ascii_lowercase',
  'to_owned',
])

class OverlayEvaluatorAnalyzer {
  private readonly base: BaseEvaluatorStore
  private readonly localConstants = new Map<string, Val>()
  private readonly localEnums = new Map<string, EnumItem>()
  private readonly localStructs = new Map<string, StructItem>()
  private readonly localFunctions = new Map<string, FunctionItem>()
  private readonly localCache = new Map<string, Val>()
  // Results in the process-wide cache hold for the evaluator's items alone, so an analyzer whose
  // items replace one of the evaluator's names neither reads nor writes them.
  private readonly sharesBaseCache: boolean
  private readonly active = new Map<string, ActiveCall>()
  private readonly activeStack: ActiveCall[] = []
  private readonly memo = new Map<string, MemoizedCall>()
  // The approximations of calls inside a cycle through an enclosing call, kept between that call's
  // passes so that each pass continues from the last.
  private readonly members = new Map<string, Val>()
  private passes = 0
  private readonly scopes: Scope[] = []

  constructor(base: BaseEvaluatorStore, extraItems: readonly Item[]) {
    this.base = base
    for (const item of extraItems) {
      if (item.kind === 'enum') this.localEnums.set(item.name, item)
      else if (item.kind === 'struct') this.localStructs.set(item.name, item)
      else if (item.kind === 'function') this.localFunctions.set(item.name, item)
    }
    this.sharesBaseCache = !extraItems.some(
      (item) =>
        base.functions.has(item.name) ||
        base.enums.has(item.name) ||
        base.structs.has(item.name) ||
        base.constants.has(item.name),
    )
    for (const item of extraItems) {
      if (item.kind === 'constant') {
        const val = evalStaticConstant(item.value, {
          get: (k: string) => this.localConstants.get(k) ?? this.base.constants.get(k),
        } as ReadonlyMap<string, Val>)
        this.localConstants.set(item.name, val)
      }
    }
  }

  getFunction(name: string): FunctionItem | undefined {
    return this.localFunctions.get(name) ?? this.base.functions.get(name)
  }

  private getEnum(name: string): EnumItem | undefined {
    return this.localEnums.get(name) ?? this.base.enums.get(name)
  }

  private getStruct(name: string): StructItem | undefined {
    return this.localStructs.get(name) ?? this.base.structs.get(name)
  }

  private getConstant(name: string): Val | undefined {
    return this.localConstants.get(name) ?? this.base.constants.get(name)
  }

  private isLocalFunction(name: string): boolean {
    return this.localFunctions.has(name)
  }

  topForType(type: TypeNode | undefined, seen = new Set<string>(), validPayloadOnly = false): Val {
    if (!type) return OPAQUE
    if (type.kind === 'reference' || type.kind === 'slice') {
      return this.topForType(type.inner, seen, validPayloadOnly)
    }
    const name = type.segments[type.segments.length - 1]!
    if (name === 'bool') return BOOL_ANY
    const bounds = intBoundsForType(name)
    if (bounds) return intRange(bounds[0], bounds[1])
    if (isIntTypeName(name)) return INT_ANY
    if (name === 'String' || name === 'str') return { kind: 'text', fact: 'any' }
    if (name === 'Vec') {
      return { kind: 'vec', elem: this.topForType(type.typeArguments?.[0], seen, validPayloadOnly) }
    }
    const en = this.getEnum(name)
    if (en) {
      if (seen.has(`e:${name}`)) return OPAQUE
      const next = new Set(seen).add(`e:${name}`)
      const variants = new Map<string, Val>()
      for (const v of en.variants) {
        if (
          validPayloadOnly &&
          (v.name === 'Error' || v.name === 'Unknown' || v.name === 'Unimplemented')
        ) {
          continue
        }
        variants.set(
          v.name,
          v.payload ? this.topForType(v.payload, next, validPayloadOnly) : OPAQUE,
        )
      }
      return variants.size > 0 ? { kind: 'enum', name, variants } : OPAQUE
    }
    const st = this.getStruct(name)
    if (st) {
      if (seen.has(`s:${name}`)) return OPAQUE
      const next = new Set(seen).add(`s:${name}`)
      const fields = new Map<string, Val>()
      for (const f of st.fields) {
        fields.set(f.name, this.topForType(f.type, next, validPayloadOnly))
      }
      return { kind: 'struct', name, fields }
    }
    return OPAQUE
  }

  makeValueEnum(
    enumName: string,
    kinds: {
      value?: boolean | Val
      null?: boolean
      unknown?: boolean
      unimplemented?: boolean
      errors?: readonly number[]
      openError?: boolean
    },
  ): Val {
    const en = this.getEnum(enumName)
    if (!en) return OPAQUE
    const variants = new Map<string, Val>()
    for (const v of en.variants) {
      if (v.name === 'Value' && kinds.value) {
        if (typeof kinds.value === 'object') {
          variants.set('Value', kinds.value)
        } else {
          variants.set('Value', v.payload ? this.topForType(v.payload, new Set(), true) : OPAQUE)
        }
      } else if (v.name === 'Null' && kinds.null) {
        variants.set('Null', OPAQUE)
      } else if (v.name === 'Unknown' && kinds.unknown) {
        variants.set('Unknown', OPAQUE)
      } else if (v.name === 'Unimplemented' && kinds.unimplemented) {
        variants.set('Unimplemented', OPAQUE)
      } else if (
        v.name === 'Error' &&
        ((kinds.errors && kinds.errors.length > 0) || kinds.openError)
      ) {
        const state: Val = kinds.openError
          ? INT_ANY
          : {
              kind: 'int',
              values: new Set((kinds.errors ?? []).map((c) => BigInt(c))),
              min: null,
              max: null,
            }
        variants.set('Error', {
          kind: 'struct',
          name: 'SqlError',
          fields: new Map([
            ['state', state],
            ['message', OPAQUE],
          ]),
        })
      }
    }
    return { kind: 'enum', name: enumName, variants }
  }

  join(a: Val, b: Val, widenInts = false): Val {
    if (a.kind === 'bottom') return b
    if (b.kind === 'bottom') return a
    if (a.kind === 'opaque' || b.kind === 'opaque') return OPAQUE
    if (a.kind !== b.kind) return OPAQUE
    if (a.kind === 'text' && b.kind === 'text') {
      if (a.fact === b.fact) return a
      if (a.fact === 'any' || b.fact === 'any') return { kind: 'text', fact: 'any' }
      return { kind: 'text', fact: 'utf8' }
    }
    if (a.kind === 'bool' && b.kind === 'bool') {
      return { kind: 'bool', canTrue: a.canTrue || b.canTrue, canFalse: a.canFalse || b.canFalse }
    }
    if (a.kind === 'int' && b.kind === 'int') {
      const mergedMin = a.min !== null && b.min !== null ? (a.min < b.min ? a.min : b.min) : null
      const mergedMax = a.max !== null && b.max !== null ? (a.max > b.max ? a.max : b.max) : null
      if (a.values === null || b.values === null) {
        if (widenInts) return INT_ANY
        return { kind: 'int', values: null, min: mergedMin, max: mergedMax }
      }
      if (widenInts) {
        for (const v of b.values) if (!a.values.has(v)) return INT_ANY
        return a
      }
      const merged = new Set(a.values)
      for (const v of b.values) merged.add(v)
      if (merged.size > INT_SET_JOIN_CAP) {
        return { kind: 'int', values: null, min: mergedMin, max: mergedMax }
      }
      return { kind: 'int', values: merged, min: mergedMin, max: mergedMax }
    }
    if (a.kind === 'vec' && b.kind === 'vec') {
      return { kind: 'vec', elem: this.join(a.elem, b.elem, widenInts) }
    }
    if (a.kind === 'enum' && b.kind === 'enum' && a.name === b.name) {
      const variants = new Map<string, Val>()
      for (const [k, v] of a.variants) variants.set(k, v)
      for (const [k, v] of b.variants) {
        const prev = variants.get(k)
        variants.set(k, prev ? this.join(prev, v, widenInts) : v)
      }
      return { kind: 'enum', name: a.name, variants }
    }
    if (a.kind === 'struct' && b.kind === 'struct' && a.name === b.name) {
      const fields = new Map<string, Val>()
      const keys = new Set([...a.fields.keys(), ...b.fields.keys()])
      for (const k of keys) {
        const av = a.fields.get(k) ?? BOTTOM
        const bv = b.fields.get(k) ?? BOTTOM
        // Never widen SqlError.state!
        const widenField = widenInts && !(a.name === 'SqlError' && k === 'state')
        fields.set(k, this.join(av, bv, widenField))
      }
      return { kind: 'struct', name: a.name, fields }
    }
    return OPAQUE
  }

  equal(a: Val, b: Val): boolean {
    if (a === b) return true
    if (a.kind !== b.kind) return false
    if (a.kind === 'bottom' || a.kind === 'opaque') return true
    if (a.kind === 'text' && b.kind === 'text') return a.fact === b.fact
    if (a.kind === 'bool' && b.kind === 'bool') {
      return a.canTrue === b.canTrue && a.canFalse === b.canFalse
    }
    if (a.kind === 'int' && b.kind === 'int') {
      if (a.min !== b.min || a.max !== b.max) return false
      if (a.values === null || b.values === null) return a.values === b.values
      if (a.values.size !== b.values.size) return false
      for (const v of a.values) if (!b.values.has(v)) return false
      return true
    }
    if (a.kind === 'vec' && b.kind === 'vec') return this.equal(a.elem, b.elem)
    if (a.kind === 'enum' && b.kind === 'enum') {
      if (a.name !== b.name || a.variants.size !== b.variants.size) return false
      for (const [k, v] of a.variants) {
        const bv = b.variants.get(k)
        if (!bv || !this.equal(v, bv)) return false
      }
      return true
    }
    if (a.kind === 'struct' && b.kind === 'struct') {
      if (a.name !== b.name || a.fields.size !== b.fields.size) return false
      for (const [k, v] of a.fields) {
        const bv = b.fields.get(k)
        if (!bv || !this.equal(v, bv)) return false
      }
      return true
    }
    return false
  }

  serialize(v: Val): string {
    switch (v.kind) {
      case 'bottom':
        return '_'
      case 'opaque':
        return '*'
      case 'text':
        return `t:${v.fact}`
      case 'bool':
        return `b:${v.canTrue ? 1 : 0}${v.canFalse ? 1 : 0}`
      case 'int':
        return v.values === null
          ? `i:${v.min ?? '*'}..${v.max ?? '*'}`
          : `i:${[...v.values].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)).join(',')}`
      case 'vec':
        return `v[${this.serialize(v.elem)}]`
      case 'enum':
        return `e:${v.name}{${[...v.variants.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, val]) => `${k}:${this.serialize(val)}`)
          .join(';')}}`
      case 'struct':
        return `s:${v.name}{${[...v.fields.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, val]) => `${k}:${this.serialize(val)}`)
          .join(';')}}`
    }
  }

  private cloneEnv(env: Map<string, Val>): Map<string, Val> {
    return new Map(env)
  }

  private joinEnvs(
    a: Map<string, Val> | null,
    b: Map<string, Val> | null,
    widenInts = false,
  ): Map<string, Val> | null {
    if (!a) return b
    if (!b) return a
    const out = new Map<string, Val>()
    for (const [k, av] of a) {
      const bv = b.get(k)
      out.set(k, bv ? this.join(av, bv, widenInts) : OPAQUE)
    }
    for (const k of b.keys()) {
      if (!a.has(k)) out.set(k, OPAQUE)
    }
    return out
  }

  private envsEqual(a: Map<string, Val>, b: Map<string, Val>): boolean {
    if (a.size !== b.size) return false
    for (const [k, av] of a) {
      const bv = b.get(k)
      if (!bv || !this.equal(av, bv)) return false
    }
    return true
  }

  /**
   * Sound special-case refinement for known input parsers when the argument carries a
   * statically proven EncodedTextFact from a target's typed parameter encoder.
   */
  private analyzeEncodedInputCall(name: string, args: readonly Val[]): Val | null {
    // Each refinement maps the variants it names; an input holding another leaves the call to the
    // function's own body.
    const holdsOnly = (input: Val, variants: readonly string[]): boolean =>
      input.kind === 'enum' && [...input.variants.keys()].every((k) => variants.includes(k))
    // text_receive_context / sql__pg_catalog__textrecv__df5v:
    // Pure ASCII without NUL always passes UTF-8/encoding conversion in PostgreSQL regardless of settings.
    if (name === 'text_receive_context' || name === 'sql__pg_catalog__textrecv__df5v') {
      const input = args[0]
      if (
        input?.kind === 'enum' &&
        input.name === 'ByteaValue' &&
        holdsOnly(input, ['Value', 'Null', 'Error', 'Unknown', 'Unimplemented'])
      ) {
        const valPayload = input.variants.get('Value')
        if (valPayload?.kind === 'text' && isAsciiNoNulFact(valPayload.fact)) {
          const outVariants = new Map<string, Val>()
          for (const [k, v] of input.variants) {
            if (k === 'Value') outVariants.set('Value', valPayload)
            else if (k === 'Null') outVariants.set('Null', OPAQUE)
            else if (k === 'Error') outVariants.set('Error', v)
            else if (k === 'Unknown') outVariants.set('Unknown', OPAQUE)
            else if (k === 'Unimplemented') outVariants.set('Unimplemented', OPAQUE)
          }
          return { kind: 'enum', name: 'TextValue', variants: outVariants }
        }
      }
      return null
    }

    if (name === 'scalar_boolean_from_text') {
      const input = args[0]
      if (
        input?.kind === 'enum' &&
        input.name === 'TextValue' &&
        holdsOnly(input, ['Value', 'Null', 'Error', 'Unknown', 'NonNull', 'Unimplemented'])
      ) {
        const valPayload = input.variants.get('Value')
        if (valPayload?.kind === 'text' && valPayload.fact === 'ascii-bool') {
          const outVariants = new Map<string, Val>()
          for (const [k, v] of input.variants) {
            if (k === 'Value') outVariants.set('Value', BOOL_ANY)
            else if (k === 'Null') outVariants.set('Null', OPAQUE)
            else if (k === 'Error') outVariants.set('Error', v)
            else if (k === 'Unknown' || k === 'NonNull') outVariants.set('Unknown', OPAQUE)
            else if (k === 'Unimplemented') outVariants.set('Unimplemented', OPAQUE)
          }
          return { kind: 'enum', name: 'BoolValue', variants: outVariants }
        }
      }
      return null
    }

    if (name === 'scalar_integer_from_text') {
      const input = args[0]
      const bitsArg = args[1]
      const exactBits =
        bitsArg?.kind === 'int' && bitsArg.values?.size === 1
          ? Number([...bitsArg.values][0]!)
          : null
      const rangeForBits = (bits: number | null): Val => {
        if (bits === 16) return intRange(-32768n, 32767n)
        if (bits === 32) return intRange(-2147483648n, 2147483647n)
        if (bits === 64) return intRange(-9223372036854775808n, 9223372036854775807n)
        return INT_ANY
      }
      if (
        input?.kind === 'enum' &&
        input.name === 'TextValue' &&
        holdsOnly(input, ['Value', 'Null', 'Error', 'Unknown', 'NonNull', 'Unimplemented'])
      ) {
        const valPayload = input.variants.get('Value')
        if (valPayload?.kind === 'text') {
          const fact = valPayload.fact
          const guaranteedInRange =
            (fact === 'ascii-int2' && exactBits !== null && exactBits >= 16) ||
            (fact === 'ascii-int4' && exactBits !== null && exactBits >= 32) ||
            (fact === 'ascii-int8' && exactBits !== null && exactBits >= 64)
          const validSyntaxOnly =
            fact === 'ascii-safe-int' ||
            fact === 'ascii-bigint' ||
            fact === 'ascii-int2' ||
            fact === 'ascii-int4' ||
            fact === 'ascii-int8'
          if (guaranteedInRange || validSyntaxOnly) {
            const outVariants = new Map<string, Val>()
            for (const [k, v] of input.variants) {
              if (k === 'Value') {
                const valueRange =
                  fact === 'ascii-int2'
                    ? intRange(-32768n, 32767n)
                    : fact === 'ascii-int4'
                      ? intRange(-2147483648n, 2147483647n)
                      : rangeForBits(exactBits)
                outVariants.set('Value', valueRange)
                if (!guaranteedInRange) {
                  const errVal: Val = {
                    kind: 'struct',
                    name: 'SqlError',
                    fields: new Map<string, Val>([
                      ['state', intOf(SQLSTATE_NUMERIC_VALUE_OUT_OF_RANGE)],
                      ['message', OPAQUE],
                    ]),
                  }
                  const prev = outVariants.get('Error')
                  outVariants.set('Error', prev ? this.join(prev, errVal) : errVal)
                }
              } else if (k === 'Null') outVariants.set('Null', OPAQUE)
              else if (k === 'Error') {
                const prev = outVariants.get('Error')
                outVariants.set('Error', prev ? this.join(prev, v) : v)
              } else if (k === 'Unknown' || k === 'NonNull') outVariants.set('Unknown', OPAQUE)
              else if (k === 'Unimplemented') outVariants.set('Unimplemented', OPAQUE)
            }
            return { kind: 'enum', name: 'Int8Value', variants: outVariants }
          }
        }
      }
      return null
    }

    return null
  }

  analyzeFunction(name: string, args: readonly Val[]): Val {
    const fn = this.getFunction(name)
    if (!fn) return OPAQUE
    const normArgs = fn.parameters.map((p, i) => {
      const a = args[i]
      if (!a) return this.topForType(p.type)
      if (a.kind === 'bottom') return BOTTOM
      return a
    })
    if (normArgs.some((a) => a.kind === 'bottom')) return BOTTOM

    const refined = this.analyzeEncodedInputCall(name, normArgs)
    if (refined) return refined

    const key = `${name}(${normArgs.map((a) => this.serialize(a)).join('|')})`
    const known = this.lookup(key)
    if (known) return known

    // Cap distinct active contexts per function to guarantee finite state space.
    let sameFnActive = 0
    for (const k of this.active.keys()) if (k.startsWith(`${name}(`)) sameFnActive++
    if (sameFnActive >= 2) {
      const wideArgs = fn.parameters.map((p) => this.topForType(p.type))
      const wideKey = `${name}(${wideArgs.map((a) => this.serialize(a)).join('|')})`
      return this.lookup(wideKey) ?? this.runFunctionFixedPoint(fn, wideArgs, wideKey)
    }

    return this.runFunctionFixedPoint(fn, normArgs, key)
  }

  // A result already known for the call: finished, the approximation of a call in progress, or one
  // computed from approximations that still hold.
  private lookup(key: string): Val | undefined {
    const caller = this.activeStack[this.activeStack.length - 1]
    const local = this.localCache.get(key)
    if (local) {
      if (caller) caller.usesLocal = true
      return local
    }
    if (this.sharesBaseCache) {
      const shared = this.base.cache.get(key)
      if (shared) return shared
    }
    const active = this.active.get(key)
    if (active) {
      this.readActive(active.index)
      if (caller && active.usesLocal) caller.usesLocal = true
      return active.approx
    }
    const memoized = this.memo.get(key)
    if (memoized && this.activeStack[memoized.owner]?.pass === memoized.pass) {
      for (const index of memoized.reads) this.readActive(index)
      if (caller && memoized.usesLocal) caller.usesLocal = true
      return memoized.val
    }
    return undefined
  }

  private readActive(index: number): void {
    this.activeStack[index]!.revisited = true
    const caller = this.activeStack[this.activeStack.length - 1]
    if (caller && caller.index !== index) caller.reads.add(index)
  }

  private runFunctionFixedPoint(fn: FunctionItem, args: Val[], key: string): Val {
    const myIndex = this.activeStack.length
    const entry: ActiveCall = {
      key,
      index: myIndex,
      approx: this.members.get(key) ?? BOTTOM,
      revisited: false,
      reads: new Set(),
      usesLocal: this.isLocalFunction(fn.name),
      pass: 0,
      iteration: 0,
      unstable: false,
    }
    this.active.set(key, entry)
    this.activeStack.push(entry)
    try {
      let converged = false
      for (let iter = 0; iter < FUNCTION_PASSES; iter++) {
        entry.revisited = false
        entry.unstable = false
        entry.iteration = iter
        entry.pass = ++this.passes
        const ctx: ExecCtx = { returned: BOTTOM, breaks: [], loopScopes: 0 }
        const env = new Map<string, Val>()
        for (let i = 0; i < fn.parameters.length; i++) env.set(fn.parameters[i]!.name, args[i]!)
        const res = this.execBlock(fn.body, env, ctx)
        let next = ctx.returned
        if (res.env && res.value.kind !== 'bottom') next = this.join(next, res.value)
        // Narrow scalar_integer_from_text's returned Value payload to the exact bit width it enforces.
        if (
          fn.name === 'scalar_integer_from_text' &&
          next.kind === 'enum' &&
          next.name === 'Int8Value'
        ) {
          const bitsArg = args[1]
          if (bitsArg?.kind === 'int' && bitsArg.values?.size === 1) {
            const bits = Number([...bitsArg.values][0]!)
            const v = next.variants.get('Value')
            if (v && (bits === 16 || bits === 32 || bits === 64)) {
              const range =
                bits === 16
                  ? intRange(-32768n, 32767n)
                  : bits === 32
                    ? intRange(-2147483648n, 2147483647n)
                    : intRange(-9223372036854775808n, 9223372036854775807n)
              const variants = new Map(next.variants)
              variants.set('Value', range)
              next = { kind: 'enum', name: 'Int8Value', variants }
            }
          }
        }
        const prev = entry.approx
        const outer = Math.min(...entry.reads)
        if (outer < myIndex) {
          // Inside a cycle through an enclosing call this takes one pass per pass of the cycle's
          // outermost call, which passes again while an approximation read inside it still grows;
          // its last pass then finds every approximation of the cycle holding.
          const root = this.activeStack[outer]!
          const joined = this.join(prev, next, root.iteration >= 3)
          entry.approx = joined
          if (entry.revisited && !this.equal(prev, joined)) {
            this.members.set(key, joined)
            root.unstable = true
          }
          // A cycle this call closes inside the larger one still grew, so the larger one passes
          // again.
          if (entry.unstable) root.unstable = true
          converged = true
          break
        }
        const joined = this.join(prev, next, iter >= 3)
        entry.approx = joined
        if (!entry.unstable && (!entry.revisited || (iter > 0 && this.equal(prev, joined)))) {
          converged = true
          break
        }
      }
      if (!converged) entry.approx = this.topForType(fn.returnType)
      const caller = this.activeStack[myIndex - 1]
      if (caller) {
        if (entry.usesLocal) caller.usesLocal = true
        for (const index of entry.reads) if (index !== caller.index) caller.reads.add(index)
      }
      if (entry.reads.size === 0) {
        if (entry.usesLocal) this.localCache.set(key, entry.approx)
        else if (this.sharesBaseCache) this.base.cache.set(key, entry.approx)
        else this.localCache.set(key, entry.approx)
      } else {
        const owner = Math.max(...entry.reads)
        this.memo.set(key, {
          val: entry.approx,
          reads: [...entry.reads],
          usesLocal: entry.usesLocal,
          owner,
          pass: this.activeStack[owner]!.pass,
        })
      }
      return entry.approx
    } finally {
      this.activeStack.pop()
      this.active.delete(key)
      if (this.activeStack.length === 0) {
        this.memo.clear()
        this.members.clear()
      }
    }
  }

  private execBlock(
    stmts: readonly Stmt[],
    startEnv: Map<string, Val>,
    ctx: ExecCtx,
    bindings?: ReadonlyMap<string, Val>,
  ): { env: Map<string, Val> | null; value: Val } {
    let env: Map<string, Val> | null = this.cloneEnv(startEnv)
    const scope: Scope = new Map()
    for (const [name, bound] of bindings ?? []) {
      scope.set(name, startEnv.get(name))
      env.set(name, bound)
    }
    this.scopes.push(scope)
    try {
      let value: Val = OPAQUE
      for (let i = 0; i < stmts.length; i++) {
        if (!env) return { env: null, value: BOTTOM }
        const stmt = stmts[i]!
        if (stmt.kind === 'local') {
          const res = this.evalExpr(stmt.initializer, env, ctx)
          env = res.env
          if (!env) return { env: null, value: BOTTOM }
          let v = res.value
          if (v.kind === 'opaque' && stmt.type) {
            const t = this.topForType(stmt.type)
            if (t.kind !== 'opaque') v = t
          }
          if (!scope.has(stmt.binding.name))
            scope.set(stmt.binding.name, env.get(stmt.binding.name))
          env.set(stmt.binding.name, v)
          value = OPAQUE
        } else {
          const res = this.evalExpr(stmt.value, env, ctx)
          env = res.env
          value = stmt.semicolon ? OPAQUE : res.value
        }
      }
      if (env) this.leaveScope(env, scope)
      return { env, value }
    } finally {
      this.scopes.pop()
    }
  }

  // A name a block declared names again what it named before the block.
  private leaveScope(env: Map<string, Val>, scope: Scope): void {
    for (const [name, outer] of scope) {
      if (outer === undefined) env.delete(name)
      else env.set(name, outer)
    }
  }

  private evalExpr(
    expr: Expr,
    env: Map<string, Val>,
    ctx: ExecCtx,
  ): { env: Map<string, Val> | null; value: Val } {
    switch (expr.kind) {
      case 'integer':
        return { env, value: intOf(BigInt(expr.digits)) }
      case 'boolean':
        return { env, value: expr.state ? BOOL_TRUE : BOOL_FALSE }
      case 'float':
      case 'string':
      case 'character':
        return { env, value: OPAQUE }
      case 'parenthesized':
        return this.evalExpr(expr.inner, env, ctx)
      case 'borrow':
        return this.evalExpr(expr.value, env, ctx)
      case 'array': {
        let cur: Map<string, Val> | null = env
        let elem: Val = BOTTOM
        for (const el of expr.elements) {
          if (!cur) return { env: null, value: BOTTOM }
          const r = this.evalExpr(el, cur, ctx)
          cur = r.env
          elem = this.join(elem, r.value)
        }
        return { env: cur, value: { kind: 'vec', elem } }
      }
      case 'path': {
        if (expr.segments.length === 1) {
          const name = expr.segments[0]!
          if (env.has(name)) return { env, value: env.get(name)! }
          const constant = this.getConstant(name)
          if (constant) return { env, value: constant }
          return { env, value: OPAQUE }
        }
        if (expr.segments.length >= 2) {
          const enumName = expr.segments[expr.segments.length - 2]!
          const variantName = expr.segments[expr.segments.length - 1]!
          if (this.getEnum(enumName)) {
            return {
              env,
              value: { kind: 'enum', name: enumName, variants: new Map([[variantName, OPAQUE]]) },
            }
          }
          const constant = this.getConstant(variantName)
          if (constant) return { env, value: constant }
        }
        return { env, value: OPAQUE }
      }
      case 'unary': {
        const r = this.evalExpr(expr.value, env, ctx)
        if (!r.env) return r
        if (expr.operator === 'negate' && r.value.kind === 'int') {
          if (r.value.values === null) {
            return {
              env: r.env,
              value: {
                kind: 'int',
                values: null,
                min: r.value.max !== null ? -r.value.max : null,
                max: r.value.min !== null ? -r.value.min : null,
              },
            }
          }
          return {
            env: r.env,
            value: {
              kind: 'int',
              values: new Set([...r.value.values].map((x) => -x)),
              min: r.value.max !== null ? -r.value.max : null,
              max: r.value.min !== null ? -r.value.min : null,
            },
          }
        }
        if (expr.operator === 'not' && r.value.kind === 'bool') {
          return {
            env: r.env,
            value: { kind: 'bool', canTrue: r.value.canFalse, canFalse: r.value.canTrue },
          }
        }
        return { env: r.env, value: OPAQUE }
      }
      case 'cast': {
        const r = this.evalExpr(expr.value, env, ctx)
        if (!r.env) return r
        if (expr.targetType.kind === 'path') {
          const target = expr.targetType.segments[expr.targetType.segments.length - 1]!
          const bounds = intBoundsForType(target)
          if (isIntTypeName(target)) {
            if (r.value.kind === 'int') {
              // Preserve exact values/bounds if they fit within target type (no wrapping).
              if (
                bounds &&
                r.value.min !== null &&
                r.value.max !== null &&
                r.value.min >= bounds[0] &&
                r.value.max <= bounds[1]
              ) {
                return { env: r.env, value: r.value }
              }
              return { env: r.env, value: bounds ? intRange(bounds[0], bounds[1]) : INT_ANY }
            }
            return { env: r.env, value: bounds ? intRange(bounds[0], bounds[1]) : INT_ANY }
          }
        }
        return { env: r.env, value: OPAQUE }
      }
      case 'index-from-signed':
      case 'float-from-text':
      case 'character-from-codepoint': {
        const r1 = this.evalExpr(expr.value, env, ctx)
        if (!r1.env) return r1
        const r2 = this.evalExpr(expr.fallback, r1.env, ctx)
        return { env: r2.env, value: expr.kind === 'index-from-signed' ? INT_ANY : OPAQUE }
      }
      case 'float-bits': {
        const r = this.evalExpr(expr.value, env, ctx)
        return { env: r.env, value: expr.operation.startsWith('encode') ? INT_ANY : OPAQUE }
      }
      case 'field': {
        const r = this.evalExpr(expr.base, env, ctx)
        if (!r.env) return r
        if (r.value.kind === 'struct') {
          const fv = r.value.fields.get(expr.member)
          if (fv) return { env: r.env, value: fv }
          const st = this.getStruct(r.value.name)
          const f = st?.fields.find((x) => x.name === expr.member)
          return { env: r.env, value: f ? this.topForType(f.type) : OPAQUE }
        }
        return { env: r.env, value: OPAQUE }
      }
      case 'index': {
        const r1 = this.evalExpr(expr.base, env, ctx)
        if (!r1.env) return r1
        const r2 = this.evalExpr(expr.index, r1.env, ctx)
        if (!r2.env) return r2
        if (r1.value.kind === 'vec') {
          return { env: r2.env, value: r1.value.elem.kind === 'bottom' ? OPAQUE : r1.value.elem }
        }
        return { env: r2.env, value: OPAQUE }
      }
      case 'struct-literal': {
        const name = expr.path[expr.path.length - 1]!
        let cur: Map<string, Val> | null = env
        const fields = new Map<string, Val>()
        for (const f of expr.fields) {
          if (!cur) return { env: null, value: BOTTOM }
          const r = this.evalExpr(f.value, cur, ctx)
          cur = r.env
          fields.set(f.name, r.value)
        }
        return { env: cur, value: { kind: 'struct', name, fields } }
      }
      case 'assign': {
        const r = this.evalExpr(expr.right, env, ctx)
        if (!r.env) return r
        this.assignPlace(expr.left, r.value, r.env)
        return { env: r.env, value: OPAQUE }
      }
      case 'binary': {
        if (expr.operator.endsWith('-assign')) {
          const r1 = this.evalExpr(expr.left, env, ctx)
          if (!r1.env) return r1
          const r2 = this.evalExpr(expr.right, r1.env, ctx)
          if (!r2.env) return r2
          const op = expr.operator.slice(0, -'-assign'.length)
          this.assignPlace(expr.left, this.evalBinaryOp(op, r1.value, r2.value), r2.env)
          return { env: r2.env, value: OPAQUE }
        }
        if (expr.operator === 'and' || expr.operator === 'or') {
          const cond = this.evalCondition(expr, env, ctx)
          return { env: this.joinEnvs(cond.trueEnv, cond.falseEnv), value: cond.bool }
        }
        const r1 = this.evalExpr(expr.left, env, ctx)
        if (!r1.env) return r1
        const r2 = this.evalExpr(expr.right, r1.env, ctx)
        if (!r2.env) return r2
        return { env: r2.env, value: this.evalBinaryOp(expr.operator, r1.value, r2.value) }
      }
      case 'method-call': {
        const rRecv = this.evalExpr(expr.receiver, env, ctx)
        if (!rRecv.env) return rRecv
        let cur: Map<string, Val> | null = rRecv.env
        const argVals: Val[] = []
        for (const a of expr.arguments) {
          if (!cur) return { env: null, value: BOTTOM }
          const ra = this.evalExpr(a, cur, ctx)
          cur = ra.env
          argVals.push(ra.value)
        }
        if (!cur) return { env: null, value: BOTTOM }
        if (expr.method === 'clone') return { env: cur, value: rRecv.value }
        if (!NON_MUTATING_METHODS.has(expr.method)) {
          const receiver = rRecv.value
          // A receiver without a value comes only from a call that does not return, so nothing
          // after it runs.
          if (receiver.kind !== 'bottom' && receiver.kind !== 'opaque') {
            const changed: Val =
              receiver.kind === 'vec' && expr.method === 'push' && argVals.length === 1
                ? { kind: 'vec', elem: this.join(receiver.elem, argVals[0]!) }
                : receiver.kind === 'text'
                  ? { kind: 'text', fact: 'any' }
                  : OPAQUE
            this.assignPlace(expr.receiver, changed, cur)
          }
          return { env: cur, value: OPAQUE }
        }
        if (expr.method === 'len') return { env: cur, value: INT_ANY }
        if (expr.method === 'is_empty') return { env: cur, value: BOOL_ANY }
        return { env: cur, value: OPAQUE }
      }
      case 'call': {
        let cur: Map<string, Val> | null = env
        const argVals: Val[] = []
        for (const a of expr.arguments) {
          if (!cur) return { env: null, value: BOTTOM }
          const ra = this.evalExpr(a, cur, ctx)
          cur = ra.env
          argVals.push(ra.value)
        }
        if (!cur) return { env: null, value: BOTTOM }
        if (expr.callee.kind === 'path') {
          const segs = expr.callee.segments
          if (segs.length >= 2) {
            const head = segs[segs.length - 2]!
            const tail = segs[segs.length - 1]!
            if (this.getEnum(head)) {
              const payload = argVals.length === 1 ? argVals[0]! : OPAQUE
              return {
                env: cur,
                value: { kind: 'enum', name: head, variants: new Map([[tail, payload]]) },
              }
            }
            if (head === 'Vec' && tail === 'new') {
              return { env: cur, value: { kind: 'vec', elem: BOTTOM } }
            }
            if (head === 'String') return { env: cur, value: OPAQUE }
          }
          const fnName = segs[segs.length - 1]!
          if (this.getFunction(fnName)) {
            return { env: cur, value: this.analyzeFunction(fnName, argVals) }
          }
        }
        return { env: cur, value: OPAQUE }
      }
      case 'return': {
        const r = this.evalExpr(expr.value, env, ctx)
        if (r.env) ctx.returned = this.join(ctx.returned, r.value)
        return { env: null, value: BOTTOM }
      }
      case 'break': {
        const left = this.cloneEnv(env)
        for (let depth = this.scopes.length - 1; depth >= ctx.loopScopes; depth--) {
          this.leaveScope(left, this.scopes[depth]!)
        }
        ctx.breaks.push(left)
        return { env: null, value: BOTTOM }
      }
      case 'if-let': {
        const src = this.evalExpr(expr.source, env, ctx)
        if (!src.env) return { env: null, value: BOTTOM }
        const place = this.unwrapPlace(expr.source)
        const ev = src.value
        let canMatch = true
        let canMiss = true
        let matchedPayload: Val = OPAQUE
        let missedVal: Val = ev

        if (ev.kind === 'enum' && ev.name === expr.enumName) {
          const payload = ev.variants.get(expr.variant)
          canMatch = payload !== undefined
          matchedPayload = payload ?? BOTTOM
          const rest = new Map(ev.variants)
          rest.delete(expr.variant)
          canMiss = rest.size > 0
          missedVal = { kind: 'enum', name: ev.name, variants: rest }
        } else {
          const en = this.getEnum(expr.enumName)
          const vDef = en?.variants.find((v) => v.name === expr.variant)
          matchedPayload = vDef?.payload ? this.topForType(vDef.payload) : OPAQUE
        }

        let thenOut: { env: Map<string, Val> | null; value: Val } = { env: null, value: BOTTOM }
        if (canMatch) {
          const thenEnv = this.cloneEnv(src.env)
          if (place) {
            this.writePlace(
              place,
              {
                kind: 'enum',
                name: expr.enumName,
                variants: new Map([[expr.variant, matchedPayload]]),
              },
              thenEnv,
            )
          }
          thenOut = this.execBlock(
            expr.body,
            thenEnv,
            ctx,
            expr.payloadBinding ? new Map([[expr.payloadBinding, matchedPayload]]) : undefined,
          )
        }
        let elseEnv: Map<string, Val> | null = null
        if (canMiss) {
          elseEnv = this.cloneEnv(src.env)
          if (place && missedVal.kind === 'enum') this.writePlace(place, missedVal, elseEnv)
        }
        return { env: this.joinEnvs(thenOut.env, elseEnv), value: OPAQUE }
      }
      case 'if': {
        const cond = this.evalCondition(expr.condition, env, ctx)
        let thenOut: { env: Map<string, Val> | null; value: Val } = { env: null, value: BOTTOM }
        let elseOut: { env: Map<string, Val> | null; value: Val } = { env: null, value: BOTTOM }
        if (cond.bool.canTrue && cond.trueEnv) {
          thenOut = this.execBlock(expr.body, cond.trueEnv, ctx)
        }
        if (cond.bool.canFalse && cond.falseEnv) {
          elseOut = expr.elseBody
            ? this.execBlock(expr.elseBody, cond.falseEnv, ctx)
            : { env: cond.falseEnv, value: OPAQUE }
        }
        return {
          env: this.joinEnvs(thenOut.env, elseOut.env),
          value: this.join(
            thenOut.env ? thenOut.value : BOTTOM,
            elseOut.env ? elseOut.value : BOTTOM,
          ),
        }
      }
      case 'while': {
        let loopEnv = this.cloneEnv(env)
        const savedBreaks = ctx.breaks
        const savedLoopScopes = ctx.loopScopes
        const loopBreaks: Map<string, Val>[] = []
        ctx.breaks = loopBreaks
        ctx.loopScopes = this.scopes.length
        let exitEnv: Map<string, Val> | null = null
        try {
          for (let iter = 0; ; iter++) {
            const cond = this.evalCondition(expr.condition, loopEnv, ctx)
            if (cond.bool.canFalse && cond.falseEnv) {
              exitEnv = this.joinEnvs(exitEnv, cond.falseEnv)
            }
            if (!cond.bool.canTrue || !cond.trueEnv) break
            const bodyOut = this.execBlock(expr.body, cond.trueEnv, ctx)
            if (!bodyOut.env) break
            let nextEnv = this.joinEnvs(loopEnv, bodyOut.env, iter >= 2)!
            if (this.envsEqual(loopEnv, nextEnv)) break
            // Past the bound every variable still changing takes the top value, which no pass
            // changes, so passes continue to the fixed point and stop.
            if (iter >= LOOP_PASSES) {
              const widened = new Map<string, Val>()
              for (const [k, v] of nextEnv) {
                const before = loopEnv.get(k)
                widened.set(k, before && this.equal(before, v) ? v : OPAQUE)
              }
              nextEnv = widened
            }
            loopEnv = nextEnv
          }
        } finally {
          ctx.breaks = savedBreaks
          ctx.loopScopes = savedLoopScopes
        }
        for (const b of loopBreaks) exitEnv = this.joinEnvs(exitEnv, b)
        return { env: exitEnv, value: OPAQUE }
      }
    }
  }

  private unwrapPlace(expr: Expr): Expr | null {
    if (expr.kind === 'parenthesized') return this.unwrapPlace(expr.inner)
    if (expr.kind === 'borrow') return this.unwrapPlace(expr.value)
    if (expr.kind === 'method-call' && expr.method === 'clone' && expr.arguments.length === 0) {
      return this.unwrapPlace(expr.receiver)
    }
    if (expr.kind === 'path' && expr.segments.length === 1) return expr
    if (expr.kind === 'field' && this.unwrapPlace(expr.base)) return expr
    return null
  }

  // Narrows what a condition proved about a local or one of its fields; a place it cannot follow
  // keeps its value, which still holds.
  private writePlace(place: Expr, value: Val, env: Map<string, Val>): void {
    if (place.kind === 'path' && place.segments.length === 1) {
      if (env.has(place.segments[0]!)) env.set(place.segments[0]!, value)
      return
    }
    if (place.kind === 'field') {
      const base = this.readPlace(place.base, env)
      if (base && base.kind === 'struct') {
        const fields = new Map(base.fields)
        fields.set(place.member, value)
        this.writePlace(place.base, { kind: 'struct', name: base.name, fields }, env)
      }
    }
  }

  // Stores a value through a place. A local or a field is replaced. A vector element is any one of
  // its elements, so the value joins the one value standing for all of them. A place this cannot
  // follow leaves its local holding any value.
  private assignPlace(place: Expr, value: Val, env: Map<string, Val>): void {
    switch (place.kind) {
      case 'parenthesized':
        return this.assignPlace(place.inner, value, env)
      case 'borrow':
        return this.assignPlace(place.value, value, env)
      case 'path':
        if (place.segments.length === 1) {
          env.set(place.segments[0]!, value)
          return
        }
        break
      case 'field': {
        const base = this.readPlace(place.base, env)
        if (base?.kind === 'struct') {
          const fields = new Map(base.fields)
          fields.set(place.member, value)
          return this.assignPlace(place.base, { kind: 'struct', name: base.name, fields }, env)
        }
        // A field of any value, or of a value that never exists, reads as any value whatever it
        // holds.
        if (base?.kind === 'opaque' || base?.kind === 'bottom') return
        break
      }
      case 'index': {
        const base = this.readPlace(place.base, env)
        if (base?.kind === 'vec') {
          return this.assignPlace(
            place.base,
            { kind: 'vec', elem: this.join(base.elem, value) },
            env,
          )
        }
        if (base?.kind === 'opaque' || base?.kind === 'bottom') return
        break
      }
      default:
        // A temporary, such as a call's result, is no local's storage.
        return
    }
    const root = this.placeRoot(place)
    if (root !== null && env.has(root)) env.set(root, OPAQUE)
  }

  private placeRoot(place: Expr): string | null {
    switch (place.kind) {
      case 'path':
        return place.segments.length === 1 ? place.segments[0]! : null
      case 'parenthesized':
        return this.placeRoot(place.inner)
      case 'borrow':
        return this.placeRoot(place.value)
      case 'field':
      case 'index':
        return this.placeRoot(place.base)
      default:
        return null
    }
  }

  private readPlace(place: Expr, env: Map<string, Val>): Val | null {
    if (place.kind === 'path' && place.segments.length === 1) {
      return env.get(place.segments[0]!) ?? null
    }
    if (place.kind === 'parenthesized') return this.readPlace(place.inner, env)
    if (place.kind === 'field') {
      const base = this.readPlace(place.base, env)
      if (base && base.kind === 'struct') return base.fields.get(place.member) ?? null
      if (base?.kind === 'opaque') return OPAQUE
    }
    if (place.kind === 'index') {
      const base = this.readPlace(place.base, env)
      if (base?.kind === 'vec') return base.elem
      if (base?.kind === 'opaque') return OPAQUE
    }
    return null
  }

  private evalCondition(
    expr: Expr,
    env: Map<string, Val>,
    ctx: ExecCtx,
  ): {
    bool: { kind: 'bool'; canTrue: boolean; canFalse: boolean }
    trueEnv: Map<string, Val> | null
    falseEnv: Map<string, Val> | null
  } {
    if (expr.kind === 'parenthesized') return this.evalCondition(expr.inner, env, ctx)
    if (expr.kind === 'unary' && expr.operator === 'not') {
      const inner = this.evalCondition(expr.value, env, ctx)
      return {
        bool: { kind: 'bool', canTrue: inner.bool.canFalse, canFalse: inner.bool.canTrue },
        trueEnv: inner.falseEnv,
        falseEnv: inner.trueEnv,
      }
    }
    if (expr.kind === 'binary' && expr.operator === 'and') {
      const left = this.evalCondition(expr.left, env, ctx)
      if (!left.bool.canTrue || !left.trueEnv) {
        return { bool: BOOL_FALSE, trueEnv: null, falseEnv: left.falseEnv }
      }
      const right = this.evalCondition(expr.right, left.trueEnv, ctx)
      const canTrue = right.bool.canTrue
      const canFalse = left.bool.canFalse || right.bool.canFalse
      return {
        bool: { kind: 'bool', canTrue, canFalse },
        trueEnv: canTrue ? right.trueEnv : null,
        falseEnv: canFalse ? this.joinEnvs(left.falseEnv, right.falseEnv) : null,
      }
    }
    if (expr.kind === 'binary' && expr.operator === 'or') {
      const left = this.evalCondition(expr.left, env, ctx)
      if (!left.bool.canFalse || !left.falseEnv) {
        return { bool: BOOL_TRUE, trueEnv: left.trueEnv, falseEnv: null }
      }
      const right = this.evalCondition(expr.right, left.falseEnv, ctx)
      const canTrue = left.bool.canTrue || right.bool.canTrue
      const canFalse = right.bool.canFalse
      return {
        bool: { kind: 'bool', canTrue, canFalse },
        trueEnv: canTrue ? this.joinEnvs(left.trueEnv, right.trueEnv) : null,
        falseEnv: canFalse ? right.falseEnv : null,
      }
    }
    if (expr.kind === 'binary' && (expr.operator === 'equal' || expr.operator === 'not-equal')) {
      const litBool = (e: Expr): boolean | null =>
        e.kind === 'boolean' ? e.state : e.kind === 'parenthesized' ? litBool(e.inner) : null
      const rb = litBool(expr.right)
      const lb = litBool(expr.left)
      if (rb !== null || lb !== null) {
        const innerExpr = rb !== null ? expr.left : expr.right
        const target = rb !== null ? rb : lb!
        const invert = expr.operator === 'equal' ? !target : target
        const inner = this.evalCondition(innerExpr, env, ctx)
        if (!invert) return inner
        return {
          bool: { kind: 'bool', canTrue: inner.bool.canFalse, canFalse: inner.bool.canTrue },
          trueEnv: inner.falseEnv,
          falseEnv: inner.trueEnv,
        }
      }
      const r1 = this.evalExpr(expr.left, env, ctx)
      if (!r1.env) {
        return {
          bool: { kind: 'bool', canTrue: false, canFalse: false },
          trueEnv: null,
          falseEnv: null,
        }
      }
      const r2 = this.evalExpr(expr.right, r1.env, ctx)
      if (!r2.env) {
        return {
          bool: { kind: 'bool', canTrue: false, canFalse: false },
          trueEnv: null,
          falseEnv: null,
        }
      }
      const eq = this.evalEquality(r1.value, r2.value)
      const bool =
        expr.operator === 'equal'
          ? eq
          : { kind: 'bool' as const, canTrue: eq.canFalse, canFalse: eq.canTrue }
      const trueEnv = bool.canTrue ? this.cloneEnv(r2.env) : null
      const falseEnv = bool.canFalse ? this.cloneEnv(r2.env) : null
      const refineEq = (
        rawPlace: Expr,
        val: Val,
        other: Val,
        targetEnv: Map<string, Val> | null,
        isEqual: boolean,
      ) => {
        if (!targetEnv) return
        const place = this.unwrapPlace(rawPlace)
        if (!place) return
        if (
          val.kind === 'enum' &&
          other.kind === 'enum' &&
          val.name === other.name &&
          other.variants.size === 1
        ) {
          const [vName, otherPayload] = [...other.variants.entries()][0]!
          const vDef = this.getEnum(val.name)?.variants.find((v) => v.name === vName)
          if (isEqual) {
            const payload = val.variants.get(vName)
            if (payload !== undefined) {
              const narrowedPayload = vDef?.payload ? otherPayload : payload
              this.writePlace(
                place,
                { kind: 'enum', name: val.name, variants: new Map([[vName, narrowedPayload]]) },
                targetEnv,
              )
            }
          } else if (!vDef?.payload) {
            const rest = new Map(val.variants)
            rest.delete(vName)
            this.writePlace(place, { kind: 'enum', name: val.name, variants: rest }, targetEnv)
          } else {
            // Variant has a payload (e.g. BoolValue::Value(false)): refine payload if singleton bool/int.
            const curPayload = val.variants.get(vName)
            if (
              curPayload?.kind === 'bool' &&
              otherPayload.kind === 'bool' &&
              otherPayload.canTrue !== otherPayload.canFalse
            ) {
              const rest = new Map(val.variants)
              const remaining = otherPayload.canTrue
                ? { kind: 'bool' as const, canTrue: false, canFalse: curPayload.canFalse }
                : { kind: 'bool' as const, canTrue: curPayload.canTrue, canFalse: false }
              if (!remaining.canTrue && !remaining.canFalse) rest.delete(vName)
              else rest.set(vName, remaining)
              this.writePlace(place, { kind: 'enum', name: val.name, variants: rest }, targetEnv)
            }
          }
        } else if (val.kind === 'int' && other.kind === 'int' && other.values?.size === 1) {
          const [k] = other.values
          if (isEqual) this.writePlace(place, intOf(k!), targetEnv)
          else if (val.values) {
            const rest = new Set(val.values)
            rest.delete(k!)
            this.writePlace(
              place,
              { kind: 'int', values: rest, min: val.min, max: val.max },
              targetEnv,
            )
          }
        } else if (
          val.kind === 'bool' &&
          other.kind === 'bool' &&
          other.canTrue !== other.canFalse
        ) {
          const target = isEqual ? other.canTrue : !other.canTrue
          this.writePlace(place, target ? BOOL_TRUE : BOOL_FALSE, targetEnv)
        }
      }
      const eqOnTrue = expr.operator === 'equal'
      refineEq(expr.left, r1.value, r2.value, trueEnv, eqOnTrue)
      refineEq(expr.right, r2.value, r1.value, trueEnv, eqOnTrue)
      refineEq(expr.left, r1.value, r2.value, falseEnv, !eqOnTrue)
      refineEq(expr.right, r2.value, r1.value, falseEnv, !eqOnTrue)
      return { bool, trueEnv, falseEnv }
    }

    // General single-argument enum predicate refinement (e.g. case_guard_stops, case_guard_takes).
    if (expr.kind === 'call' && expr.callee.kind === 'path' && expr.arguments.length === 1) {
      const fnName = expr.callee.segments[expr.callee.segments.length - 1]!
      const place = this.unwrapPlace(expr.arguments[0]!)
      if (place && this.getFunction(fnName)) {
        const argVal = this.readPlace(place, env)
        if (argVal && argVal.kind === 'enum' && argVal.variants.size > 0) {
          const trueVariants = new Map<string, Val>()
          const falseVariants = new Map<string, Val>()
          for (const [vName, payload] of argVal.variants) {
            const single: Val = {
              kind: 'enum',
              name: argVal.name,
              variants: new Map([[vName, payload]]),
            }
            const res = this.analyzeFunction(fnName, [single])
            const b = res.kind === 'bool' ? res : BOOL_ANY
            if (b.canTrue) trueVariants.set(vName, payload)
            if (b.canFalse) falseVariants.set(vName, payload)
          }
          const canTrue = trueVariants.size > 0
          const canFalse = falseVariants.size > 0
          const trueEnv = canTrue ? this.cloneEnv(env) : null
          const falseEnv = canFalse ? this.cloneEnv(env) : null
          if (trueEnv) {
            this.writePlace(
              place,
              { kind: 'enum', name: argVal.name, variants: trueVariants },
              trueEnv,
            )
          }
          if (falseEnv) {
            this.writePlace(
              place,
              { kind: 'enum', name: argVal.name, variants: falseVariants },
              falseEnv,
            )
          }
          return { bool: { kind: 'bool', canTrue, canFalse }, trueEnv, falseEnv }
        }
      }
    }

    const r = this.evalExpr(expr, env, ctx)
    if (!r.env) {
      return {
        bool: { kind: 'bool', canTrue: false, canFalse: false },
        trueEnv: null,
        falseEnv: null,
      }
    }
    const b = r.value.kind === 'bool' ? r.value : BOOL_ANY
    const trueEnv = b.canTrue ? this.cloneEnv(r.env) : null
    const falseEnv = b.canFalse ? this.cloneEnv(r.env) : null
    if (trueEnv) this.writePlace(expr, BOOL_TRUE, trueEnv)
    if (falseEnv) this.writePlace(expr, BOOL_FALSE, falseEnv)
    return { bool: b, trueEnv, falseEnv }
  }

  private evalEquality(a: Val, b: Val): { kind: 'bool'; canTrue: boolean; canFalse: boolean } {
    if (a.kind === 'bool' && b.kind === 'bool') {
      return {
        kind: 'bool',
        canTrue: (a.canTrue && b.canTrue) || (a.canFalse && b.canFalse),
        canFalse: (a.canTrue && b.canFalse) || (a.canFalse && b.canTrue),
      }
    }
    if (a.kind === 'int' && b.kind === 'int') {
      if (a.values && b.values) {
        let canTrue = false
        let canFalse = false
        for (const x of a.values) {
          for (const y of b.values) {
            if (x === y) canTrue = true
            else canFalse = true
          }
        }
        return { kind: 'bool', canTrue, canFalse }
      }
      // Disjoint intervals cannot be equal.
      if (a.max !== null && b.min !== null && a.max < b.min) return BOOL_FALSE
      if (b.max !== null && a.min !== null && b.max < a.min) return BOOL_FALSE
      return BOOL_ANY
    }
    if (a.kind === 'enum' && b.kind === 'enum' && a.name === b.name) {
      let canTrue = false
      let canFalse = false
      const en = this.getEnum(a.name)
      for (const [ak, av] of a.variants) {
        for (const [bk, bv] of b.variants) {
          if (ak === bk) {
            const vDef = en?.variants.find((v) => v.name === ak)
            if (vDef?.payload) {
              const payloadEq = this.evalEquality(av, bv)
              if (payloadEq.canTrue) canTrue = true
              if (payloadEq.canFalse) canFalse = true
            } else {
              canTrue = true
            }
          } else {
            canFalse = true
          }
        }
      }
      return { kind: 'bool', canTrue, canFalse }
    }
    return BOOL_ANY
  }

  private evalBinaryOp(op: string, a: Val, b: Val): Val {
    if (op === 'equal' || op === 'not-equal') {
      const eq = this.evalEquality(a, b)
      return op === 'equal' ? eq : { kind: 'bool', canTrue: eq.canFalse, canFalse: eq.canTrue }
    }
    if (
      op === 'less-than' ||
      op === 'less-or-equal' ||
      op === 'greater-than' ||
      op === 'greater-or-equal'
    ) {
      if (a.kind === 'int' && b.kind === 'int') {
        if (a.values && b.values) {
          let canTrue = false
          let canFalse = false
          for (const x of a.values) {
            for (const y of b.values) {
              const res =
                op === 'less-than'
                  ? x < y
                  : op === 'less-or-equal'
                    ? x <= y
                    : op === 'greater-than'
                      ? x > y
                      : x >= y
              if (res) canTrue = true
              else canFalse = true
            }
          }
          return { kind: 'bool', canTrue, canFalse }
        }
        // Sound interval comparison checks.
        if (op === 'less-than') {
          if (a.max !== null && b.min !== null && a.max < b.min) return BOOL_TRUE
          if (a.min !== null && b.max !== null && a.min >= b.max) return BOOL_FALSE
        } else if (op === 'less-or-equal') {
          if (a.max !== null && b.min !== null && a.max <= b.min) return BOOL_TRUE
          if (a.min !== null && b.max !== null && a.min > b.max) return BOOL_FALSE
        } else if (op === 'greater-than') {
          if (a.min !== null && b.max !== null && a.min > b.max) return BOOL_TRUE
          if (a.max !== null && b.min !== null && a.max <= b.min) return BOOL_FALSE
        } else if (op === 'greater-or-equal') {
          if (a.min !== null && b.max !== null && a.min >= b.max) return BOOL_TRUE
          if (a.max !== null && b.min !== null && a.max < b.min) return BOOL_FALSE
        }
      }
      return BOOL_ANY
    }
    if (
      op === 'add' ||
      op === 'subtract' ||
      op === 'multiply' ||
      op === 'divide' ||
      op === 'remainder'
    ) {
      if (a.kind === 'int' && b.kind === 'int') {
        if (!a.values || !b.values) return INT_ANY
        const out = new Set<bigint>()
        let min: bigint | null = null
        let max: bigint | null = null
        for (const x of a.values) {
          for (const y of b.values) {
            if ((op === 'divide' || op === 'remainder') && y === 0n) continue
            const v =
              op === 'add'
                ? x + y
                : op === 'subtract'
                  ? x - y
                  : op === 'multiply'
                    ? x * y
                    : op === 'divide'
                      ? x / y
                      : x % y
            out.add(v)
            if (min === null || v < min) min = v
            if (max === null || v > max) max = v
            if (out.size > INT_SET_ARITH_CAP) return INT_ANY
          }
        }
        return out.size === 0 ? INT_ANY : { kind: 'int', values: out, min, max }
      }
      return OPAQUE
    }
    return OPAQUE
  }
}

function summarizeVal(val: Val): {
  value: boolean
  null: boolean
  database: boolean
  unsupported: boolean
  sqlCodes: string[]
  openSqlError: boolean
} {
  // Every call of an entry returns, so a result naming no variant is one the analysis could not
  // place, never a proof that the entry has no outcome.
  if (val.kind !== 'enum' || val.variants.size === 0) {
    return {
      value: true,
      null: true,
      database: true,
      unsupported: true,
      sqlCodes: [],
      openSqlError: true,
    }
  }
  const value = val.variants.has('Value') || val.variants.has('True') || val.variants.has('False')
  const isNull = val.variants.has('Null')
  const unsupported = val.variants.has('Unimplemented')
  const nonDatabaseVariants = new Set(['Value', 'True', 'False', 'Null', 'Error', 'Unimplemented'])
  const database = [...val.variants.keys()].some((variant) => !nonDatabaseVariants.has(variant))
  const errPayload = val.variants.get('Error')
  let openSqlError = false
  const codes = new Set<string>()
  if (errPayload) {
    if (errPayload.kind === 'struct' && errPayload.name === 'SqlError') {
      const state = errPayload.fields.get('state')
      if (state && state.kind === 'int' && state.values !== null) {
        for (const v of state.values) {
          if (v === 0n) openSqlError = true
          else codes.add(sqlstateFromU32(Number(v)))
        }
      } else {
        openSqlError = true
      }
    } else {
      openSqlError = true
    }
  }
  return {
    value,
    null: isNull,
    database,
    unsupported,
    sqlCodes: [...codes].sort(),
    openSqlError,
  }
}

function parseOverlayItems(source: string): Item[] {
  const graph = JSON.stringify({
    schemaVersion: 1,
    validate: false,
    inferredTypes: false,
    modules: [{ name: 'checks', dependencies: [], files: [{ path: 'checks.rs', source }] }],
  })
  const parsed = JSON.parse(parseRust(graph, checkRustAsset('check-rust-parser.wasm'))) as {
    items: Item[]
  }
  return parsed.items
}

/** An argument of {@link evaluatorFunctionOutcome}: a value of the parameter's enum. */
export interface EvaluatorFunctionInput {
  /** The text the Value variant holds, by what is known of it. */
  readonly text: EncodedTextFact
  readonly nullable: boolean
}

/**
 * The outcomes of a function of Rust source analyzed beside the evaluator, each parameter given
 * its input where one is given and any value of its type otherwise.
 */
export function evaluatorFunctionOutcome(
  source: string,
  functionName: string,
  inputs: readonly (EvaluatorFunctionInput | undefined)[] = [],
): Omit<ExpressionOutcomeSummary, 'conversion'> {
  const analyzer = new OverlayEvaluatorAnalyzer(getBaseEvaluatorStore(), parseOverlayItems(source))
  const fn = analyzer.getFunction(functionName)
  if (!fn) throw new Error(`The source declares no function ${functionName}`)
  const args = fn.parameters.map((parameter, index) => {
    const input = inputs[index]
    const type = parameter.type
    if (!input || type.kind !== 'path') return analyzer.topForType(type)
    return analyzer.makeValueEnum(type.segments[type.segments.length - 1]!, {
      value: { kind: 'text', fact: input.text },
      null: input.nullable,
    })
  })
  return summarizeVal(analyzer.analyzeFunction(functionName, args))
}

// The SQLSTATE the input of a payload type refuses a value of the type with. A value of any other payload type is one its input reads.
const payloadRefusals: ReadonlyMap<string, string> = new Map([
  ['pg_catalog.date', '22008'],
  ['pg_catalog."timestamp"', '22008'],
  ['pg_catalog.timestamptz', '22008'],
  ['pg_catalog.circle', '22P02'],
])

export interface TextParameterInputFact {
  readonly nullable: boolean
  /** Encoded text format guaranteed by the target's parameter encoder. */
  readonly textFact: EncodedTextFact
  /** Whether the target's parameter encoder can itself fail with ConversionError. */
  readonly canInputConversion: boolean
  /** Whether handing the encoded string to the evaluator can fail with UnsupportedError. */
  readonly canInputUnsupported: boolean
  /** The payload type of a parameter handed over as the evaluator's value, not as text. */
  readonly payload?: string
  /** The SQLSTATE the input refuses a value of the target's type with, where the target alone has one. */
  readonly payloadRefusal?: string
}

export interface BinaryParameterInputFact {
  readonly nullable: boolean
  /** Whether ToSql / format check can fail with ConversionError. */
  readonly canInputConversion: boolean
  /** Whether encode_format mismatch can fail with UnsupportedError. */
  readonly canInputUnsupported: boolean
  /**
   * When true, the Rust encoder produces exact valid PG binary bytes for the parameter's base type,
   * so the base scalar receive function (e.g. int4recv/boolrecv) cannot fail on wire bytes.
   */
  readonly infallibleScalarReceive: boolean
  /**
   * For text-format or UTF-8 binary parameters (e.g. Rust String), the evaluator receive call
   * (e.g. textrecv, varcharrecv, namerecv) and any extra settings args to analyze.
   */
  readonly receiveCallable?: {
    readonly rustName: string
    readonly extraArgs: readonly (
      | number
      | { readonly kind: 'int4' | 'oid'; readonly value: number }
      | { readonly kind: 'setting'; readonly name: SettingName }
    )[]
  }
  /** Described PG type (for array/composite/domain receive analysis when needed). */
  readonly describedType?: DescribedType
  /** The entry checking a domain parameter's value once received, which the input then holds. */
  readonly domainEntry?: { readonly entryName: string; readonly settings: readonly SettingName[] }
}

export interface SupportedExpressionEntry {
  readonly entryName: string
  readonly inputs: readonly { readonly name: string; readonly type: string }[]
  readonly settings: readonly SettingName[]
}

// What a setting read from settings that may lack it can be.
const settingOutcome = (name: SettingName): Val => {
  const { type } = settingParameter(name)
  return type === 'bool' ? BOOL_ANY : type === 'i32' ? INT_ANY : OPAQUE
}

export class ExpressionModuleOutcomeAnalyzer {
  private readonly analyzer: OverlayEvaluatorAnalyzer

  constructor(parts: CheckRustParts) {
    const genRust = [
      ...parts.evaluatorItems.map((item) => printItem(item)),
      ...parts.sharedDeclarations.flatMap((decl) => decl.items.map((item) => printItem(item))),
    ].join('\n\n')
    this.analyzer = new OverlayEvaluatorAnalyzer(
      getBaseEvaluatorStore(),
      parseOverlayItems(genRust),
    )
  }

  /**
   * Derive the exact sound outcome summary for a text-exchanging expression function (TS or Go).
   */
  analyzeTextExpression(options: {
    readonly entry: SupportedExpressionEntry
    readonly bindEntries: readonly SupportedExpressionEntry[]
    readonly parameters: readonly TextParameterInputFact[]
    readonly outputNullness: 'value' | 'nullable' | 'null'
    readonly canOutputDecodeConversion: boolean
  }): ExpressionOutcomeSummary {
    const conversion = parameterTextConversion()
    if (typeof conversion === 'string') return openExpressionOutcome()

    const settingVals = conversion.settings.map(settingOutcome)
    const receivedByInput = new Map<string, Val>()
    let inputConversion = false
    let inputUnsupported = false

    const usedInputs = new Set<string>([
      ...options.bindEntries.flatMap((entry) => entry.inputs.map((i) => i.name)),
      ...options.entry.inputs.map((i) => i.name),
    ])

    for (const inputName of usedInputs) {
      const paramIndex = Number(inputName.slice(1)) - 1
      const param = options.parameters[paramIndex]
      if (!param) return openExpressionOutcome()
      if (param.canInputConversion) inputConversion = true
      if (param.canInputUnsupported) inputUnsupported = true
      if (param.payload !== undefined) {
        // A value the target holds and the type's input refuses is handed over as that failure.
        const refusal = param.payloadRefusal ?? payloadRefusals.get(param.payload)
        receivedByInput.set(
          inputName,
          this.analyzer.makeValueEnum(checkRustValueType(param.payload), {
            value: true,
            null: param.nullable,
            errors: refusal === undefined ? [] : [Number.parseInt(refusal, 36)],
          }),
        )
        continue
      }
      const bytea = this.analyzer.makeValueEnum('ByteaValue', {
        value: { kind: 'text', fact: param.textFact },
        null: param.nullable,
      })
      const textVal = this.analyzer.analyzeFunction(conversion.rustName, [bytea, ...settingVals])
      receivedByInput.set(inputName, textVal)
    }

    const evalEntry = (target: SupportedExpressionEntry) => {
      const args = target.inputs.map((inp) => receivedByInput.get(inp.name) ?? OPAQUE)
      return summarizeVal(
        this.analyzer.analyzeFunction(target.entryName, [
          ...args,
          ...target.settings.map(settingOutcome),
        ]),
      )
    }

    const valSummary = evalEntry(options.entry)
    const bindSummaries = options.bindEntries.map(evalEntry)

    const database = valSummary.database || bindSummaries.some((item) => item.database)
    const unsupported =
      inputUnsupported || valSummary.unsupported || bindSummaries.some((item) => item.unsupported)
    const openSqlError = valSummary.openSqlError || bindSummaries.some((item) => item.openSqlError)
    const sqlCodes = openSqlError
      ? []
      : [
          ...new Set([...valSummary.sqlCodes, ...bindSummaries.flatMap((item) => item.sqlCodes)]),
        ].sort()

    // Output conversion error: decode can throw, or NULL returned for non-null type, or value returned for always-null type.
    const outputNullMismatch =
      (options.outputNullness === 'value' && valSummary.null) ||
      (options.outputNullness === 'null' && valSummary.value)
    const conversionError =
      inputConversion || options.canOutputDecodeConversion || outputNullMismatch

    return {
      value: valSummary.value,
      null: valSummary.null,
      database,
      unsupported,
      conversion: conversionError,
      sqlCodes,
      openSqlError,
    }
  }

  /**
   * Derive the exact sound outcome summary for a binary-exchanging expression function (Rust).
   */
  analyzeBinaryExpression(options: {
    readonly entry: SupportedExpressionEntry
    readonly bindEntries: readonly SupportedExpressionEntry[]
    readonly parameters: readonly BinaryParameterInputFact[]
    readonly outputNullable: boolean
    readonly canOutputDecodeConversion: boolean
  }): ExpressionOutcomeSummary {
    const receivedByInput = new Map<string, Val>()
    let inputConversion = false
    let inputUnsupported = false

    const allInputs = new Map<string, string>()
    for (const inp of [
      ...options.bindEntries.flatMap((entry) => entry.inputs),
      ...options.entry.inputs,
    ]) {
      if (!allInputs.has(inp.name)) allInputs.set(inp.name, inp.type)
    }

    const resolveParamEnumName = (inputName: string): string | null => {
      for (const target of [options.entry, ...options.bindEntries]) {
        const pIdx = target.inputs.findIndex((i) => i.name === inputName)
        if (pIdx < 0) continue
        const fn = this.analyzer.getFunction(target.entryName)
        const pType = fn?.parameters[pIdx]?.type
        if (pType?.kind === 'path') return pType.segments[pType.segments.length - 1]!
      }
      return null
    }

    for (const [inputName] of allInputs) {
      const paramIndex = Number(inputName.slice(1)) - 1
      const param = options.parameters[paramIndex]
      const enumName = resolveParamEnumName(inputName)
      if (!param || !enumName) return openExpressionOutcome()
      if (param.canInputConversion) inputConversion = true
      if (param.canInputUnsupported) inputUnsupported = true

      if (param.infallibleScalarReceive) {
        receivedByInput.set(
          inputName,
          this.analyzer.makeValueEnum(enumName, { value: true, null: param.nullable }),
        )
      } else if (param.receiveCallable) {
        const bytea = this.analyzer.makeValueEnum('ByteaValue', {
          value: { kind: 'text', fact: 'utf8' },
          null: param.nullable,
        })
        const extra = param.receiveCallable.extraArgs.map((arg) =>
          typeof arg === 'number'
            ? intOf(BigInt(arg))
            : arg.kind === 'setting'
              ? // A driver of text in Rust, whose strings are UTF-8, writes no other encoding.
                arg.name === 'client_utf8'
                ? BOOL_TRUE
                : settingOutcome(arg.name)
              : arg.kind === 'int4'
                ? this.analyzer.makeValueEnum('Int4Value', { value: intOf(BigInt(arg.value)) })
                : this.analyzer.makeValueEnum('OidValue', { value: intOf(BigInt(arg.value)) }),
        )
        receivedByInput.set(
          inputName,
          this.analyzer.analyzeFunction(param.receiveCallable.rustName, [bytea, ...extra]),
        )
      } else {
        // Container or complex binary receive (array/composite/range/etc.): analyze base receive if known,
        // or construct a valid value + any SQL errors from binary receive.
        const receiveFn =
          param.describedType && param.describedType.kind === 'base'
            ? builtinTypeIO(param.describedType.name)?.receive
            : undefined
        const callable = receiveFn ? builtinCallable(receiveFn) : undefined
        const fnDef =
          callable?.kind === 'function' ? this.analyzer.getFunction(callable.rustName) : undefined
        // A parameter's receive function is called as the server calls it for a parameter, which
        // checks every byte was read.
        if (
          fnDef &&
          fnDef.parameters.length >= 1 &&
          fnDef.parameters.slice(1).every((parameter) => parameter.name === 'whole')
        ) {
          const bytea = this.analyzer.makeValueEnum('ByteaValue', {
            value: { kind: 'text', fact: 'any' },
            null: param.nullable,
          })
          receivedByInput.set(
            inputName,
            this.analyzer.analyzeFunction(fnDef.name, [
              bytea,
              ...fnDef.parameters.slice(1).map(() => BOOL_TRUE),
            ]),
          )
        } else {
          // Sound fallback for composite/array/range binary receive: valid value payload + open receive error.
          receivedByInput.set(
            inputName,
            this.analyzer.makeValueEnum(enumName, {
              value: true,
              null: param.nullable,
              unknown: true,
              unimplemented: true,
              openError: true,
            }),
          )
        }
      }
      if (param.domainEntry)
        receivedByInput.set(
          inputName,
          this.analyzer.analyzeFunction(param.domainEntry.entryName, [
            receivedByInput.get(inputName) ?? OPAQUE,
            ...param.domainEntry.settings.map(settingOutcome),
          ]),
        )
    }

    const evalEntry = (target: SupportedExpressionEntry) => {
      const args = target.inputs.map((inp) => receivedByInput.get(inp.name) ?? OPAQUE)
      return summarizeVal(
        this.analyzer.analyzeFunction(target.entryName, [
          ...args,
          ...target.settings.map(settingOutcome),
        ]),
      )
    }

    const valSummary = evalEntry(options.entry)
    const bindSummaries = options.bindEntries.map(evalEntry)

    const database = valSummary.database || bindSummaries.some((item) => item.database)
    const unsupported =
      inputUnsupported || valSummary.unsupported || bindSummaries.some((item) => item.unsupported)
    const openSqlError = valSummary.openSqlError || bindSummaries.some((item) => item.openSqlError)
    const sqlCodes = openSqlError
      ? []
      : [
          ...new Set([...valSummary.sqlCodes, ...bindSummaries.flatMap((item) => item.sqlCodes)]),
        ].sort()

    // Output conversion error: FromSql error or WasNull when Rust output type is non-Option.
    const outputNullMismatch = !options.outputNullable && valSummary.null
    const conversionError =
      inputConversion || options.canOutputDecodeConversion || outputNullMismatch

    return {
      value: valSummary.value,
      null: valSummary.null,
      database,
      unsupported,
      conversion: conversionError,
      sqlCodes,
      openSqlError,
    }
  }
}

export function unwrapDomainBaseType(
  oid: number,
  types: ReadonlyMap<number, DescribedType>,
): DescribedType | undefined {
  let current = types.get(oid)
  const seen = new Set<number>()
  while (current && current.kind === 'domain' && !seen.has(current.oid)) {
    seen.add(current.oid)
    current = types.get(current.base)
  }
  return current
}

export function createExpressionModuleOutcomeAnalyzer(
  parts: CheckRustParts,
): ExpressionModuleOutcomeAnalyzer {
  return new ExpressionModuleOutcomeAnalyzer(parts)
}

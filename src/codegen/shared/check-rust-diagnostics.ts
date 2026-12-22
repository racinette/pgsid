import { bool, invoke, int, type Block, type OperandLike, type Value } from './check-rust-block.js'

type Binding = { name: string; type: string }

// The runtime function that keeps a requirement for a value of the kind, where the kind holds a
// value known only to be present, whose content is unknown.
const presentRequirements: Readonly<Record<string, string>> = {
  XmlValue: 'check_xml_requirement',
  TextValue: 'check_text_requirement',
  ByteaValue: 'check_bytea_requirement',
}

// Why a value may be unknown, as the evaluator tracks it: a fixed requirement code, or the i32
// binding that holds the code computed so far.
export type Reason = { kind: 'code'; code: number } | { kind: 'binding'; name: string }

export const codeReason = (code: number): Reason => ({ kind: 'code', code })
export const bindingReason = (name: string): Reason => ({ kind: 'binding', name })

export const reasonOperand = (reason: Reason): OperandLike =>
  reason.kind === 'code' ? int(reason.code) : reason.name

// The value a requirement binding takes from a reason: a code becomes a requirement through the
// runtime, a binding already holds one.
export const requirementValue = (reason: Reason): Value =>
  reason.kind === 'code' ? invoke('check_requirement_code', int(reason.code)) : reason.name

// The binding a requirement is assigned to. Only an enabled tracker declares one, so a code here
// means the caller assigns a requirement the tracker never declared.
export function requirementBinding(reason: Reason): string {
  if (reason.kind === 'code') throw new Error('A requirement code is not an assignable binding')
  return reason.name
}

export class CheckRustDiagnostics {
  private readonly reasons = new Map<string, Reason>()

  constructor(
    readonly enabled: boolean,
    private readonly next: (prefix: string) => string,
    private readonly rustType: (type: string) => string,
    private readonly owned: (value: Binding) => OperandLike,
  ) {}

  private fresh(prefix: string): string {
    return this.next('_' + prefix)
  }

  knownness(value: Binding, block: Block): string {
    const kind = this.rustType(value.type)
    const prefix = kind
      .slice(0, -'Value'.length)
      .replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
      .toLowerCase()
    const name = this.fresh('requirement_nullness')
    block.let(name, invoke(`${prefix}_is_null`, this.owned(value)))
    return name
  }

  reason(value: Binding, block: Block): Reason {
    if (!this.enabled) return codeReason(0)
    const tracked = this.reasons.get(value.name)
    if (tracked !== undefined) return tracked
    const kind = this.rustType(value.type)
    if (
      ![
        'Int2Value',
        'Int4Value',
        'Int8Value',
        'BoolValue',
        'TextValue',
        'Float4Value',
        'Float8Value',
        'XmlValue',
        'ByteaValue',
      ].includes(kind)
    )
      return codeReason(-1)
    const name = this.fresh('untracked_requirement')
    const present = presentRequirements[kind]
    if (present !== undefined) block.let(name, invoke(present, this.owned(value), int(-1)))
    else {
      const nullness = this.knownness(value, block)
      block.let(name, invoke('check_requirement_filter', nullness, int(-1), bool(false)))
    }
    return bindingReason(name)
  }

  set(name: string, reason: Reason): void {
    if (this.enabled) this.reasons.set(name, reason)
  }

  tracks(name: string): boolean {
    return this.enabled && this.reasons.has(name)
  }

  // A binding computed from another alone is unknown for the other's reason, where that is tracked.
  follow(name: string, from: string): void {
    const reason = this.reasons.get(from)
    if (reason !== undefined) this.set(name, reason)
  }

  declared(name: string, block: Block, initial: Reason = codeReason(-1)): Reason {
    if (!this.enabled) return codeReason(0)
    const requirement = this.fresh('requirement')
    block.declare(requirement, 'i32', requirementValue(initial))
    const reason = bindingReason(requirement)
    this.set(name, reason)
    return reason
  }

  reference(name: string): Reason {
    return this.reasons.get(name) ?? codeReason(-1)
  }

  merge(operands: readonly Binding[], block: Block): Reason {
    if (!this.enabled || !operands.length) return codeReason(-1)
    const result = this.fresh('combined_requirement')
    block.declare(result, 'i32', invoke('check_requirement_code', int(0)))
    for (const operand of operands) {
      const reason = this.reason(operand, block)
      block.assign(result, invoke('check_requirement_merge', result, reasonOperand(reason)))
    }
    return bindingReason(result)
  }

  filtered(value: Binding, reason: Reason, block: Block): Reason {
    if (!this.enabled) return codeReason(0)
    const kind = this.rustType(value.type),
      name = this.fresh('filtered_requirement')
    const present = presentRequirements[kind]
    if (present !== undefined)
      block.let(name, invoke(present, this.owned(value), reasonOperand(reason)))
    else {
      const nullness = this.knownness(value, block)
      const partial = kind === 'ArrayValue'
      block.let(
        name,
        invoke('check_requirement_filter', nullness, reasonOperand(reason), bool(partial)),
      )
    }
    return bindingReason(name)
  }

  flow(value: Binding, operands: readonly Binding[], block: Block): void {
    if (!this.enabled || this.reasons.has(value.name)) return
    const merged = this.merge(operands, block)
    this.set(value.name, this.filtered(value, merged, block))
  }

  outcome(name: string, reason: Reason, block: Block): Reason {
    if (!this.enabled) return codeReason(0)
    const filtered = this.fresh('outcome_requirement')
    block.let(filtered, invoke('check_requirement_for_outcome', name, reasonOperand(reason)))
    const result = bindingReason(filtered)
    this.set(name, result)
    return result
  }
}

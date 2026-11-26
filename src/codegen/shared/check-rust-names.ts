import { createHash } from 'node:crypto'

export interface CheckConstraintIdentity {
  schema: string
  kind: 'table' | 'domain'
  owner: string
  constraint: string
  declaredOn?: { schema: string; owner: string }
}

function identityParts(identity: CheckConstraintIdentity): string[] {
  const parts = [identity.schema, identity.kind, identity.owner]
  if (
    identity.declaredOn &&
    (identity.declaredOn.schema !== identity.schema || identity.declaredOn.owner !== identity.owner)
  )
    parts.push('from', identity.declaredOn.schema, identity.declaredOn.owner)
  parts.push(identity.constraint)
  return parts
}

// An evaluator entry and the diagnostic entry beside it, named from the same parts.
export type CheckRustEntryNames = { entry: string; diagnostic: string }

function hashedEntryNames(kind: 'check' | 'value', parts: readonly string[]): CheckRustEntryNames {
  const canonical = JSON.stringify([kind, ...parts])
  const digest = createHash('sha256').update(canonical, 'utf8').digest('hex')
  const suffix = (BigInt(`0x${digest}`) % 36n ** 4n).toString(36).padStart(4, '0')
  const readable = parts.map(
    (part) =>
      part
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, '_')
        .replace(/^_+|_+$/gu, '') || 'unnamed',
  )
  const stem = `evaluate_${kind}_${readable.join('_')}`
  return { entry: `${stem}_h${suffix}`, diagnostic: `${stem}_diagnostic_h${suffix}` }
}

// A CHECK's entries; a check without an identity is the one anonymous evaluator of its source.
export function checkRustEntryNames(identity?: CheckConstraintIdentity): CheckRustEntryNames {
  return identity
    ? hashedEntryNames('check', identityParts(identity))
    : { entry: 'evaluate_check', diagnostic: 'evaluate_check_diagnostic' }
}

export function checkRustEntryName(identity: CheckConstraintIdentity): string {
  return checkRustEntryNames(identity).entry
}

// The entry computing one expression's value; the name parts say which expression it is.
export function checkRustValueEntryName(...parts: readonly string[]): string {
  return hashedEntryNames('value', parts).entry
}

// The CHECK entries a boolean value entry reads its outcome from. Value entries reach the
// evaluator as names, not as the parts they were made from, so the twin is respelled from the name.
export function checkRustValueCheckEntryNames(valueEntryName: string): CheckRustEntryNames {
  const entry = valueEntryName.replace(/^evaluate_value_/u, 'evaluate_check_value_')
  const hashed = /_h[a-z0-9]{4}$/u.test(entry)
  return {
    entry,
    diagnostic: hashed
      ? entry.replace(/(_h[a-z0-9]{4})$/u, '_diagnostic$1')
      : `${entry}_diagnostic`,
  }
}

export function assertUniqueCheckEntryNames(identities: readonly CheckConstraintIdentity[]): void {
  const names = new Map<string, CheckConstraintIdentity>()
  for (const identity of identities) {
    const name = checkRustEntryName(identity)
    const target = name
      .split('_')
      .map((part) => part[0]!.toUpperCase() + part.slice(1))
      .join('')
    const previous = names.get(target)
    if (previous)
      throw new Error(
        `CHECK evaluator name collision: ${name}: ${JSON.stringify(previous)} and ${JSON.stringify(identity)}`,
      )
    names.set(target, identity)
  }
}

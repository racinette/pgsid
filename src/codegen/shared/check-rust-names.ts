import { createHash } from 'node:crypto'

export interface CheckConstraintIdentity {
  schema: string
  // A partition's test of its bound, and a partitioned table's computation of its keys, are named
  // apart from the CHECKs a relation declares and from each other.
  kind: 'table' | 'domain' | 'partition' | 'partition-key'
  owner: string
  constraint: string
  declaredOn?: { schema: string; owner: string }
  // Runtime planning-time constant probe for a CHECK, named apart from the CHECK's verdict entry.
  planning?: true
}

function identityParts(identity: CheckConstraintIdentity): string[] {
  const parts = [identity.schema, identity.kind, identity.owner]
  if (
    identity.declaredOn &&
    (identity.declaredOn.schema !== identity.schema || identity.declaredOn.owner !== identity.owner)
  )
    parts.push('from', identity.declaredOn.schema, identity.declaredOn.owner)
  parts.push(identity.constraint)
  if (identity.planning) parts.push('planning')
  return parts
}

// An evaluator entry and the diagnostic entry beside it, named from the same parts.
export type CheckRustEntryNames = { entry: string; diagnostic: string }

// `spelling` is the kind the names read as. It differs from `kind` only for a boolean value's CHECK
// twin, which is spelled as a check but keeps its value entry's hash, so the two read as a pair.
function hashedEntryNames(
  kind: 'check' | 'value',
  parts: readonly string[],
  spelling: 'check' | 'value' | 'check_value' = kind,
): CheckRustEntryNames {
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
  const stem = `evaluate_${spelling}_${readable.join('_')}`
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

// The entry computing one expression's value, the entry computing the requirement code of the
// settings an unknown value waits on, and the CHECK entries a boolean value keeps its lowering
// under and reads its outcome back from. The name parts say which expression it is.
export type CheckRustValueEntryNames = {
  entryName: string
  requirementEntryName: string
  checkEntryNames: CheckRustEntryNames
}

export function checkRustValueEntryNames(...parts: readonly string[]): CheckRustValueEntryNames {
  const value = hashedEntryNames('value', parts)
  return {
    entryName: value.entry,
    requirementEntryName: value.diagnostic,
    checkEntryNames: hashedEntryNames('value', parts, 'check_value'),
  }
}

export function checkRustValueEntryName(...parts: readonly string[]): string {
  return checkRustValueEntryNames(...parts).entryName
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

import type { DescribedType } from '../../contract-gate.js'

/** The described types the given ones are built from, themselves included. */
export function reachedTypes(
  described: readonly DescribedType[],
  roots: readonly number[],
): DescribedType[] {
  const types = new Map(described.map((type) => [type.oid, type]))
  const reached = new Map<number, DescribedType>()
  const pending = [...roots]
  while (pending.length) {
    const type = types.get(pending.shift()!)
    if (!type || reached.has(type.oid)) continue
    reached.set(type.oid, type)
    if (type.kind === 'domain') pending.push(type.base)
    if (type.kind === 'array') pending.push(type.element)
    if (type.kind === 'composite') pending.push(...type.fields.map((field) => field.type))
    if (type.kind === 'range') pending.push(type.subtype)
    if (type.kind === 'multirange') pending.push(type.range)
  }
  return [...reached.values()]
}

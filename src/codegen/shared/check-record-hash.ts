import { anonymousRecordProfile } from '../../sql-semantics/anonymous-records.js'
import { compositeProfile, compositeFieldType } from '../../sql-semantics/composite-profiles.js'
import { recordFieldHashSupport, recordPhysicalHashSupport } from './check-hash-context.js'
export { recordFieldHashSupport } from './check-hash-context.js'

export interface RecordHashField {
  identity: string
  type: string | null
  signature: string | null
  availability: number
  collation: 'C' | 'deterministic' | 'other' | 'default'
  order: string | null
}
export interface RecordHashLayout {
  identity: string
  fields: RecordHashField[]
}

export function recordHashLayouts(type: string, extended: boolean): RecordHashLayout[] | null {
  const anonymous = anonymousRecordProfile(type)
  if (anonymous)
    return anonymous.map((layout) =>
      layout.namedType
        ? recordHashLayouts(layout.namedType, extended)![0]!
        : {
            identity: layout.identity,
            fields: layout.fields.map((field) => {
              const support = recordFieldHashSupport(field.type, extended)
              return {
                identity: field.unknown ? 'unknown' : field.type,
                type: field.type,
                signature: field.unknown ? null : support.signature,
                availability: field.unknown ? 0 : support.availability,
                collation: field.collation ?? 'default',
                order: field.collationOrder ?? null,
              }
            }),
          },
    )
  const profile = compositeProfile(type),
    definition = profile?.graph.definitions.find((n) => n.identity === profile.identity)
  if (!profile || !definition) return null
  return [
    {
      identity: profile.identity,
      fields: definition.fields.map((field) => {
        const support = recordPhysicalHashSupport(profile, field.type, extended)
        return {
          identity: field.type,
          type: compositeFieldType(profile, field.type),
          signature: support.signature,
          availability: support.availability,
          collation: field.collationByCodePoint
            ? 'C'
            : field.collationIsDefault
              ? 'default'
              : field.collationDeterministic
                ? 'deterministic'
                : 'other',
          order: field.collationOrder ?? null,
        }
      }),
    },
  ]
}

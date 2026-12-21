import {
  makeTextValue,
  type Uuid as UuidPayload,
  type UuidValue,
  uuidFromText,
} from './evaluator/checkruntime/values.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Uuid, uuidOfPayload, uuidPayload } from './uuid.js'

// A uuid is read into the uuid module's value and sent as its text. It is apart from the other
// codecs because the uuid module loads part of the evaluator.
export function decodeUuid(value: string | null): Uuid | null {
  if (value === null) return null
  const read = uuidFromText(makeTextValue(value))
  if (read.kind !== 'Value') throw new Error('The server sent a uuid its input does not read')
  return uuidOfPayload(read.value)
}
export function encodeUuid(value: unknown, name: string): string | null {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Uuid)) return encodeInvalid(name, 'uuid')
  return value.toString()
}
// The evaluator's value of a uuid, which holds its payload as it is, and the uuid of a payload.
export const isUuid = (value: unknown): value is Uuid => value instanceof Uuid
export const wrapUuid = (value: Uuid): UuidValue => ({ kind: 'Value', value: uuidPayload(value) })
export const unwrapUuid = (payload: UuidPayload): Uuid => uuidOfPayload(payload)

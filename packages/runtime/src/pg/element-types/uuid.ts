import { valueElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromUuid } from '../../evaluator/checkruntime/values.js'
import { uuidCmp6t9k } from '../../evaluator/pg_catalog/uuid.js'
import { wrapUuid } from '../../uuid-codec.js'
import { Uuid, uuid } from '../../uuid.js'

const compare = (left: Uuid, right: Uuid): number => {
  const order = uuidCmp6t9k(wrapUuid(left), wrapUuid(right), true)
  if (order.kind !== 'Value') throw new Error('The evaluator left a uuid comparison undecided')
  return order.value
}

/** The element type of uuid. */
export const uuidType: OrderedElementType<Uuid> = /* @__PURE__ */ (() => ({
  ...valueElementType<Uuid>({
    type: 'uuid',
    identity: 'pg_catalog.uuid',
    family: 18,
    is: (value) => value instanceof Uuid,
    parse: (text) => uuid(text),
  }),
  wrap: (value: Uuid) => arrayElementFromUuid(wrapUuid(value)),
  equals: (left: Uuid, right: Uuid) => compare(left, right) === 0,
  key: String,
  compare,
}))()

import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import {
  arrayElementFromMacaddr,
  arrayElementFromMacaddr8,
} from '../../evaluator/checkruntime/values.js'
import { wrapMacaddr, wrapMacaddr8 } from '../../macaddr-codec.js'
import { Macaddr, macaddr } from '../../macaddr.js'
import { Macaddr8, macaddr8 } from '../../macaddr8.js'

/** The element type of macaddr. */
export const macaddrType: OrderedElementType<Macaddr> = /* @__PURE__ */ orderedElementType<Macaddr>(
  {
    type: 'macaddr',
    identity: 'pg_catalog.macaddr',
    family: 16,
    is: (value) => value instanceof Macaddr,
    parse: (text) => macaddr(text),
    wrap: (value) => arrayElementFromMacaddr(wrapMacaddr(value)),
  },
)

/** The element type of macaddr8. */
export const macaddr8Type: OrderedElementType<Macaddr8> =
  /* @__PURE__ */ orderedElementType<Macaddr8>({
    type: 'macaddr8',
    identity: 'pg_catalog.macaddr8',
    family: 17,
    is: (value) => value instanceof Macaddr8,
    parse: (text) => macaddr8(text),
    wrap: (value) => arrayElementFromMacaddr8(wrapMacaddr8(value)),
  })

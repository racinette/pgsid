import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromNetwork } from '../../evaluator/checkruntime/values.js'
import { Cidr, cidr } from '../../cidr.js'
import { Inet, inet } from '../../inet.js'
import { wrapCidr, wrapInet } from '../../network-codec.js'

/** The element type of inet. */
export const inetType: OrderedElementType<Inet> = /* @__PURE__ */ orderedElementType<Inet>({
  type: 'inet',
  identity: 'pg_catalog.inet',
  family: 13,
  is: (value) => value instanceof Inet,
  parse: (text) => inet(text),
  wrap: (value) => arrayElementFromNetwork(wrapInet(value)),
})

/** The element type of cidr. */
export const cidrType: OrderedElementType<Cidr> = /* @__PURE__ */ orderedElementType<Cidr>({
  type: 'cidr',
  identity: 'pg_catalog.cidr',
  family: 13,
  is: (value) => value instanceof Cidr,
  parse: (text) => cidr(text),
  wrap: (value) => arrayElementFromNetwork(wrapCidr(value)),
})

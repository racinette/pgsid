import { type ElementType, valueElementType } from '../../element-type.js'
import { Aclitem, aclitem } from '../../aclitem.js'

/** The element type of aclitem. */
export const aclitemType: ElementType<Aclitem> = /* @__PURE__ */ valueElementType<Aclitem>({
  type: 'aclitem',
  identity: 'pg_catalog.aclitem',
  family: 46,
  is: (value) => value instanceof Aclitem,
  parse: (text, settings) => ({ ok: true, value: aclitem(settings, text) }),
})

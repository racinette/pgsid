import { type ElementType, type EqualElementType, valueElementType } from '../../element-type.js'
import { arrayElementFromJsonb } from '../../evaluator/checkruntime/values.js'
import { sentJsonb } from '../../json-codec.js'
import { jsonbEquals, jsonbKey, parseJson, parseJsonb } from '../../json-text.js'
import { Json, Jsonb, type JsonValue } from '../../json.js'

/** The element type of json. */
export const jsonType: ElementType<Json<JsonValue>> = /* @__PURE__ */ valueElementType<
  Json<JsonValue>
>({
  type: 'json',
  identity: 'pg_catalog."json"',
  family: 11,
  is: (value) => value instanceof Json,
  parse: (text, settings) => parseJson(settings, text),
})

/** The element type of jsonb, whose equality compares numbers by their values. */
export const jsonbType: EqualElementType<Jsonb<JsonValue>> = /* @__PURE__ */ (() => ({
  ...valueElementType<Jsonb<JsonValue>>({
    type: 'jsonb',
    identity: 'pg_catalog.jsonb',
    family: 12,
    is: (value) => value instanceof Jsonb,
    parse: (text, settings) => parseJsonb(settings, text),
  }),
  wrap: (value: Jsonb<JsonValue>) => arrayElementFromJsonb(sentJsonb(value)),
  equals: jsonbEquals,
  key: jsonbKey,
}))()

import { orderedElementType, type OrderedElementType } from '../../element-type.js'
import { arrayElementFromMoney, makeTextValue } from '../../evaluator/checkruntime/values.js'
import { moneyFromTextContext } from '../../evaluator/pg_catalog/money_text.js'
import { wrapMoney } from '../../money-codec.js'
import { Money, moneyOfPayload } from '../../money.js'
import { moneyLocaleCArgument } from '../../setting-arguments.js'
import { readElement } from './reading.js'

/** The element type of money, whose text the settings' `moneyLocale` decides. */
export const moneyType: OrderedElementType<Money> = /* @__PURE__ */ orderedElementType<Money>({
  type: 'money',
  identity: 'pg_catalog.money',
  family: 31,
  session: true,
  is: (value) => value instanceof Money,
  parse: (text, settings) =>
    readElement(
      'money',
      moneyFromTextContext(makeTextValue(text), moneyLocaleCArgument(settings)),
      moneyOfPayload,
      settings,
      ['moneyLocale'],
    ),
  wrap: (value) => arrayElementFromMoney(wrapMoney(value)),
})

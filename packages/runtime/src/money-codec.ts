import { makeTextValue, moneyNull, type MoneyValue } from './evaluator/checkruntime/values.js'
import { moneyFromTextContext, moneyToTextContext } from './evaluator/pg_catalog/money_text.js'
import { encodeInvalid, plainValue } from './codecs.js'
import { Money, moneyOfPayload } from './money.js'
import { ConversionError } from './queryable.js'
import { moneyLocaleCArgument } from './setting-arguments.js'
import type { Settings } from './settings.js'

// A money amount is exchanged as the text of the C locale, the one the evaluator reads and writes,
// where the settings say the session has it. It is apart from the other codecs because it loads
// part of the evaluator.

const localeProblem = (settings: Settings): string =>
  'the text of money depends on the setting moneyLocale, ' +
  (settings.moneyLocale === undefined
    ? 'which is not known to be "C"'
    : 'which is "C", and moneyFractionDigits is not 2')

// A text of money the server wrote, given back where the session's monetary locale is known.
export function moneyLocaleText(settings: Settings, value: string | null): string | null {
  if (value === null || moneyLocaleCArgument(settings)) return value
  throw new ConversionError(
    'A value cannot be read: ' +
      localeProblem(settings) +
      '; select the amount as numeric instead, as in amount::numeric',
  )
}
export function decodeMoney(value: string | null): Money | null {
  if (value === null) return null
  const read = moneyFromTextContext(makeTextValue(value), true)
  if (read.kind !== 'Value')
    throw new ConversionError(
      'A value cannot be read: the money ' +
        JSON.stringify(value) +
        ' is not the text of the "C" setting moneyLocale',
    )
  return moneyOfPayload(read.value)
}
// The text the session of the settings reads; without settings, that of the C locale.
export function encodeMoney(
  value: unknown,
  name: string,
  settings?: Settings,
): string | null | { readonly refused: string } {
  value = plainValue(value)
  if (value === null || value === undefined) return null
  if (!(value instanceof Money)) return encodeInvalid(name, 'money')
  if (settings !== undefined && !moneyLocaleCArgument(settings))
    return {
      refused:
        'Parameter ' +
        name +
        ' cannot be sent: ' +
        localeProblem(settings) +
        '; send the amount as numeric instead, as in $1::numeric::money',
    }
  const text = moneyToTextContext(wrapMoney(value), true)
  if (text.kind !== 'Value') throw new Error('The evaluator wrote no text for a money amount')
  return text.value
}
// The evaluator's value of an amount, which holds its count as it is, and the amount of a count.
export const isMoney = (value: unknown): value is Money => value instanceof Money
export const wrapMoney = (value: Money): MoneyValue => ({ kind: 'Value', value: value.units })
export function unwrapMoney(payload: bigint): Money {
  return moneyOfPayload(payload)
}
// The evaluator's value of an expression's parameter.
export function receivedMoney(value: unknown, name: string): MoneyValue {
  value = plainValue(value)
  if (value === null || value === undefined) return moneyNull()
  return isMoney(value) ? wrapMoney(value) : encodeInvalid(name, 'money')
}

// money: an opaque value, whose class and constructor a module of the runtime holds beside what
// generated code reads of them. The NULL is declared here, so that a bundle of the class alone
// leaves it out.
import { Typed, typedToken } from './typed.js'

export { Money, money } from '../money.js'
export type { MoneyResult } from '../money.js'

class MoneyNull extends Typed<'money', null> {
  constructor() {
    super(typedToken(), 'money', null)
  }
}

/** The NULL of money. */
export const nullMoney: Typed<'money', null> = /* @__PURE__ */ new MoneyNull()

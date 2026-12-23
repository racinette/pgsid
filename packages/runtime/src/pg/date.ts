// date: an opaque value, whose class and constructors a module of the runtime holds beside what generated
// code reads of it. The NULL is declared here, so that a bundle of it alone leaves them out.
import { Typed, typedToken } from './typed.js'

export {
  Date,
  date,
  dateFromLocal,
  dateFromUtc,
  dateInfinity,
  dateNegInfinity,
  parseDate,
} from '../date.js'
export type { DateResult } from '../date.js'

class DateNull extends Typed<'date', null> {
  constructor() {
    super(typedToken(), 'date', null)
  }
}

/** The NULL of date. */
export const nullDate: Typed<'date', null> = /* @__PURE__ */ new DateNull()

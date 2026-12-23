// interval: an opaque value, whose class and constructors a module of the runtime holds beside what generated
// code reads of it. The NULL is declared here, so that a bundle of it alone leaves them out.
import { Typed, typedToken } from './typed.js'

export {
  Interval,
  interval,
  intervalInfinity,
  intervalNegInfinity,
  intervalOf,
  parseInterval,
} from '../interval.js'
export type { IntervalFields, IntervalParts, IntervalResult } from '../interval.js'

class IntervalNull extends Typed<'interval', null> {
  constructor() {
    super(typedToken(), 'interval', null)
  }
}

/** The NULL of interval. */
export const nullInterval: Typed<'interval', null> = /* @__PURE__ */ new IntervalNull()

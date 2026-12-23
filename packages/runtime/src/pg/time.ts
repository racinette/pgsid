// time: an opaque value, whose class and constructors a module of the runtime holds beside what generated
// code reads of it. The NULL is declared here, so that a bundle of it alone leaves them out.
import { Typed, typedToken } from './typed.js'

export { parseTime, Time, time, timeFromMicroseconds } from '../time.js'
export type { TimeResult } from '../time.js'

class TimeNull extends Typed<'time', null> {
  constructor() {
    super(typedToken(), 'time', null)
  }
}

/** The NULL of time. */
export const nullTime: Typed<'time', null> = /* @__PURE__ */ new TimeNull()

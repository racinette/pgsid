// timestamp: an opaque value, whose class and constructors a module of the runtime holds beside what generated
// code reads of it. The NULL is declared here, so that a bundle of it alone leaves them out.
import { Typed, typedToken } from './typed.js'

export {
  parseTimestamp,
  Timestamp,
  timestamp,
  timestampFromLocal,
  timestampFromUtc,
  timestampInfinity,
  timestampNegInfinity,
} from '../timestamp.js'
export type { TimestampFields, TimestampResult } from '../timestamp.js'

class TimestampNull extends Typed<'timestamp', null> {
  constructor() {
    super(typedToken(), 'timestamp', null)
  }
}

/** The NULL of timestamp. */
export const nullTimestamp: Typed<'timestamp', null> = /* @__PURE__ */ new TimestampNull()

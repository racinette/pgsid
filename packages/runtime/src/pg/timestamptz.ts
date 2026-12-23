// timestamptz: an opaque value, whose class and constructors modules of the runtime hold beside what generated
// code reads of it. The NULL is declared here, so that a bundle of it alone leaves them out.
import { Typed, typedToken } from './typed.js'

export { Timestamptz } from '../timestamptz.js'
export {
  parseTimestamptz,
  timestamptz,
  timestamptzFromDate,
  timestamptzFromEpochMicroseconds,
  timestamptzInfinity,
  timestamptzNegInfinity,
} from '../timestamptz-constructors.js'
export type { TimestamptzResult } from '../timestamptz-constructors.js'

class TimestamptzNull extends Typed<'timestamptz', null> {
  constructor() {
    super(typedToken(), 'timestamptz', null)
  }
}

/** The NULL of timestamptz. */
export const nullTimestamptz: Typed<'timestamptz', null> = /* @__PURE__ */ new TimestamptzNull()

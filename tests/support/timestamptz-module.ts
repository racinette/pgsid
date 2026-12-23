import type { Typed } from '../../packages/runtime/src/pg/typed.js'
import type { Numeric } from '../../packages/runtime/src/numeric.js'
import type { Result, SqlError } from '../../packages/runtime/src/queryable.js'
import type { Settings } from '../../packages/runtime/src/settings.js'
import type { Timestamptz } from '../../packages/runtime/src/timestamptz.js'
import { typescriptRuntimeModule } from './typescript-runtime.js'

type TimestamptzResult = Result<Timestamptz, SqlError>

// The runtime package's timestamptz as its module gives it, for a suite to import: naming the
// module's own type has the type checker read the whole evaluator it loads as this repository's
// sources.
export interface TimestamptzModule {
  readonly Timestamptz: typeof Timestamptz
  readonly timestamptz: (settings: Settings, text: string) => TimestamptzResult
  readonly parseTimestamptz: (text: string) => TimestamptzResult
  readonly timestamptzFromEpochMicroseconds: (count: Numeric | bigint) => TimestamptzResult
  readonly timestamptzFromDate: (value: globalThis.Date) => TimestamptzResult
  readonly timestamptzInfinity: Timestamptz
  readonly timestamptzNegInfinity: Timestamptz
  readonly nullTimestamptz: Typed<'timestamptz', null>
}

export const timestamptzModule = async (): Promise<TimestamptzModule> =>
  (await import(typescriptRuntimeModule('pg/timestamptz'))) as TimestamptzModule

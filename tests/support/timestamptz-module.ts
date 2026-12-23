import type { Constructor } from '../../packages/runtime/src/pg/results.js'
import type { NullType } from '../../packages/runtime/src/pg/typed.js'
import type { Numeric } from '../../packages/runtime/src/numeric.js'
import type { Settings } from '../../packages/runtime/src/settings.js'
import type { Timestamptz } from '../../packages/runtime/src/timestamptz.js'
import { typescriptRuntimeModule } from './typescript-runtime.js'

// The runtime package's timestamptz as its module gives it, for a suite to import: naming the
// module's own type has the type checker read the whole evaluator it loads as this repository's
// sources.
export interface TimestamptzModule {
  readonly Timestamptz: typeof Timestamptz
  readonly timestamptz: Constructor<[settings: Settings, text: string], Timestamptz> &
    NullType<'timestamptz'> & {
      readonly parse: Constructor<[text: string], Timestamptz>
      readonly fromEpochMicroseconds: Constructor<[count: Numeric | bigint], Timestamptz>
      readonly fromDate: Constructor<[value: globalThis.Date], Timestamptz>
      readonly infinity: Timestamptz
      readonly negInfinity: Timestamptz
    }
}

export const timestamptzModule = async (): Promise<TimestamptzModule> =>
  (await import(typescriptRuntimeModule('pg/timestamptz'))) as TimestamptzModule

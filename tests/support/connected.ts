import type * as connection from '../../packages/runtime/src/connection.js'
import type { Settings } from '../../packages/runtime/src/settings.js'
import type { Queryable } from '../../packages/runtime/src/queryable.js'
import { typescriptRuntimeModule } from './typescript-runtime.js'

/** The connection generated queries take over a queryable, its settings read from the server. */
export async function connected(
  queryable: unknown,
  settings: Settings = {},
): Promise<connection.Connection> {
  const { connect } = (await import(typescriptRuntimeModule('connection'))) as typeof connection
  const result = await connect(queryable as Queryable, settings)
  if (!result.ok) throw result.error
  return result.value
}

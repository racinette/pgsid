import { builtinCallable, builtinTypeIO } from '../../postgres/builtins/inventory.js'
import { checkEvaluatorRuntime } from './check-evaluator-assets.js'
import type { CheckExecutionContext } from './check-rust-evaluator.js'

// The parameter names of a pg_catalog function the evaluator implements, or null.
export function evaluatorParameters(name: string): string[] | null {
  const item = checkEvaluatorRuntime().items.find(
    (candidate) =>
      candidate.kind === 'function' && candidate.module === 'pg_catalog' && candidate.name === name,
  )
  return item?.kind === 'function' ? item.parameters.map((parameter) => parameter.name) : null
}

// The evaluator's port of the conversion the server applies to a parameter's text from the
// client's encoding before the type's input function reads it (exec_bind_message calls
// pg_client_to_server, as textrecv does through pq_getmsgtext), with the encoding settings it
// takes after the text's bytes; or why there is none.
export function parameterTextConversion(
  context: CheckExecutionContext,
): { rustName: string; settings: boolean[] } | string {
  const receive = builtinTypeIO('pg_catalog.text')?.receive
  const callable = receive ? builtinCallable(receive) : undefined
  if (callable?.kind !== 'function' || callable.schema !== 'pg_catalog')
    return 'the catalog names no pg_catalog function converting a text the server receives'
  const parameters = evaluatorParameters(callable.rustName)
  if (!parameters) return `the evaluator has no ${callable.name} to convert a parameter's text`
  const settings: boolean[] = []
  for (const parameter of parameters.slice(1)) {
    if (parameter === 'client_utf8') settings.push(context.clientEncoding === 'UTF8')
    else if (parameter === 'server_utf8') settings.push(context.serverEncoding === 'UTF8')
    else return `the evaluator's ${callable.name} takes ${parameter}, which no setting gives`
  }
  return { rustName: callable.rustName, settings }
}

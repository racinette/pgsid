import { builtinCallable, builtinTypeIO } from '../../postgres/builtins/inventory.js'
import { rustEvaluatorModules } from '../rust/evaluator.js'
import type { CheckExecutionContext } from './check-rust-evaluator.js'

// The parameter names of a pg_catalog function the evaluator implements, or null.
export function evaluatorParameters(name: string): string[] | null {
  const module = rustEvaluatorModules().find((item) => item.name === 'pg_catalog')
  const item = module?.items.find((candidate) => candidate.name === name)
  if (!item) return null
  const open = item.text.indexOf('(', item.text.indexOf(`fn ${name}`))
  const names: string[] = []
  let depth = 0
  let start = open + 1
  for (let index = open + 1; index < item.text.length; index++) {
    const char = item.text[index]
    if (char === '(' || char === '<') depth++
    else if ((char === ')' || char === '>') && depth > 0) depth--
    else if ((char === ',' || char === ')') && depth === 0) {
      const parameter = item.text.slice(start, index).trim()
      if (parameter) names.push(parameter.slice(0, parameter.indexOf(':')).trim())
      if (char === ')') break
      start = index + 1
    }
  }
  return names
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

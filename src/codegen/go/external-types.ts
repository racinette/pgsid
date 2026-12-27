import type { ExternalType } from '../shared/external-types.js'
import { go, type GoDeclaration, type GoExpression } from './ast.js'
import { goName } from './names.js'

/**
 * What a type that nothing is known of is in Go: a struct that holds the runtime's part of it, and the method
 * that tells the runtime its name.
 */
export function goExternalDeclarations(
  { schema, name, delimiter }: ExternalType,
  runtime: (name: string) => GoExpression,
): GoDeclaration[] {
  const type = goName(name)
  // The underscore, which no name of a method has, tells the part from what the type exports.
  const part = `${type[0]!.toLowerCase()}${type.slice(1)}_held`
  return [
    go.type(
      type,
      go.struct([{ type: go.ident(part) }]),
      undefined,
      `${type} is a value of the type ${schema}.${name}, which the server gave. The zero value is none.`,
    ),
    go.alias(part, go.index(runtime('External'), go.ident(type))),
    go.function(
      'External_type',
      [],
      [{ type: runtime('ExternalType') }],
      [go.return(go.call(runtime('ExternalTypeOf'), [schema, name, delimiter].map(go.string)))],
      [{ type: go.ident(type) }],
    ),
  ]
}

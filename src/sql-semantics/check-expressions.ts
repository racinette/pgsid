import type { SqlExpression } from './expressions.js'
import type { EvalExpression } from './eval-expressions.js'

// `literals`, on the root of a tree parsed from its text, are the constants the parser computes
// from its literals, in the order it computes them, before it computes anything else.
type ParsedLiterals = { literals?: readonly EvalExpression[] }

export type EvalBoolExpression =
  | ({ kind: 'eval-scalar'; expression: EvalExpression } & ParsedLiterals)
  | { kind: 'certain'; expression: SqlExpression }
  // Not bound, saying why where the binder refused it.
  | { kind: 'uncertain'; preparation?: 'runtime'; reason?: undefined; refused?: string }
  // Left to the database, with the requirement code of the execution settings whose declaration
  // would tell it, where one is named, and what leaves it so, where that is known.
  | {
      kind: 'uncertain'
      preparation?: 'runtime'
      reason: 'context'
      requirement?: number
      waits?: readonly Wait[]
    }
  | ({
      kind: 'eval-boolean-logic'
      operation: 'and' | 'or' | 'not'
      operands: readonly EvalBoolExpression[]
    } & ParsedLiterals)
  | ({
      kind: 'eval-case'
      branches: readonly { when: EvalBoolExpression; then: EvalBoolExpression }[]
      otherwise: EvalBoolExpression
    } & ParsedLiterals)
  | ({
      kind: 'eval-test'
      test: 'true' | 'false' | 'unknown'
      negated: boolean
      operand: EvalBoolExpression
    } & ParsedLiterals)
  // An error the server raises while it parses and analyses the expression, before it computes
  // any part of it: the whole expression's outcome, wherever the failing part stands. `literals`
  // are the constants the parser computes from literals before it, in that order; the first of
  // them that fails raises its own error instead.
  | {
      kind: 'parse-error'
      state: string
      message: string
      literals?: readonly EvalExpression[]
    }

// What leaves a result to the database: a closed expression the server computes while it plans,
// a value of the session the expression reads, a user, role, catalog or schema name or the
// current date or time at a precision, or a state of the session a routine's run reads.
export type Wait =
  | EvalExpression
  | EvalBoolExpression
  | {
      kind: 'session-read'
      operation:
        | 'current_timestamp'
        | 'localtimestamp'
        | 'current_time'
        | 'localtime'
        | 'current_role'
        | 'current_user'
        | 'user'
        | 'session_user'
        | 'system_user'
        | 'current_catalog'
        | 'current_schema'
        | 'current_schemas'
    }
  // What the session holds when a routine of the deployment's runs: the search path a body kept
  // as text is parsed under, its temporary schema, which a type name there is looked up in first,
  // whether its current user may use a schema such a body names, or which of its plans the plan
  // cache runs the body's query with; whether its current user may execute a function a CHECK
  // calls; or the order the database stores a domain's CHECKs in, which it plans them in.
  | {
      kind: 'session-state'
      state:
        | 'search-path'
        | 'temporary-schema'
        | 'schema-privilege'
        | 'plan-cache'
        | 'execute-privilege'
        | 'constraint-order'
    }

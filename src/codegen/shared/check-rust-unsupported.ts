// An expression the evaluator cannot run; `context` marks one that waits only on a database fact.
export class UnsupportedCheckRustExpression extends Error {
  constructor(
    message?: string,
    readonly context = false,
  ) {
    super(message)
  }
}

import ts from 'typescript'
import { checkEntryCalls, entryArgumentInput } from '../support/check-entries.js'

// A world case whose stored value has no exact public value (an array with other lower bounds or
// more dimensions than declared, a value the server prints but cannot read back) still runs its
// checks: the public CHECK API reads every other input, and each constraint's evaluator entry takes
// the evaluator's own value for the inputs that have no public value. The runner compiles a copy
// of the generated checks whose entry calls pass through a substitution hook; the copy is otherwise
// the generated source, and the public path keeps running the unmodified module. An input the
// substitution supplies is given, not omitted, when an undecided check says which inputs it lacked.

const hook = `
let checkWorldSubstitute: ((owner: string, constraint: string, args: unknown[]) => unknown[]) | undefined
let checkWorldSupplied: readonly string[] = []
export function setCheckWorldSubstitute(substitute: typeof checkWorldSubstitute, supplied: readonly string[] = []): void {
  checkWorldSubstitute = substitute
  checkWorldSupplied = substitute ? supplied : []
}
function checkWorldEntry<A extends unknown[], R>(owner: string, constraint: string, entry: (...args: A) => R): (...args: A) => R {
  return (...args: A) => entry(...((checkWorldSubstitute ? checkWorldSubstitute(owner, constraint, args) : args) as A))
}
function checkWorldGiven(row: object): object {
  return { ...row, ...Object.fromEntries(checkWorldSupplied.map((name) => [name, null])) }
}
`

// The span of an entry in the source, which the substitution wraps, with each argument's read.
function evaluationCalls(source: string) {
  const { file, calls, count } = checkEntryCalls(source)
  return {
    count,
    calls: calls.map((call) => ({
      ...call,
      span: {
        start: call.entry.getStart(file),
        end: call.entry.getEnd(),
        text: call.entry.getText(file),
      },
      rowSpan: {
        start: call.row.getStart(file),
        end: call.row.getEnd(),
        text: call.row.getText(file),
      },
      argText: (arg: ts.Expression) => arg.getText(file),
    })),
  }
}

export function substitutableChecks(source: string): string {
  const { calls, count } = evaluationCalls(source)
  if (calls.length !== count)
    throw new Error(`only ${calls.length} of ${count} CHECK evaluations call an evaluator entry`)
  const edits = calls.flatMap((call) => [
    {
      ...call.span,
      text: `checkWorldEntry(${JSON.stringify(call.owner)}, ${JSON.stringify(call.constraint)}, ${call.span.text})`,
    },
    { ...call.rowSpan, text: `checkWorldGiven(${call.rowSpan.text})` },
  ])
  let result = source
  for (const edit of edits.sort((left, right) => right.start - left.start))
    result = result.slice(0, edit.start) + edit.text + result.slice(edit.end)
  return result + hook
}

export type EntryInput = { column: string; nullness: boolean }

// The columns each constraint's entry reads, in argument order, and whether it reads only their
// nullness, keyed by owner and constraint.
export function checkEntryInputs(source: string): Map<string, EntryInput[]> {
  const inputs = new Map<string, EntryInput[]>()
  for (const call of evaluationCalls(source).calls) {
    const key = `${call.owner}\0${call.constraint}`
    const reads = call.args.map((arg) => {
      const input = entryArgumentInput(arg)
      if (!input)
        throw new Error(
          `${key.replace('\0', '.')} reads an input of no column: ${call.argText(arg)}`,
        )
      return input
    })
    // A domain's check can be evaluated for several domains built on it, with the same inputs.
    const known = inputs.get(key)
    if (known && JSON.stringify(known) !== JSON.stringify(reads))
      throw new Error(`${key.replace('\0', '.')} reads different inputs in different entries`)
    inputs.set(key, reads)
  }
  return inputs
}

// A NULL test's entry takes a boolean, derived from the evaluator's value as the generated adapter
// derives it: NULL is null, a failed read fails the test and an undecided read leaves it open.
export function entryNullness(runtime: Record<string, unknown>): (value: unknown) => unknown {
  const makeBool = runtime['makeBoolValue'] as (value: boolean) => unknown
  const boolUnknown = runtime['boolUnknown'] as () => unknown
  return (value) => {
    const kind = (value as { kind: string }).kind
    if (kind === 'Null') return makeBool(true)
    if (kind === 'Error') return value
    return kind === 'Unknown' || kind === 'Unimplemented' ? boolUnknown() : makeBool(false)
  }
}

// The columns, as owner and column name, whose generated public converter does not read any
// non-NULL value: the public CHECK API leaves them unsupported, while the entries can read them.
export function undecidedPublicColumns(source: string): Set<string> {
  const columns = new Set<string>()
  for (const call of evaluationCalls(source).calls)
    for (const arg of call.args) {
      const visit = (node: ts.Node): void => {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text.startsWith('checkRust') &&
          node.expression.text.endsWith('Column') &&
          node.arguments.length === 3 &&
          ts.isIdentifier(node.arguments[0]!) &&
          node.arguments[0].text === 'row' &&
          ts.isStringLiteral(node.arguments[1]!) &&
          ts.isIdentifier(node.arguments[2]!) &&
          node.arguments[2].text.startsWith('checkRustUnsupported')
        )
          columns.add(`${call.owner}\0${node.arguments[1].text}`)
        ts.forEachChild(node, visit)
      }
      visit(arg)
    }
  return columns
}

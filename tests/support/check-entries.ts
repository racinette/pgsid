import ts from 'typescript'

// Each constraint evaluation in generated checks: checkRustEvaluate(owner, constraint, row,
// inputs, evaluate[, hint]), or checkRustEvaluation with the same arguments for a check whose
// evaluation diagnoses why it is undecided. The evaluate closure reads each input, binding the
// reads that may fail the check before the evaluator's entry is called, and ends in that call.
export type CheckEntryCall = {
  adapter: 'checkRustEvaluate' | 'checkRustEvaluation'
  owner: string
  constraint: string
  // The row the adapter reads which inputs were omitted from, to say why the check is undecided.
  row: ts.Expression
  // The entry, `_checkRust.<entry>`, as the closure calls it.
  entry: ts.PropertyAccessExpression
  // Each input argument of the entry call, a bound read resolved to the expression it binds.
  args: ts.Expression[]
  // The values of the settings the call passes after its inputs, as the module declares them; a
  // module that imports them from another does not tell them.
  settings: () => SettingValue[]
}

type SettingValue = string | number | boolean

// The settings a module declares, each a constant of a literal value.
function declaredSettings(file: ts.SourceFile): Map<string, SettingValue> {
  const literal = (node: ts.Expression): SettingValue => {
    if (ts.isStringLiteral(node)) return node.text
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false
    const value = Number(node.getText(file))
    if (Number.isNaN(value)) throw new Error(`no literal setting: ${node.getText(file)}`)
    return value
  }
  const settings = new Map<string, SettingValue>()
  for (const statement of file.statements)
    if (ts.isVariableStatement(statement))
      for (const { name, initializer } of statement.declarationList.declarations)
        if (ts.isIdentifier(name) && /^setting[A-Z]/u.test(name.text) && initializer)
          settings.set(name.text, literal(initializer))
  return settings
}

const helperCallName = (expression: ts.Expression): string | undefined =>
  ts.isIdentifier(expression)
    ? expression.text
    : ts.isPropertyAccessExpression(expression) &&
        ts.isIdentifier(expression.expression) &&
        expression.expression.text === '_pgsidCheck'
      ? expression.name.text
      : undefined

// The evaluations of a generated checks source that call an evaluator entry, and how many
// evaluations it holds in all, counting those the evaluator does not support (checkUnsupported).
export function checkEntryCalls(source: string | ts.SourceFile): {
  file: ts.SourceFile
  calls: CheckEntryCall[]
  count: number
} {
  const file =
    typeof source === 'string'
      ? ts.createSourceFile('checks.ts', source, ts.ScriptTarget.ES2022, true)
      : source
  const declared = declaredSettings(file)
  const calls: CheckEntryCall[] = []
  const settingName = (arg: ts.Expression): string | undefined => {
    const name = helperCallName(arg)
    return name !== undefined && /^setting[A-Z]/u.test(name) ? name : undefined
  }
  const settingValue = (name: string): SettingValue => {
    const value = declared.get(name)
    if (value === undefined) throw new Error(`the module declares no ${name}`)
    return value
  }
  let count = 0
  const visit = (node: ts.Node): void => {
    const adapter = ts.isCallExpression(node) ? helperCallName(node.expression) : undefined
    if (
      ts.isCallExpression(node) &&
      adapter !== undefined &&
      ['checkRustEvaluate', 'checkRustEvaluation', 'checkUnsupported'].includes(adapter) &&
      // The helpers' own calls pass names through; a constraint's evaluation names its owner.
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      count++
      const [owner, constraint, row, , run] = node.arguments
      const entry = run && ts.isArrowFunction(run) ? closureEntry(run.body) : undefined
      if (
        owner &&
        constraint &&
        row &&
        ts.isStringLiteral(owner) &&
        ts.isStringLiteral(constraint) &&
        entry
      )
        calls.push({
          adapter: adapter as CheckEntryCall['adapter'],
          owner: owner.text,
          constraint: constraint.text,
          row,
          entry: entry.call.expression as ts.PropertyAccessExpression,
          args: entry.call.arguments
            .filter((arg) => settingName(arg) === undefined)
            .map((arg) => resolveRead(arg, entry.reads)),
          settings: () =>
            entry.call.arguments.flatMap((arg) => {
              const name = settingName(arg)
              return name === undefined ? [] : [settingValue(name)]
            }),
        })
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return { file, calls, count }
}

// The entry call a closure ends in, with the reads it binds before it by name.
function closureEntry(
  body: ts.ConciseBody,
): { call: ts.CallExpression; reads: Map<string, ts.Expression> } | undefined {
  const reads = new Map<string, ts.Expression>()
  let result: ts.Expression | undefined = ts.isBlock(body) ? undefined : body
  if (ts.isBlock(body))
    for (const statement of body.statements) {
      if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name) && declaration.initializer)
            reads.set(declaration.name.text, declaration.initializer)
      if (ts.isReturnStatement(statement) && statement.expression) result = statement.expression
    }
  return result &&
    ts.isCallExpression(result) &&
    ts.isPropertyAccessExpression(result.expression) &&
    ts.isIdentifier(result.expression.expression) &&
    result.expression.expression.text === '_checkRust'
    ? { call: result, reads }
    : undefined
}

function resolveRead(arg: ts.Expression, reads: ReadonlyMap<string, ts.Expression>): ts.Expression {
  return ts.isIdentifier(arg) && reads.has(arg.text) ? reads.get(arg.text)! : arg
}

// The column an entry argument reads, and whether it reads only its nullness: a NULL test's
// adapter, else the first read of the row by column name it holds.
export function entryArgumentInput(
  arg: ts.Expression,
): { column: string; nullness: boolean } | undefined {
  const rowRead = (node: ts.Node): node is ts.CallExpression =>
    ts.isCallExpression(node) &&
    node.arguments.length >= 2 &&
    ts.isIdentifier(node.arguments[0]!) &&
    node.arguments[0].text === 'row' &&
    ts.isStringLiteral(node.arguments[1]!)
  const nullnessName = rowRead(arg) ? helperCallName(arg.expression) : undefined
  if (
    rowRead(arg) &&
    (nullnessName === 'checkRustNullness' || nullnessName === 'checkRustNullnessOf')
  )
    return { column: (arg.arguments[1] as ts.StringLiteral).text, nullness: true }
  let found: ts.CallExpression | undefined
  const visit = (node: ts.Node): void => {
    if (found) return
    if (rowRead(node)) found = node
    else ts.forEachChild(node, visit)
  }
  visit(arg)
  return found && { column: (found.arguments[1] as ts.StringLiteral).text, nullness: false }
}

// The generated CHECK API takes public values only. States a public value cannot express (Unknown
// or failed operands, stored values whose exact bits the wire cannot carry) are exercised by
// calling each constraint's evaluator entry in the generated runtime with internal values. The
// generated checks.ts names every entry and the column each of its inputs reads, in order. A NULL
// test's entry takes a boolean, derived here from the internal value as the generated adapter
// derives it: NULL is null, a failed read fails the test and an undecided read leaves it open.
// Entries of checks that diagnose themselves are included where asked for.
export type InternalCheckRows = ((
  owner: string,
  row: Record<string, unknown>,
) => Record<string, unknown>) & {
  // The columns a constraint's entry reads, in argument order.
  reads(owner: string, constraint: string): string[]
}

export function internalCheckRows(
  checksSource: string,
  runtime: Record<string, unknown>,
  options: { diagnostic?: boolean } = {},
): InternalCheckRows {
  const makeBool = runtime['makeBoolValue'] as (value: boolean) => unknown
  const boolUnknown = runtime['boolUnknown'] as () => unknown
  const nullness = (value: unknown) => {
    const kind = (value as { kind: string }).kind
    if (kind === 'Null') return makeBool(true)
    if (kind === 'Error') return value
    return kind === 'Unknown' || kind === 'Unimplemented' ? boolUnknown() : makeBool(false)
  }
  const entries = checkEntryCalls(checksSource)
    .calls.filter((call) => options.diagnostic || call.adapter === 'checkRustEvaluate')
    .map(({ owner, constraint, entry, args, settings }) => ({
      owner,
      constraint,
      settings,
      entry: runtime[entry.name.text] as (...inputs: unknown[]) => unknown,
      inputs: args.map((arg) => {
        const input = entryArgumentInput(arg)
        if (!input) throw new Error(`${owner}.${constraint} reads an input of no column`)
        return input
      }),
    }))
  const evaluate = (owner: string, row: Record<string, unknown>) => {
    const selected = entries.filter((entry) => entry.owner === owner)
    if (!selected.length) throw new Error(`no CHECK entries for ${owner}`)
    return Object.fromEntries(
      selected.map(({ constraint, entry, inputs, settings }) => [
        constraint,
        entry(
          ...inputs.map(({ nullness: reads, column }) => {
            if (!(column in row)) throw new Error(`${owner}.${constraint} reads ${column}`)
            return reads ? nullness(row[column]) : row[column]
          }),
          ...settings(),
        ),
      ]),
    )
  }
  return Object.assign(evaluate, {
    reads: (owner: string, constraint: string) => {
      const entry = entries.find((item) => item.owner === owner && item.constraint === constraint)
      if (!entry) throw new Error(`no CHECK entry ${owner}.${constraint}`)
      return entry.inputs.map((input) => input.column)
    },
  })
}

// A malformed stored value is no runtime value: building it may fail in the runtime's own
// validation, which is the rejection the caller expects; any other failure is a test fault.
export function storedOrRejected<T>(build: () => T): T | undefined {
  try {
    return build()
  } catch (error) {
    if (
      (error instanceof TypeError || error instanceof RangeError) &&
      !/is not a function|is not defined|before initialization|Cannot read properties of undefined \(reading '[a-z]\w*Value'\)/u.test(
        error.message,
      )
    )
      return undefined
    throw error
  }
}

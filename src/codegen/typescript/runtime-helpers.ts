import ts from 'typescript'
import { factory, namespaceMembers, printSharedFile, qualifiedThrough } from './ast.js'
import { typescriptParameterPartsSource } from './parameter-parts.js'
import { typescriptCodecSource, withTypescriptJsonValue } from './sql/codecs.js'

// The helpers generated modules share: the codecs that write values for the server and read them
// back, the readers of parameters, zod's acceptance of a value and its CHECK refinements, and an
// expression's conversions through the evaluator. A module of an output that has a support
// directory imports them from the one module there, which holds what the output's modules use of
// them; a module rendered alone holds those it uses itself.
export const typescriptRuntimeHelpersNamespace = '_pgsidRuntime'

// zod's acceptance of a value and its CHECK refinements.
const zodHelpers = `// A value is accepted where its encoder sends it: one of the wrong shape throws, and one its type
// allows that no driver sends is refused.
function pgsidAccepts(encode: () => unknown): boolean {
  try {
    const encoded = encode()
    return encoded === null || typeof encoded === 'string'
  } catch (error) {
    if (error instanceof TypeError) return false
    throw error
  }
}
function pgsidDomain(evaluate: (row: never) => PgsidCheckEvaluations, value: unknown): boolean {
  try {
    const evaluated = evaluate({ value } as never)
    if (!evaluated.ok) return false
    // A check undecided here leaves the rest to the server, which may fail there first.
    for (const { result } of evaluated.value) {
      if (result.ok ? result.value === false : result.error.kind === 'sql') return false
      if (!result.ok) return true
    }
    return true
  } catch (error) {
    if (error instanceof TypeError) return false
    throw error
  }
}
type PgsidCheckResult = { readonly ok: true; readonly value: boolean | null } | { readonly ok: false; readonly error: { readonly kind: string; readonly code?: string; readonly message: string } }
type PgsidCheckEvaluations =
  | { readonly ok: true; readonly value: readonly ({ constraint: string; result: PgsidCheckResult; read?: string; readCheck?: { readonly constraint: string }; column?: string } & ({ domain: string } | { relation: string | null }))[] }
  | { readonly ok: false; readonly error: { readonly kind: 'conversion'; readonly input: string; readonly message: string } | { readonly kind: 'partition'; readonly message: string } | { readonly kind: 'partition-key'; readonly error: { readonly code: string; readonly message: string } } }
// A violation's message names the relation the row is checked in, which for a row written through
// a partitioned table is the partition it lands in; where that is undecided the issue names none,
// and its relation parameter is null.
function pgsidChecked<S extends z.ZodType>(schema: S, evaluate: (row: never) => PgsidCheckEvaluations): S {
  return schema.superRefine((row, context) => {
    const evaluated = evaluate(row as never)
    if (!evaluated.ok) {
      if (evaluated.error.kind === 'partition') context.addIssue({ code: 'custom', message: evaluated.error.message, params: { code: '23514' } })
      else if (evaluated.error.kind === 'partition-key') context.addIssue({ code: 'custom', message: evaluated.error.error.message, params: { code: evaluated.error.error.code } })
      else context.addIssue({ code: 'custom', message: evaluated.error.message, path: [evaluated.error.input] })
      return
    }
    // The results come in the order the server meets them, the values' readings first; one undecided
    // here leaves the rest to the server, which may fail there first.
    for (const check of evaluated.value) {
      if (!check.result.ok && check.result.error.kind !== 'sql') break
      // A NOT NULL constraint's refusal is the column's, and names no constraint.
      if (!check.result.ok && check.result.error.kind === 'sql' && check.column !== undefined && !('domain' in check))
        context.addIssue({ code: 'custom', message: check.result.error.message, path: [check.column], params: { code: check.result.error.code } })
      // A domain's check false for a part of a value read is that check's violation.
      else if (!check.result.ok && check.result.error.kind === 'sql' && check.readCheck !== undefined)
        context.addIssue({ code: 'custom', message: check.result.error.message, params: { code: check.result.error.code, constraint: check.readCheck.constraint } })
      else if (!check.result.ok && check.result.error.kind === 'sql')
        context.addIssue({ code: 'custom', message: check.result.error.message, params: { code: check.result.error.code, constraint: check.constraint } })
      else if (check.result.ok && check.result.value === false) {
        const subject = 'domain' in check ? 'value for domain ' + check.domain : check.relation === null ? 'new row' : 'new row for relation "' + check.relation + '"'
        context.addIssue({ code: 'custom', message: subject + ' violates check constraint "' + check.constraint + '"', params: { code: '23514', constraint: check.constraint, ...('domain' in check ? {} : { relation: check.relation }) } })
      }
    }
  })
}
// A row an UPDATE through a table with inheritance children changes is checked in the relation that
// stores it, which only the stored rows decide: a constraint of the table some relation of the
// tree does not apply binds no row, and a violation names no relation. A NULL given is refused in
// that relation, whose name the refusal names, so that is undecided here; a column the UPDATE
// keeps holds no NULL where the table's constraint is validated, as the \`kept\` columns' are.
function pgsidInherited(evaluated: PgsidCheckEvaluations, unshared: readonly string[], kept: readonly string[]): PgsidCheckEvaluations {
  if (!evaluated.ok) return evaluated
  const shared: (typeof evaluated.value)[number][] = []
  for (const check of evaluated.value)
    if ('domain' in check) shared.push(check)
    else if (unshared.includes(check.constraint)) continue
    else if (check.column === undefined) shared.push({ ...check, relation: null })
    else if (check.result.ok) shared.push({ ...check, relation: null })
    else if (check.result.error.kind === 'sql') shared.push({ ...check, relation: null, result: { ok: false, error: { kind: 'database', message: 'The relation storing the row decides how the NULL given for ' + check.column + ' is refused.' } } })
    else shared.push({ ...check, relation: null, ...(kept.includes(check.column) ? { result: { ok: true, value: true } } : {}) })
  return { ok: true, value: shared }
}
// A row an UPDATE may change in a foreign table is handed to its wrapper, which the server neither
// checks nor routes: only the domains' checks, applied as each value is coerced, bind it.
function pgsidDomainsOnly(evaluated: PgsidCheckEvaluations): PgsidCheckEvaluations {
  if (!evaluated.ok) return evaluated.error.kind === 'conversion' ? evaluated : { ok: true, value: [] }
  return { ok: true, value: evaluated.value.filter((check) => 'domain' in check) }
}`

// The evaluator reads each parameter as the text a query would send for it and answers with the
// text the server would send back, so an expression converts through the codecs its queries use.
export const evaluatorTextSource = `// A parameter as the bytes of the text a query sends for it, which a driver writes as UTF-8, or why
// no driver sends its value, which fails as a query sending it would.
function expressionInput(text: string | null | { readonly refused: string }): pgsid.Result<_checkRust.ByteaValue, pgsid.ExpressionError> {
  if (text === null) return { ok: true, value: _checkRust.byteaNull() }
  if (typeof text !== 'string') return { ok: false, error: new pgsid.ConversionError(text.refused) }
  const bytes = new TextEncoder().encode(text)
  const blocks: string[] = []
  for (let start = 0; start < bytes.length; start += 65536) {
    let block = ''
    for (const byte of bytes.subarray(start, start + 65536)) block += byte.toString(16).padStart(2, '0')
    blocks.push(block)
  }
  let hex: string
  try {
    hex = blocks.join('')
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    return { ok: false, error: new pgsid.UnsupportedError("A parameter's text is longer as hex digits than the longest string the JavaScript engine holds.") }
  }
  return { ok: true, value: _checkRust.makeByteaValue(hex) }
}
// A value only the database decides says why and names the declarable settings it waits on, as a
// CHECK's evaluation does, where the evaluation tells them through the requirement code given.
function expressionText(value: _checkRust.TextValue, requirement?: () => number): pgsid.Result<string | null, pgsid.ExpressionError> {
  switch (value.kind) {
    case 'Value': return { ok: true, value: value.value }
    case 'Null': return { ok: true, value: null }
    case 'Error': return { ok: false, error: new pgsid.SqlError(value.value.state.toString(36).toUpperCase().padStart(5, '0'), _checkRust.sqlErrorMessage(value.value).message) }
    case 'Unimplemented': return { ok: false, error: new pgsid.UnsupportedError('The evaluator does not implement the behaviour the value needs.') }
  }
  const reason = requirement === undefined ? -1 : requirement()
  const description = _checkRust.checkRequirementMessage(reason)
  const waits = _checkRust.checkRequirementWaits(reason).flatMap((wait) => (wait.kind === 'Value' ? [wait.value] : []))
  return { ok: false, error: new pgsid.UndecidedDatabaseError(description.kind === 'Value' ? description.value.trimEnd() : 'The value depends on the database or the session.', waits) }
}
// The value read from the text the server would send, by the value's codec, as a query reads a
// column: a text the codec cannot read, or a NULL the value's type cannot hold, fails as reading the
// server's value into that type would.
function expressionValue<T>(text: string | null, decode: (text: string | null) => unknown, nullness: 'value' | 'nullable' | 'null'): pgsid.Result<T, pgsid.ExpressionError> {
  let value: unknown
  try {
    value = decode(text)
  } catch (error) {
    return { ok: false, error: new pgsid.ConversionError(error instanceof Error ? error.message : String(error), error) }
  }
  if (value === null && nullness === 'value') return { ok: false, error: new pgsid.ConversionError('The value is NULL, which its type cannot hold') }
  if (value !== null && nullness === 'null') return { ok: false, error: new pgsid.ConversionError('The value is not NULL, which its type cannot hold') }
  return { ok: true, value: value as T }
}
function expectOk<T>(result: pgsid.Result<T, pgsid.ExpressionError>): T {
  if (!result.ok) throw result.error
  return result.value
}`

// Fixed source parsed into statements with no positions, which print as nodes made by the factory.
const parsedStatements = (source: string): ts.Statement[] => {
  if (!source) return []
  const parsed = ts.createSourceFile('helpers.ts', source, ts.ScriptTarget.ES2022, true)
  const synthesize = (node: ts.Node): void => {
    ts.forEachChild(node, synthesize)
    ts.setTextRange(node, { pos: -1, end: -1 })
  }
  for (const statement of parsed.statements) synthesize(statement)
  return [...parsed.statements]
}

export const parsedHelpers = (): ts.Statement[] => parsedStatements(zodHelpers)

export interface TypescriptRuntimeHelperSpecifiers {
  evaluator?: string
  numeric?: string
}

// The helpers, with what they import from the support directory: the query support module beside
// them, the evaluator, the numeric module and zod.
const helperStatements = (specifiers: TypescriptRuntimeHelperSpecifiers = {}): ts.Statement[] => [
  namespaceImport('pgsid', './queryable.js'),
  namespaceImport('_checkRust', specifiers.evaluator ?? './evaluator/checks.js'),
  namespaceImport('_numeric', specifiers.numeric ?? './numeric.js'),
  factory.createImportDeclaration(
    undefined,
    factory.createImportClause(
      false,
      undefined,
      factory.createNamedImports([
        factory.createImportSpecifier(false, undefined, factory.createIdentifier('z')),
      ]),
    ),
    factory.createStringLiteral('zod/v4'),
  ),
  ...parsedStatements(typescriptCodecSource),
  ...parsedStatements(typescriptParameterPartsSource),
  ...parsedHelpers(),
  ...parsedStatements(evaluatorTextSource),
]

const namespaceImport = (name: string, specifier: string): ts.ImportDeclaration =>
  factory.createImportDeclaration(
    undefined,
    factory.createImportClause(
      false,
      undefined,
      factory.createNamespaceImport(factory.createIdentifier(name)),
    ),
    factory.createStringLiteral(specifier),
  )

let helperNames: ReadonlySet<string> | undefined
// The names the helpers declare.
const typescriptRuntimeHelperNames = (): ReadonlySet<string> =>
  (helperNames ??= new Set(
    helperStatements().flatMap((statement) =>
      (ts.isFunctionDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isClassDeclaration(statement)) &&
      statement.name
        ? [statement.name.text]
        : [],
    ),
  ))

// A module's own statements calling the helpers through the shared module's namespace, which an
// import of it brings in.
export const withSharedRuntimeHelpers = (
  statements: readonly ts.Statement[],
  specifier: string,
): ts.Statement[] => [
  namespaceImport(typescriptRuntimeHelpersNamespace, specifier),
  ...qualifiedThrough(
    statements,
    typescriptRuntimeHelperNames(),
    typescriptRuntimeHelpersNamespace,
  ),
]

// What a printed module calls of the shared helpers.
export const runtimeHelpersUsed = (source: string): string[] =>
  namespaceMembers(source, typescriptRuntimeHelpersNamespace)

// The shared module: what the output's modules call of the helpers and what that reaches, with
// the JSON and numeric helper types its declarations name, exported with every type it keeps.
export const renderTypescriptRuntimeHelpers = (
  names: ReadonlySet<string>,
  specifiers?: TypescriptRuntimeHelperSpecifiers,
): string => {
  const statements = parsedStatements(
    withTypescriptJsonValue(printSharedFile(helperStatements(specifiers), names)),
  )
  // The imports open the module, ahead of the helper types.
  return printSharedFile(
    [
      ...statements.filter(ts.isImportDeclaration),
      ...statements.filter((statement) => !ts.isImportDeclaration(statement)),
    ],
    names,
  )
}

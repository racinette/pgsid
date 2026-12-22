import ts from 'typescript'
import {
  settingNames,
  settingParameter,
  type SettingArgument,
  type SettingName,
} from '../shared/check-settings.js'
import type { CheckHintPart, SettingCondition } from '../shared/check-diagnostics.js'
import { factory } from './ast.js'
import { typescriptContextModule, typescriptRuntimeHelpersModule } from './runtime-package.js'

// The settings a generated module's checks read when they run: each function that reads one, or
// calls one that does, takes them as its first parameter.

// The parameter, and the module of the readers its settings are read through, as a checks module
// names them.
const parameterName = 'settings'
const readersNamespace = '_checkSettings'
const settingsType = '_CheckSettings'

type Setting = ReturnType<typeof settingParameter>['setting']

interface Reader {
  readonly helper: string
  readonly settings: readonly Setting[]
}

const camelCase = (name: string): string =>
  name.replace(/_([a-z0-9])/gu, (_, part: string) => part.toUpperCase())

const reader = (name: SettingName): Reader =>
  name === 'fdlibm'
    ? { helper: 'fdlibmArgument', settings: ['trigonometry', 'mathLibrary'] }
    : name === 'money_locale_c' || name === 'money_digits'
      ? {
          helper:
            name === 'money_digits' ? 'checkMoneyDigitsArgument' : 'checkMoneyLocaleCArgument',
          settings: ['moneyLocale', 'moneyFractionDigits'],
        }
      : { helper: `${camelCase(name)}Argument`, settings: [settingParameter(name).setting] }

const encodingReader: Reader = { helper: 'serverEncodingArgument', settings: ['serverEncoding'] }
const nameReader: Reader = { helper: 'messageName', settings: ['quoteAllIdentifiers'] }

const settingsRead = new Map(
  [...settingNames.map(reader), encodingReader, nameReader].map((item) => [
    item.helper,
    item.settings,
  ]),
)

const literalOf = (value: SettingArgument): ts.Expression =>
  typeof value === 'boolean'
    ? value
      ? factory.createTrue()
      : factory.createFalse()
    : typeof value === 'string'
      ? factory.createStringLiteral(value)
      : value < 0
        ? factory.createPrefixUnaryExpression(
            ts.SyntaxKind.MinusToken,
            factory.createNumericLiteral(-value),
          )
        : factory.createNumericLiteral(value)

/** How a module's expressions read settings: from where, and through what names its readers. */
export interface TypescriptSettingReaders {
  /** A setting as the evaluator takes it. */
  readonly argument: (name: SettingName) => ts.Expression
  /** The client's encoding being UTF8 and the server's encoding, which reading text takes. */
  readonly encodings: () => ts.Expression[]
  /** A name as the server's messages write it. */
  readonly messageName: (plain: string, quoted: string) => ts.Expression
  /** A check's hint, of the sentences its settings leave to say; none where it has none. */
  readonly hint: (parts: readonly CheckHintPart[]) => ts.Expression[]
}

export const typescriptSettingReaders = (
  settings: () => ts.Expression,
  helper: (name: string) => ts.Expression,
): TypescriptSettingReaders => {
  const call = ({ helper: name }: Reader, args: readonly ts.Expression[] = []) =>
    factory.createCallExpression(helper(name), undefined, [settings(), ...args])
  const argument = (name: SettingName) => call(reader(name))
  const holds = (condition: SettingCondition): ts.Expression =>
    condition
      .map((tests) =>
        tests
          .map(({ name, value }): ts.Expression =>
            typeof value === 'boolean'
              ? value
                ? argument(name)
                : factory.createLogicalNot(argument(name))
              : factory.createStrictEquality(argument(name), literalOf(value)),
          )
          .reduce((left, right) => factory.createLogicalAnd(left, right)),
      )
      .reduce((left, right) => factory.createLogicalOr(left, right))
  return {
    argument,
    encodings: () => [argument('client_utf8'), call(encodingReader)],
    messageName: (plain, quoted) =>
      plain === quoted
        ? factory.createStringLiteral(plain)
        : call(nameReader, [
            factory.createStringLiteral(plain),
            factory.createStringLiteral(quoted),
          ]),
    hint: (parts) =>
      parts.length === 0
        ? []
        : parts.every(({ when }) => when === null)
          ? [factory.createStringLiteral(parts.map(({ text }) => text).join(' '))]
          : [
              factory.createCallExpression(helper('checkHint'), undefined, [
                factory.createArrayLiteralExpression(
                  parts.map(({ text, when }) =>
                    when === null
                      ? factory.createStringLiteral(text)
                      : factory.createLogicalAnd(holds(when), factory.createStringLiteral(text)),
                  ),
                  true,
                ),
              ]),
            ],
  }
}

/** The readers of a checks module, whose functions `withSettingsParameter` gives the settings. */
export const checksSettingReaders = typescriptSettingReaders(
  () => factory.createIdentifier(parameterName),
  (name) =>
    factory.createPropertyAccessExpression(factory.createIdentifier(readersNamespace), name),
)

/** The type of settings of which only some are read, of the type `typescriptSettingsImport` imports. */
export const typescriptSettingsRead = (names: readonly string[]): ts.TypeNode =>
  factory.createTypeReferenceNode('Pick', [
    factory.createTypeReferenceNode(settingsType),
    factory.createUnionTypeNode(
      names.map((name) => factory.createLiteralTypeNode(factory.createStringLiteral(name))),
    ),
  ])

export const typescriptSettingsImport = (): ts.ImportDeclaration =>
  factory.createImportDeclaration(
    undefined,
    factory.createImportClause(
      true,
      undefined,
      factory.createNamedImports([
        factory.createImportSpecifier(
          false,
          factory.createIdentifier('Settings'),
          factory.createIdentifier(settingsType),
        ),
      ]),
    ),
    factory.createStringLiteral(typescriptContextModule),
  )

const visitNodes = (node: ts.Node, see: (node: ts.Node) => void): void => {
  see(node)
  ts.forEachChild(node, (child) => visitNodes(child, see))
}

/**
 * A checks module's statements, each function that reads a setting or calls one that does taking
 * the settings first, and passing them on; and the imports of what they then name. The parameter's
 * type names the settings the function reads, itself or through another. A function `always`
 * says takes them, of any kind, whether it reads one or not.
 */
export function withSettingsParameter(
  statements: readonly ts.Statement[],
  always?: (name: string) => boolean,
): {
  readonly imports: ts.Statement[]
  readonly statements: ts.Statement[]
  // The settings each function that takes them reads.
  readonly settings: ReadonlyMap<string, readonly string[]>
} {
  const functions = new Map<string, ts.FunctionDeclaration>()
  for (const statement of statements)
    if (ts.isFunctionDeclaration(statement) && statement.name)
      functions.set(statement.name.text, statement)
  const reads = new Map<string, Set<Setting>>()
  const calls = new Map<string, Set<string>>()
  for (const [name, declaration] of functions) {
    const own = new Set<Setting>()
    const called = new Set<string>()
    visitNodes(declaration.body!, (node) => {
      if (
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === readersNamespace
      )
        for (const setting of settingsRead.get(node.name.text) ?? []) own.add(setting)
      if (ts.isIdentifier(node) && node.text !== name && functions.has(node.text))
        called.add(node.text)
    })
    reads.set(name, own)
    calls.set(name, called)
  }
  for (let grown = true; grown;) {
    grown = false
    for (const [name, called] of calls) {
      const own = reads.get(name)!
      const before = own.size
      for (const item of called) for (const setting of reads.get(item)!) own.add(setting)
      if (own.size !== before) grown = true
    }
  }
  const takes = (name: string): boolean =>
    functions.has(name) && (reads.get(name)!.size > 0 || always?.(name) === true)
  if (![...functions.keys()].some(takes))
    return { imports: [], statements: [...statements], settings: new Map() }
  const settings = () => factory.createIdentifier(parameterName)
  let context!: ts.TransformationContext
  const visit = (node: ts.Node): ts.Node => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      takes(node.expression.text)
    )
      return factory.updateCallExpression(node, node.expression, node.typeArguments, [
        settings(),
        ...ts.visitNodes(node.arguments, visit, ts.isExpression),
      ])
    if (ts.isPropertyAccessExpression(node))
      return factory.updatePropertyAccessExpression(
        node,
        ts.visitNode(node.expression, visit, ts.isExpression),
        node.name,
      )
    // A function given as a value is called without the settings.
    if (ts.isIdentifier(node) && takes(node.text)) {
      const parameters = functions
        .get(node.text)!
        .parameters.filter(({ initializer }) => !initializer)
      return factory.createArrowFunction(
        undefined,
        undefined,
        parameters.map((parameter) =>
          factory.createParameterDeclaration(
            undefined,
            undefined,
            parameter.name,
            undefined,
            parameter.type,
          ),
        ),
        undefined,
        undefined,
        factory.createCallExpression(factory.createIdentifier(node.text), undefined, [
          settings(),
          ...parameters.map((parameter) => parameter.name as ts.Identifier),
        ]),
      )
    }
    return ts.visitEachChild(node, visit, context)
  }
  const parameterType = (names: ReadonlySet<Setting>): ts.TypeNode =>
    always
      ? factory.createTypeReferenceNode(settingsType)
      : typescriptSettingsRead([...names].sort())
  const result = ts.transform(
    [...statements],
    [
      (given) => {
        context = given
        return (statement: ts.Statement) => {
          if (!ts.isFunctionDeclaration(statement) || !statement.name || !statement.body)
            return statement
          const name = statement.name.text
          const body = ts.visitNode(statement.body, visit) as ts.Block
          if (!takes(name)) return statement
          return factory.updateFunctionDeclaration(
            statement,
            statement.modifiers,
            statement.asteriskToken,
            statement.name,
            statement.typeParameters,
            [
              factory.createParameterDeclaration(
                undefined,
                undefined,
                reads.get(name)!.size || [...calls.get(name)!].some(takes)
                  ? parameterName
                  : `_${parameterName}`,
                undefined,
                parameterType(reads.get(name)!),
              ),
              ...statement.parameters,
            ],
            statement.type,
            body,
          )
        }
      },
    ],
  )
  const namespace = [...reads.values()].some((names) => names.size > 0)
  return {
    imports: [
      typescriptSettingsImport(),
      ...(namespace
        ? [
            factory.createImportDeclaration(
              undefined,
              factory.createImportClause(
                false,
                undefined,
                factory.createNamespaceImport(factory.createIdentifier(readersNamespace)),
              ),
              factory.createStringLiteral(typescriptRuntimeHelpersModule('setting-arguments')),
            ),
          ]
        : []),
    ],
    statements: [...result.transformed],
    settings: new Map(
      [...reads].flatMap(([name, own]) => (takes(name) ? [[name, [...own].sort()]] : [])),
    ),
  }
}

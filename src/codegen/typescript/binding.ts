import ts from 'typescript'
import { exportModifier, factory, printFile } from './ast.js'
import { withGeneratedHeader } from '../generated-header.js'
import { memberDecides, type BindingMember } from '../shared/binding-manifest.js'
import { settingFields, type DeclaredSettings } from '../shared/settings.js'

// The settings type of the runtime package, the first member of its `pg` namespace: one optional
// field for each setting a project can declare.
export const typescriptSettingsModule = `/**
 * The facts of a database and its sessions that a value's reading or a function's answer can turn
 * on, each as the project declares it. A field that is absent is not declared: a call that needs
 * it answers that the value is undecided and names the field, and never takes a default.
 */
export interface Settings {
  readonly defaultCollation?: "C";
  readonly defaultCtype?: "C" | "C.UTF-8";
  readonly regexCharacterProfile?: {
    readonly ranges: readonly number[];
    readonly cases: readonly number[];
  };
  readonly serverEncoding?: "UTF8" | "SQL_ASCII" | "LATIN1";
  readonly nativeByteOrder?: "little" | "big";
  readonly maxIdentifierBytes?: number;
  readonly trigonometry?: "fdlibm";
  readonly mathLibrary?: "musl";
  readonly arrayNulls?: boolean;
  readonly quoteAllIdentifiers?: boolean;
  readonly byteaOutput?: "hex" | "escape";
  readonly timeZoneAbbreviations?: "Default";
  readonly timeZone?: string;
  readonly intervalStyle?: "postgres" | "postgres_verbose" | "sql_standard" | "iso_8601";
  readonly dateStyle?: {
    readonly format: "ISO" | "SQL" | "Postgres" | "German";
    readonly order: "MDY" | "DMY" | "YMD";
  };
  readonly xmlOption?: "document" | "content";
  readonly xmlBinary?: "base64" | "hex";
  readonly timeLocale?: "C";
  readonly moneyLocale?: "C";
  readonly numericLocale?: "C";
  readonly moneyFractionDigits?: number;
  readonly extraFloatDigits?: number;
  readonly xpathRecursionLimit?: number;
  readonly xpathPowerOfTenBits?: readonly string[];
  readonly clientEncoding?: "UTF8";
}
`

// The package's sources that hold its settings type and its version, by their paths in it.
export const typescriptRuntimeIdentity = (version: string): Record<string, string> => ({
  'pg.ts': withGeneratedHeader('typescript', typescriptSettingsModule),
  'version.ts': printFile([
    factory.createVariableStatement(
      [exportModifier],
      factory.createVariableDeclarationList(
        [
          factory.createVariableDeclaration(
            'version',
            undefined,
            undefined,
            factory.createAsExpression(
              factory.createStringLiteral(version),
              factory.createTypeReferenceNode('const'),
            ),
          ),
        ],
        ts.NodeFlags.Const,
      ),
    ),
  ]),
})

// The package's entry: the `pg` namespace and the version.
export const typescriptRuntimeEntry = (): string =>
  printFile([
    factory.createExportDeclaration(
      undefined,
      false,
      factory.createNamespaceExport(factory.createIdentifier('pg')),
      factory.createStringLiteral('./pg.js'),
    ),
    factory.createExportDeclaration(
      undefined,
      false,
      factory.createNamedExports([
        factory.createExportSpecifier(false, undefined, factory.createIdentifier('version')),
      ]),
      factory.createStringLiteral('./version.js'),
    ),
  ])

// Where a binding finds the runtime: the package by its name, or a project's own copy of the
// package's sources beside the binding.
export type TypescriptBindingRuntime =
  { readonly kind: 'package'; readonly name: string } | { readonly kind: 'copy' }

const literal = (value: unknown): ts.Expression => {
  if (typeof value === 'string') return factory.createStringLiteral(value)
  if (typeof value === 'boolean') return value ? factory.createTrue() : factory.createFalse()
  if (typeof value === 'number')
    return value < 0
      ? factory.createPrefixUnaryExpression(
          ts.SyntaxKind.MinusToken,
          factory.createNumericLiteral(-value),
        )
      : factory.createNumericLiteral(value)
  if (Array.isArray(value)) return factory.createArrayLiteralExpression(value.map(literal))
  if (value && typeof value === 'object')
    return factory.createObjectLiteralExpression(
      Object.entries(value).map(([name, item]) =>
        factory.createPropertyAssignment(name, literal(item)),
      ),
      true,
    )
  throw new Error(`pgsid: a setting holds ${typeof value}`)
}

const constant = (name: string, value: ts.Expression, type?: ts.TypeNode, exported = false) =>
  factory.createVariableStatement(
    exported ? [exportModifier] : undefined,
    factory.createVariableDeclarationList(
      [factory.createVariableDeclaration(name, undefined, type, value)],
      ts.NodeFlags.Const,
    ),
  )

// The binding's settings module: the project's declared settings as a constant of the package's
// settings type, and the version it was generated for stated against the package's, so that it
// neither compiles nor loads beside a package of another version.
const settingsModule = (
  version: string,
  declared: DeclaredSettings,
  runtime: TypescriptBindingRuntime,
): string => {
  const expected = (): ts.StringLiteral => factory.createStringLiteral(version)
  const imports =
    runtime.kind === 'package'
      ? [
          factory.createImportDeclaration(
            undefined,
            factory.createImportClause(
              false,
              undefined,
              factory.createNamedImports([
                factory.createImportSpecifier(true, undefined, factory.createIdentifier('pg')),
                factory.createImportSpecifier(
                  false,
                  undefined,
                  factory.createIdentifier('version'),
                ),
              ]),
            ),
            factory.createStringLiteral(runtime.name),
          ),
        ]
      : [
          factory.createImportDeclaration(
            undefined,
            factory.createImportClause(
              true,
              undefined,
              factory.createNamespaceImport(factory.createIdentifier('pg')),
            ),
            factory.createStringLiteral('./pg.js'),
          ),
          factory.createImportDeclaration(
            undefined,
            factory.createImportClause(
              false,
              undefined,
              factory.createNamedImports([
                factory.createImportSpecifier(
                  false,
                  undefined,
                  factory.createIdentifier('version'),
                ),
              ]),
            ),
            factory.createStringLiteral('./version.js'),
          ),
        ]
  return printFile([
    ...imports,
    constant(
      'generatedFor',
      factory.createIdentifier('version'),
      factory.createLiteralTypeNode(expected()),
    ),
    factory.createIfStatement(
      factory.createStrictInequality(
        factory.createIdentifier('generatedFor'),
        factory.createParenthesizedExpression(
          factory.createAsExpression(
            expected(),
            factory.createKeywordTypeNode(ts.SyntaxKind.StringKeyword),
          ),
        ),
      ),
      factory.createThrowStatement(
        factory.createNewExpression(factory.createIdentifier('Error'), undefined, [
          factory.createBinaryExpression(
            factory.createStringLiteral(
              `pgsid: this code was generated by pgsid ${version}, and the runtime package beside it is `,
            ),
            ts.SyntaxKind.PlusToken,
            factory.createCallExpression(factory.createIdentifier('String'), undefined, [
              factory.createIdentifier('version'),
            ]),
          ),
        ]),
      ),
    ),
    constant(
      'settings',
      factory.createSatisfiesExpression(
        factory.createAsExpression(
          literal(
            Object.fromEntries(
              settingFields.flatMap(({ name }) =>
                declared[name] === undefined ? [] : [[name, declared[name]]],
              ),
            ),
          ),
          factory.createTypeReferenceNode('const'),
        ),
        factory.createTypeReferenceNode(
          factory.createQualifiedName(factory.createIdentifier('pg'), 'Settings'),
        ),
      ),
      undefined,
      true,
    ),
  ])
}

// What a bound member's declaration names: the parameters a runtime member takes after the
// settings, and a result without the answer that waits on the database, which a member that
// decides under the declared settings never gives.
const boundSupport = `type Rest<F> = F extends (settings: never, ...rest: infer R) => unknown ? R : never;
type Decided<T> = T extends { readonly ok: false; readonly error: infer E } ? { readonly ok: false; readonly error: Exclude<E, { readonly kind: "database" }> } : T;
function decided<T>(result: T): Decided<T> {
  const failure = result as { readonly ok?: unknown; readonly error?: { readonly kind?: unknown } };
  if (failure.ok === false && failure.error?.kind === "database") throw failure.error;
  return result as Decided<T>;
}
`
const supportStatements = (narrowed: boolean): ts.Statement[] => {
  const statements = [
    ...ts.createSourceFile('bound.ts', boundSupport, ts.ScriptTarget.Latest, false).statements,
  ]
  return narrowed ? statements : statements.slice(0, 1)
}

// A package module's binding: everything the module exports, and in place of each member that
// takes the settings, the member with the project's settings given.
const boundModule = (
  specifier: string,
  members: readonly BindingMember[],
  declared: DeclaredSettings,
): string => {
  const narrowed = members.filter((member) => memberDecides(member, declared))
  const member = (name: string): ts.Expression =>
    factory.createPropertyAccessExpression(factory.createIdentifier('runtime'), name)
  const memberType = (name: string): ts.TypeNode =>
    factory.createTypeQueryNode(
      factory.createQualifiedName(factory.createIdentifier('runtime'), name),
    )
  return printFile([
    factory.createImportDeclaration(
      undefined,
      factory.createImportClause(
        false,
        undefined,
        factory.createNamespaceImport(factory.createIdentifier('runtime')),
      ),
      factory.createStringLiteral(specifier),
    ),
    factory.createImportDeclaration(
      undefined,
      factory.createImportClause(
        false,
        undefined,
        factory.createNamedImports([
          factory.createImportSpecifier(false, undefined, factory.createIdentifier('settings')),
        ]),
      ),
      factory.createStringLiteral('./settings.js'),
    ),
    factory.createExportDeclaration(
      undefined,
      false,
      undefined,
      factory.createStringLiteral(specifier),
    ),
    ...supportStatements(narrowed.length > 0),
    ...members.map((item) => {
      const call = factory.createCallExpression(member(item.name), undefined, [
        factory.createIdentifier('settings'),
        factory.createSpreadElement(factory.createIdentifier('rest')),
      ])
      const result = factory.createTypeReferenceNode('ReturnType', [memberType(item.name)])
      const decides = narrowed.includes(item)
      return factory.createFunctionDeclaration(
        [exportModifier],
        undefined,
        item.name,
        undefined,
        [
          factory.createParameterDeclaration(
            undefined,
            factory.createToken(ts.SyntaxKind.DotDotDotToken),
            'rest',
            undefined,
            factory.createTypeReferenceNode('Rest', [memberType(item.name)]),
          ),
        ],
        decides ? factory.createTypeReferenceNode('Decided', [result]) : result,
        factory.createBlock(
          [
            factory.createReturnStatement(
              decides
                ? factory.createCallExpression(factory.createIdentifier('decided'), undefined, [
                    call,
                  ])
                : call,
            ),
          ],
          true,
        ),
      )
    }),
  ])
}

export interface TypescriptBindingInput {
  readonly version: string
  readonly settings: DeclaredSettings
  readonly runtime: TypescriptBindingRuntime
  readonly members: readonly BindingMember[]
}

// A project's binding, each file by its path in the directory that holds it: the settings module,
// and a module for each package module that has a member taking the settings.
export function renderTypescriptBinding(input: TypescriptBindingInput): Record<string, string> {
  const runtime = input.runtime
  // A copy holds none of the package's public modules, so it has no member to bind.
  if (runtime.kind === 'copy' && input.members.length)
    throw new Error('pgsid: a project that copies the runtime has no member to bind')
  const modules = new Map<string, BindingMember[]>()
  for (const member of input.members)
    modules.set(member.typescript.module, [
      ...(modules.get(member.typescript.module) ?? []),
      member,
    ])
  return {
    'settings.ts': settingsModule(input.version, input.settings, runtime),
    ...Object.fromEntries(
      [...modules].map(([module, members]) => [
        `${module}.ts`,
        boundModule(
          runtime.kind === 'package' ? `${runtime.name}/${module}` : module,
          members,
          input.settings,
        ),
      ]),
    ),
  }
}

import ts from 'typescript'
import type { CatalogSnapshot, ColumnInfo, TableInfo } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import type { OutputCheckCases, OutputLiterals } from '../../query/check-cases.js'
import type { SchemaDomainLiterals, SchemaRelationAnalyses } from '../../schema-analysis.js'
import { arrayDimensionsMapping } from '../shared/array-dimensions.js'
import { notNullColumns } from '../shared/check-inputs.js'
import { exportModifier, factory, globalType, identifier, printUsedFile, unionType } from './ast.js'
import { encodeExpression } from './query.js'
import { typescriptArrayDimensions, typescriptCodec } from './sql/codecs.js'
import { typeName } from './type-mapping.js'
import { withSharedRuntimeHelpers } from './runtime-helpers.js'
import { typescriptSettingsImport, typescriptSettingsType } from './setting-parameter.js'

// zod v4 schemas for each table's select, insert and update shapes. Fields take exactly the values
// the generated queries send: booleans, safe integers, bigints, text without a lone surrogate,
// enum labels and CHECK literals natively, every other shape through the query codec's own
// encoder. CHECKs apply as a refinement the caller adds to whichever shape it picked, `.partial()`
// and `.pick()` included, since a column left out of a row leaves the checks reading it undecided.
// An UPDATE through a table with inheritance children may change a row a child stores, which meets
// only what every relation of the tree shares; ONLY, a conflict's update and a partitioned table's
// routing store the row where an INSERT would, except a row a foreign partition stores, which an
// UPDATE leaves there.

export const z = (member: string, args: ts.Expression[] = []): ts.Expression =>
  factory.createCallExpression(
    factory.createPropertyAccessExpression(identifier('z'), member),
    undefined,
    args,
  )

export const method = (target: ts.Expression, member: string, args: ts.Expression[] = []) =>
  factory.createCallExpression(
    factory.createPropertyAccessExpression(target, member),
    undefined,
    args,
  )

// The schema of a value sent as its plain type: text as a string without a lone surrogate, which
// no driver sends.
export const nativeSchema = (schema: string): ts.Expression =>
  schema === 'string'
    ? method(z('string'), 'regex', [
        factory.createRegularExpressionLiteral('/^[^\\uD800-\\uDFFF]*$/u'),
      ])
    : z(schema)

const literal = (kind: OutputLiterals['kind'], value: string): ts.Expression => {
  if (kind === 'string') return factory.createStringLiteral(value)
  if (kind === 'boolean') return value === 'true' ? factory.createTrue() : factory.createFalse()
  const negative = value.startsWith('-')
  const magnitude = negative ? value.slice(1) : value
  const number =
    kind === 'bigint'
      ? factory.createBigIntLiteral(`${magnitude}n`)
      : factory.createNumericLiteral(magnitude)
  return negative ? factory.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, number) : number
}

export const literalSchema = (literals: OutputLiterals): ts.Expression =>
  literals.kind === 'string'
    ? z('enum', [
        factory.createArrayLiteralExpression(
          literals.values.map((value) => factory.createStringLiteral(value)),
        ),
      ])
    : literals.values.length === 1
      ? z('literal', [literal(literals.kind, literals.values[0]!)])
      : z('union', [
          factory.createArrayLiteralExpression(
            literals.values.map((value) => z('literal', [literal(literals.kind, value)])),
          ),
        ])

// The schema of an enum's labels, which reads their plain texts and gives values of the enum.
export const labelSchema = (labels: readonly string[], type: ts.TypeNode): ts.Expression =>
  factory.createAsExpression(
    factory.createAsExpression(
      literalSchema({ kind: 'string', values: [...labels] }),
      factory.createKeywordTypeNode(ts.SyntaxKind.UnknownKeyword),
    ),
    factory.createTypeReferenceNode(factory.createQualifiedName(identifier('z'), 'ZodType'), [
      type,
      unionType(
        labels.map((label) => factory.createLiteralTypeNode(factory.createStringLiteral(label))),
      ),
    ]),
  )

// An evaluator that takes settings, as a function of the row alone.
const underSettings = (evaluator: string, settings: ts.Expression): ts.Expression => {
  const row = identifier('row')
  return factory.createArrowFunction(
    undefined,
    undefined,
    [
      factory.createParameterDeclaration(
        undefined,
        undefined,
        row,
        undefined,
        factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
      ),
    ],
    undefined,
    undefined,
    factory.createCallExpression(identifier(evaluator), undefined, [settings, row]),
  )
}

interface Column {
  column: ColumnInfo
  notNull: boolean
  // Whether every relation of the inheritance tree holds the column NOT NULL.
  notNullTree: boolean
  // Whether its domain does, which binds a row a foreign-data wrapper writes too.
  notNullDomain: boolean
  defaulted: boolean
}

export function renderTypescriptZodSchemas(input: {
  schema: string
  tables: readonly TableInfo[]
  catalog: CatalogSnapshot
  config: Config
  relations: SchemaRelationAnalyses
  // The tables and domains with a CHECK evaluator in checks.ts.
  evaluated: readonly {
    kind: 'table' | 'domain'
    schema: string
    name: string
    // The settings the evaluator reads, which it then takes first.
    settings: readonly string[]
  }[]
  // The literals each domain's CHECKs admit, keyed `schema.name`.
  domains: SchemaDomainLiterals
  storedSemantics: (column: ColumnInfo) => { notNull: boolean; hasDefault: boolean }
}): string {
  if (input.tables.length === 0) return ''
  const mappings = input.config.sql.codegen?.typescript?.mappings.column ?? {}
  const domainEvaluators = new Set<string>()
  let settingsNamed = false
  let tableTypes = false
  const declarations: ts.Statement[] = []
  const evaluators: string[] = []
  for (const table of [...input.tables].sort((left, right) => compare(left.name, right.name))) {
    const tableType = typeName(table.name)
    const analysis = input.relations[`${table.schema}.${table.name}`]
    const inherited = table.relkind !== 'p' && table.hasDescendants
    // The server hands a foreign-data wrapper the row an INSERT into a foreign table writes, or one
    // a partitioned table routes to a foreign partition, and the row an UPDATE changes in a foreign
    // table of the tree, with none of the relation's constraints applied.
    const foreign = {
      insert: table.relkind === 'f' || (table.relkind === 'p' && table.foreignInTree),
      update: table.foreignInTree,
    }
    // Where an UPDATE may change a row an inheritance child or a foreign partition stores, which an
    // INSERT never writes, the caller says which write the row is.
    const writeKinds = inherited || (table.relkind === 'p' && table.foreignInTree)
    const columns: Column[] = table.columns.map((column) => {
      const semantics = input.storedSemantics(column)
      return {
        column,
        notNull: semantics.notNull,
        notNullTree: input.storedSemantics({ ...column, notNull: column.notNullTree }).notNull,
        notNullDomain: input.storedSemantics({ ...column, notNull: false }).notNull,
        defaulted: semantics.hasDefault || column.identity === 'byDefault',
      }
    })
    const field = (
      { column }: Column,
      index: number,
      cases: OutputCheckCases | undefined,
      operation: 'select' | 'insert' | 'update',
    ): ts.Expression => {
      const key = `${table.schema}.${table.name}.${column.name}`
      const mapping = mappings[key]
      const domain = input.catalog.domains.find((item) => item.oid === column.typeOid)
      const literals =
        cases?.literals[index] ??
        (domain ? input.domains[`${domain.schema}.${domain.name}`] : undefined) ??
        undefined
      // A domain's own CHECKs decide its values, as domain input does.
      const evaluatedDomain =
        domain &&
        input.evaluated.find(
          (item) =>
            item.kind === 'domain' && item.schema === domain.schema && item.name === domain.name,
        )
      const domainEvaluator =
        domain && evaluatedDomain
          ? `evaluate${typeName(`${domain.schema}_${domain.name}`)}DomainConstraints`
          : null
      if (domainEvaluator) domainEvaluators.add(domainEvaluator)
      const enumType = input.catalog.enums.find((item) => item.oid === column.typeOid)
      const codec = typescriptArrayDimensions(
        typescriptCodec(column.typeName, input.catalog),
        arrayDimensionsMapping(mapping)?.dimensions,
        `sql.codegen.typescript.mappings.column[${JSON.stringify(key)}].dimensions`,
      )
      const helper = { select: 'InferSelect', insert: 'InferInsert', update: 'InferUpdate' }[
        operation
      ]
      const fieldType = globalType('NonNullable', [
        factory.createIndexedAccessTypeNode(
          factory.createTypeReferenceNode(helper, [
            factory.createTypeReferenceNode(
              factory.createQualifiedName(identifier('tables'), tableType),
            ),
          ]),
          factory.createLiteralTypeNode(factory.createStringLiteral(column.name)),
        ),
      ])
      // A domain's values are branded, so only a check typed as the column's own type yields them.
      if (!domain) {
        if (enumType) {
          tableTypes = true
          return labelSchema(literals?.values ?? enumType.values, fieldType)
        }
        if (literals) return literalSchema(literals)
        if (codec.kind === 'scalar') {
          const native = { Bool: 'boolean', Int: 'int', Bigint: 'bigint', Text: 'string' }[
            codec.name as string
          ]
          if (native) return nativeSchema(native)
        }
      }
      tableTypes = true
      const value = identifier('value')
      const accepted = factory.createCallExpression(identifier('pgsidAccepts'), undefined, [
        factory.createArrowFunction(
          undefined,
          undefined,
          [],
          undefined,
          undefined,
          encodeExpression(codec, value, factory.createStringLiteral(column.name)),
        ),
      ])
      const domainChecked = (expression: ts.Expression): ts.Expression =>
        domainEvaluator
          ? factory.createLogicalAnd(
              expression,
              factory.createCallExpression(identifier('pgsidDomain'), undefined, [
                // A schema is a constant, which no settings are given: a check that turns on one
                // is left to the server.
                evaluatedDomain!.settings.length
                  ? underSettings(domainEvaluator, factory.createObjectLiteralExpression([]))
                  : identifier(domainEvaluator),
                value,
              ]),
            )
          : expression
      const allowed = literals
        ? factory.createLogicalAnd(
            method(
              factory.createArrayLiteralExpression(
                literals.values.map((item) => literal(literals.kind, item)),
              ),
              'includes',
              [
                factory.createAsExpression(
                  value,
                  factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
                ),
              ],
            ),
            accepted,
          )
        : accepted
      return factory.createCallExpression(
        factory.createPropertyAccessExpression(identifier('z'), 'custom'),
        [fieldType],
        [
          factory.createArrowFunction(
            undefined,
            undefined,
            [factory.createParameterDeclaration(undefined, undefined, value)],
            undefined,
            undefined,
            factory.createLogicalAnd(
              factory.createLogicalAnd(
                factory.createStrictInequality(value, factory.createNull()),
                factory.createStrictInequality(value, identifier('undefined')),
              ),
              domainChecked(allowed),
            ),
          ),
          factory.createObjectLiteralExpression([
            factory.createPropertyAssignment(
              'error',
              factory.createStringLiteral(`Expected a ${column.typeName} value`),
            ),
          ]),
        ],
      )
    }
    for (const operation of ['select', 'insert', 'update'] as const) {
      // A row an UPDATE writes anywhere in the tree meets the CHECKs every row stored there meets,
      // and none where a foreign table of the tree may store it.
      const tree = operation === 'update' && inherited
      const cases =
        operation === 'select'
          ? analysis?.outputCases
          : tree
            ? table.foreignInTree
              ? undefined
              : analysis?.outputCases
            : analysis?.writeCases
      const properties = columns.flatMap((item, index) => {
        if (
          operation !== 'select' &&
          (item.column.generated !== 'none' || item.column.identity === 'always')
        )
          return []
        let schema = field(item, index, cases, operation)
        // A read of the table reads every row of its inheritance tree.
        const notNull =
          operation !== 'select' && foreign[operation]
            ? item.notNullDomain
            : operation === 'select' || tree
              ? item.notNullTree
              : item.notNull
        if (!notNull) schema = method(schema, 'nullable')
        if (operation === 'update' || (operation === 'insert' && (item.defaulted || !notNull)))
          schema = method(schema, 'optional')
        return [
          factory.createPropertyAssignment(factory.createStringLiteral(item.column.name), schema),
        ]
      })
      declarations.push(
        factory.createVariableStatement(
          [exportModifier],
          factory.createVariableDeclarationList(
            [
              factory.createVariableDeclaration(
                `${lowerFirst(tableType)}${upperFirst(operation)}Schema`,
                undefined,
                undefined,
                z('object', [factory.createObjectLiteralExpression(properties, true)]),
              ),
            ],
            ts.NodeFlags.Const,
          ),
        ),
      )
    }
    const evaluatedTable = input.evaluated.find(
      (item) => item.kind === 'table' && item.schema === table.schema && item.name === table.name,
    )
    if (evaluatedTable) {
      const evaluator = `evaluate${typeName(`${table.schema}_${table.name}`)}Constraints`
      const reads = evaluatedTable.settings
      if (reads.length) settingsNamed = true
      const evaluatedRow = (row: ts.Expression) =>
        factory.createCallExpression(identifier(evaluator), undefined, [
          ...(reads.length ? [identifier('settings')] : []),
          row,
        ])
      const evaluating = () =>
        reads.length ? underSettings(evaluator, identifier('settings')) : identifier(evaluator)
      evaluators.push(evaluator)
      const schemaType = factory.createTypeReferenceNode('S')
      const write = identifier('write')
      const row = identifier('row')
      declarations.push(
        factory.createFunctionDeclaration(
          [exportModifier],
          undefined,
          `with${tableType}Checks`,
          [
            factory.createTypeParameterDeclaration(
              undefined,
              'S',
              factory.createTypeReferenceNode(
                factory.createQualifiedName(identifier('z'), 'ZodType'),
                [factory.createKeywordTypeNode(ts.SyntaxKind.ObjectKeyword)],
              ),
            ),
          ],
          [
            ...(reads.length
              ? [
                  factory.createParameterDeclaration(
                    undefined,
                    undefined,
                    'settings',
                    undefined,
                    typescriptSettingsType(),
                  ),
                ]
              : []),
            factory.createParameterDeclaration(
              undefined,
              undefined,
              'schema',
              undefined,
              schemaType,
            ),
            ...(writeKinds
              ? [
                  factory.createParameterDeclaration(
                    undefined,
                    undefined,
                    write,
                    undefined,
                    factory.createUnionTypeNode(
                      ['insert', 'update'].map((item) =>
                        factory.createLiteralTypeNode(factory.createStringLiteral(item)),
                      ),
                    ),
                  ),
                ]
              : []),
          ],
          schemaType,
          factory.createBlock([
            factory.createReturnStatement(
              factory.createCallExpression(identifier('pgsidChecked'), undefined, [
                identifier('schema'),
                writeKinds
                  ? factory.createConditionalExpression(
                      factory.createStrictEquality(write, factory.createStringLiteral('insert')),
                      undefined,
                      evaluating(),
                      undefined,
                      factory.createArrowFunction(
                        undefined,
                        undefined,
                        [
                          factory.createParameterDeclaration(
                            undefined,
                            undefined,
                            row,
                            undefined,
                            factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword),
                          ),
                        ],
                        undefined,
                        undefined,
                        table.foreignInTree
                          ? factory.createCallExpression(
                              identifier('pgsidDomainsOnly'),
                              undefined,
                              [evaluatedRow(row)],
                            )
                          : factory.createCallExpression(identifier('pgsidInherited'), undefined, [
                              evaluatedRow(row),
                              factory.createArrayLiteralExpression(
                                table.constraints
                                  .filter(
                                    (constraint) =>
                                      constraint.type === 'check' &&
                                      constraint.enforced &&
                                      constraint.noInherit,
                                  )
                                  .map((constraint) =>
                                    factory.createStringLiteral(constraint.name),
                                  ),
                              ),
                              factory.createArrayLiteralExpression(
                                notNullColumns(table, input.catalog.domains)
                                  .filter((column) => column.kept)
                                  .map((column) => factory.createStringLiteral(column.name)),
                              ),
                            ]),
                      ),
                    )
                  : evaluating(),
              ]),
            ),
          ]),
        ),
      )
    }
  }
  const imports: ts.Statement[] = [
    ...(settingsNamed ? [typescriptSettingsImport()] : []),
    factory.createImportDeclaration(
      undefined,
      factory.createImportClause(
        false,
        undefined,
        factory.createNamedImports([
          factory.createImportSpecifier(false, undefined, identifier('z')),
        ]),
      ),
      factory.createStringLiteral('zod/v4'),
    ),
    ...(tableTypes
      ? [
          factory.createImportDeclaration(
            undefined,
            factory.createImportClause(
              true,
              undefined,
              factory.createNamedImports(
                ['InferInsert', 'InferSelect', 'InferUpdate'].map((name) =>
                  factory.createImportSpecifier(false, undefined, identifier(name)),
                ),
              ),
            ),
            factory.createStringLiteral('../helpers.js'),
          ),
          factory.createImportDeclaration(
            undefined,
            factory.createImportClause(
              true,
              undefined,
              factory.createNamespaceImport(identifier('tables')),
            ),
            factory.createStringLiteral('./tables.js'),
          ),
        ]
      : []),
    ...(evaluators.length || domainEvaluators.size
      ? [
          factory.createImportDeclaration(
            undefined,
            factory.createImportClause(
              false,
              undefined,
              factory.createNamedImports(
                [...evaluators, ...[...domainEvaluators].sort()].map((name) =>
                  factory.createImportSpecifier(false, undefined, identifier(name)),
                ),
              ),
            ),
            factory.createStringLiteral('./checks.js'),
          ),
        ]
      : []),
  ]
  return printUsedFile([...imports, ...withSharedRuntimeHelpers(declarations)])
}

const lowerFirst = (value: string): string => value.charAt(0).toLowerCase() + value.slice(1)
const upperFirst = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1)
const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

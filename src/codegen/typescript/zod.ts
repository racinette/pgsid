import ts from 'typescript'
import type { CatalogSnapshot, ColumnInfo, TableInfo } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import type { OutputCheckCases, OutputLiterals } from '../../query/check-cases.js'
import type { SchemaDomainLiterals, SchemaRelationAnalyses } from '../../schema-analysis.js'
import { arrayDimensionsMapping } from '../shared/array-dimensions.js'
import { notNullColumns } from '../shared/check-inputs.js'
import { exportModifier, factory, identifier, printUsedFile } from './ast.js'
import { codecStatements, encodeExpression } from './query.js'
import { typescriptArrayDimensions, typescriptCodec, typescriptCodecNames } from './sql/codecs.js'
import { typeName } from './type-mapping.js'

// zod v4 schemas for each table's select, insert and update shapes. Fields take exactly the values
// the generated queries send: booleans, safe integers, bigints, text without a lone surrogate,
// enum labels and CHECK literals natively, every other shape through the query codec's own
// encoder. CHECKs apply as a refinement the caller adds to whichever shape it picked, `.partial()`
// and `.pick()` included, since a column left out of a row leaves the checks reading it undecided.
// An UPDATE through a table with inheritance children may change a row a child stores, which meets
// only what every relation of the tree shares; ONLY, a conflict's update and a partitioned table's
// routing store the row where an INSERT would, except a row a foreign partition stores, which an
// UPDATE leaves there.

const helpers = `// A value is accepted where its encoder sends it: one of the wrong shape throws, and one its type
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

export const parsedHelpers = (): ts.Statement[] => {
  const parsed = ts.createSourceFile('zod.ts', helpers, ts.ScriptTarget.ES2022, true)
  const synthesize = (node: ts.Node): void => {
    ts.forEachChild(node, synthesize)
    ts.setTextRange(node, { pos: -1, end: -1 })
  }
  for (const statement of parsed.statements) synthesize(statement)
  return [...parsed.statements]
}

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
  evaluated: readonly { kind: 'table' | 'domain'; schema: string; name: string }[]
  // The literals each domain's CHECKs admit, keyed `schema.name`.
  domains: SchemaDomainLiterals
  storedSemantics: (column: ColumnInfo) => { notNull: boolean; hasDefault: boolean }
}): string {
  if (input.tables.length === 0) return ''
  const mappings = input.config.sql.codegen?.typescript?.mappings.column ?? {}
  const encoders = new Set<string>()
  const domainEvaluators = new Set<string>()
  let custom = false
  let refinesInherited = false
  let refinesForeign = false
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
      const domainEvaluator =
        domain &&
        input.evaluated.some(
          (item) =>
            item.kind === 'domain' && item.schema === domain.schema && item.name === domain.name,
        )
          ? `evaluate${typeName(`${domain.schema}_${domain.name}`)}DomainConstraints`
          : null
      if (domainEvaluator) domainEvaluators.add(domainEvaluator)
      const enumType = input.catalog.enums.find((item) => item.oid === column.typeOid)
      const codec = typescriptArrayDimensions(
        typescriptCodec(column.typeName, input.catalog),
        arrayDimensionsMapping(mapping)?.dimensions,
        `sql.codegen.typescript.mappings.column[${JSON.stringify(key)}].dimensions`,
      )
      // A domain's values are branded, so only a check typed as the column's own type yields them.
      if (!domain) {
        if (literals) return literalSchema(literals)
        if (enumType) return literalSchema({ kind: 'string', values: enumType.values })
        if (codec.kind === 'scalar') {
          const native = { Bool: 'boolean', Int: 'int', Bigint: 'bigint', Text: 'string' }[
            codec.name as string
          ]
          if (native) return nativeSchema(native)
        }
      }
      custom = true
      for (const name of typescriptCodecNames(codec, 'encode')) encoders.add(name)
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
                identifier(domainEvaluator),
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
      const helper =
        operation === 'select'
          ? 'InferSelect'
          : operation === 'insert'
            ? 'InferInsert'
            : 'InferUpdate'
      return factory.createCallExpression(
        factory.createPropertyAccessExpression(identifier('z'), 'custom'),
        [
          factory.createTypeReferenceNode('NonNullable', [
            factory.createIndexedAccessTypeNode(
              factory.createTypeReferenceNode(helper, [
                factory.createTypeReferenceNode(
                  factory.createQualifiedName(identifier('tables'), tableType),
                ),
              ]),
              factory.createLiteralTypeNode(factory.createStringLiteral(column.name)),
            ),
          ]),
        ],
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
    if (
      input.evaluated.some(
        (item) => item.kind === 'table' && item.schema === table.schema && item.name === table.name,
      )
    ) {
      const evaluator = `evaluate${typeName(`${table.schema}_${table.name}`)}Constraints`
      evaluators.push(evaluator)
      if (inherited && !table.foreignInTree) refinesInherited = true
      if (writeKinds && table.foreignInTree) refinesForeign = true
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
                      identifier(evaluator),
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
                              [
                                factory.createCallExpression(identifier(evaluator), undefined, [
                                  row,
                                ]),
                              ],
                            )
                          : factory.createCallExpression(identifier('pgsidInherited'), undefined, [
                              factory.createCallExpression(identifier(evaluator), undefined, [row]),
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
                  : identifier(evaluator),
              ]),
            ),
          ]),
        ),
      )
    }
  }
  const imports: ts.Statement[] = [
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
    ...(custom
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
  const runtime = parsedHelpers().filter(
    (statement) =>
      (ts.isTypeAliasDeclaration(statement) &&
        ['PgsidCheckResult', 'PgsidCheckEvaluations'].includes(statement.name.text) &&
        (domainEvaluators.size > 0 || evaluators.length > 0)) ||
      (ts.isFunctionDeclaration(statement) &&
        ((statement.name?.text === 'pgsidAccepts' && custom) ||
          (statement.name?.text === 'pgsidDomain' && domainEvaluators.size > 0) ||
          (statement.name?.text === 'pgsidChecked' && evaluators.length > 0) ||
          (statement.name?.text === 'pgsidInherited' && refinesInherited) ||
          (statement.name?.text === 'pgsidDomainsOnly' && refinesForeign))),
  )
  return printUsedFile([...imports, ...codecStatements(encoders), ...runtime, ...declarations])
}

const lowerFirst = (value: string): string => value.charAt(0).toLowerCase() + value.slice(1)
const upperFirst = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1)
const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0)

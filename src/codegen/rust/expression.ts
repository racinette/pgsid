import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import type { DescribedType } from '../../contract-gate.js'
import { builtinCallable, builtinTypeIO } from '../../postgres/builtins/inventory.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import {
  plannedExpressionFunction,
  type BinaryExpressionFunction,
} from '../../query/expression-functions.js'
import { checkRustValueEntryNames } from '../shared/check-rust-names.js'
import type { CheckExecutionContext } from '../shared/check-rust-evaluator.js'
import {
  checkRustJsonpathTextInput,
  checkRustValuePrefix,
  checkRustTextInput,
} from '../shared/check-rust-value-types.js'
import { prepareCheckRustValueGroup } from '../shared/check-rust-source.js'
import {
  printItem,
  printRustFile,
  rust,
  type RustExpression,
  type RustItem,
  type RustStatement,
  type RustType,
} from './ast.js'
import { rustEvaluatorArtifacts, rustEvaluatorModules, splitRustItems } from './evaluator.js'
import {
  assertUniqueRustNames,
  GeneratedRustNameCollisionError,
  rustFieldName,
  rustTypeName,
} from './names.js'
import {
  nullableRustType,
  resolveRustColumnType,
  resolveRustType,
  UnsupportedRustTypeError,
  type RustTypeContext,
} from './type-mapping.js'
import { arrayElementFamily, arrayElementIdentity } from '../shared/check-array-types.js'
import { compositeProfile } from '../../sql-semantics/composite-profiles.js'
import { assertDeclaredDimensionTargets, declaredDimensions } from '../shared/array-dimensions.js'
import { InvalidTypeMappingError } from '../shared/invalid-type-mapping.js'

export interface RustExpressionDiagnostic {
  code: 'expression-unsupported' | 'generated-name-collision' | 'invalid-type-mapping'
  severity: 'error'
  queryId: string
  message: string
}

// The values module's types a parameter sends as its text rather than in binary, as their ToSql
// implementations choose; any other type is sent in binary.
export const rustTextParameterValues: ReadonlySet<string> = new Set([
  'Xml',
  'Jsonpath',
  'Tsvector',
  'Tsquery',
  'Aclitem',
])

// tokio-postgres opens every session with client_encoding UTF8, and nothing it sends changes it.
const driverClientEncoding = 'UTF8'

// A parameter reaches the evaluator as the bytes tokio-postgres sends for it, read by the
// function the server would read them with, and the value comes back as the bytes the server
// would send, read by the Rust type's FromSql as a query's row is. The types are built as a
// connection's statement would describe them; their OIDs only label them.
const supportSource = `fn expression_type(oid: u32, name: &str, schema: &str, kind: postgres_types::Kind) -> postgres_types::Type {
    postgres_types::Type::from_oid(oid).unwrap_or_else(|| postgres_types::Type::new(name.to_owned(), oid, kind, schema.to_owned()))
}

fn expression_bytes(value: &(dyn postgres_types::ToSql + Sync), ty: &postgres_types::Type) -> Result<evaluator::checkruntime::ByteaValue, ExpressionError> {
    if !matches!(value.encode_format(ty), postgres_types::Format::Binary) {
        return Err(ExpressionError::Unsupported { reason: "The evaluator reads this parameter only in binary.".to_owned() });
    }
    let mut out = bytes::BytesMut::new();
    match value.to_sql_checked(ty, &mut out).map_err(ExpressionError::Conversion)? {
        postgres_types::IsNull::Yes => Ok(evaluator::checkruntime::ByteaValue::Null),
        postgres_types::IsNull::No => Ok(evaluator::checkruntime::ByteaValue::Value(
            out.iter().map(|byte| format!("{byte:02x}")).collect(),
        )),
    }
}

// The bytes of the text a value is sent as, which the server converts before its input reads them.
fn expression_text(value: &(dyn postgres_types::ToSql + Sync), ty: &postgres_types::Type) -> Result<evaluator::checkruntime::ByteaValue, ExpressionError> {
    if !matches!(value.encode_format(ty), postgres_types::Format::Text) {
        return Err(ExpressionError::Unsupported { reason: "The evaluator reads this parameter only as text.".to_owned() });
    }
    let mut out = bytes::BytesMut::new();
    match value.to_sql_checked(ty, &mut out).map_err(ExpressionError::Conversion)? {
        postgres_types::IsNull::Yes => Ok(evaluator::checkruntime::ByteaValue::Null),
        postgres_types::IsNull::No => Ok(evaluator::checkruntime::ByteaValue::Value(
            out.iter().map(|byte| format!("{byte:02x}")).collect(),
        )),
    }
}

// A value only the database decides says why and names the declarable settings it waits on, as a
// CHECK's evaluation does, where the evaluation tells them through the requirement code given.
fn expression_value<V: postgres_types::FromSqlOwned>(ty: &postgres_types::Type, value: evaluator::checkruntime::ByteaValue, requirement: impl FnOnce() -> i32) -> Result<V, ExpressionError> {
    let raw: Option<Vec<u8>> = match value {
        evaluator::checkruntime::ByteaValue::Value(hex) => Some(
            (0..hex.len() / 2)
                .map(|index| u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).unwrap_or(0))
                .collect(),
        ),
        evaluator::checkruntime::ByteaValue::Null => None,
        evaluator::checkruntime::ByteaValue::Error(error) => {
            let mut code = String::new();
            let mut state = error.state;
            for _ in 0..5 {
                code.insert(0, char::from_digit(state % 36, 36).unwrap_or('0').to_ascii_uppercase());
                state /= 36;
            }
            return Err(ExpressionError::Sql(SqlError::new(code, expression_message(error))));
        }
        evaluator::checkruntime::ByteaValue::Unimplemented => {
            return Err(ExpressionError::Unsupported { reason: "The evaluator does not implement the behaviour the value needs.".to_owned() })
        }
        _ => {
            let reason = requirement();
            return Err(ExpressionError::Database {
                waits: evaluator::checkruntime::check_requirement_waits(reason)
                    .into_iter()
                    .filter_map(|wait| match wait {
                        evaluator::checkruntime::TextValue::Value(name) => Some(name),
                        _ => None,
                    })
                    .collect(),
                reason: match evaluator::checkruntime::check_requirement_message(reason) {
                    evaluator::checkruntime::TextValue::Value(message) => message.trim_end().to_owned(),
                    _ => "The value depends on the database or the session.".to_owned(),
                },
            })
        }
    };
    V::from_sql_nullable(ty, raw.as_deref()).map_err(ExpressionError::Conversion)
}

const EXPRESSION_CHARACTER_NOT_IN_REPERTOIRE: u32 = 3452617;

// The server's message for an error, where the error's SQLSTATE says what it names. Only receiving
// a parameter's text raises this one, and that text is a Rust string, valid UTF-8, so the one byte
// the server's validation of it refuses is a NUL. Any other error takes its SQLSTATE's message.
fn expression_message(error: evaluator::checkruntime::SqlError) -> String {
    if error.state == EXPRESSION_CHARACTER_NOT_IN_REPERTOIRE {
        return "invalid byte sequence for encoding \\"UTF8\\": 0x00".to_owned();
    }
    evaluator::checkruntime::sql_error_message(error).message.to_owned()
}

fn expression_read(value: evaluator::checkruntime::ByteaValue, requirement: impl FnOnce() -> i32) -> Result<(), ExpressionError> {
    expression_value::<Option<Vec<u8>>>(&postgres_types::Type::BYTEA, value, requirement).map(|_| ())
}
`

// The evaluator items the support source calls, besides the entries and receive functions.
const supportRoots = [
  'checkruntime::ByteaValue',
  'checkruntime::TextValue',
  'checkruntime::sql_error_message',
  'checkruntime::check_requirement_message',
  'checkruntime::check_requirement_waits',
]

/**
 * The module of one expression file, with the evaluator it carries in a directory beside it: for
 * each expression a struct of its parameters and a function computing its value. `root` is the
 * generated schema tree's path in the crate; `stem` is the module's file name without `.rs`.
 */
export function renderRustExpressionModule(
  analyses: readonly QueryAnalysisItem[],
  catalog: CatalogSnapshot,
  config: Config,
  root: readonly string[],
): {
  content: string | null
  // Files under the module's own directory.
  files: readonly { path: string; content: string }[]
  diagnostics: RustExpressionDiagnostic[]
} {
  const ordered = [...analyses].sort(
    (left, right) => left.query.definition.sourceStart - right.query.definition.sourceStart,
  )
  const failure = (
    code: RustExpressionDiagnostic['code'],
    message: string,
    queryId: string,
  ): ReturnType<typeof renderRustExpressionModule> => ({
    content: null,
    files: [],
    diagnostics: [{ code, severity: 'error', queryId, message }],
  })
  try {
    assertUniqueRustNames(
      ordered.map((item) => ({
        source: item.query.name,
        generated: rustFieldName(item.query.name),
      })),
      'expression',
    )
  } catch (error) {
    if (!(error instanceof GeneratedRustNameCollisionError)) throw error
    return failure(
      'generated-name-collision',
      error.message,
      ordered[0]?.query.id ?? '<expressions>',
    )
  }
  const bound: BinaryExpressionFunction[] = []
  for (const analysis of ordered) {
    const binding = analysis.expressionBindings?.binary
    if (binding?.kind !== 'bound')
      return failure(
        'expression-unsupported',
        `Expression ${JSON.stringify(analysis.query.name)} cannot be evaluated outside the database: ${binding?.reason ?? 'it did not bind'}`,
        analysis.query.id,
      )
    bound.push(binding.function)
  }
  const checks = config.sql.codegen?.checks ?? {}
  const executionContext: CheckExecutionContext = {
    ...checks,
    clientEncoding: driverClientEncoding,
    // An expression function returns one answer, so rows whose order SQL leaves open take the
    // evaluator's.
    rowOrder: 'sorted',
  }
  const planned = bound.map((item) => plannedExpressionFunction(item.planning, executionContext))
  // Each entry's value, then the parameter reads of those that have parameters, each recording
  // which entry it reads for.
  const reads = planned.flatMap((item, index) => (item.bind ? [{ index, bind: item.bind }] : []))
  const group = prepareCheckRustValueGroup(
    [
      ...ordered.map((analysis, index) => ({
        expression: planned[index]!.value,
        type: 'pg_catalog.bytea',
        ...checkRustValueEntryNames('expression', analysis.query.name),
      })),
      ...reads.map(({ index, bind }) => ({
        expression: bind,
        type: 'pg_catalog.bytea',
        ...checkRustValueEntryNames('bind', ordered[index]!.query.name),
      })),
    ],
    executionContext,
  )
  const bindEntries = new Map(
    reads.map(({ index }, at) => [index, group.values[ordered.length + at]!] as const),
  )
  for (const [position, entry] of group.values.entries()) {
    const index = position < ordered.length ? position : reads[position - ordered.length]!.index
    if (entry.kind === 'unsupported')
      return failure(
        'expression-unsupported',
        `Expression ${JSON.stringify(ordered[index]!.query.name)} cannot be evaluated outside the database: ${entry.reason}`,
        ordered[index]!.query.id,
      )
  }
  if (!group.parts) return { content: null, files: [], diagnostics: [] }

  const context: RustTypeContext = {
    depth: 0,
    root,
    modules: config.sql.codegen?.rust?.schema?.names ?? {},
    searchPath: config.sql.searchPath,
  }
  const described = new Map<number, DescribedType>()
  const roots = new Set<string>(supportRoots)
  const items: RustItem[] = [
    { kind: 'use', path: [...root, 'pgsid', 'ExpressionError'].join('::') },
    { kind: 'use', path: [...root, 'pgsid', 'SqlError'].join('::') },
    {
      kind: 'mod',
      name: 'evaluator',
      attributes: [
        {
          path: 'allow',
          arguments: [
            'dead_code',
            'unused_imports',
            'unused_variables',
            'unused_mut',
            'unused_assignments',
            'irrefutable_let_patterns',
            'non_snake_case',
            'non_camel_case_types',
            'clippy::all',
          ],
        },
      ],
    },
  ]
  const typeFunction = (oid: number): string => `expression_type_${oid}`
  for (const [index, analysis] of ordered.entries()) {
    const entry = group.values[index]!
    if (entry.kind !== 'supported') continue
    const expression = bound[index]!
    const queryId = analysis.query.id
    const name = analysis.query.name
    for (const type of analysis.description?.types ?? []) described.set(type.oid, type)
    const parameterTypes = analysis.description?.parameterTypes ?? []
    const parameterOids = analysis.description?.parameterTypeOids ?? []
    const valueOid = analysis.description?.columnTypeOids?.[0]
    if (valueOid === undefined || parameterOids.length !== analysis.contract.params.length)
      return failure(
        'invalid-type-mapping',
        `Expression ${JSON.stringify(name)} has no described type OIDs`,
        queryId,
      )
    const named = new Map(
      analysis.query.definition.parameters.map((parameter) => [parameter.index, parameter.name]),
    )
    let parameters: { field: string; source: string; type: RustType; oid: number }[]
    let value: RustType
    // An array takes the dimensions its entry declares, and one dimension otherwise.
    const definition = analysis.query.definition
    const valueName = analysis.description?.columns?.[0] ?? ''
    try {
      assertDeclaredDimensionTargets(definition, analysis.contract.params.length, [valueName])
      parameters = analysis.contract.params.map((parameter, position) => {
        const source = named.get(position + 1) ?? `param_${position + 1}`
        return {
          field: rustFieldName(source),
          source,
          oid: parameterOids[position]!,
          type: nullableRustType(
            resolveRustColumnType(
              {
                typeName: parameterTypes[position] ?? 'unknown',
                typeOid: parameterOids[position]!,
              },
              declaredDimensions(definition, { parameter: position + 1 }, parameterTypes[position])
                ?.dimensions,
              catalog,
              context,
            ),
            parameter.notNull,
          ),
        }
      })
      assertUniqueRustNames(
        parameters.map((item) => ({ source: item.source, generated: item.field })),
        `parameter in expression ${name}`,
      )
      const valueType = analysis.description?.columnTypes?.[0] ?? 'unknown'
      value = nullableRustType(
        resolveRustColumnType(
          { typeName: valueType, typeOid: valueOid },
          declaredDimensions(definition, { column: valueName }, valueType)?.dimensions,
          catalog,
          context,
        ),
        analysis.contract.outputs[0]?.notNull ?? false,
      )
    } catch (error) {
      if (!(
        error instanceof InvalidTypeMappingError ||
        error instanceof UnsupportedRustTypeError ||
        error instanceof GeneratedRustNameCollisionError
      ))
        throw error
      return failure('invalid-type-mapping', error.message, queryId)
    }

    const statements: RustStatement[] = []
    const bindEntry = bindEntries.get(index)
    const reading = bindEntry?.kind === 'supported' ? bindEntry : null
    // Every parameter an entry reads, each received once for both entries.
    const inputs = new Map<string, RustExpression>()
    const read = [...(reading?.inputs ?? []), ...entry.inputs].filter(
      (input, at, all) => all.findIndex((other) => other.name === input.name) === at,
    )
    for (const [position, input] of read.entries()) {
      const number = Number(input.name.slice(1))
      const parameter = parameters[number - 1]
      const received = expression.parameters.find((item) => item.number === number)
      if (!parameter || !received)
        return failure(
          'invalid-type-mapping',
          `Expression input ${input.name} names no parameter`,
          queryId,
        )
      const variable = `input_${position + 1}`
      const sent = rust.ref_(rust.field(rust.ident('params'), parameter.field))
      const ty = rust.ref_(rust.call(rust.ident(typeFunction(parameter.oid))))
      if (received.type.kind === 'composite') {
        const reading = recordReceiving(
          received.type,
          input.type,
          described,
          executionContext,
          (type) => resolveRustType(type.name, catalog, context, type.oid),
        )
        if (typeof reading === 'string')
          return failure(
            'expression-unsupported',
            `Expression ${JSON.stringify(name)} cannot be evaluated outside the database: ${reading}`,
            queryId,
          )
        for (const item of reading.roots) roots.add(item)
        statements.push(
          ...reading.statements(
            variable,
            rust.try(rust.call(rust.ident('expression_bytes'), sent, ty)),
          ),
        )
        inputs.set(input.name, rust.ident(variable))
        continue
      }
      if (received.type.kind === 'array') {
        const element = described.get(received.type.element)
        const reading = element
          ? arrayReceiving(element, input.type, executionContext, (type) =>
              resolveRustType(type.name, catalog, context, type.oid),
            )
          : `the element type of a ${received.type.name} parameter is not described`
        if (typeof reading === 'string')
          return failure(
            'expression-unsupported',
            `Expression ${JSON.stringify(name)} cannot be evaluated outside the database: ${reading}`,
            queryId,
          )
        for (const item of reading.roots) roots.add(item)
        statements.push(
          ...reading.statements(
            variable,
            rust.try(rust.call(rust.ident('expression_bytes'), sent, ty)),
            received.type.element,
          ),
        )
        inputs.set(input.name, rust.ident(variable))
        continue
      }
      const reading = receiving(received.type, parameter.type, executionContext)
      if (typeof reading === 'string')
        return failure(
          'expression-unsupported',
          `Expression ${JSON.stringify(name)} cannot be evaluated outside the database: ${reading}`,
          queryId,
        )
      roots.add(reading.root)
      for (const item of reading.roots) roots.add(item)
      const carried = rust.try(rust.call(rust.ident(reading.carrier), sent, ty))
      statements.push(
        rust.let(
          variable,
          rust.call(
            rust.expressionPath('evaluator', ...reading.root.split('::')),
            reading.through
              ? rust.call(
                  rust.expressionPath('evaluator', ...reading.through.root.split('::')),
                  carried,
                  ...reading.through.arguments,
                )
              : carried,
            ...reading.arguments,
          ),
        ),
      )
      inputs.set(input.name, rust.ident(variable))
    }
    // An entry takes its inputs by value, so the reads take copies the value's entry still has.
    const called = (
      entryName: string,
      item: { inputs: readonly { name: string }[] },
      copied = false,
    ) => {
      roots.add(`checks::${entryName}`)
      return rust.call(
        rust.expressionPath('evaluator', 'checks', entryName),
        ...item.inputs.map((input) => {
          const value = inputs.get(input.name)!
          return copied ? rust.method(value, 'clone') : value
        }),
      )
    }
    // An entry's value and, called only for a value the database decides, the requirement code
    // naming the settings it waits on, where the entry's value can name any; the value takes
    // copies of the inputs the requirement's entry is then given.
    const answer = (
      item: {
        entryName: string
        requirementEntryName?: string
        inputs: readonly { name: string }[]
      },
      copied: boolean,
    ): RustExpression[] => [
      called(item.entryName, item, copied || item.requirementEntryName !== undefined),
      {
        kind: 'closure',
        parameters: [],
        move: item.requirementEntryName !== undefined && !copied,
        body:
          item.requirementEntryName === undefined
            ? rust.number(-1)
            : called(item.requirementEntryName, item, copied),
      },
    ]
    // The server reads every parameter before it plans the statement.
    if (reading)
      statements.push(
        rust.expression(
          rust.try(rust.call(rust.ident('expression_read'), ...answer(reading, true))),
        ),
      )
    statements.push(
      rust.return(
        rust.call(
          { kind: 'path', path: ['expression_value'], generics: [value] },
          rust.ref_(rust.call(rust.ident(typeFunction(valueOid)))),
          ...answer(entry, false),
        ),
      ),
    )
    const paramsName = `${rustTypeName(name)}Params`
    if (parameters.length)
      items.push({
        kind: 'struct',
        name: paramsName,
        visibility: 'pub',
        attributes: [rust.derive('Debug', 'Clone', 'PartialEq')],
        doc: `The parameters of ${name}.`,
        fields: {
          kind: 'struct',
          items: parameters.map((item) => ({
            name: item.field,
            type: item.type,
            visibility: 'pub',
          })),
        },
      })
    items.push({
      kind: 'fn',
      name: rustFieldName(name),
      visibility: 'pub',
      doc: `The value of ${name}, computed as the server would compute it.`,
      parameters: parameters.length
        ? [{ pattern: rust.binding('params'), type: rust.ref(rust.path(paramsName)) }]
        : [],
      result: rust.generic('Result', value, rust.path('ExpressionError')),
      body: statements,
    })
  }

  // A function building each type, after the types it is built from.
  for (const type of described.values()) {
    const [schema, typname] = qualifiedParts(type.name)
    const kind = (variant: string, ...rest: RustExpression[]): RustExpression =>
      rest.length
        ? rust.call(rust.expressionPath('postgres_types', 'Kind', variant), ...rest)
        : rust.expressionPath('postgres_types', 'Kind', variant)
    const built = (oid: number): RustExpression => rust.call(rust.ident(typeFunction(oid)))
    const owned = (text: string): RustExpression => rust.method(rust.string(text), 'to_owned')
    const kindOf: RustExpression =
      type.kind === 'enum'
        ? kind('Enum', rust.macro('vec', ...type.labels.map(owned)))
        : type.kind === 'domain'
          ? kind('Domain', built(type.base))
          : type.kind === 'array'
            ? kind('Array', built(type.element))
            : type.kind === 'range'
              ? kind('Range', built(type.subtype))
              : type.kind === 'multirange'
                ? kind('Multirange', built(type.range))
                : type.kind === 'composite'
                  ? kind(
                      'Composite',
                      rust.macro(
                        'vec',
                        ...type.fields.map((field) =>
                          rust.call(
                            rust.expressionPath('postgres_types', 'Field', 'new'),
                            owned(field.name),
                            built(field.type),
                          ),
                        ),
                      ),
                    )
                  : type.kind === 'pseudo'
                    ? kind('Pseudo')
                    : kind('Simple')
    items.push({
      kind: 'fn',
      name: typeFunction(type.oid),
      parameters: [],
      result: rust.path('postgres_types', 'Type'),
      body: [
        rust.return(
          rust.call(
            rust.ident('expression_type'),
            rust.number(type.oid),
            rust.string(typname),
            rust.string(schema),
            kindOf,
          ),
        ),
      ],
    })
  }

  const checksModule = {
    name: 'checks',
    dependencies: ['checkruntime', 'pg_catalog'],
    items: splitRustItems(
      [
        ...group.parts.evaluatorItems.map((item) => printItem(item)),
        ...group.parts.sharedDeclarations.flatMap((declaration) =>
          declaration.items.map((item) => printItem(item)),
        ),
      ].join('\n'),
    ),
  }
  return {
    content: `${printRustFile(items)}\n${supportSource}`,
    files: rustEvaluatorArtifacts('evaluator', [...roots], [checksModule]).map((file) => ({
      path: file.path,
      content: file.content,
    })),
    diagnostics: [],
  }
}

// How a parameter's value reaches the evaluator: the support function carrying it, as bytes or
// as its text's bytes, the function converting the text as the server does before its input
// function reads it, and the evaluator function reading it with its arguments after the carried
// value; or why it cannot.
function receiving(
  type: DescribedType,
  rustType: RustType,
  context: CheckExecutionContext,
  modifier = -1,
):
  | {
      carrier: string
      through?: { root: string; arguments: RustExpression[] }
      root: string
      arguments: RustExpression[]
      roots: string[]
    }
  | string {
  const valueName = rustValueName(rustType)
  if (valueName && rustTextParameterValues.has(valueName)) {
    const input =
      type.name === 'pg_catalog.jsonpath'
        ? checkRustJsonpathTextInput(context)
        : checkRustTextInput(type.name, context)
    if (!input) return `the evaluator cannot read a ${type.name} parameter's text`
    // The server converts a parameter's text from the client's encoding before the type's input
    // reads it, as it converts a text it receives in binary.
    const textReceive = builtinTypeIO('pg_catalog.text')?.receive
    const converting = textReceive ? receiveFunction(textReceive, type, context, modifier) : null
    if (typeof converting === 'string' || converting === null)
      return converting ?? `the evaluator cannot convert a ${type.name} parameter's text`
    return {
      roots: [converting.root, ...converting.roots],
      carrier: 'expression_text',
      through: { root: converting.root, arguments: converting.arguments },
      root: `${input.module === 'operations' ? 'pg_catalog' : 'checkruntime'}::${input.callable}`,
      arguments: input.args.map((argument) =>
        typeof argument === 'boolean' ? rust.bool(argument) : rust.number(argument),
      ),
    }
  }
  if (!type.receive) return `a ${type.name} parameter has no binary input`
  const reading = receiveFunction(type.receive, type, context, modifier)
  if (typeof reading === 'string') return reading
  return { carrier: 'expression_bytes', ...reading }
}

// The evaluator's port of a receive function, with its arguments after the bytes it reads.
function receiveFunction(
  signature: string,
  type: DescribedType,
  context: CheckExecutionContext,
  modifier: number,
): { root: string; arguments: RustExpression[]; roots: string[] } | string {
  const callable = builtinCallable(signature)
  if (callable?.kind !== 'function' || callable.schema !== 'pg_catalog')
    return `a ${type.name} parameter is read by a function outside pg_catalog`
  const parameters = evaluatorParameters(callable.rustName)
  if (!parameters) return `the evaluator has no ${callable.name} to read a ${type.name} parameter`
  const arguments_: RustExpression[] = []
  const roots: string[] = []
  const runtime = (name: string, value: RustExpression): RustExpression => {
    roots.push(`checkruntime::${name}`)
    return rust.call(rust.expressionPath('evaluator', 'checkruntime', name), value)
  }
  for (const parameter of parameters.slice(1)) {
    // A parameter is received with no type modifier and a record's column with its own, each
    // with its type's OID, as the server passes a type without an element type.
    if (parameter === 'modifier') arguments_.push(runtime('make_int4_value', rust.number(modifier)))
    else if (parameter === '_element')
      arguments_.push(runtime('make_oid_value', rust.number(`${type.oid}i64`)))
    else if (parameter === 'client_utf8')
      arguments_.push(rust.bool(context.clientEncoding === 'UTF8'))
    else if (parameter === 'server_utf8')
      arguments_.push(rust.bool(context.serverEncoding === 'UTF8'))
    else if (parameter === 'identifier_limit')
      arguments_.push(rust.number(context.maxIdentifierBytes ?? -1))
    else return `the evaluator's ${callable.name} takes ${parameter}, which no setting gives`
  }
  return { root: `pg_catalog::${callable.rustName}`, arguments: arguments_, roots }
}

// An array parameter, read as array_recv reads one: its header and each element's bytes, then
// each element through its type's own receive function, in order, then the array assembled from
// them, tagged with the element type the evaluator's input expects.
function arrayReceiving(
  element: DescribedType,
  inputType: string,
  context: CheckExecutionContext,
  elementRustType: (type: DescribedType) => RustType,
):
  | {
      roots: string[]
      statements: (variable: string, bytes: RustExpression, elementOid: number) => RustStatement[]
    }
  | string {
  if (!inputType.startsWith('array:'))
    return `the evaluator does not read a ${element.name} array as an array`
  const elementType = inputType.slice(6)
  const family = arrayElementFamily(elementType)
  if (family === null || element.kind === 'domain' || elementType.startsWith('domain:'))
    return `the evaluator does not read an array of ${element.name}`
  const valueName = rustValueName(elementRustType(element))
  if (valueName && rustTextParameterValues.has(valueName))
    return `an array of ${element.name} holds values its driver sends as text`
  const reading = receiving(element, elementRustType(element), context)
  if (typeof reading === 'string') return reading
  if (reading.carrier !== 'expression_bytes')
    return `the evaluator does not read an array of ${element.name}`
  const prefix = checkRustValuePrefix(elementType)
  const runtime = (name: string) => rust.expressionPath('evaluator', ...name.split('::'))
  return {
    roots: [
      reading.root,
      ...reading.roots,
      'pg_catalog::array_receive_start',
      'pg_catalog::array_receive_cells',
      'pg_catalog::array_receive_finish',
      `checkruntime::array_element_from_${prefix}`,
    ],
    statements: (variable, bytes, elementOid) => {
      const plan = `${variable}_plan`,
        elements = `${variable}_elements`
      return [
        rust.let(
          plan,
          rust.call(
            runtime('pg_catalog::array_receive_start'),
            bytes,
            rust.number(`${elementOid}i64`),
          ),
        ),
        rust.let(elements, rust.call(rust.expressionPath('Vec', 'new')), undefined, true),
        {
          kind: 'for',
          pattern: rust.binding('cell'),
          iterable: rust.call(
            runtime('pg_catalog::array_receive_cells'),
            rust.ref_(rust.ident(plan)),
          ),
          body: [
            rust.expression(
              rust.method(
                rust.ident(elements),
                'push',
                rust.call(
                  runtime(`checkruntime::array_element_from_${prefix}`),
                  rust.call(runtime(reading.root), rust.ident('cell'), ...reading.arguments),
                ),
              ),
            ),
          ],
        },
        rust.let(
          variable,
          rust.call(
            runtime('pg_catalog::array_receive_finish'),
            rust.ident(plan),
            rust.ident(elements),
            rust.string(arrayElementIdentity(elementType)),
            rust.number(family),
          ),
        ),
      ]
    },
  }
}

// A record parameter, read as record_recv reads one: its column count and each column's type and
// bytes first, then each column through its type's own receive function with its declared type
// modifier, in order, then the record assembled from them as the evaluator's input expects it.
function recordReceiving(
  type: Extract<DescribedType, { kind: 'composite' }>,
  inputType: string,
  described: ReadonlyMap<number, DescribedType>,
  context: CheckExecutionContext,
  fieldRustType: (type: DescribedType) => RustType,
):
  | {
      roots: string[]
      statements: (variable: string, bytes: RustExpression) => RustStatement[]
    }
  | string {
  const profile = compositeProfile(inputType)
  const definition = profile?.graph.definitions.find((item) => item.identity === profile.identity)
  if (!profile || !definition) return `the evaluator does not read a ${type.name} record`
  if (
    definition.attributeCount !== definition.fields.length ||
    definition.fields.length !== type.fields.length
  )
    return `a ${type.name} record has dropped columns`
  const runtime = (name: string) => rust.expressionPath('evaluator', ...name.split('::'))
  const roots = [
    'pg_catalog::record_receive_start',
    'pg_catalog::record_receive_cell',
    'pg_catalog::record_receive_finish',
  ]
  const columns: { root: string; arguments: RustExpression[]; prefix: string }[] = []
  for (const [index, field] of type.fields.entries()) {
    const fieldType = described.get(field.type)
    if (!fieldType) return `the type of ${type.name}'s column ${field.name} is not described`
    if (fieldType.kind !== 'base')
      return `the evaluator does not read a ${fieldType.name} column of a record`
    const valueName = rustValueName(fieldRustType(fieldType))
    if (valueName && rustTextParameterValues.has(valueName))
      return `a ${type.name} record holds values its driver sends as text`
    const reading = receiving(
      fieldType,
      fieldRustType(fieldType),
      context,
      definition.fields[index]!.typeMod,
    )
    if (typeof reading === 'string') return reading
    if (reading.carrier !== 'expression_bytes')
      return `the evaluator does not read a ${fieldType.name} column of a record`
    const prefix = checkRustValuePrefix(definition.fields[index]!.type)
    roots.push(reading.root, ...reading.roots, `checkruntime::array_element_from_${prefix}`)
    columns.push({ root: reading.root, arguments: reading.arguments, prefix })
  }
  return {
    roots,
    statements: (variable, bytes) => {
      const plan = `${variable}_plan`,
        fields = `${variable}_fields`
      return [
        rust.let(
          plan,
          rust.call(
            runtime('pg_catalog::record_receive_start'),
            bytes,
            rust.string(type.fields.map((field) => field.type).join(',')),
          ),
        ),
        rust.let(
          fields,
          rust.macro(
            'vec',
            ...columns.map((column, index) =>
              rust.call(
                runtime(`checkruntime::array_element_from_${column.prefix}`),
                rust.call(
                  runtime(column.root),
                  rust.call(
                    runtime('pg_catalog::record_receive_cell'),
                    rust.ref_(rust.ident(plan)),
                    rust.number(index),
                  ),
                  ...column.arguments,
                ),
              ),
            ),
          ),
        ),
        rust.let(
          variable,
          rust.call(
            runtime('pg_catalog::record_receive_finish'),
            rust.ident(plan),
            rust.ident(fields),
            rust.string(profile.identity),
          ),
        ),
      ]
    },
  }
}

// The parameter names of a pg_catalog function the evaluator implements, or null.
function evaluatorParameters(name: string): string[] | null {
  const module = rustEvaluatorModules().find((item) => item.name === 'pg_catalog')
  const item = module?.items.find((candidate) => candidate.name === name)
  if (!item) return null
  const open = item.text.indexOf('(', item.text.indexOf(`fn ${name}`))
  const names: string[] = []
  let depth = 0
  let start = open + 1
  for (let index = open + 1; index < item.text.length; index++) {
    const char = item.text[index]
    if (char === '(' || char === '<') depth++
    else if ((char === ')' || char === '>') && depth > 0) depth--
    else if ((char === ',' || char === ')') && depth === 0) {
      const parameter = item.text.slice(start, index).trim()
      if (parameter) names.push(parameter.slice(0, parameter.indexOf(':')).trim())
      if (char === ')') break
      start = index + 1
    }
  }
  return names
}

const rustValueName = (type: RustType): string | null => {
  let inner = type
  while (inner.kind === 'path' && inner.path.length === 1 && inner.path[0] === 'Option')
    inner = inner.generics![0]!
  return inner.kind === 'path' && inner.path.at(-2) === 'pgsid' ? inner.path.at(-1)! : null
}

// A described name's schema and name, unquoted.
const qualifiedParts = (name: string): [string, string] => {
  const parts: string[] = []
  let current = ''
  let quoted = false
  for (let index = 0; index < name.length; index++) {
    const char = name[index]!
    if (char === '"') {
      if (quoted && name[index + 1] === '"') {
        current += '"'
        index++
      } else quoted = !quoted
    } else if (char === '.' && !quoted) {
      parts.push(current)
      current = ''
    } else current += char
  }
  parts.push(current)
  return [parts[0]!, parts.slice(1).join('.')]
}

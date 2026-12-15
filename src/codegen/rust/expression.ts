import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config } from '../../config/schema.js'
import type { DescribedType } from '../../contract-gate.js'
import { builtinCallable, builtinTypeIO } from '../../postgres/builtins/inventory.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import {
  plannedExpressionFunction,
  type BinaryExpressionFunction,
  type PlannedExpressionFunction,
} from '../../query/expression-functions.js'
import { checkRustValueEntryNames } from '../shared/check-rust-names.js'
import { formatSqlTypeBe, type CheckExecutionContext } from '../shared/check-rust-evaluator.js'
import {
  checkRustJsonpathTextInput,
  checkRustValuePrefix,
  checkRustTextInput,
} from '../shared/check-rust-value-types.js'
import { prepareCheckRustValueGroup } from '../shared/check-rust-source.js'
import {
  createExpressionModuleOutcomeAnalyzer,
  isFallibleOutcome,
  isFullyOpenOutcome,
  unwrapDomainBaseType,
  type BinaryParameterInputFact,
  type ExpressionOutcomeSummary,
} from '../shared/expression-outcomes.js'
import { evaluatorParameters } from '../shared/parameter-text.js'
import {
  printRustFile,
  rust,
  type RustExpression,
  type RustItem,
  type RustPattern,
  type RustStatement,
  type RustType,
  type RustVariant,
} from './ast.js'
import { rustEvaluatorArtifacts, rustExpressionSupport, rustSourceItems } from './evaluator.js'
import {
  assertUniqueRustNames,
  GeneratedRustNameCollisionError,
  rustFieldName,
  rustTypeName,
} from './names.js'
import {
  nullableRustType,
  resolveRustColumnType,
  UnsupportedRustTypeError,
  type RustTypeContext,
} from './type-mapping.js'
import { arrayElementFamily, arrayElementIdentity } from '../shared/check-array-types.js'
import { compositeFieldType, compositeProfile } from '../../sql-semantics/composite-profiles.js'
import { domainElementDefinition, enumType } from '../../sql-semantics/expressions.js'
import { multirangeTypeProfile, rangeTypeProfile } from '../../sql-semantics/range-profiles.js'
import type { EvalExpression } from '../../sql-semantics/eval-expressions.js'
import { rangeConstruction, rangeSupport } from './check-containers.js'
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
export const rustTextParameterValues: ReadonlySet<string> = new Set(['Xml', 'Jsonpath', 'Aclitem'])

// tokio-postgres opens every session with client_encoding UTF8, and nothing it sends changes it.
const driverClientEncoding = 'UTF8'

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
  const planned: Extract<PlannedExpressionFunction, { kind: 'planned' }>[] = []
  for (const [index, item] of bound.entries()) {
    const plan = plannedExpressionFunction(item.planning, executionContext)
    if (plan.kind === 'refused')
      return failure(
        'expression-unsupported',
        `Expression ${JSON.stringify(ordered[index]!.query.name)} cannot be evaluated outside the database: ${plan.reason}`,
        ordered[index]!.query.id,
      )
    planned.push(plan)
  }
  // Each entry's value, then the parameter reads of those that have parameters, each recording
  // which entry it reads for.
  const reads = planned.flatMap((item, index) =>
    item.reads.map((bind, at) => ({ index, at, bind })),
  )
  // Each domain a parameter holds inside a value, checked by an entry of its own.
  const domainReads = new Map<number, { read: EvalExpression; type: string }>()
  for (const item of bound)
    for (const { oid, read, type } of item.domainReads)
      if (!domainReads.has(oid)) domainReads.set(oid, { read, type })
  const group = prepareCheckRustValueGroup(
    [
      ...ordered.map((analysis, index) => ({
        expression: planned[index]!.value,
        type: 'pg_catalog.bytea',
        ...checkRustValueEntryNames('expression', analysis.query.name),
      })),
      ...reads.map(({ index, at, bind }) => ({
        expression: bind,
        type: 'pg_catalog.bytea',
        ...checkRustValueEntryNames('bind', ordered[index]!.query.name, String(at)),
      })),
      ...[...domainReads].map(([oid, { read, type }]) => ({
        expression: { kind: 'eval-scalar' as const, expression: read },
        type,
        ...checkRustValueEntryNames('domain', String(oid)),
      })),
    ],
    executionContext,
  )
  // The entry checking each domain's value, or none where the evaluator cannot.
  const domainEntries = new Map(
    [...domainReads.keys()].map((oid, at) => {
      const item = group.values[ordered.length + reads.length + at]!
      return [oid, item.kind === 'supported' ? item.entryName : null] as const
    }),
  )
  // Each entry's parameter reads, in parameter order.
  const bindEntries = new Map<number, (typeof group.values)[number][]>()
  for (const [at, { index }] of reads.entries())
    bindEntries.set(index, [...(bindEntries.get(index) ?? []), group.values[ordered.length + at]!])
  for (const [position, entry] of group.values.slice(0, ordered.length + reads.length).entries()) {
    const index = position < ordered.length ? position : reads[position - ordered.length]!.index
    if (entry.kind === 'unsupported')
      return failure(
        'expression-unsupported',
        `Expression ${JSON.stringify(ordered[index]!.query.name)} cannot be evaluated outside the database: ${entry.reason}`,
        ordered[index]!.query.id,
      )
  }
  if (!group.parts) return { content: null, files: [], diagnostics: [] }

  const outcomeAnalyzer = createExpressionModuleOutcomeAnalyzer(group.parts)
  const context: RustTypeContext = {
    depth: 0,
    root,
    modules: config.sql.codegen?.rust?.schema?.names ?? {},
    searchPath: config.sql.searchPath,
  }
  const described = new Map<number, DescribedType>()
  const readerContext: ReaderContext = {
    described,
    context: executionContext,
    domainEntry: (oid) => domainEntries.get(oid) ?? null,
  }
  // A parameter reaches the evaluator as the bytes tokio-postgres sends for it, read by the
  // function the server would read them with, and the value comes back as the bytes the server
  // would send, read by the Rust type's FromSql as a query's row is. The support converting them
  // is written by hand and follows the expressions' functions.
  const support = rustExpressionSupport()
  const roots = new Set<string>(support.roots)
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
    const readings = (bindEntries.get(index) ?? []).flatMap((item) =>
      item.kind === 'supported' ? [item] : [],
    )
    // Every parameter an entry reads, each received once for both entries.
    const inputs = new Map<string, RustExpression>()
    const read = [...readings.flatMap((item) => item.inputs), ...entry.inputs].filter(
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
      // A domain parameter is received as domain_recv receives it, and a container as its
      // receive function receives it, part by part.
      const declared = described.get(parameter.oid)
      if (
        declared?.kind === 'domain' ||
        ['composite', 'array', 'range', 'multirange'].includes(received.type.kind)
      ) {
        const reading = valueReader(declared ?? received.type, input.type, readerContext)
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
    // The server reads every parameter, in turn, before it plans the statement.
    for (const reading of readings)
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
    const typeName = rustTypeName(name)
    const entryTypes = new Map((analysis.description?.types ?? []).map((t) => [t.oid, t]))
    const unwrapRustScalar = (ty: RustType): string | null => {
      if (
        ty.kind === 'path' &&
        ty.path.length === 1 &&
        ty.path[0] === 'Option' &&
        ty.generics?.length === 1
      ) {
        return unwrapRustScalar(ty.generics[0]!)
      }
      if (ty.kind === 'path' && !ty.generics?.length) return ty.path.join('::')
      if (
        ty.kind === 'path' &&
        ty.path.length === 1 &&
        ty.path[0] === 'Vec' &&
        ty.generics?.length === 1
      ) {
        const inner = ty.generics[0]!
        if (inner.kind === 'path' && inner.path.length === 1 && inner.path[0] === 'u8')
          return 'Vec<u8>'
      }
      return null
    }
    const rustInfallibleScalarTypes = new Set([
      'pg_catalog.bool:bool',
      'pg_catalog.int2:i16',
      'pg_catalog.int4:i32',
      'pg_catalog.int8:i64',
      'pg_catalog.float4:f32',
      'pg_catalog.float8:f64',
      'pg_catalog.bytea:Vec<u8>',
      'pg_catalog.oid:u32',
      'pg_catalog."char":i8',
      'pg_catalog.uuid:uuid::Uuid',
    ])
    const rustParamFact = (position: number): BinaryParameterInputFact => {
      const fact = receivedParamFact(position)
      const domainEntryName = domainEntries.get(parameters[position]!.oid)
      return domainEntryName ? { ...fact, domainEntryName } : fact
    }
    const receivedParamFact = (position: number): BinaryParameterInputFact => {
      const param = parameters[position]!
      const nullable = !(analysis.contract.params[position]?.notNull ?? false)
      const received = expression.parameters.find((item) => item.number === position + 1)
      const base = unwrapDomainBaseType(param.oid, entryTypes)
      const scalar = unwrapRustScalar(param.type)
      if (
        received &&
        received.type.kind !== 'composite' &&
        received.type.kind !== 'array' &&
        base?.kind === 'base' &&
        scalar
      ) {
        if (rustInfallibleScalarTypes.has(`${base.name}:${scalar}`)) {
          return {
            nullable,
            canInputConversion: false,
            canInputUnsupported: false,
            infallibleScalarReceive: true,
            describedType: base,
          }
        }
        if (
          [
            'pg_catalog.text',
            'pg_catalog."varchar"',
            'pg_catalog.bpchar',
            'pg_catalog.name',
          ].includes(base.name) &&
          scalar === 'String' &&
          base.receive
        ) {
          const callable = builtinCallable(base.receive)
          const fnParams =
            callable?.kind === 'function' ? evaluatorParameters(callable.rustName) : null
          if (callable?.kind === 'function' && fnParams) {
            const extraArgs: (boolean | number | { kind: 'int4' | 'oid'; value: number })[] = []
            let ok = true
            for (const pName of fnParams.slice(1)) {
              if (pName === 'modifier') extraArgs.push({ kind: 'int4', value: -1 })
              else if (pName === '_element') extraArgs.push({ kind: 'oid', value: base.oid })
              else if (pName === 'client_utf8')
                extraArgs.push(executionContext.clientEncoding === 'UTF8')
              else if (pName === 'server_utf8')
                extraArgs.push(executionContext.serverEncoding === 'UTF8')
              else if (pName === 'identifier_limit')
                extraArgs.push(executionContext.maxIdentifierBytes ?? -1)
              else ok = false
            }
            if (ok) {
              return {
                nullable,
                canInputConversion: false,
                canInputUnsupported: false,
                infallibleScalarReceive: false,
                receiveCallable: { rustName: callable.rustName, extraArgs },
                describedType: base,
              }
            }
          }
        }
      }
      return {
        nullable,
        canInputConversion: true,
        canInputUnsupported: false,
        infallibleScalarReceive: false,
        describedType: base,
      }
    }
    const outputBase = unwrapDomainBaseType(valueOid, entryTypes)
    const outputScalar = unwrapRustScalar(value)
    const canOutputDecodeConversion = !(
      outputBase?.kind === 'base' &&
      outputScalar !== null &&
      (rustInfallibleScalarTypes.has(`${outputBase.name}:${outputScalar}`) ||
        (executionContext.serverEncoding === 'UTF8' &&
          outputScalar === 'String' &&
          [
            'pg_catalog.text',
            'pg_catalog."varchar"',
            'pg_catalog.bpchar',
            'pg_catalog.name',
          ].includes(outputBase.name)))
    )
    const outcome = outcomeAnalyzer.analyzeBinaryExpression({
      entry,
      bindEntries: readings,
      parameters: parameters.map((_, position) => rustParamFact(position)),
      outputNullable: !(analysis.contract.outputs[0]?.notNull ?? false),
      canOutputDecodeConversion,
    })
    const fallible = isFallibleOutcome(outcome)
    const fullyOpen = isFullyOpenOutcome(outcome)
    const errorTypeName = `${typeName}Error`
    const sqlCodeTypeName = `${typeName}SqlCode`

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

    let fnResult: RustType
    let fnBody: RustStatement[]
    if (!fallible) {
      fnResult = value
      fnBody = [
        {
          kind: 'let',
          pattern: rust.binding('result'),
          type: rust.generic('Result', value, rust.path('ExpressionError')),
          value: rust.call({
            kind: 'paren',
            value: {
              kind: 'closure',
              parameters: [],
              body: { kind: 'block', statements },
            },
          }),
        },
        rust.return(
          rust.method(rust.ident('result'), 'unwrap_or_else', {
            kind: 'closure',
            parameters: [{ pattern: rust.binding('error') }],
            body: rust.macro('panic', rust.string('pgsid: unexpected expression failure: {error}')),
          }),
        ),
      ]
    } else if (fullyOpen) {
      items.push({
        kind: 'type',
        name: errorTypeName,
        visibility: 'pub',
        type: rust.path('ExpressionError'),
        doc: `The error of ${name}.`,
      })
      fnResult = rust.generic('Result', value, rust.path(errorTypeName))
      fnBody = statements
    } else {
      items.push(...rustNarrowedErrorItems(name, errorTypeName, sqlCodeTypeName, outcome))
      fnResult = rust.generic('Result', value, rust.path(errorTypeName))
      fnBody = [
        {
          kind: 'let',
          pattern: rust.binding('result'),
          type: rust.generic('Result', value, rust.path('ExpressionError')),
          value: rust.call({
            kind: 'paren',
            value: {
              kind: 'closure',
              parameters: [],
              body: { kind: 'block', statements },
            },
          }),
        },
        rust.return(
          rust.method(rust.ident('result'), 'map_err', {
            kind: 'closure',
            parameters: [{ pattern: rust.binding('error') }],
            body: rustNarrowErrorMatch(errorTypeName, sqlCodeTypeName, outcome),
          }),
        ),
      ]
    }
    items.push({
      kind: 'fn',
      name: rustFieldName(name),
      visibility: 'pub',
      doc: `The value of ${name}, computed as the server would compute it.`,
      parameters: parameters.length
        ? [{ pattern: rust.binding('params'), type: rust.ref(rust.path(paramsName)) }]
        : [],
      result: fnResult,
      body: fnBody,
    })
  }

  // A function building each type, after the types it is built from.
  const rangeSubtype = (oid: number): number => {
    const range = described.get(oid)
    if (range?.kind !== 'range') throw new Error(`The range type ${oid} is not described`)
    return range.subtype
  }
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
                ? // postgres-types holds a multirange's subtype, not its range type.
                  kind('Multirange', built(rangeSubtype(type.range)))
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
    items: rustSourceItems([
      ...group.parts.evaluatorItems,
      ...group.parts.sharedDeclarations.flatMap((declaration) => declaration.items),
    ]),
  }
  return {
    // A crate calls some of its expressions, so the rest are not reported as unused.
    content: `${printRustFile(items, [{ path: 'allow', arguments: ['dead_code'] }])}\n${support.text}`,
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
  whole = true,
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
    else if (parameter === 'c_collation')
      arguments_.push(rust.bool(context.defaultCollation === 'C'))
    // Whether the caller checks the function read every byte, which range_recv does not.
    else if (parameter === 'whole') arguments_.push(rust.bool(whole))
    // The session's XML option: document, content, or not declared.
    else if (parameter === 'xml_option')
      arguments_.push(
        rust.number(context.xmlOption === 'document' ? 1 : context.xmlOption === 'content' ? 2 : 0),
      )
    // An enum's labels in their sort order, separated by NULs, as the evaluator's enum values
    // number them, and the name the server's messages give the type.
    else if (parameter === 'labels' && type.kind === 'enum')
      arguments_.push(rust.string(type.labels.join('\0')))
    else if (parameter === 'count' && type.kind === 'enum')
      arguments_.push(rust.number(type.labels.length))
    else if (parameter === 'type_name' && type.kind === 'enum')
      arguments_.push(rust.string(formatSqlTypeBe(enumTypeName(type))))
    else return `the evaluator's ${callable.name} takes ${parameter}, which no setting gives`
  }
  return { root: `pg_catalog::${callable.rustName}`, arguments: arguments_, roots }
}

// What a reader of a value inside a parameter needs: the types the statement reaches, the
// declared settings, and the evaluator entry checking a domain's value, where there is one.
interface ReaderContext {
  described: ReadonlyMap<number, DescribedType>
  context: CheckExecutionContext
  domainEntry: (oid: number) => string | null
}

// The statements reading a value from the bytes `bytes`, as its type's receive function reads it,
// into a binding named `variable` holding the evaluator's value of the type `valueType`.
interface ValueReader {
  roots: string[]
  statements: (variable: string, bytes: RustExpression) => RustStatement[]
}

const evaluatorCall = (name: string, ...args: RustExpression[]): RustExpression =>
  rust.call(rust.expressionPath('evaluator', ...name.split('::')), ...args)

// The modules of the evaluator functions and types a range's construction names.
const rangeEvaluatorModules: Readonly<Record<string, string>> = {
  make_range_support: 'checkruntime',
  range_from_typed_bounds: 'checkruntime',
  range_from_defined_bounds: 'checkruntime',
  range_from_profiled_bounds: 'checkruntime',
  range_construct_typed: 'pg_catalog',
  range_construct_defined: 'pg_catalog',
  range_construct_with_support: 'pg_catalog',
  RangeBoundProfile: 'checkruntime',
  RangeBoundField: 'checkruntime',
  RangeBoundContext: 'checkruntime',
  ArrayElement: 'checkruntime',
}

/**
 * A value inside a parameter, read as the server reads it: a domain's through domain_recv, its
 * base type's receive function and then the domain's checks; an array's through array_recv, a
 * record's through record_recv, a range's through range_recv and a multirange's through
 * multirange_recv, each reading its header and parts' bytes and receiving each part through the
 * part type's own receive function, in order; any other type's through its receive function.
 */
function valueReader(
  type: DescribedType,
  valueType: string,
  readers: ReaderContext,
  typeMod = -1,
  whole = true,
): ValueReader | string {
  const { described } = readers
  if (type.kind === 'domain') {
    let base: DescribedType | undefined = type
    const seen = new Set<number>()
    while (base?.kind === 'domain' && !seen.has(base.oid)) {
      seen.add(base.oid)
      base = described.get(base.base)
    }
    const entry = readers.domainEntry(type.oid)
    if (!base || !entry) return `the evaluator does not check a ${type.name} value inside a value`
    const baseValueType = domainElementDefinition(valueType)?.base ?? valueType
    const inner = valueReader(base, baseValueType, readers, -1, whole)
    if (typeof inner === 'string') return inner
    // The entry plans the domain's checks before it reads the value it is given, which fails it
    // first, as domain_recv's setup fails before the base type's receive function reads a byte.
    return {
      roots: [...inner.roots, `checks::${entry}`],
      statements: (variable, bytes) => [
        ...inner.statements(`${variable}_base`, bytes),
        rust.let(variable, evaluatorCall(`checks::${entry}`, rust.ident(`${variable}_base`))),
      ],
    }
  }
  if (type.kind === 'array') {
    const element = described.get(type.element)
    if (!element) return `the element type of ${type.name} is not described`
    if (!valueType.startsWith('array:'))
      return `the evaluator does not read a ${type.name} value as an array`
    const elementType = valueType.slice(6)
    const family = arrayElementFamily(elementType)
    if (family === null) return `the evaluator does not read an array of ${element.name}`
    const item = valueReader(element, elementType, readers)
    if (typeof item === 'string') return item
    const prefix = checkRustValuePrefix(elementType)
    return {
      roots: [
        ...item.roots,
        'pg_catalog::array_receive_start',
        'pg_catalog::array_receive_cells',
        'pg_catalog::array_receive_finish',
        `checkruntime::array_element_from_${prefix}`,
      ],
      statements: (variable, bytes) => {
        const plan = `${variable}_plan`,
          elements = `${variable}_elements`,
          cell = `${variable}_cell`
        return [
          rust.let(
            plan,
            evaluatorCall(
              'pg_catalog::array_receive_start',
              bytes,
              rust.number(`${type.element}i64`),
              rust.bool(whole),
            ),
          ),
          rust.let(elements, rust.call(rust.expressionPath('Vec', 'new')), undefined, true),
          {
            kind: 'for',
            pattern: rust.binding(cell),
            iterable: evaluatorCall('pg_catalog::array_receive_cells', rust.ref_(rust.ident(plan))),
            body: [
              ...item.statements(`${variable}_item`, rust.ident(cell)),
              rust.expression(
                rust.method(
                  rust.ident(elements),
                  'push',
                  evaluatorCall(
                    `checkruntime::array_element_from_${prefix}`,
                    rust.ident(`${variable}_item`),
                  ),
                ),
              ),
            ],
          },
          rust.let(
            variable,
            evaluatorCall(
              'pg_catalog::array_receive_finish',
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
  if (type.kind === 'composite') {
    const profile = compositeProfile(valueType)
    const definition = profile?.graph.definitions.find((item) => item.identity === profile.identity)
    if (!profile || !definition) return `the evaluator does not read a ${type.name} record`
    if (
      definition.attributeCount !== definition.fields.length ||
      definition.fields.length !== type.fields.length
    )
      return `a ${type.name} record has dropped columns`
    const roots = [
      'pg_catalog::record_receive_start',
      'pg_catalog::record_receive_cell',
      'pg_catalog::record_receive_finish',
    ]
    const columns: { reader: ValueReader; prefix: string }[] = []
    for (const [index, field] of type.fields.entries()) {
      const fieldType = described.get(field.type)
      if (!fieldType) return `the type of ${type.name}'s column ${field.name} is not described`
      const declared = definition.fields[index]!
      const fieldValueType = compositeFieldType(profile, declared.type, true)
      if (fieldValueType === null)
        return `the evaluator does not read a ${fieldType.name} column of a record`
      const reader = valueReader(fieldType, fieldValueType, readers, declared.typeMod)
      if (typeof reader === 'string') return reader
      const prefix = checkRustValuePrefix(fieldValueType)
      roots.push(...reader.roots, `checkruntime::array_element_from_${prefix}`)
      columns.push({ reader, prefix })
    }
    return {
      roots,
      statements: (variable, bytes) => {
        const plan = `${variable}_plan`,
          fields = `${variable}_fields`
        return [
          rust.let(
            plan,
            evaluatorCall(
              'pg_catalog::record_receive_start',
              bytes,
              rust.string(type.fields.map((field) => field.type).join(',')),
              rust.bool(whole),
            ),
          ),
          ...columns.flatMap((column, index) =>
            column.reader.statements(
              `${variable}_column_${index + 1}`,
              evaluatorCall(
                'pg_catalog::record_receive_cell',
                rust.ref_(rust.ident(plan)),
                rust.number(index),
              ),
            ),
          ),
          rust.let(
            fields,
            rust.macro(
              'vec',
              ...columns.map((column, index) =>
                evaluatorCall(
                  `checkruntime::array_element_from_${column.prefix}`,
                  rust.ident(`${variable}_column_${index + 1}`),
                ),
              ),
            ),
          ),
          rust.let(
            variable,
            evaluatorCall(
              'pg_catalog::record_receive_finish',
              rust.ident(plan),
              rust.ident(fields),
              rust.string(profile.identity),
            ),
          ),
        ]
      },
    }
  }
  if (type.kind === 'range') {
    const profile = rangeTypeProfile(valueType)
    const subtype = described.get(type.subtype)
    if (!profile || !subtype) return `the evaluator does not read a ${type.name} range`
    const boundType =
      subtype.kind === 'domain'
        ? `domain:${JSON.stringify([...qualifiedParts(subtype.name), profile.elementType])}`
        : profile.elementType
    const bound = valueReader(subtype, boundType, readers, -1, false)
    if (typeof bound === 'string') return bound
    const evaluator = (name: string): RustExpression =>
      rust.expressionPath('evaluator', rangeEvaluatorModules[name]!, name)
    const calls = rangeConstruction(profile, readers.context, evaluator, (name) => [
      'evaluator',
      rangeEvaluatorModules[name]!,
      name,
    ])
    if (!calls) return `the evaluator does not read a ${type.name} range`
    const prefix = checkRustValuePrefix(profile.elementType)
    return {
      roots: [
        ...bound.roots,
        ...Object.entries(rangeEvaluatorModules)
          .filter(([name]) => /^[a-z]/u.test(name))
          .map(([name, module]) => `${module}::${name}`),
        'pg_catalog::range_receive_start',
        'pg_catalog::range_receive_bound',
        'pg_catalog::range_receive_present',
        'pg_catalog::range_receive_flags',
        'pg_catalog::range_receive_finish',
        `checkruntime::array_element_from_${prefix}`,
      ],
      statements: (variable, bytes) => {
        const plan = `${variable}_plan`
        const ends = (['lower', 'upper'] as const).map((end) => ({
          value: `${variable}_${end}`,
          element: `${variable}_${end}_element`,
          upper: rust.bool(end === 'upper'),
        }))
        return [
          rust.let(plan, evaluatorCall('pg_catalog::range_receive_start', bytes)),
          ...ends.flatMap((end) => [
            ...bound.statements(
              end.value,
              evaluatorCall(
                'pg_catalog::range_receive_bound',
                rust.ref_(rust.ident(plan)),
                end.upper,
              ),
            ),
            rust.let(
              end.element,
              evaluatorCall(
                'pg_catalog::range_receive_present',
                rust.ref_(rust.ident(plan)),
                end.upper,
                evaluatorCall(`checkruntime::array_element_from_${prefix}`, rust.ident(end.value)),
              ),
            ),
          ]),
          rust.let(`${variable}_empty`, calls.empty),
          rust.let(
            `${variable}_made`,
            calls.construct(
              rust.method(rust.ident(ends[0]!.element), 'clone'),
              rust.method(rust.ident(ends[1]!.element), 'clone'),
              evaluatorCall('pg_catalog::range_receive_flags', rust.ref_(rust.ident(plan))),
            ),
          ),
          rust.let(
            variable,
            evaluatorCall(
              'pg_catalog::range_receive_finish',
              rust.ident(plan),
              rust.ident(ends[0]!.element),
              rust.ident(ends[1]!.element),
              rust.ident(`${variable}_empty`),
              rust.ident(`${variable}_made`),
            ),
          ),
        ]
      },
    }
  }
  if (type.kind === 'multirange') {
    const profile = multirangeTypeProfile(valueType)
    const range = described.get(type.range)
    if (!profile || !range) return `the evaluator does not read a ${type.name} multirange`
    const member = valueReader(range, profile.rangeType, readers)
    if (typeof member === 'string') return member
    const used: string[] = []
    const support = rangeSupport(profile, readers.context, (name) => {
      used.push(`checkruntime::${name}`)
      return rust.expressionPath('evaluator', 'checkruntime', name)
    })
    return {
      roots: [
        ...member.roots,
        ...used,
        'pg_catalog::multirange_receive_start',
        'pg_catalog::array_receive_cells',
        'pg_catalog::multirange_receive_finish',
        'pg_catalog::multirange_construct_array_with_support',
        'checkruntime::array_element_from_range',
      ],
      statements: (variable, bytes) => {
        const plan = `${variable}_plan`,
          members = `${variable}_members`,
          cell = `${variable}_cell`
        return [
          rust.let(plan, evaluatorCall('pg_catalog::multirange_receive_start', bytes)),
          rust.let(members, rust.call(rust.expressionPath('Vec', 'new')), undefined, true),
          {
            kind: 'for',
            pattern: rust.binding(cell),
            iterable: evaluatorCall('pg_catalog::array_receive_cells', rust.ref_(rust.ident(plan))),
            body: [
              ...member.statements(`${variable}_member`, rust.ident(cell)),
              rust.expression(
                rust.method(
                  rust.ident(members),
                  'push',
                  evaluatorCall(
                    'checkruntime::array_element_from_range',
                    rust.ident(`${variable}_member`),
                  ),
                ),
              ),
            ],
          },
          rust.let(
            variable,
            evaluatorCall(
              'pg_catalog::multirange_construct_array_with_support',
              evaluatorCall(
                'pg_catalog::multirange_receive_finish',
                rust.ident(plan),
                rust.ident(members),
                rust.string(profile.identity),
              ),
              rust.string(profile.multirange),
              rust.string(profile.identity),
              rust.string(profile.subtype),
              rust.number(arrayElementFamily(profile.elementType)!),
              support,
            ),
          ),
        ]
      },
    }
  }
  // A value inside another is sent in binary, as the driver writes the outer one, whatever form
  // the driver gives the type on its own.
  if (!type.receive) return `a ${type.name} value has no binary input`
  const reading = receiveFunction(type.receive, type, readers.context, typeMod, whole)
  if (typeof reading === 'string') return reading
  return {
    roots: [reading.root, ...reading.roots],
    statements: (variable, bytes) => [
      rust.let(variable, evaluatorCall(reading.root, bytes, ...reading.arguments)),
    ],
  }
}

// The evaluator's name of an enum type a statement describes.
const enumTypeName = (type: DescribedType): string => {
  const [schema, name] = qualifiedParts(type.name)
  return enumType({ schema, name })
}

const rustValueName = (type: RustType): string | null => {
  let inner = type
  while (inner.kind === 'path' && inner.path.length === 1 && inner.path[0] === 'Option')
    inner = inner.generics![0]!
  return inner.kind === 'path' && inner.path.at(-2) === 'pgsid' ? inner.path.at(-1)! : null
}

// A described name's schema and name, unquoted.
export const qualifiedParts = (name: string): [string, string] => {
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

const rustSqlCodeVariant = (code: string): string => `Code${code}`

function rustNarrowedErrorItems(
  expressionName: string,
  errorTypeName: string,
  sqlCodeTypeName: string,
  outcome: ExpressionOutcomeSummary,
): RustItem[] {
  const items: RustItem[] = []
  const closedSql = !outcome.openSqlError && outcome.sqlCodes.length > 0
  if (closedSql) {
    items.push({
      kind: 'enum',
      name: sqlCodeTypeName,
      visibility: 'pub',
      attributes: [rust.derive('Debug', 'Clone', 'Copy', 'PartialEq', 'Eq', 'Hash')],
      doc: `The SQLSTATE codes ${expressionName} can raise.`,
      variants: outcome.sqlCodes.map((code) => ({
        name: rustSqlCodeVariant(code),
      })),
    })
    items.push({
      kind: 'impl',
      type: rust.path(sqlCodeTypeName),
      items: [
        {
          kind: 'fn',
          name: 'as_str',
          visibility: 'pub',
          receiver: 'self',
          parameters: [],
          result: rust.ref(rust.path('str'), 'static'),
          body: [
            rust.return({
              kind: 'match',
              value: rust.ident('self'),
              arms: outcome.sqlCodes.map((code) => ({
                pattern: { kind: 'path', path: ['Self', rustSqlCodeVariant(code)] },
                body: rust.string(code),
              })),
            }),
          ],
        },
      ],
    })
    items.push({
      kind: 'impl',
      trait: rust.path('std', 'fmt', 'Display'),
      type: rust.path(sqlCodeTypeName),
      items: [
        {
          kind: 'fn',
          name: 'fmt',
          receiver: '&self',
          parameters: [
            {
              pattern: rust.binding('formatter'),
              type: {
                kind: 'reference',
                mutable: true,
                type: rust.generic(['std', 'fmt', 'Formatter'], { kind: 'lifetime', name: '_' }),
              },
            },
          ],
          result: rust.path('std', 'fmt', 'Result'),
          body: [
            rust.return(
              rust.method(
                rust.ident('formatter'),
                'write_str',
                rust.method(rust.ident('self'), 'as_str'),
              ),
            ),
          ],
        },
      ],
    })
  }

  const variants: RustVariant[] = []
  const displayArms: { pattern: RustPattern; guard?: RustExpression; body: RustExpression }[] = []
  const sourceArms: { pattern: RustPattern; body: RustExpression }[] = []
  const intoArms: { pattern: RustPattern; body: RustExpression }[] = []

  if (closedSql) {
    variants.push({
      name: 'Sql',
      fields: {
        kind: 'struct',
        items: [
          { name: 'code', type: rust.path(sqlCodeTypeName) },
          { name: 'message', type: rust.path('String') },
        ],
      },
    })
    displayArms.push({
      pattern: {
        kind: 'struct',
        path: ['Self', 'Sql'],
        fields: [{ name: 'code' }, { name: 'message' }],
      },
      body: rust.macro(
        'write',
        rust.ident('formatter'),
        rust.string('{message} (SQLSTATE {code})'),
      ),
    })
    intoArms.push({
      pattern: {
        kind: 'struct',
        path: [errorTypeName, 'Sql'],
        fields: [{ name: 'code' }, { name: 'message' }],
      },
      body: rust.call(
        rust.expressionPath('ExpressionError', 'Sql'),
        rust.call(
          rust.expressionPath('SqlError', 'new'),
          rust.method(rust.method(rust.ident('code'), 'as_str'), 'to_owned'),
          rust.ident('message'),
        ),
      ),
    })
  } else if (outcome.openSqlError) {
    variants.push({
      name: 'Sql',
      fields: { kind: 'tuple', items: [{ type: rust.path('SqlError') }] },
    })
    displayArms.push({
      pattern: {
        kind: 'tuple-struct',
        path: ['Self', 'Sql'],
        items: [rust.binding('error')],
      },
      body: rust.method(rust.ident('error'), 'fmt', rust.ident('formatter')),
    })
    sourceArms.push({
      pattern: {
        kind: 'tuple-struct',
        path: ['Self', 'Sql'],
        items: [rust.binding('error')],
      },
      body: rust.call(rust.ident('Some'), rust.ident('error')),
    })
    intoArms.push({
      pattern: {
        kind: 'tuple-struct',
        path: [errorTypeName, 'Sql'],
        items: [rust.binding('error')],
      },
      body: rust.call(rust.expressionPath('ExpressionError', 'Sql'), rust.ident('error')),
    })
  }

  if (outcome.database) {
    variants.push({
      name: 'Database',
      fields: {
        kind: 'struct',
        items: [
          { name: 'waits', type: rust.vec(rust.path('String')) },
          { name: 'reason', type: rust.path('String') },
        ],
      },
    })
    displayArms.push(
      {
        pattern: {
          kind: 'struct',
          path: ['Self', 'Database'],
          fields: [{ name: 'waits' }, { name: 'reason' }],
        },
        guard: rust.method(rust.ident('waits'), 'is_empty'),
        body: rust.macro('write', rust.ident('formatter'), rust.string('pgsid: {reason}')),
      },
      {
        pattern: {
          kind: 'struct',
          path: ['Self', 'Database'],
          fields: [{ name: 'waits' }, { name: 'reason' }],
        },
        body: rust.macro(
          'write',
          rust.ident('formatter'),
          rust.string('pgsid: {reason} (waits on {})'),
          rust.method(rust.ident('waits'), 'join', rust.string(', ')),
        ),
      },
    )
    intoArms.push({
      pattern: {
        kind: 'struct',
        path: [errorTypeName, 'Database'],
        fields: [{ name: 'waits' }, { name: 'reason' }],
      },
      body: {
        kind: 'struct',
        path: ['ExpressionError', 'Database'],
        fields: [{ name: 'waits' }, { name: 'reason' }],
      },
    })
  }

  if (outcome.unsupported) {
    variants.push({
      name: 'Unsupported',
      fields: {
        kind: 'struct',
        items: [{ name: 'reason', type: rust.path('String') }],
      },
    })
    displayArms.push({
      pattern: {
        kind: 'struct',
        path: ['Self', 'Unsupported'],
        fields: [{ name: 'reason' }],
      },
      body: rust.macro('write', rust.ident('formatter'), rust.string('pgsid: {reason}')),
    })
    intoArms.push({
      pattern: {
        kind: 'struct',
        path: [errorTypeName, 'Unsupported'],
        fields: [{ name: 'reason' }],
      },
      body: {
        kind: 'struct',
        path: ['ExpressionError', 'Unsupported'],
        fields: [{ name: 'reason' }],
      },
    })
  }

  if (outcome.conversion) {
    const dynError: RustType = {
      kind: 'dyn',
      bounds: [rust.path('std', 'error', 'Error'), rust.path('Sync'), rust.path('Send')],
    }
    variants.push({
      name: 'Conversion',
      fields: { kind: 'tuple', items: [{ type: rust.generic('Box', dynError) }] },
    })
    displayArms.push({
      pattern: {
        kind: 'tuple-struct',
        path: ['Self', 'Conversion'],
        items: [rust.binding('error')],
      },
      body: rust.method(rust.ident('error'), 'fmt', rust.ident('formatter')),
    })
    sourceArms.push({
      pattern: {
        kind: 'tuple-struct',
        path: ['Self', 'Conversion'],
        items: [rust.binding('error')],
      },
      body: rust.call(rust.ident('Some'), rust.method(rust.ident('error'), 'as_ref')),
    })
    intoArms.push({
      pattern: {
        kind: 'tuple-struct',
        path: [errorTypeName, 'Conversion'],
        items: [rust.binding('error')],
      },
      body: rust.call(rust.expressionPath('ExpressionError', 'Conversion'), rust.ident('error')),
    })
  }

  items.push({
    kind: 'enum',
    name: errorTypeName,
    visibility: 'pub',
    attributes: [
      outcome.conversion ? rust.derive('Debug') : rust.derive('Debug', 'Clone', 'PartialEq', 'Eq'),
    ],
    doc: `The error of ${expressionName}.`,
    variants,
  })
  items.push({
    kind: 'impl',
    trait: rust.path('std', 'fmt', 'Display'),
    type: rust.path(errorTypeName),
    items: [
      {
        kind: 'fn',
        name: 'fmt',
        receiver: '&self',
        parameters: [
          {
            pattern: rust.binding('formatter'),
            type: {
              kind: 'reference',
              mutable: true,
              type: rust.generic(['std', 'fmt', 'Formatter'], { kind: 'lifetime', name: '_' }),
            },
          },
        ],
        result: rust.path('std', 'fmt', 'Result'),
        body: [
          rust.return({
            kind: 'match',
            value: rust.ident('self'),
            arms: displayArms,
          }),
        ],
      },
    ],
  })
  const errorDynStatic: RustType = {
    kind: 'dyn',
    bounds: [rust.path('std', 'error', 'Error'), { kind: 'lifetime', name: 'static' }],
  }
  const hasUnmatchedSourceArm = sourceArms.length < variants.length
  items.push({
    kind: 'impl',
    trait: rust.path('std', 'error', 'Error'),
    type: rust.path(errorTypeName),
    items: sourceArms.length
      ? [
          {
            kind: 'fn',
            name: 'source',
            receiver: '&self',
            parameters: [],
            result: rust.option(rust.ref(errorDynStatic)),
            body: [
              rust.return({
                kind: 'match',
                value: rust.ident('self'),
                arms: [
                  ...sourceArms,
                  ...(hasUnmatchedSourceArm
                    ? [{ pattern: { kind: 'wild' as const }, body: rust.ident('None') }]
                    : []),
                ],
              }),
            ],
          },
        ]
      : [],
  })
  items.push({
    kind: 'impl',
    trait: rust.generic('From', rust.path(errorTypeName)),
    type: rust.path('ExpressionError'),
    items: [
      {
        kind: 'fn',
        name: 'from',
        parameters: [{ pattern: rust.binding('error'), type: rust.path(errorTypeName) }],
        result: rust.path('Self'),
        body: [
          rust.return({
            kind: 'match',
            value: rust.ident('error'),
            arms: intoArms,
          }),
        ],
      },
    ],
  })
  return items
}

function rustNarrowErrorMatch(
  errorTypeName: string,
  sqlCodeTypeName: string,
  outcome: ExpressionOutcomeSummary,
): RustExpression {
  const closedSql = !outcome.openSqlError && outcome.sqlCodes.length > 0
  const arms: { pattern: RustPattern; body: RustExpression }[] = []
  if (closedSql) {
    arms.push({
      pattern: {
        kind: 'tuple-struct',
        path: ['ExpressionError', 'Sql'],
        items: [rust.binding('sql')],
      },
      body: {
        kind: 'struct',
        path: [errorTypeName, 'Sql'],
        fields: [
          {
            name: 'code',
            value: {
              kind: 'match',
              value: rust.method(rust.ident('sql'), 'code'),
              arms: [
                ...outcome.sqlCodes.map((code) => ({
                  pattern: { kind: 'literal' as const, value: rust.string(code) },
                  body: rust.expressionPath(sqlCodeTypeName, rustSqlCodeVariant(code)),
                })),
                {
                  pattern: rust.binding('other'),
                  body: rust.macro('panic', rust.string('pgsid: unexpected SQLSTATE: {other}')),
                },
              ],
            },
          },
          {
            name: 'message',
            value: rust.method(rust.method(rust.ident('sql'), 'message'), 'to_owned'),
          },
        ],
      },
    })
  } else if (outcome.openSqlError) {
    arms.push({
      pattern: {
        kind: 'tuple-struct',
        path: ['ExpressionError', 'Sql'],
        items: [rust.binding('sql')],
      },
      body: rust.call(rust.expressionPath(errorTypeName, 'Sql'), rust.ident('sql')),
    })
  }
  if (outcome.database) {
    arms.push({
      pattern: {
        kind: 'struct',
        path: ['ExpressionError', 'Database'],
        fields: [{ name: 'waits' }, { name: 'reason' }],
      },
      body: {
        kind: 'struct',
        path: [errorTypeName, 'Database'],
        fields: [{ name: 'waits' }, { name: 'reason' }],
      },
    })
  }
  if (outcome.unsupported) {
    arms.push({
      pattern: {
        kind: 'struct',
        path: ['ExpressionError', 'Unsupported'],
        fields: [{ name: 'reason' }],
      },
      body: {
        kind: 'struct',
        path: [errorTypeName, 'Unsupported'],
        fields: [{ name: 'reason' }],
      },
    })
  }
  if (outcome.conversion) {
    arms.push({
      pattern: {
        kind: 'tuple-struct',
        path: ['ExpressionError', 'Conversion'],
        items: [rust.binding('conversion')],
      },
      body: rust.call(rust.expressionPath(errorTypeName, 'Conversion'), rust.ident('conversion')),
    })
  }
  if (arms.length < 4) {
    arms.push({
      pattern: rust.binding('other'),
      body: rust.macro('panic', rust.string('pgsid: unexpected expression failure: {other}')),
    })
  }
  return {
    kind: 'match',
    value: rust.ident('error'),
    arms,
  }
}

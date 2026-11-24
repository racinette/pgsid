import type { CatalogSnapshot } from '../../catalog/types.js'
import type { Config, GoTypeImport } from '../../config/schema.js'
import type { DescribedType } from '../../contract-gate.js'
import type { QueryAnalysisItem } from '../../query-analysis.js'
import type { ExpressionFunction } from '../../query/expression-functions.js'
import { normalizeQueryName } from '../../query-file.js'
import { checkRustValueEntryName } from '../shared/check-rust-names.js'
import { prepareCheckRustValueGroup } from '../shared/check-rust-source.js'
import { transpileCheckRustGoFiles } from '../shared/check-rust-transpile.js'
import { combineCheckRustParts } from '../typescript/sql/check-rust-parts.js'
import { go, goValueNames, printGoFile, type GoExpression, type GoStatement } from './ast.js'
import { normalizeGoImports } from './imports.js'
import { assertUniqueGoNames, goName } from './names.js'
import { PGX_DEFAULT_TYPES } from './pgx-types.generated.js'
import {
  addGoNullImport,
  nullableGoType,
  resolveGoPgType,
  type GoTypeContext,
} from './type-mapping.js'

export interface GoExpressionDiagnostic {
  code: 'expression-unsupported' | 'generated-name-collision' | 'invalid-type-mapping'
  severity: 'error'
  queryId: string
  message: string
}

export interface GoExpressionPackage {
  // Files relative to the package directory.
  files: readonly { path: string; content: string }[]
  // The pgsid value package's types the package names.
  values: ReadonlySet<string>
  diagnostics: readonly GoExpressionDiagnostic[]
}

// A parameter reaches the evaluator as the text pgx would send for it, and the value comes back as
// the text the server would send, which pgx reads into the type a query would scan. The type map
// is pgx's own, with the user-defined types the expressions reach registered as a connection
// would load them; their OIDs only key this map.
const supportSource = (
  packageName: string,
  valueImportPath: string,
  importPath: string,
) => `package ${packageName}

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "${valueImportPath}"
	checkruntime "${importPath}/checkrust/checkruntime"
)

var expressionTypes = expressionTypeMap()

func expressionInput(oid uint32, value any) (checkruntime.TextValue, error) {
	text, err := expressionTypes.Encode(oid, pgtype.TextFormatCode, value, []byte{})
	if err != nil {
		return checkruntime.TextValue{}, err
	}
	if text == nil {
		return checkruntime.TextNull(), nil
	}
	return checkruntime.MakeTextValue(string(text)), nil
}
func expressionText(value checkruntime.TextValue) (*string, error) {
	switch value.Kind {
	case checkruntime.TextValueValue:
		return &value.Value, nil
	case checkruntime.TextValueNull:
		return nil, nil
	case checkruntime.TextValueError:
		code := strings.ToUpper(strconv.FormatInt(int64(value.Error.State), 36))
		for len(code) < 5 {
			code = "0" + code
		}
		return nil, &pgsid.SQLError{Code: code, Message: checkruntime.SqlErrorMessage(value.Error).Message}
	case checkruntime.TextValueUnimplemented:
		return nil, &pgsid.UndecidedError{Reason: pgsid.UndecidedUnsupported}
	}
	return nil, &pgsid.UndecidedError{Reason: pgsid.UndecidedDatabase}
}
// A value its Go type cannot hold, such as an array with a NULL element read into a slice of
// values, fails as a query reading it would: with pgx's scan error.
func expressionScan(oid uint32, text string, target any) error {
	return expressionTypes.Scan(oid, pgtype.TextFormatCode, []byte(text), target)
}
func expressionType(m *pgtype.Map, oid uint32) *pgtype.Type {
	t, ok := m.TypeForOID(oid)
	if !ok {
		panic(fmt.Sprintf("pgsid: no codec for type %d", oid))
	}
	return t
}
func expressionTextType(m *pgtype.Map, name string, oid uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.TextFormatOnlyCodec{Codec: pgtype.TextCodec{}}})
}
func expressionEnum(m *pgtype.Map, name string, oid uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.EnumCodec{}})
}
func expressionDomain(m *pgtype.Map, name string, oid, base uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: expressionType(m, base).Codec})
}
func expressionArray(m *pgtype.Map, name string, oid, element uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.ArrayCodec{ElementType: expressionType(m, element)}})
}
func expressionComposite(m *pgtype.Map, name string, oid uint32, names []string, types []uint32) {
	fields := make([]pgtype.CompositeCodecField, len(names))
	for i := range names {
		fields[i] = pgtype.CompositeCodecField{Name: names[i], Type: expressionType(m, types[i])}
	}
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.CompositeCodec{Fields: fields}})
}
func expressionRange(m *pgtype.Map, name string, oid, subtype uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.RangeCodec{ElementType: expressionType(m, subtype)}})
}
func expressionMultirange(m *pgtype.Map, name string, oid, rangeType uint32) {
	m.RegisterType(&pgtype.Type{Name: name, OID: oid, Codec: &pgtype.MultirangeCodec{ElementType: expressionType(m, rangeType)}})
}`

// The value package types the support source names.
const supportValues = ['SQLError', 'UndecidedError', 'UndecidedUnsupported', 'UndecidedDatabase']

const id = go.ident

// How a described type reaches the map: pgx's own codec, or one registered from its catalog
// row. A base type pgx has no codec for is registered as text, as pgx registers its own
// text-only types, so its value passes through the Go type's text reading and writing. A pseudo
// type has no values to carry.
const registration = (type: DescribedType): 'known' | 'registered' | 'unsupported' =>
  PGX_DEFAULT_TYPES.has(type.oid) ? 'known' : type.kind === 'pseudo' ? 'unsupported' : 'registered'

export function renderGoExpressionPackage(
  analyses: readonly QueryAnalysisItem[],
  config: Config,
  catalog: CatalogSnapshot | undefined,
  options: {
    packageName: string
    importPath: string
    valueImportPath: string
    context: GoTypeContext | undefined
  },
): GoExpressionPackage {
  const ordered = [...analyses].sort(
    (left, right) => left.query.definition.sourceStart - right.query.definition.sourceStart,
  )
  const failure = (
    code: GoExpressionDiagnostic['code'],
    message: string,
    queryId: string,
  ): GoExpressionPackage => ({
    files: [],
    values: new Set(),
    diagnostics: [{ code, severity: 'error', queryId, message }],
  })
  try {
    assertUniqueGoNames(
      ordered.map((item) => ({ source: item.query.name, generated: goName(item.query.name) })),
      'expression',
    )
  } catch (error) {
    return failure(
      'generated-name-collision',
      error instanceof Error ? error.message : String(error),
      ordered[0]?.query.id ?? '<expressions>',
    )
  }
  const bound: ExpressionFunction[] = []
  for (const analysis of ordered) {
    const binding = analysis.expressionBindings?.text
    if (binding?.kind !== 'bound')
      return failure(
        'expression-unsupported',
        `Expression ${JSON.stringify(analysis.query.name)} cannot be evaluated outside the database: ${binding?.reason ?? 'it did not bind'}`,
        analysis.query.id,
      )
    bound.push(binding.function)
  }
  const types = new Map<number, DescribedType>()
  for (const analysis of ordered) {
    for (const type of analysis.description?.types ?? []) {
      if (registration(type) === 'unsupported')
        return failure(
          'expression-unsupported',
          `Expression ${JSON.stringify(analysis.query.name)} reaches the pseudo-type ${type.name}, which has no values`,
          analysis.query.id,
        )
      types.set(type.oid, type)
    }
  }
  const group = prepareCheckRustValueGroup(
    ordered.map((analysis, index) => ({
      expression: bound[index]!.expression,
      type: 'pg_catalog.text',
      entryName: checkRustValueEntryName('expression', analysis.query.name),
    })),
    config.sql.codegen?.checks,
  )
  for (const [index, entry] of group.values.entries())
    if (entry.kind === 'unsupported')
      return failure(
        'expression-unsupported',
        `Expression ${JSON.stringify(ordered[index]!.query.name)} cannot be evaluated outside the database: ${entry.reason}`,
        ordered[index]!.query.id,
      )
  if (!group.parts) return { files: [], values: new Set(), diagnostics: [] }

  const structs = config.sql.codegen?.go?.nulls === 'structs'
  const values = new Set<string>(supportValues)
  const files: { path: string; content: string }[] = []
  for (const [index, analysis] of ordered.entries()) {
    const entry = group.values[index]!
    if (entry.kind !== 'supported') continue
    const name = goName(analysis.query.name)
    const parameterTypes = analysis.description?.parameterTypes ?? []
    const parameterOids = analysis.description?.parameterTypeOids ?? []
    const valueOid = analysis.description?.columnTypeOids?.[0]
    if (valueOid === undefined || parameterOids.length !== analysis.contract.params.length)
      return failure(
        'invalid-type-mapping',
        `Expression ${JSON.stringify(analysis.query.name)} has no described type OIDs`,
        analysis.query.id,
      )
    const named = new Map(
      analysis.query.definition.parameters.map((parameter) => [parameter.index, parameter.name]),
    )
    const imports: GoTypeImport[] = []
    const fields = analysis.contract.params.map((parameter, position) => {
      const resolved = resolveGoPgType(
        parameterTypes[position] ?? 'unknown',
        config,
        catalog,
        undefined,
        undefined,
        options.context,
      )
      imports.push(...resolved.imports)
      const source = named.get(position + 1) ?? `param_${position + 1}`
      const type = nullableGoType(resolved.type, parameter.notNull, config)
      addGoNullImport(imports, config, options.context, type)
      return {
        source,
        field: goName(source),
        nullStruct: structs && !parameter.notNull,
        oid: parameterOids[position]!,
        type,
      }
    })
    const valueType = resolveGoPgType(
      analysis.description?.columnTypes?.[0] ?? 'unknown',
      config,
      catalog,
      undefined,
      undefined,
      options.context,
    )
    imports.push(...valueType.imports)
    const notNull = analysis.contract.outputs[0]?.notNull ?? false
    const result = nullableGoType(valueType.type, notNull, config)
    addGoNullImport(imports, config, options.context, result)
    const inputs = entry.inputs.map((input, position) => {
      const field = fields[Number(input.name.slice(1)) - 1]
      if (!field) throw new Error(`Expression input ${input.name} names no parameter`)
      return { field, variable: `input${position + 1}` }
    })
    const text = id('text')
    const scan = (target: GoExpression): GoStatement =>
      go.assign(
        [id('err')],
        [go.call(id('expressionScan'), [go.number(valueOid), go.dereference(text), target])],
        '=',
      )
    const body: GoStatement[] = [
      ...inputs.flatMap(({ field, variable }) => {
        const value = go.selector(id('params'), field.field)
        return [
          go.assign(
            [id(variable), id('err')],
            [
              go.call(id('expressionInput'), [
                go.number(field.oid),
                field.nullStruct ? go.call(go.selector(value, 'SQLValue')) : value,
              ]),
            ],
          ),
          go.if(go.notEqual(id('err'), id('nil')), [go.return()]),
        ]
      }),
      go.assign(
        [text, id('err')],
        [
          go.call(id('expressionText'), [
            go.call(
              go.selector(
                id('checkrust'),
                entry.entryName.replace(/(^|_)([a-z0-9])/gu, (_, _separator, part: string) =>
                  part.toUpperCase(),
                ),
              ),
              inputs.map(({ variable }) => id(variable)),
            ),
          ]),
        ],
      ),
      go.if(go.notEqual(id('err'), id('nil')), [go.return()]),
      go.if(go.equal(text, id('nil')), [go.return()]),
      // A value the analysis proves present, or one whose type is nil when NULL, is read in place;
      // otherwise it is read into the null wrapper or a new pointer.
      ...(notNull || result.kind === 'slice' || result.kind === 'map'
        ? [scan(go.address(id('value')))]
        : structs
          ? [
              go.assign([go.selector(id('value'), 'Valid')], [id('true')], '='),
              scan(go.address(go.selector(id('value'), 'V'))),
            ]
          : [
              go.assign([id('value')], [go.call(id('new'), [valueType.type])], '='),
              scan(id('value')),
            ]),
      go.return(),
    ]
    const declarations = [
      go.type(
        `${name}Params`,
        go.struct(
          fields.map((field) => ({
            names: [field.field],
            type: field.type,
            tag: `db:${JSON.stringify(field.source)}`,
          })),
        ),
      ),
      go.function(
        name,
        [{ names: ['params'], type: id(`${name}Params`) }],
        [
          { names: ['value'], type: result },
          { names: ['err'], type: id('error') },
        ],
        body,
      ),
    ]
    for (const value of goValueNames(declarations)) values.add(value)
    files.push({
      path: `${normalizeQueryName(analysis.query.name)}.go`,
      content: printGoFile({
        package: options.packageName,
        imports: normalizeGoImports([
          ...imports,
          { path: `${options.importPath}/checkrust`, as: 'checkrust' },
        ]),
        declarations,
      }),
    })
  }

  // Each registered type follows the types it is built from, as the description orders them.
  const registrations = [...types.values()]
    .filter((type) => registration(type) === 'registered')
    .map((type) => {
      const call = (helper: string, ...rest: GoExpression[]) =>
        go.expression(
          go.call(id(helper), [id('m'), go.string(type.name), go.number(type.oid), ...rest]),
        )
      switch (type.kind) {
        case 'base':
          return call('expressionTextType')
        case 'enum':
          return call('expressionEnum')
        case 'domain':
          return call('expressionDomain', go.number(type.base))
        case 'array':
          return call('expressionArray', go.number(type.element))
        case 'range':
          return call('expressionRange', go.number(type.subtype))
        case 'multirange':
          return call('expressionMultirange', go.number(type.range))
        case 'composite':
          return call(
            'expressionComposite',
            go.composite(
              go.slice(id('string')),
              type.fields.map((field) => go.string(field.name)),
            ),
            go.composite(
              go.slice(id('uint32')),
              type.fields.map((field) => go.number(field.type)),
            ),
          )
        default:
          throw new Error(`No codec registration for ${type.name}`)
      }
    })
  const rust = transpileCheckRustGoFiles(
    combineCheckRustParts([group.parts]),
    `${options.importPath}/checkrust/pg_catalog`,
  )
  files.push(
    {
      path: 'pgsid.go',
      content: printGoFile({
        package: options.packageName,
        imports: normalizeGoImports([{ path: 'github.com/jackc/pgx/v5/pgtype' }]),
        declarations: [
          go.function(
            'expressionTypeMap',
            [],
            [{ type: go.pointer(go.selector(id('pgtype'), 'Map')) }],
            [
              go.assign([id('m')], [go.call(go.selector(id('pgtype'), 'NewMap'))]),
              ...registrations,
              go.return(id('m')),
            ],
          ),
        ],
        source: supportSource(options.packageName, options.valueImportPath, options.importPath),
      }),
    },
    {
      path: 'checkrust/checks.go',
      content: rust.checks.replace(/^package generated\b/u, 'package checkrust'),
    },
    { path: 'checkrust/checkruntime/runtime.go', content: rust.runtime },
    { path: 'checkrust/langruntime/runtime.go', content: rust.language },
    { path: 'checkrust/pg_catalog/operations.go', content: rust.operations },
    ...(rust.regex ? [{ path: 'checkrust/regexengine/regex.go', content: rust.regex }] : []),
  )
  return { files, values, diagnostics: [] }
}

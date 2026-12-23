import {
  compositeGoInput,
  compositeGoCell,
  type CompositeInputPayload,
} from '../../tools/check-rust/composite-input.js'
import {
  multirangeGoInput,
  type MultirangeInputPayload,
} from '../../tools/check-rust/multirange-input.js'
import type { TableInfo } from '../../src/catalog/types.js'
import { comparable } from '../support/check-server-results.js'
import { go, printGoFile, type GoExpression, type GoStatement } from '../../src/codegen/go/ast.js'
import { goName } from '../../src/codegen/go/names.js'
import { rangeGoInput, type RangeInputPayload } from '../../tools/check-rust/range-input.js'

type ArrayFixturePayload = {
  elementType: string
  elementKind: number
  nullBitmap?: { kind: 'Value'; value: boolean } | { kind: 'Unknown' }
  dimensions: { lower: number; length: number }[]
  elements: (
    | { kind: 'Null' }
    | { kind: 'Int2' | 'Int4' | 'Float4' | 'Enum'; value: number }
    | { kind: 'Int8' | 'Float8' | 'Oid'; value: bigint }
    | { kind: 'Text' | 'Numeric' | 'Json' | 'Jsonb'; value: string }
    | { kind: 'Bool'; value: boolean }
    | { kind: 'Range'; value: RangeInputPayload }
    | { kind: 'Multirange'; value: MultirangeInputPayload }
    | { kind: 'Array'; value: ArrayFixturePayload }
    | { kind: 'Composite'; value: CompositeInputPayload }
  )[]
}

export type GoCheckCase = {
  name: string
  table: TableInfo
  row: Record<string, unknown>
  nullViaValue?: boolean
  floatColumns?: readonly string[]
  pointColumns?: readonly string[]
  lineColumns?: readonly string[]
  lsegColumns?: readonly string[]
  xidColumns?: readonly string[]
  cidColumns?: readonly string[]
  internalCharColumns?: readonly string[]
  tidColumns?: readonly string[]
  pgLsnColumns?: readonly string[]
  xid8Columns?: readonly string[]
  snapshotColumns?: readonly string[]
  jsonColumns?: readonly string[]
  jsonbColumns?: readonly string[]
  jsonpathColumns?: readonly string[]
  xmlColumns?: readonly string[]
  arrayColumns?: readonly string[]
  multirangeColumns?: readonly string[]
  compositeColumns?: readonly string[]
  rangeColumns?: readonly string[]
  oidColumns?: readonly string[]
  moneyColumns?: readonly string[]
  polygonColumns?: readonly string[]
  pathColumns?: readonly string[]
  circleColumns?: readonly string[]
  boxColumns?: readonly string[]
  numericColumns?: readonly string[]
  uuidColumns?: readonly string[]
  // The columns whose evaluator value one of its functions makes of their text, by the function's
  // name and the name of the one that gives NULL.
  textPayloadColumns?: Readonly<Record<string, { readonly value: string; readonly null: string }>>
  timeColumns?: readonly string[]
  timetzColumns?: readonly string[]
  intervalColumns?: readonly string[]
  dateColumns?: readonly string[]
  timestampColumns?: readonly string[]
  timestamptzColumns?: readonly string[]
  // The generated TypeScript results the Go checks must match, an error matched by its SQLSTATE.
  results: { constraint: string; result: unknown }[]
}

// A TypeScript result as the Go one is compared with it: a value, an error by its SQLSTATE, or an
// undecided kind with the reason and waits the TypeScript result gives, where it gives them.
type GoExpectedResult =
  | { kind: 'value'; value: boolean | null }
  | { kind: 'sql'; code: string }
  | { kind: 'database'; reason?: string; waits?: readonly string[] }
  | { kind: 'unsupported'; reason?: string }
const goResult = (result: unknown): GoExpectedResult => {
  const plain = comparable(result) as
    | { ok: true; value: boolean | null }
    | { ok: false; error: { kind: string; code?: string; message?: unknown; waits?: unknown } }
  if (plain.ok) return { kind: 'value', value: plain.value }
  const { kind, code, message, waits } = plain.error
  if (message !== undefined && typeof message !== 'string')
    throw new Error(`An expected ${kind} reason the Go harness cannot compare: ${String(message)}`)
  if (
    waits !== undefined &&
    (!Array.isArray(waits) || waits.some((wait) => typeof wait !== 'string'))
  )
    throw new Error(`Expected waits the Go harness cannot compare: ${String(waits)}`)
  if (kind === 'sql') return { kind, code: code! }
  if (kind === 'database')
    return {
      kind,
      ...(message === undefined ? {} : { reason: message }),
      ...(waits === undefined ? {} : { waits: waits as string[] }),
    }
  if (kind === 'unsupported') return { kind, ...(message === undefined ? {} : { reason: message }) }
  throw new Error(`Unknown expected result kind ${kind}`)
}

export function renderGoCheckTests(
  packageName: string,
  cases: readonly GoCheckCase[],
  // The pgsid value package the checks' results name, and the runtime the evaluator's own values
  // are built with.
  options: { values: string; dateRuntime?: string },
): string {
  const t = go.ident('t')
  let dateRuntimeUsed = false
  let jsonpathOperationsUsed = false
  let jsonUsed = false
  let floatUsed = false
  const fatal = (message: string, ...args: GoExpression[]): GoStatement =>
    go.expression(go.call(go.selector(t, 'Fatalf'), [go.string(message), ...args]))
  const expect = (actual: GoExpression, expected: GoExpression, label: string): GoStatement =>
    go.if(go.notEqual(actual, expected), [fatal(label + ': got %v', actual)])
  const body = cases.map((item) => {
    const {
      name,
      table,
      row,
      nullViaValue,
      numericColumns,
      uuidColumns,
      textPayloadColumns,
      floatColumns,
      pointColumns,
      lineColumns,
      lsegColumns,
      xidColumns,
      cidColumns,
      tidColumns,
      internalCharColumns,
      pgLsnColumns,
      xid8Columns,
      snapshotColumns,
      jsonColumns,
      jsonbColumns,
      jsonpathColumns,
      xmlColumns,
      arrayColumns,
      rangeColumns,
      compositeColumns,
      multirangeColumns,
      oidColumns,
      moneyColumns,
      polygonColumns,
      pathColumns,
      circleColumns,
      boxColumns,
      timeColumns,
      timetzColumns,
      intervalColumns,
      dateColumns,
      timestampColumns,
      timestamptzColumns,
      results,
    } = item
    const input = go.ident('input')
    const statements: GoStatement[] = [
      go.assign(
        [input],
        // The evaluator's own values go to the unexported input the public one is converted to.
        [
          go.composite(
            go.ident(internalGoName(goName(table.schema + '_' + table.name) + 'CheckInput')),
          ),
        ],
      ),
    ]
    for (const column of table.columns) {
      if (!Object.hasOwn(row, column.name) || row[column.name] === undefined) continue
      const field = go.selector(input, goName(column.name))
      const value = row[column.name]
      statements.push(go.assign([go.selector(field, 'set')], [go.ident('true')], '='))
      if (value === null && !nullViaValue) {
        statements.push(go.assign([go.selector(field, 'null')], [go.ident('true')], '='))
        continue
      }
      if (options.dateRuntime && compositeColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        statements.push(
          go.assign(
            [go.selector(field, 'value')],
            [compositeGoInput(value as CompositeInputPayload | null)],
            '=',
          ),
        )
        continue
      }
      if (options.dateRuntime && multirangeColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const payload = value as MultirangeInputPayload | null
        const wrapped =
          payload === null
            ? go.call(go.selector(go.ident('checkruntime'), 'MultirangeNull'), [])
            : multirangeGoInput(payload)
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && rangeColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const payload = value as RangeInputPayload | null
        const wrapped =
          payload === null
            ? go.call(go.selector(go.ident('checkruntime'), 'RangeNull'), [])
            : rangeGoInput(payload)
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && arrayColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const runtime = (name: string) => go.selector(go.ident('checkruntime'), name)
        if (value === null) {
          statements.push(
            go.assign([go.selector(field, 'value')], [go.call(runtime('ArrayNull'), [])], '='),
          )
          continue
        }
        const payload = (value as { value: ArrayFixturePayload }).value
        const renderPayload = (payload: ArrayFixturePayload): GoExpression =>
          go.composite(runtime('ArrayPayload'), [
            ...(payload.nullBitmap?.kind === 'Value'
              ? [
                  go.keyValue(
                    'NullBitmap',
                    go.composite(runtime('BoolValue'), [
                      go.keyValue('Kind', runtime('BoolValueValue')),
                      go.keyValue('Value', go.ident(String(payload.nullBitmap.value))),
                    ]),
                  ),
                ]
              : []),
            go.keyValue('ElementType', go.string(payload.elementType)),
            go.keyValue('ElementKind', go.number(payload.elementKind)),
            go.keyValue(
              'Dimensions',
              go.composite(
                go.slice(runtime('ArrayDimension')),
                payload.dimensions.map((dimension) =>
                  go.composite(runtime('ArrayDimension'), [
                    go.keyValue('Lower', go.number(dimension.lower)),
                    go.keyValue('Length', go.number(dimension.length)),
                  ]),
                ),
              ),
            ),
            go.keyValue(
              'Elements',
              go.composite(
                go.slice(runtime('ArrayElement')),
                payload.elements.map((element) =>
                  element.kind === 'Composite'
                    ? compositeGoCell(element)
                    : element.kind === 'Array'
                      ? go.composite(runtime('ArrayElement'), [
                          go.keyValue('Kind', runtime('ArrayElementArray')),
                          go.keyValue('Array', renderPayload(element.value)),
                        ])
                      : element.kind === 'Multirange'
                        ? go.call(runtime('ArrayElementFromMultirange'), [
                            multirangeGoInput(element.value),
                          ])
                        : element.kind === 'Range'
                          ? go.call(runtime('ArrayElementFromRange'), [rangeGoInput(element.value)])
                          : element.kind === 'Enum'
                            ? go.call(runtime('ArrayElementFromEnum'), [
                                go.call(runtime('MakeEnumValue'), [go.number(element.value)]),
                              ])
                            : element.kind === 'Json'
                              ? go.call(runtime('ArrayElementFromJson'), [
                                  go.call(runtime('MakeJsonValue'), [go.string(element.value)]),
                                ])
                              : element.kind === 'Jsonb'
                                ? go.call(runtime('ArrayElementFromJsonb'), [
                                    go.call(runtime('MakeJsonbValue'), [go.string(element.value)]),
                                  ])
                                : element.kind === 'Numeric'
                                  ? go.call(runtime('ArrayElementFromNumeric'), [
                                      go.call(runtime('MakeNumericValue'), [
                                        go.string(element.value),
                                      ]),
                                    ])
                                  : go.composite(runtime('ArrayElement'), [
                                      go.keyValue('Kind', runtime('ArrayElement' + element.kind)),
                                      ...(element.kind === 'Null'
                                        ? []
                                        : [
                                            go.keyValue(
                                              element.kind,
                                              typeof element.value === 'number' ||
                                                typeof element.value === 'bigint'
                                                ? go.number(element.value)
                                                : typeof element.value === 'boolean'
                                                  ? go.ident(String(element.value))
                                                  : go.string(element.value),
                                            ),
                                          ]),
                                    ]),
                ),
              ),
            ),
          ])
        const wrapped = go.composite(runtime('ArrayValue'), [
          go.keyValue('Kind', runtime('ArrayValueValue')),
          go.keyValue('Value', renderPayload(payload)),
        ])
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && xidColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const oid = value as bigint | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), oid === null ? 'XidNull' : 'MakeXidValue'),
          oid === null ? [] : [go.number(oid)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && cidColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const oid = value as bigint | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), oid === null ? 'CidNull' : 'MakeCidValue'),
          oid === null ? [] : [go.number(oid)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && internalCharColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const oid = value as number | null
        const wrapped = go.call(
          go.selector(
            go.ident('checkruntime'),
            oid === null ? 'InternalCharNull' : 'MakeInternalCharValue',
          ),
          oid === null ? [] : [go.number(oid)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && tidColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const oid = value as bigint | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), oid === null ? 'TidNull' : 'MakeTidValue'),
          oid === null ? [] : [go.number(oid)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && pgLsnColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const oid = value as bigint | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), oid === null ? 'PgLsnNull' : 'MakePgLsnBits'),
          oid === null ? [] : [go.number(oid)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && xid8Columns?.includes(column.name)) {
        dateRuntimeUsed = true
        const oid = value as bigint | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), oid === null ? 'Xid8Null' : 'MakeXid8Bits'),
          oid === null ? [] : [go.number(oid)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && xmlColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const source = value as string | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), source === null ? 'XmlNull' : 'MakeXmlValue'),
          source === null ? [] : [go.string(source)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && jsonpathColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const source = value as string | null
        let wrapped: GoExpression = go.call(
          go.selector(go.ident('checkruntime'), 'JsonpathNull'),
          [],
        )
        if (source !== null) {
          jsonpathOperationsUsed = true
          wrapped = go.call(go.selector(go.ident('pg_catalog'), 'JsonpathFromStoredText'), [
            go.call(go.selector(go.ident('checkruntime'), 'MakeTextValue'), [go.string(source)]),
          ])
        }
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && jsonbColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const source = value as string | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), source === null ? 'JsonbNull' : 'MakeJsonbValue'),
          source === null ? [] : [go.string(source)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && jsonColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const source = value as string | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), source === null ? 'JsonNull' : 'MakeJsonValue'),
          source === null ? [] : [go.string(source)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && snapshotColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const payload = value as { xmin: bigint; xmax: bigint; xip: { bits: bigint }[] } | null
        const runtime = (name: string) => go.selector(go.ident('checkruntime'), name)
        const wrapped =
          payload === null
            ? go.call(runtime('SnapshotNull'), [])
            : go.call(runtime('MakeSnapshotValue'), [
                go.composite(runtime('SnapshotPayload'), [
                  go.keyValue('Xmin', go.number(payload.xmin)),
                  go.keyValue('Xmax', go.number(payload.xmax)),
                  go.keyValue(
                    'Xip',
                    go.composite(
                      go.slice(runtime('SnapshotXid')),
                      payload.xip.map((word) =>
                        go.composite(runtime('SnapshotXid'), [
                          go.keyValue('Bits', go.number(word.bits)),
                        ]),
                      ),
                    ),
                  ),
                ]),
              ])
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && oidColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const oid = value as bigint | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), oid === null ? 'OidNull' : 'MakeOidValue'),
          oid === null ? [] : [go.number(oid)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && moneyColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const money = value as bigint | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), money === null ? 'MoneyNull' : 'MakeMoneyValue'),
          money === null ? [] : [go.number(money)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && polygonColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const polygon = value as {
          points: { x: bigint; y: bigint }[]
          bounds?: { highX: bigint; highY: bigint; lowX: bigint; lowY: bigint }
        } | null
        const runtime = (name: string) => go.selector(go.ident('checkruntime'), name)
        const bounds = polygon?.bounds
        const wrapped =
          polygon === null
            ? go.call(runtime('PolygonNull'), [])
            : go.call(runtime('MakePolygonValue'), [
                go.composite(runtime('PolygonPayload'), [
                  go.keyValue(
                    'Points',
                    go.composite(
                      go.slice(runtime('PointPayload')),
                      polygon.points.map((point) =>
                        go.composite(runtime('PointPayload'), [
                          go.keyValue('X', go.number(point.x)),
                          go.keyValue('Y', go.number(point.y)),
                          go.keyValue('WireKnown', go.ident('true')),
                        ]),
                      ),
                    ),
                  ),
                  go.keyValue(
                    'Bounds',
                    bounds
                      ? go.call(runtime('MakeBoxBits'), [
                          go.number(bounds.highX),
                          go.number(bounds.highY),
                          go.number(bounds.lowX),
                          go.number(bounds.lowY),
                        ])
                      : go.call(runtime('BoxUnknown'), []),
                  ),
                ]),
              ])
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && pathColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const path = value as { closed: boolean; points: { x: bigint; y: bigint }[] } | null
        const runtime = (name: string) => go.selector(go.ident('checkruntime'), name)
        const wrapped =
          path === null
            ? go.call(runtime('PathNull'), [])
            : go.call(runtime('MakePathValue'), [
                go.composite(runtime('PathPayload'), [
                  go.keyValue('Closed', go.ident(String(path.closed))),
                  go.keyValue(
                    'Points',
                    go.composite(
                      go.slice(runtime('PointPayload')),
                      path.points.map((point) =>
                        go.composite(runtime('PointPayload'), [
                          go.keyValue('X', go.number(point.x)),
                          go.keyValue('Y', go.number(point.y)),
                          go.keyValue('WireKnown', go.ident('true')),
                        ]),
                      ),
                    ),
                  ),
                ]),
              ])
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && circleColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const circle = value as { x: bigint; y: bigint; radius: bigint } | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), circle === null ? 'CircleNull' : 'MakeCircleBits'),
          circle === null
            ? []
            : [go.number(circle.x), go.number(circle.y), go.number(circle.radius)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && boxColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const box = value as { highX: bigint; highY: bigint; lowX: bigint; lowY: bigint } | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), box === null ? 'BoxNull' : 'MakeBoxBits'),
          box === null
            ? []
            : [
                go.number(box.highX),
                go.number(box.highY),
                go.number(box.lowX),
                go.number(box.lowY),
              ],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && lsegColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const lseg = value as { x1: bigint; y1: bigint; x2: bigint; y2: bigint } | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), lseg === null ? 'LsegNull' : 'MakeLsegBits'),
          lseg === null
            ? []
            : [go.number(lseg.x1), go.number(lseg.y1), go.number(lseg.x2), go.number(lseg.y2)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && lineColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const line = value as { a: bigint; b: bigint; c: bigint } | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), line === null ? 'LineNull' : 'MakeLineBits'),
          line === null ? [] : [go.number(line.a), go.number(line.b), go.number(line.c)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && pointColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const point = value as { x: bigint; y: bigint } | null
        const wrapped = go.call(
          go.selector(go.ident('checkruntime'), point === null ? 'PointNull' : 'MakePointBits'),
          point === null ? [] : [go.number(point.x), go.number(point.y)],
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && floatColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        floatUsed = true
        const fixture = value as { bits: number | bigint; single: boolean }
        const number = go.call(
          go.selector(go.ident('checkruntime'), fixture.single ? 'Float4Number' : 'Float8Number'),
          [go.number(fixture.bits)],
        )
        statements.push(
          go.expression(
            go.call(go.ident('setFloatFixture'), [number, go.address(go.selector(field, 'value'))]),
          ),
        )
        continue
      }
      if (
        options.dateRuntime &&
        (timeColumns?.includes(column.name) ||
          timetzColumns?.includes(column.name) ||
          intervalColumns?.includes(column.name))
      ) {
        dateRuntimeUsed = true
        const prefix = timeColumns?.includes(column.name)
          ? 'Time'
          : timetzColumns?.includes(column.name)
            ? 'Timetz'
            : 'Interval'
        const parts = value as
          | bigint
          | { time: bigint; zone: number }
          | { time: bigint; months: number; days: number }
          | null
        const args =
          parts === null
            ? []
            : typeof parts === 'bigint'
              ? [go.number(parts)]
              : 'zone' in parts
                ? [go.number(parts.time), go.number(parts.zone)]
                : [go.number(parts.months), go.number(parts.days), go.number(parts.time)]
        const wrapped = go.call(
          go.selector(
            go.ident('checkruntime'),
            parts === null ? prefix + 'Null' : 'Make' + prefix + 'Value',
          ),
          args,
        )
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      const textPayload = textPayloadColumns?.[column.name]
      if (options.dateRuntime && textPayload) {
        dateRuntimeUsed = true
        const wrapped =
          value === null
            ? go.call(go.selector(go.ident('checkruntime'), textPayload.null))
            : go.call(go.selector(go.ident('checkruntime'), textPayload.value), [
                go.string(String(value)),
              ])
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && uuidColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const wrapped =
          value === null
            ? go.call(go.selector(go.ident('checkruntime'), 'UuidNull'))
            : go.call(go.selector(go.ident('checkruntime'), 'MakeUuidValue'), [
                go.string(String(value)),
              ])
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (options.dateRuntime && numericColumns?.includes(column.name)) {
        dateRuntimeUsed = true
        const wrapped =
          value === null
            ? go.call(go.selector(go.ident('checkruntime'), 'NumericNull'))
            : go.call(go.selector(go.ident('checkruntime'), 'MakeNumericValue'), [
                go.string(String(value)),
              ])
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (
        options.dateRuntime &&
        (column.typeName === 'timestamp without time zone' ||
          timestampColumns?.includes(column.name))
      ) {
        dateRuntimeUsed = true
        const wrapped =
          value === null
            ? go.call(go.selector(go.ident('checkruntime'), 'TimestampNull'))
            : go.call(go.selector(go.ident('checkruntime'), 'MakeStoredTimestampValue'), [
                go.number(BigInt(String(value))),
              ])
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (
        options.dateRuntime &&
        (column.typeName === 'timestamp with time zone' ||
          timestamptzColumns?.includes(column.name))
      ) {
        dateRuntimeUsed = true
        const wrapped =
          value === null
            ? go.call(go.selector(go.ident('checkruntime'), 'TimestamptzNull'))
            : go.call(go.selector(go.ident('checkruntime'), 'MakeStoredTimestamptzValue'), [
                go.number(BigInt(String(value))),
              ])
        statements.push(go.assign([go.selector(field, 'value')], [wrapped], '='))
        continue
      }
      if (
        options.dateRuntime &&
        (column.typeName === 'date' || dateColumns?.includes(column.name)) &&
        (!dateColumns || dateColumns.includes(column.name))
      ) {
        dateRuntimeUsed = true
        let dateValue: GoExpression
        if (value === null) dateValue = go.call(go.selector(go.ident('checkruntime'), 'DateNull'))
        else if (typeof value === 'number')
          dateValue = go.call(go.selector(go.ident('checkruntime'), 'MakeStoredDateValue'), [
            go.number(value),
          ])
        else {
          const match = /^(\d{4,7})-(\d{2})-(\d{2})( BC)?$/u.exec(String(value))
          if (!match) throw new Error(`Unsupported calendar fixture: ${String(value)}`)
          dateValue = go.call(go.selector(go.ident('checkruntime'), 'DateFromYmd'), [
            go.number(Number(match[1]) * (match[4] ? -1 : 1)),
            go.number(Number(match[2])),
            go.number(Number(match[3])),
          ])
        }
        statements.push(go.assign([go.selector(field, 'value')], [dateValue], '='))
        continue
      }
      // A plain Go value has no NULL of its own, so the input's null flag is its only NULL.
      if (value === null) {
        statements.push(go.assign([go.selector(field, 'null')], [go.ident('true')], '='))
        continue
      }
      jsonUsed = true
      const encoded =
        value instanceof Uint8Array
          ? JSON.stringify(Buffer.from(value).toString('base64'))
          : typeof value === 'bigint'
            ? value.toString()
            : JSON.stringify(
                column.typeName === 'date' && value !== null
                  ? new Date(String(value)).toISOString()
                  : value,
              )
      statements.push(
        go.if(
          go.notEqual(go.ident('err'), go.ident('nil')),
          [fatal(column.name + ': %v', go.ident('err'))],
          go.assign(
            [go.ident('err')],
            [
              go.call(go.selector(go.ident('json'), 'Unmarshal'), [
                go.call(go.slice(go.ident('byte')), [go.string(encoded)]),
                go.address(go.selector(field, 'value')),
              ]),
            ],
          ),
        ),
      )
    }
    const actualResults = go.ident('results')
    statements.push(
      go.assign(
        [actualResults, go.ident('err')],
        [
          go.call(
            go.ident(
              internalGoName('Evaluate' + goName(table.schema + '_' + table.name) + 'Checks'),
            ),
            [input],
          ),
        ],
      ),
      go.if(go.notEqual(go.ident('err'), go.ident('nil')), [
        go.expression(go.call(go.selector(t, 'Fatal'), [go.ident('err')])),
      ]),
    )
    statements.push(
      expect(go.call(go.ident('len'), [actualResults]), go.number(results.length), 'CHECK count'),
    )
    for (const [index, { constraint, result: typescript }] of results.entries()) {
      const result = goResult(typescript)
      const check = go.index(actualResults, go.number(index))
      const call = (name: string, ...args: GoExpression[]) =>
        go.expression(go.call(go.ident(name), [t, check, go.string(constraint), ...args]))
      const reason = (value: string | undefined) => [
        go.ident(String(value !== undefined)),
        go.string(value ?? ''),
      ]
      statements.push(
        result.kind === 'value'
          ? call(
              'expectCheckValue',
              go.ident(String(result.value !== null)),
              go.ident(String(result.value === true)),
            )
          : result.kind === 'sql'
            ? call('expectCheckSQL', go.string(result.code))
            : result.kind === 'database'
              ? call(
                  'expectCheckDatabase',
                  ...reason(result.reason),
                  go.ident(String(result.waits !== undefined)),
                  go.composite(
                    go.slice(go.ident('string')),
                    (result.waits ?? []).map((wait) => go.string(wait)),
                  ),
                )
              : call('expectCheckUnsupported', ...reason(result.reason)),
      )
    }
    return go.expression(
      go.call(go.selector(t, 'Run'), [
        go.string(name),
        {
          kind: 'function-literal',
          parameters: [{ names: ['t'], type: go.pointer(go.selector(go.ident('testing'), 'T')) }],
          results: [],
          body: statements,
        },
      ]),
    )
  })
  const source = printGoFile({
    package: packageName,
    imports: [
      { path: 'testing' },
      { path: options.values, alias: 'pgsid' },
      ...(jsonUsed ? [{ path: 'encoding/json' }] : []),
      ...(floatUsed ? [{ path: 'reflect' }] : []),
      ...(dateRuntimeUsed ? [{ path: options.dateRuntime!, alias: 'checkruntime' }] : []),
      ...(jsonpathOperationsUsed
        ? [
            {
              path: options.dateRuntime!.replace(/\/checkruntime$/u, '/pg_catalog'),
              alias: 'pg_catalog',
            },
          ]
        : []),
    ],
    declarations: [
      go.function(
        'TestGeneratedChecks',
        [{ names: ['t'], type: go.pointer(go.selector(go.ident('testing'), 'T')) }],
        [],
        body,
      ),
    ],
  })
  return (
    source +
    checkAssertions +
    (floatUsed
      ? `
func setFloatFixture[T any](number float64, target *T) {
  value := reflect.ValueOf(target).Elem()
  if value.Kind() == reflect.Pointer {
    value.Set(reflect.New(value.Type().Elem()))
    value = value.Elem()
  }
  value.SetFloat(number)
}
`
      : '')
  )
}

// Each check's result is compared by its kind, as the failure's own type tells it, and then by
// what the expected result gives.
const checkAssertions = `
// A check's result: pgsid's, or the evaluator's own in a query output's checks.
type checkResult interface {
  Constraint() string
  Result() (pgsid.Null[bool], pgsid.CheckFailure)
}
func expectCheck(t *testing.T, check checkResult, constraint, kind string) (pgsid.Null[bool], pgsid.CheckFailure) {
  t.Helper()
  if check.Constraint() != constraint {
    t.Fatalf("constraint: got %v, want %v", check.Constraint(), constraint)
  }
  value, failure := check.Result()
  got := ""
  switch failure.(type) {
  case nil:
    got = "value"
  case *pgsid.SQLError:
    got = "sql"
  case *pgsid.UndecidedDatabase:
    got = "database"
  case *pgsid.Unsupported:
    got = "unsupported"
  default:
    t.Fatalf("%s: a failure of no known kind: %T", constraint, failure)
  }
  if got != kind {
    t.Fatalf("%s kind: got %s (%v), want %s", constraint, got, failure, kind)
  }
  if failure != nil && value != (pgsid.Null[bool]{}) {
    t.Fatalf("%s: a failure beside the value %+v", constraint, value)
  }
  return value, failure
}
func expectCheckValue(t *testing.T, check checkResult, constraint string, valid, want bool) {
  t.Helper()
  value, _ := expectCheck(t, check, constraint, "value")
  if value.Valid != valid || value.V != want {
    t.Fatalf("%s value: got %+v, want valid %v and %v", constraint, value, valid, want)
  }
}
func expectCheckSQL(t *testing.T, check checkResult, constraint, code string) {
  t.Helper()
  _, failure := expectCheck(t, check, constraint, "sql")
  if failure.(*pgsid.SQLError).SQLState() != code {
    t.Fatalf("%s error: got %v, want SQLSTATE %s", constraint, failure, code)
  }
}
func expectCheckDatabase(t *testing.T, check checkResult, constraint string, hasReason bool, reason string, hasWaits bool, waits []string) {
  t.Helper()
  _, failure := expectCheck(t, check, constraint, "database")
  database := failure.(*pgsid.UndecidedDatabase)
  if hasReason && database.Reason() != reason {
    t.Fatalf("%s reason: got %q, want %q", constraint, database.Reason(), reason)
  }
  if !hasWaits {
    return
  }
  got := database.Waits()
  if len(got) != len(waits) {
    t.Fatalf("%s waits: got %q, want %q", constraint, got, waits)
  }
  for index := range got {
    if got[index] != waits[index] {
      t.Fatalf("%s waits: got %q, want %q", constraint, got, waits)
    }
  }
}
func expectCheckUnsupported(t *testing.T, check checkResult, constraint string, hasReason bool, reason string) {
  t.Helper()
  _, failure := expectCheck(t, check, constraint, "unsupported")
  if hasReason && failure.(*pgsid.Unsupported).Reason() != reason {
    t.Fatalf("%s reason: got %q, want %q", constraint, failure.(*pgsid.Unsupported).Reason(), reason)
  }
}
`

// The unexported input and entry a generated Go check file evaluates the runtime's values with.
export const internalGoName = (name: string): string => name.charAt(0).toLowerCase() + name.slice(1)

import type { DomainInfo } from '../../../catalog/types.js'
import type { CheckExecutionContext } from '../../shared/check-rust-evaluator.js'
import {
  checkRustJsonpathTextInput,
  checkRustTextInput,
} from '../../shared/check-rust-value-types.js'
import { go, type GoExpression } from '../ast.js'

// Text converters read whether the session's client and server encodings are declared UTF8.
export const textEncoding = (context: CheckExecutionContext | undefined): GoExpression[] =>
  [context?.clientEncoding, context?.serverEncoding].map((encoding) =>
    go.ident(encoding === 'UTF8' ? 'true' : 'false'),
  )

// The input adapters that report a supplied value no server input reads, beside the value they
// read: such a value is malformed, and ends the whole evaluation.
const goMalformableAdapters: ReadonlySet<string> = new Set([
  'checkRustConverted',
  'checkRustArray',
  'checkRustArrayNullness',
  'checkRustBit',
  'checkRustBool',
  'checkRustComposite',
  'checkRustCompositeArray',
  'checkRustCompositeArrayNullness',
  'checkRustFloat4',
  'checkRustFloat8',
  'checkRustInt2',
  'checkRustInt4',
  'checkRustInt8',
  'checkRustInterval',
  'checkRustJson',
  'checkRustJsonb',
  'checkRustJsonpath',
  'checkRustMacaddr',
  'checkRustMacaddr8',
  'checkRustMultirange',
  'checkRustName',
  'checkRustNetwork',
  'checkRustRange',
  'checkRustRefcursor',
  'checkRustSnapshot',
  'checkRustText',
  'checkRustTsquery',
  'checkRustTsvector',
  'checkRustUuid',
  'checkRustXml',
])
export const goMalformableAdapter = (expression: GoExpression): boolean =>
  expression.kind === 'call' &&
  expression.expression.kind === 'ident' &&
  goMalformableAdapters.has(expression.expression.name)

// The generated Go CHECK API takes public values: the types rows and parameters hold. Each
// converter turns one into the runtime value the evaluator reads, as the server would read the
// value pgx sends: a value its input rejects becomes that error, and a value no input reads at
// all is a malformed input. Converters are fixed per family; the ones a check file uses are
// emitted with it.
type GoPublicPackage = 'time' | 'math' | 'operations' | 'reflect' | 'pgtype' | 'strconv' | 'strings'
const converters: Record<
  string,
  { dependencies: readonly string[]; source: string; packages?: readonly GoPublicPackage[] }
> = {
  checkPublic: {
    dependencies: [],
    source: `// checkPublic converts an input's value, keeping an unset input unset and NULL NULL.
func checkPublic[P, R any](field CheckOptional[P], convert func(P) R) CheckOptional[R] {
  if !field.set { return CheckOptional[R]{} }
  if field.null { return CheckOptional[R]{set: true, null: true} }
  return KnownCheckValue(convert(field.value))
}`,
  },
  checkPublicPointer: {
    dependencies: [],
    source: `// A nullable column's value is a pointer, nil for NULL.
func checkPublicPointer[P any](field CheckOptional[*P]) CheckOptional[P] {
  if !field.set { return CheckOptional[P]{} }
  if field.null || field.value == nil { return CheckOptional[P]{set: true, null: true} }
  return KnownCheckValue(*field.value)
}`,
  },
  checkPublicNull: {
    dependencies: [],
    source: `// A null wrapper's value, NULL where it is not valid.
func checkPublicNull[P any](field CheckOptional[pgsid.Null[P]]) CheckOptional[P] {
  if !field.set { return CheckOptional[P]{} }
  if field.null || !field.value.Valid { return CheckOptional[P]{set: true, null: true} }
  return KnownCheckValue(field.value.V)
}`,
  },
  checkPublicNilable: {
    dependencies: [],
    packages: ['reflect'],
    source: `// A nil slice, map or interface is NULL, as pgx sends it.
func checkPublicNilable[P any](field CheckOptional[P]) CheckOptional[P] {
  if !field.set || field.null { return field }
  native := reflect.ValueOf(any(field.value))
  if !native.IsValid() { return CheckOptional[P]{set: true, null: true} }
  switch native.Kind() {
  case reflect.Slice, reflect.Map, reflect.Pointer, reflect.Interface:
    if native.IsNil() { return CheckOptional[P]{set: true, null: true} }
  }
  return field
}`,
  },
  checkPublicChecked: {
    dependencies: [],
    source: `// checkPublicChecked converts an input's value as checkPublic does, or reports it malformed.
func checkPublicChecked[P, R any](field CheckOptional[P], convert func(P) (R, bool)) (CheckOptional[R], bool) {
  if !field.set { return CheckOptional[R]{}, true }
  if field.null { return CheckOptional[R]{set: true, null: true}, true }
  value, ok := convert(field.value)
  return KnownCheckValue(value), ok
}`,
  },
  checkPublicContainer: {
    dependencies: [],
    source: `// checkPublicContainer converts an input's value as checkPublicChecked does, with the server's
// message for the error reading it raises where that names more than the error does: for a
// container, the error a part fails it with.
func checkPublicContainer[P, R any](field CheckOptional[P], convert func(P) (R, string, bool)) (CheckOptional[R], string, bool) {
  if !field.set { return CheckOptional[R]{}, "", true }
  if field.null { return CheckOptional[R]{set: true, null: true}, "", true }
  value, message, ok := convert(field.value)
  return KnownCheckValue(value), message, ok
}`,
  },
  checkPublicTextValue: {
    dependencies: [],
    source: `// Raw bytes reach the server as sent. It validates them in the session's client encoding before
// any input function reads them, and refuses a NUL byte or bytes that are no UTF-8 there. Under a
// UTF8 client, characters beyond ASCII ahead of the refused byte convert to the server encoding
// first, which may refuse one of them instead unless it is UTF8 too. A refusal comes with the
// server's message, which names the bytes from the refused one that its lead byte says the
// character takes, as many as remain.
func checkPublicTextValue(value string, clientUtf8, serverUtf8 bool) (checkruntime.TextValue, string) {
  refused := -1
  for index := 0; index < len(value); {
    character, width := utf8.DecodeRuneInString(value[index:])
    if character == 0 || character == utf8.RuneError && width == 1 { refused = index; break }
    index += width
  }
  if refused < 0 { return checkruntime.MakeTextValue(value), "" }
  if !clientUtf8 { return checkruntime.TextUnknown(), "" }
  for index := 0; index < refused && !serverUtf8; index++ {
    if value[index] >= 0x80 { return checkruntime.TextUnknown(), "" }
  }
  lead, width := value[refused], 1
  switch {
  case lead&0xe0 == 0xc0: width = 2
  case lead&0xf0 == 0xe0: width = 3
  case lead&0xf8 == 0xf0: width = 4
  }
  message := "invalid byte sequence for encoding \\"UTF8\\":"
  for _, part := range []byte(value[refused:min(refused+width, len(value))]) {
    message += " 0x" + string("0123456789abcdef"[part>>4]) + string("0123456789abcdef"[part&15])
  }
  return checkruntime.TextValue{Kind: checkruntime.TextValueError, Error: checkruntime.MakeSqlError(3452617)}, message
}`,
  },
  checkPublicCivilDays: {
    dependencies: [],
    source: `// Days from 1970-01-01 to a day of the proleptic Gregorian calendar, year 0 being 1 BC.
func checkPublicCivilDays(year, month, day int) int {
  if month <= 2 { year-- }
  era := year / 400
  if year < 0 && year%400 != 0 { era-- }
  yearOfEra := year - era*400
  shifted := month + 9
  if month > 2 { shifted = month - 3 }
  dayOfYear := (153*shifted+2)/5 + day - 1
  return era*146097 + yearOfEra*365 + yearOfEra/4 - yearOfEra/100 + dayOfYear - 719468
}`,
  },
  checkPublicDate: {
    dependencies: ['checkPublicCivilDays'],
    source: `// The server keeps a date as days from 2000-01-01, its infinities as the int32 extremes.
func checkPublicDate(value pgsid.Date) checkruntime.DateValue {
  day, finite := value.Time()
  if !finite {
    if value.Infinity() > 0 { return checkruntime.MakeStoredDateValue(2147483647) }
    return checkruntime.MakeStoredDateValue(-2147483648)
  }
  days := checkPublicCivilDays(day.Year(), int(day.Month()), day.Day()) - 10957
  if days < -2451545 || days > 2145031948 {
    return checkruntime.DateValue{Kind: checkruntime.DateValueError, Error: checkruntime.MakeSqlError(3452552)}
  }
  return checkruntime.MakeStoredDateValue(days)
}`,
  },
  checkPublicInstant: {
    dependencies: [],
    packages: ['time'],
    source: `// Microseconds from 2000-01-01, as pgx sends a time, or false when the server's input rejects it:
// from 4714-11-24 00:00 BC up to, not including, 294277-01-01.
func checkPublicInstant(instant time.Time) (int64, bool) {
  if year := instant.Year(); year < -4713 || year > 294276 { return 0, false }
  shifted := instant.UnixMicro() - 946684800000000
  return shifted, shifted >= -211813488000000000 && shifted < 9223371331200000000
}`,
  },
  checkPublicTimestamp: {
    dependencies: ['checkPublicInstant'],
    source: `func checkPublicTimestamp(value pgsid.Timestamp) checkruntime.TimestampValue {
  instant, finite := value.Time()
  if !finite {
    if value.Infinity() > 0 { return checkruntime.MakeStoredTimestampValue(9223372036854775807) }
    return checkruntime.MakeStoredTimestampValue(-9223372036854775808)
  }
  micros, ok := checkPublicInstant(instant)
  if !ok { return checkruntime.TimestampValue{Kind: checkruntime.TimestampValueError, Error: checkruntime.MakeSqlError(3452552)} }
  return checkruntime.MakeStoredTimestampValue(micros)
}`,
  },
  checkPublicTimestamptz: {
    dependencies: ['checkPublicInstant'],
    source: `func checkPublicTimestamptz(value pgsid.Timestamptz) checkruntime.TimestamptzValue {
  instant, finite := value.Time()
  if !finite {
    if value.Infinity() > 0 { return checkruntime.MakeStoredTimestamptzValue(9223372036854775807) }
    return checkruntime.MakeStoredTimestamptzValue(-9223372036854775808)
  }
  micros, ok := checkPublicInstant(instant)
  if !ok { return checkruntime.TimestamptzValue{Kind: checkruntime.TimestamptzValueError, Error: checkruntime.MakeSqlError(3452552)} }
  return checkruntime.MakeStoredTimestamptzValue(micros)
}`,
  },
  checkPublicInterval: {
    dependencies: [],
    source: `// The server keeps an infinite interval as every field at its extreme; a finite interval of that
// encoding is refused before it is sent.
func checkPublicInterval(value pgsid.Interval) (checkruntime.IntervalValue, bool) {
  months, days, micros, finite := value.Parts()
  if !finite {
    if value.Infinity() > 0 { return checkruntime.MakeIntervalValue(2147483647, 2147483647, 9223372036854775807), true }
    return checkruntime.MakeIntervalValue(-2147483648, -2147483648, -9223372036854775808), true
  }
  if (months == 2147483647 && days == 2147483647 && micros == 9223372036854775807) || (months == -2147483648 && days == -2147483648 && micros == -9223372036854775808) {
    return checkruntime.IntervalValue{}, false
  }
  return checkruntime.MakeIntervalValue(int(months), int(days), micros), true
}`,
  },
  checkPublicTime: {
    dependencies: [],
    source: `func checkPublicTime(value pgsid.Time) checkruntime.TimeValue {
  return checkruntime.MakeTimeValue(value.Microseconds())
}`,
  },
  checkPublicTimetz: {
    dependencies: [],
    source: `// The server keeps a time zone as seconds west of UTC, the negated offset.
func checkPublicTimetz(value pgsid.Timetz) checkruntime.TimetzValue {
  return checkruntime.MakeTimetzValue(value.Microseconds(), -int(value.OffsetSeconds()))
}`,
  },
  checkPublicFloatBits: {
    dependencies: [],
    packages: ['math'],
    source: `// Geometric payloads keep each float8's exact bits.
func checkPublicFloatBits(value float64) int64 { return int64(math.Float64bits(value)) }
// float8_lt: NaN sorts above every number and equals itself.
func checkPublicFloat8Lt(left, right float64) bool { return !math.IsNaN(left) && (math.IsNaN(right) || left < right) }`,
  },
  checkPublicPoint: {
    dependencies: ['checkPublicFloatBits'],
    source: `func checkPublicPoint(value pgsid.Point) checkruntime.PointValue {
  return checkruntime.MakePointBits(checkPublicFloatBits(value.X), checkPublicFloatBits(value.Y))
}`,
  },
  checkPublicLine: {
    dependencies: ['checkPublicFloatBits'],
    source: `// line_in rejects coefficients A and B that are both within 1e-6 of zero.
func checkPublicLine(value pgsid.Line) checkruntime.LineValue {
  if math.Abs(value.A) <= 1e-6 && math.Abs(value.B) <= 1e-6 {
    return checkruntime.LineValue{Kind: checkruntime.LineValueError, Error: checkruntime.MakeSqlError(3484946)}
  }
  return checkruntime.MakeLineBits(checkPublicFloatBits(value.A), checkPublicFloatBits(value.B), checkPublicFloatBits(value.C))
}`,
  },
  checkPublicLseg: {
    dependencies: ['checkPublicFloatBits'],
    source: `func checkPublicLseg(value pgsid.Lseg) checkruntime.LsegValue {
  return checkruntime.MakeLsegBits(checkPublicFloatBits(value.Start.X), checkPublicFloatBits(value.Start.Y), checkPublicFloatBits(value.End.X), checkPublicFloatBits(value.End.Y))
}`,
  },
  checkPublicBox: {
    dependencies: ['checkPublicFloatBits'],
    source: `// box_in orders the corners with float8_lt, so either corner order is the same box.
func checkPublicBox(value pgsid.Box) checkruntime.BoxValue {
  high, low := value.High, value.Low
  if checkPublicFloat8Lt(high.X, low.X) { high.X, low.X = low.X, high.X }
  if checkPublicFloat8Lt(high.Y, low.Y) { high.Y, low.Y = low.Y, high.Y }
  return checkruntime.MakeBoxBits(checkPublicFloatBits(high.X), checkPublicFloatBits(high.Y), checkPublicFloatBits(low.X), checkPublicFloatBits(low.Y))
}`,
  },
  checkPublicPoints: {
    dependencies: ['checkPublicFloatBits'],
    source: `func checkPublicPoints(points []pgsid.Point) ([]checkruntime.PointPayload, bool) {
  if len(points) == 0 { return nil, false }
  result := make([]checkruntime.PointPayload, len(points))
  for index, point := range points {
    result[index] = checkruntime.PointPayload{X: checkPublicFloatBits(point.X), Y: checkPublicFloatBits(point.Y), WireKnown: true}
  }
  return result, true
}`,
  },
  checkPublicPath: {
    dependencies: ['checkPublicPoints'],
    source: `func checkPublicPath(value pgsid.Path) (checkruntime.PathValue, bool) {
  points, ok := checkPublicPoints(value.Points)
  if !ok { return checkruntime.PathValue{}, false }
  return checkruntime.MakePathValue(checkruntime.PathPayload{Closed: value.Closed, Points: points}), true
}`,
  },
  checkPublicPolygon: {
    dependencies: ['checkPublicPoints'],
    source: `// poly_in caches the bounding box make_bound_box computes from the points in order.
func checkPublicPolygon(value pgsid.Polygon) (checkruntime.PolygonValue, bool) {
  points, ok := checkPublicPoints(value.Points)
  if !ok { return checkruntime.PolygonValue{}, false }
  low, high := value.Points[0], value.Points[0]
  for _, point := range value.Points[1:] {
    if checkPublicFloat8Lt(point.X, low.X) { low.X = point.X }
    if checkPublicFloat8Lt(high.X, point.X) { high.X = point.X }
    if checkPublicFloat8Lt(point.Y, low.Y) { low.Y = point.Y }
    if checkPublicFloat8Lt(high.Y, point.Y) { high.Y = point.Y }
  }
  bounds := checkruntime.MakeBoxBits(checkPublicFloatBits(high.X), checkPublicFloatBits(high.Y), checkPublicFloatBits(low.X), checkPublicFloatBits(low.Y))
  return checkruntime.MakePolygonValue(checkruntime.PolygonPayload{Points: points, Bounds: bounds}), true
}`,
  },
  checkPublicCircle: {
    dependencies: ['checkPublicFloatBits'],
    source: `// circle_in rejects a negative radius.
func checkPublicCircle(value pgsid.Circle) checkruntime.CircleValue {
  if value.Radius < 0 {
    return checkruntime.CircleValue{Kind: checkruntime.CircleValueError, Error: checkruntime.MakeSqlError(3484946)}
  }
  return checkruntime.MakeCircleBits(checkPublicFloatBits(value.Center.X), checkPublicFloatBits(value.Center.Y), checkPublicFloatBits(value.Radius))
}`,
  },
  checkPublicXid: {
    dependencies: [],
    source: `func checkPublicXid[V ~uint32](value V) checkruntime.XidValue { return checkruntime.MakeXidValue(int64(value)) }`,
  },
  checkPublicCid: {
    dependencies: [],
    source: `func checkPublicCid[V ~uint32](value V) checkruntime.CidValue { return checkruntime.MakeCidValue(int64(value)) }`,
  },
  checkPublicOid: {
    dependencies: [],
    source: `func checkPublicOid[V ~uint32](value V) checkruntime.OidValue { return checkruntime.MakeOidValue(int64(value)) }`,
  },
  checkPublicXid8: {
    dependencies: [],
    source: `// The runtime keeps the unsigned identifier's 64 bits as a signed integer.
func checkPublicXid8[V ~uint64](value V) checkruntime.Xid8Value { return checkruntime.MakeXid8Bits(int64(value)) }`,
  },
  checkPublicNumeric: {
    dependencies: [],
    source: `// A numeric value holds numeric output, which numeric input reads back unchanged.
func checkPublicNumeric(value pgsid.Numeric) checkruntime.NumericValue {
  return checkruntime.MakeNumericValue(value.String())
}`,
  },

  checkPublicCell: {
    dependencies: [],
    packages: ['reflect'],
    source: `// A container hands every cell to its converter: nil, a nil pointer, slice or map, and a null
// wrapper that is not valid are NULL, and a pointer or wrapper holding a value is that value.
func checkPublicCell(value any) (any, bool) {
  for {
    if value == nil { return nil, true }
    if wrapper, ok := value.(interface{ SQLValid() bool; SQLUnderlying() any }); ok {
      if !wrapper.SQLValid() { return nil, true }
      value = wrapper.SQLUnderlying()
      continue
    }
    native := reflect.ValueOf(value)
    switch native.Kind() {
    case reflect.Pointer:
      if native.IsNil() { return nil, true }
      value = native.Elem().Interface()
      continue
    case reflect.Slice, reflect.Map:
      if native.IsNil() { return nil, true }
    }
    return value, false
  }
}
func checkPublicNullElement() checkruntime.ArrayElement { return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementNull} }
// A cell of the Go type its column declares; any other value is malformed.
func checkPublicAs[T any](cell any) (T, bool) {
  value, ok := cell.(T)
  return value, ok
}
// The text of a value sent as text: a string type, or a JSON document's text.
func checkPublicString(cell any) (string, bool) {
  if document, ok := cell.(interface{ Text() string }); ok { return document.Text(), true }
  native := reflect.ValueOf(cell)
  if native.Kind() != reflect.String { return "", false }
  return native.String(), true
}
// An unsigned identifier of any unsigned integer type.
func checkPublicUnsigned(cell any) (uint64, bool) {
  native := reflect.ValueOf(cell)
  switch native.Kind() {
  case reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Uint: return native.Uint(), true
  }
  return 0, false
}`,
  },
  checkPublicParts: {
    dependencies: [],
    source: `// The server reads a container's parts in order: the first part its input rejects fails the
// whole value, and an undecided part leaves it undecided as that part is, since that part may be
// the one rejected. A converter gives, beside a part's error, the server's message for it where
// that names more than the error does, such as a domain's rejection of the part.
type checkPublicParts struct {
  failed bool
  // The kind of the first failed part: an error, Unknown or Unimplemented.
  kind checkruntime.ArrayElementKind
  failure checkruntime.SqlError
  message string
}
func (p *checkPublicParts) read(part checkruntime.ArrayElement, message string) checkruntime.ArrayElement {
  switch part.Kind {
  case checkruntime.ArrayElementError, checkruntime.ArrayElementUnknown, checkruntime.ArrayElementUnimplemented: p.fail(part.Kind, part.Error, message)
  }
  return part
}
func (p *checkPublicParts) fail(kind checkruntime.ArrayElementKind, failure checkruntime.SqlError, message string) {
  if p.failed { return }
  p.failed, p.kind, p.failure, p.message = true, kind, failure, message
}`,
  },
  checkPublicRange: {
    dependencies: ['checkPublicParts'],
    packages: ['pgtype'],
    source: `// A range's bounds go through the subtype's input, then the evaluator's range constructor orders
// and canonicalizes them as range input does.
func checkPublicRange(value any, bound func(any) (checkruntime.ArrayElement, string, bool), empty func() checkruntime.RangeValue, construct func(lower, upper checkruntime.ArrayElement, flags checkruntime.TextValue) checkruntime.RangeValue) (checkruntime.RangeValue, string, bool) {
  span, ok := value.(interface{ BoundTypes() (pgtype.BoundType, pgtype.BoundType); Bounds() (any, any) })
  if !ok { return checkruntime.RangeValue{}, "", false }
  lowerType, upperType := span.BoundTypes()
  if lowerType == pgtype.Empty { return empty(), "", true }
  lowerValue, upperValue := span.Bounds()
  var parts checkPublicParts
  cell := func(kind pgtype.BoundType, item any) (checkruntime.ArrayElement, bool) {
    if kind == pgtype.Unbounded { return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementNull}, true }
    part, message, ok := bound(item)
    return parts.read(part, message), ok
  }
  lower, ok := cell(lowerType, lowerValue)
  if !ok { return checkruntime.RangeValue{}, "", false }
  upper, ok := cell(upperType, upperValue)
  if !ok { return checkruntime.RangeValue{}, "", false }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.RangeUnknown(), "", true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.RangeValue{Kind: checkruntime.RangeValueUnimplemented}, "", true }
    return checkruntime.RangeValue{Kind: checkruntime.RangeValueError, Error: parts.failure}, parts.message, true
  }
  flags := "("
  if lowerType == pgtype.Inclusive { flags = "[" }
  if upperType == pgtype.Inclusive { flags += "]" } else { flags += ")" }
  return construct(lower, upper, checkruntime.MakeTextValue(flags)), "", true
}`,
  },
  checkPublicMultirange: {
    dependencies: ['checkPublicParts'],
    source: `// The evaluator's multirange constructor sorts, drops empty ranges and merges as multirange input does.
func checkPublicMultirange(value any, rangeType string, span func(any) (checkruntime.RangeValue, string, bool), construct func(checkruntime.ArrayValue) checkruntime.MultirangeValue) (checkruntime.MultirangeValue, string, bool) {
  items, ok := value.(interface{ Len() int; Index(int) any })
  if !ok { return checkruntime.MultirangeValue{}, "", false }
  members := checkruntime.MakeArrayArguments(rangeType, 42)
  var parts checkPublicParts
  for index := 0; index < items.Len(); index++ {
    member, message, ok := span(items.Index(index))
    if !ok { return checkruntime.MultirangeValue{}, "", false }
    members = checkruntime.AppendArrayArgument(members, parts.read(checkruntime.ArrayElementFromRange(member), message))
  }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.MultirangeUnknown(), "", true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.MultirangeValue{Kind: checkruntime.MultirangeValueUnimplemented}, "", true }
    return checkruntime.MultirangeValue{Kind: checkruntime.MultirangeValueError, Error: parts.failure}, parts.message, true
  }
  return construct(checkruntime.FinishArrayConstructor(members)), "", true
}`,
  },
  checkPublicArray: {
    dependencies: ['checkPublicParts'],
    packages: ['reflect', 'strconv', 'strings'],
    source: `// An array has the dimension count its column declares, each level a slice, or one of several
// declared counts as the dimension type it holds; below the declared levels a slice is one element.
// Array input's rules apply: sub-arrays must match and an array without elements has no dimensions.
func checkPublicArray(value any, counts []int, elementType string, kind int, element func(any) (checkruntime.ArrayElement, string, bool)) (checkruntime.ArrayValue, string, bool) {
  depth := counts[0]
  native := reflect.ValueOf(value)
  if len(counts) > 1 {
    // The dimension types are named for their counts.
    name := native.Type().Name()
    count, err := strconv.Atoi(strings.TrimPrefix(name[:max(strings.IndexByte(name, '['), 0)], "D"))
    if err != nil { return checkruntime.ArrayValue{}, "", false }
    depth = count
  }
  var parts checkPublicParts
  lengths := []int{}
  cells := []any{}
  var walk func(items reflect.Value, level int) bool
  walk = func(items reflect.Value, level int) bool {
    if items.Kind() != reflect.Slice { return false }
    if len(lengths) == level {
      lengths = append(lengths, items.Len())
    } else if lengths[level] != items.Len() {
      parts.fail(checkruntime.ArrayElementError, checkruntime.MakeSqlError(3484946), "")
    }
    for index := 0; index < items.Len(); index++ {
      if level+1 >= depth {
        cells = append(cells, items.Index(index).Interface())
      } else if !walk(items.Index(index), level+1) {
        return false
      }
    }
    return true
  }
  if !walk(native, 0) { return checkruntime.ArrayValue{}, "", false }
  arguments := checkruntime.MakeArrayArguments(elementType, kind)
  if len(cells) > 0 {
    for _, length := range lengths { arguments = checkruntime.AppendArrayDimension(arguments, 1, length) }
  }
  for _, cell := range cells {
    part, message, ok := element(cell)
    if !ok { return checkruntime.ArrayValue{}, "", false }
    arguments = checkruntime.AppendArrayArgument(arguments, parts.read(part, message))
  }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.ArrayUnknown(), "", true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.ArrayValue{Kind: checkruntime.ArrayValueUnimplemented}, "", true }
    return checkruntime.ArrayValue{Kind: checkruntime.ArrayValueError, Error: parts.failure}, parts.message, true
  }
  return checkruntime.FinishArrayArguments(arguments), "", true
}`,
  },
  checkPublicComposite: {
    dependencies: ['checkPublicParts'],
    packages: ['reflect'],
    source: `// A composite is the struct of its fields, read in attribute order.
func checkPublicComposite(value any, typeName string, fields []string, convert []func(any) (checkruntime.ArrayElement, string, bool)) (checkruntime.CompositeValue, string, bool) {
  native := reflect.ValueOf(value)
  if native.Kind() != reflect.Struct { return checkruntime.CompositeValue{}, "", false }
  composite := checkruntime.MakeCompositeFields(typeName)
  var parts checkPublicParts
  for index, name := range fields {
    field := native.FieldByName(name)
    if !field.IsValid() { return checkruntime.CompositeValue{}, "", false }
    part, message, ok := convert[index](field.Interface())
    if !ok { return checkruntime.CompositeValue{}, "", false }
    composite = checkruntime.AppendCompositeField(composite, parts.read(part, message))
  }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.CompositeUnknown(), "", true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.CompositeValue{Kind: checkruntime.CompositeValueUnimplemented}, "", true }
    return checkruntime.CompositeValue{Kind: checkruntime.CompositeValueError, Error: parts.failure}, parts.message, true
  }
  return composite, "", true
}`,
  },
  checkPublicDomainCell: {
    dependencies: ['checkPublicCell'],
    source: `// The server reads a part of a domain type through the domain's input: it plans the domain's
// CHECKs on its first read of a value of the domain, so the leading planned checks, which fail
// there, come before the base type's input; the domain's NOT NULL and its other CHECKs follow it,
// base domains first. A rejection names domain, the domain the part is read as, as the server's
// message prints it.
func checkPublicDomainCell(value any, domain string, notNull bool, base func(any) (checkruntime.ArrayElement, string, bool), evaluate func(any) ([]CheckEvaluation, bool, bool), planned int) (checkruntime.ArrayElement, string, bool) {
  element, message, ok := base(value)
  if !ok { return checkruntime.ArrayElement{}, "", false }
  var results []CheckEvaluation
  evaluated := evaluate == nil
  // The first check in the range, which ends at the last where its end is negative, that rejects
  // the value or leaves it undecided, if any.
  first := func(from, to int) (checkruntime.ArrayElement, string, bool, bool) {
    if !evaluated {
      var decided, ok bool
      results, decided, ok = evaluate(value)
      if !ok { return checkruntime.ArrayElement{}, "", false, true }
      // A domain whose checks take no public value is one the evaluator does not read.
      if !decided { return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnimplemented}, "", true, true }
      evaluated = true
    }
    if to < 0 { to = len(results) }
    for _, result := range results[from:to] {
      value, failure := result.Result()
      switch failure := failure.(type) {
      case *pgsid.Unsupported: return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnimplemented}, "", true, true
      case *pgsid.UndecidedDatabase: return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnknown}, "", true, true
      case *pgsid.SQLError:
        state, ok := checkRustState(failure.SQLState())
        if !ok { panic("invalid Rust CHECK outcome") }
        return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementError, Error: state}, failure.Message(), true, true
      }
      if value.Valid && !value.V {
        return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementError, Error: checkruntime.MakeSqlError(${parseInt('23514', 36)})}, "value for domain " + domain + " violates check constraint \\"" + result.Constraint() + "\\"", true, true
      }
    }
    return checkruntime.ArrayElement{}, "", true, false
  }
  if planned > 0 {
    if failed, message, ok, done := first(0, planned); done { return failed, message, ok }
  }
  if element.Kind == checkruntime.ArrayElementError || element.Kind == checkruntime.ArrayElementUnknown || element.Kind == checkruntime.ArrayElementUnimplemented { return element, message, true }
  if _, null := checkPublicCell(value); null && notNull {
    return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementError, Error: checkruntime.MakeSqlError(${parseInt('23502', 36)})}, "domain " + domain + " does not allow null values", true
  }
  if evaluate == nil { return element, "", true }
  if failed, message, ok, done := first(planned, -1); done { return failed, message, ok }
  return element, "", true
}`,
  },
  checkPublicOptional: {
    dependencies: [],
    packages: ['reflect'],
    source: `// A domain's own checks take its value as its input field holds it: the value, a pointer to it, or
// a valid null wrapper around it.
func checkPublicOptional[X any](cell any, null bool) (CheckOptional[X], bool) {
  if null { return NullCheckValue[X](), true }
  var field X
  target := reflect.ValueOf(&field).Elem()
  value := reflect.ValueOf(cell)
  switch {
  case value.Type().AssignableTo(target.Type()):
    target.Set(value)
  case target.Kind() == reflect.Pointer && value.Type().AssignableTo(target.Type().Elem()):
    pointer := reflect.New(target.Type().Elem())
    pointer.Elem().Set(value)
    target.Set(pointer)
  case target.Kind() == reflect.Struct && target.FieldByName("V").IsValid() && value.Type().AssignableTo(target.FieldByName("V").Type()):
    target.FieldByName("V").Set(value)
    target.FieldByName("Valid").SetBool(true)
  default:
    return CheckOptional[X]{}, false
  }
  return KnownCheckValue(field), true
}`,
  },
  checkPublicInternalChar: {
    dependencies: [],
    source: `// charin keeps the first byte, or the byte a four-character \\ooo escape names, or 0 for empty
// text; another server encoding stores a non-ASCII character's first byte differently.
func checkPublicInternalChar[S ~string](value S, utf8Server bool) (checkruntime.InternalCharValue, bool) {
  text := string(value)
  if !utf8.ValidString(text) || strings.IndexByte(text, 0) >= 0 { return checkruntime.InternalCharValue{}, false }
  if !utf8Server {
    for index := 0; index < len(text); index++ {
      if text[index] > 127 { return checkruntime.InternalCharUnknown(), true }
    }
  }
  octal := func(b byte) bool { return b >= '0' && b <= '7' }
  if len(text) == 4 && text[0] == '\\\\' && octal(text[1]) && octal(text[2]) && octal(text[3]) {
    return checkruntime.MakeInternalCharValue((int(text[1]-'0')<<6 + int(text[2]-'0')<<3 + int(text[3]-'0')) & 255), true
  }
  if text == "" { return checkruntime.MakeInternalCharValue(0), true }
  return checkruntime.MakeInternalCharValue(int(text[0])), true
}`,
  },
}

// The converter sources a check file uses, with what they use, in a stable order, and the packages
// they import.
export function goCheckPublicSource(used: ReadonlySet<string>): {
  source: string
  packages: ReadonlySet<GoPublicPackage>
} {
  const included = new Set<string>()
  const visit = (name: string) => {
    if (included.has(name)) return
    const converter = converters[name]
    if (!converter) throw new Error(`Unknown Go CHECK public converter: ${name}`)
    included.add(name)
    for (const dependency of converter.dependencies) visit(dependency)
  }
  for (const name of used) visit(name)
  const names = Object.keys(converters).filter((name) => included.has(name))
  return {
    source: names.map((name) => converters[name]!.source).join('\n'),
    packages: new Set(names.flatMap((name) => converters[name]!.packages ?? [])),
  }
}

export const goCheckPublicConverters = new Set(Object.keys(converters))

// A domain's values are its base type's, so they are converted as those.
export function goCheckBaseOid(
  typeOid: number | undefined,
  domains: readonly DomainInfo[],
): number | undefined {
  let oid = typeOid
  for (
    let domain = domains.find((item) => item.oid === oid), seen = new Set<number>();
    domain && !seen.has(domain.oid);
    domain = domains.find((item) => item.oid === oid)
  ) {
    seen.add(domain.oid)
    oid = domain.baseTypeOid
  }
  return oid
}

// The type a family's text input reads, as the shared evaluator names it; the OID alias types
// differ only by the name their input resolves.
const familyTypes: Readonly<Record<string, string>> = {
  JsonValue: 'pg_catalog."json"',
  JsonbValue: 'pg_catalog.jsonb',
  TsvectorValue: 'pg_catalog.tsvector',
  TsqueryValue: 'pg_catalog.tsquery',
  AclitemValue: 'pg_catalog.aclitem',
  MoneyValue: 'pg_catalog.money',
  PgLsnValue: 'pg_catalog.pg_lsn',
  TidValue: 'pg_catalog.tid',
  SnapshotValue: 'pg_catalog.pg_snapshot',
  XmlValue: 'pg_catalog.xml',
}
const oidAliasTypes: Readonly<Record<number, string>> = {
  24: 'pg_catalog.regproc',
  2202: 'pg_catalog.regprocedure',
  2203: 'pg_catalog.regoper',
  2204: 'pg_catalog.regoperator',
  2205: 'pg_catalog.regclass',
  2206: 'pg_catalog.regtype',
  3734: 'pg_catalog.regconfig',
  3769: 'pg_catalog.regdictionary',
  4089: 'pg_catalog.regnamespace',
  4096: 'pg_catalog.regrole',
  4191: 'pg_catalog.regcollation',
}

// The runtime's names for its callables, as the Go translation spells them: built-in functions
// lose their schema prefix.
export const goCallable = (name: string): string =>
  name
    .replace(/^sql__pg_catalog__/u, '')
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')

const literal = (value: boolean | number): GoExpression =>
  typeof value === 'boolean' ? go.ident(String(value)) : go.number(value)

export interface GoCheckPublicConversion {
  // A function from the public value to the runtime value, and whether the value is one a server
  // input reads where it can be malformed; or, with `message`, to the runtime value with the
  // server's message for its error where that names more than the error does, and whether it is
  // malformed.
  convert: GoExpression
  malformable?: boolean
  message?: boolean
  converters: readonly string[]
  packages: readonly GoPublicPackage[]
}

/**
 * How an input of a scalar family is converted from its public value, or null where the input
 * still takes the runtime value. `goBase` is the public type, set.
 */
export function goCheckPublicConversion(
  runtimeType: string,
  baseOid: number | undefined,
  goBase: GoExpression,
  context: CheckExecutionContext = {},
): GoCheckPublicConversion | null {
  const baseType =
    familyTypes[runtimeType] ?? (baseOid === undefined ? undefined : oidAliasTypes[baseOid])
  const named = (
    name: string,
    packages: GoCheckPublicConversion['packages'] = [],
  ): GoCheckPublicConversion => ({ convert: go.ident(name), converters: [name], packages })
  const generic = (name: string, packages: GoCheckPublicConversion['packages'] = []) => ({
    convert: go.index(go.ident(name), goBase),
    converters: [name],
    packages,
  })
  // A type sent as text, read through its input function with the declared server settings, once
  // the server has validated the text as it validates any, with the server's message for a refusal.
  const text = (
    read: (value: GoExpression) => GoExpression,
    call: { module: 'operations' | 'runtime'; callable: string; args: (boolean | number)[] },
  ): GoCheckPublicConversion => ({
    convert: {
      kind: 'function-literal',
      parameters: [{ names: ['value'], type: goBase }],
      results: [
        { type: go.selector(go.ident('checkruntime'), runtimeType) },
        { type: go.ident('string') },
        { type: go.ident('bool') },
      ],
      body: [
        go.assign(
          [go.ident('text'), go.ident('message')],
          [
            go.call(go.ident('checkPublicTextValue'), [
              read(go.ident('value')),
              ...textEncoding(context),
            ]),
          ],
        ),
        go.return(
          go.call(
            go.selector(
              go.ident(call.module === 'runtime' ? 'checkruntime' : 'pg_catalog'),
              goCallable(call.callable),
            ),
            [go.ident('text'), ...call.args.map(literal)],
          ),
          go.ident('message'),
          go.ident('true'),
        ),
      ],
    },
    message: true,
    converters: ['checkPublicTextValue'],
    packages: call.module === 'operations' ? ['operations'] : [],
  })
  const asString = (value: GoExpression) => go.call(go.ident('string'), [value])
  const utf8 = context.serverEncoding === 'UTF8'
  switch (runtimeType) {
    case 'DateValue':
      return named('checkPublicDate')
    case 'TimestampValue':
      return named('checkPublicTimestamp', ['time'])
    case 'TimestamptzValue':
      return named('checkPublicTimestamptz', ['time'])
    case 'IntervalValue':
      return { ...named('checkPublicInterval'), malformable: true }
    case 'TimeValue':
      return named('checkPublicTime')
    case 'TimetzValue':
      return named('checkPublicTimetz')
    case 'PointValue':
      return named('checkPublicPoint', ['math'])
    case 'LineValue':
      return named('checkPublicLine', ['math'])
    case 'LsegValue':
      return named('checkPublicLseg', ['math'])
    case 'BoxValue':
      return named('checkPublicBox', ['math'])
    case 'PathValue':
      return { ...named('checkPublicPath', ['math']), malformable: true }
    case 'PolygonValue':
      return { ...named('checkPublicPolygon', ['math']), malformable: true }
    case 'CircleValue':
      return named('checkPublicCircle', ['math'])
    case 'XidValue':
      return generic('checkPublicXid')
    case 'CidValue':
      return generic('checkPublicCid')
    case 'Xid8Value':
      return generic('checkPublicXid8')
    case 'NumericValue':
      return named('checkPublicNumeric')
    case 'InternalCharValue':
      return {
        convert: {
          kind: 'function-literal',
          parameters: [{ names: ['value'], type: goBase }],
          results: [
            { type: go.selector(go.ident('checkruntime'), runtimeType) },
            { type: go.ident('bool') },
          ],
          body: [
            go.return(
              go.call(go.ident('checkPublicInternalChar'), [go.ident('value'), literal(utf8)]),
            ),
          ],
        },
        malformable: true,
        converters: ['checkPublicInternalChar'],
        packages: [],
      }
    case 'JsonValue':
    case 'JsonbValue':
      return text(
        (value) => go.call(go.selector(value, 'Text'), []),
        checkRustTextInput(baseType!, context)!,
      )
    case 'JsonpathValue':
      return text(asString, checkRustJsonpathTextInput(context))
  }
  const input = baseType ? checkRustTextInput(baseType, context) : null
  if (input) return text(asString, input)
  if (runtimeType === 'OidValue') return generic('checkPublicOid')
  return null
}

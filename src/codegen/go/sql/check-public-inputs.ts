import type { DomainInfo } from '../../../catalog/types.js'
import type { CheckExecutionContext } from '../../shared/check-rust-evaluator.js'
import {
  checkRustJsonpathTextInput,
  checkRustTextInput,
} from '../../shared/check-rust-value-types.js'
import { go, type GoExpression } from '../ast.js'

// Text converters read whether the session's client encoding is declared UTF8 and the declared
// server encoding ("" when undeclared).
export const textEncoding = (context: CheckExecutionContext | undefined): GoExpression[] => [
  go.ident(context?.clientEncoding === 'UTF8' ? 'true' : 'false'),
  go.string(context?.serverEncoding ?? ''),
]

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
type GoPublicPackage =
  'time' | 'math' | 'operations' | 'reflect' | 'pgtype' | 'strconv' | 'strings' | 'json'
// `values` names the value package's types a converter's source names, which the package must
// then declare.
const converters: Record<
  string,
  {
    dependencies: readonly string[]
    source: string
    packages?: readonly GoPublicPackage[]
    values?: readonly string[]
  }
> = {
  checkPublic: {
    dependencies: [],
    source: `// checkPublic converts an input's value, keeping an unset input unset and NULL NULL.
func checkPublic[P, R any](field checkOptional[P], convert func(P) R) checkOptional[R] {
  if !field.set { return checkOptional[R]{} }
  if field.null { return checkOptional[R]{set: true, null: true} }
  return checkKnownValue(convert(field.value))
}`,
  },
  checkFrom: {
    dependencies: [],
    source: `// checkFrom is a caller's input as the evaluator reads it.
func checkFrom[T any](field pgsid.CheckValue[T]) checkOptional[T] {
  if field.Omitted() { return checkOptional[T]{} }
  if field.Null() { return checkOptional[T]{set: true, null: true} }
  value, _ := field.Value()
  return checkOptional[T]{value: value, set: true}
}`,
  },
  checkPublicNilable: {
    dependencies: [],
    packages: ['reflect'],
    source: `// A nil slice, map or interface is NULL, as pgx sends it, unless the value itself declares
// otherwise (such as pgsid.Multirange, whose nil slice is the empty multirange).
func checkPublicNilable[P any](field checkOptional[P]) checkOptional[P] {
  if !field.set || field.null { return field }
  native := reflect.ValueOf(any(field.value))
  if !native.IsValid() { return checkOptional[P]{set: true, null: true} }
  switch native.Kind() {
  case reflect.Pointer, reflect.Interface:
    if native.IsNil() { return checkOptional[P]{set: true, null: true} }
  case reflect.Slice, reflect.Map:
    if nullable, ok := any(field.value).(interface{ IsNull() bool }); ok {
      if nullable.IsNull() { return checkOptional[P]{set: true, null: true} }
      return field
    }
    if native.IsNil() { return checkOptional[P]{set: true, null: true} }
  }
  return field
}`,
  },
  checkPublicChecked: {
    dependencies: [],
    source: `// checkPublicChecked converts an input's value as checkPublic does, or reports it malformed.
func checkPublicChecked[P, R any](field checkOptional[P], convert func(P) (R, bool)) (checkOptional[R], bool) {
  if !field.set { return checkOptional[R]{}, true }
  if field.null { return checkOptional[R]{set: true, null: true}, true }
  value, ok := convert(field.value)
  return checkKnownValue(value), ok
}`,
  },
  checkPublicContainer: {
    dependencies: [],
    source: `// checkPublicContainer converts an input's value as checkPublicChecked does, with the server's
// message and domain constraint for the error reading it raises where that names more than the
// error does: for a container, the error a part fails it with.
func checkPublicContainer[P, R any](field checkOptional[P], convert func(P) (R, checkReadNote, bool)) (checkOptional[R], checkReadNote, bool) {
  if !field.set { return checkOptional[R]{}, checkReadNote{}, true }
  if field.null { return checkOptional[R]{set: true, null: true}, checkReadNote{}, true }
  value, note, ok := convert(field.value)
  return checkKnownValue(value), note, ok
}`,
  },
  checkPublicJsonText: {
    dependencies: [],
    packages: ['json', 'pgtype'],
    source: `// Top-level json/jsonb uses pgx's preferred text format, where pgtype.TextValuer (such as
// pgsid.JSON) sends its raw text verbatim. Inside a binary container (an array, a composite) a
// value lies in a null wrapper, which sends a document's text as written; string, []byte and
// json.RawMessage go verbatim too, and every other value through encoding/json.Marshal.
func checkPublicJsonText(value any, binary bool) (string, bool) {
  if !binary {
    if raw, ok := value.(string); ok { return raw, true }
    if textValuer, ok := value.(pgtype.TextValuer); ok {
      text, err := textValuer.TextValue()
      if err != nil || !text.Valid { return "", false }
      return text.String, true
    }
  } else if document, ok := value.(interface{ Text() string }); ok {
    return document.Text(), true
  }
  switch raw := value.(type) {
  case string:
    return raw, true
  case []byte:
    return string(raw), true
  case json.RawMessage:
    return string(raw), true
  }
  encoded, err := json.Marshal(value)
  if err != nil { return "", false }
  return string(encoded), true
}`,
  },
  checkPublicTextValue: {
    dependencies: [],
    source: `// Raw bytes reach the server as sent, which converts them from the client's encoding before any
// input function reads them, refusing some there; where the encodings decide that, the value is
// undecided and the message names them. Under a declared non-UTF8 server encoding (SQL_ASCII or
// LATIN1), valid non-ASCII text is accepted by conversion but left unsupported by the evaluator.
func checkPublicTextValue(value string, clientUtf8 bool, serverEncoding string) (checkruntime.TextValue, string) {
  code, message, decided := checkTextRefusal(value, clientUtf8, serverEncoding)
  if !decided { return checkruntime.TextUnknown(), message }
  if message != "" {
    state := 3452617
    if code == "22P05" { state = 3484949 }
    return checkruntime.TextValue{Kind: checkruntime.TextValueError, Error: checkruntime.MakeSqlError(state)}, message
  }
  if serverEncoding == "SQL_ASCII" || serverEncoding == "LATIN1" {
    for i := 0; i < len(value); i++ {
      if value[i] >= 0x80 { return checkruntime.TextUnresolved(2), "" }
    }
  }
  return checkruntime.MakeTextValue(value), ""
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
    values: ['Date'],
    dependencies: [],
    packages: ['time'],
    source: `// pgx sends a date as int32 days from 2000-01-01, wrapping out-of-int32 dates; date_recv takes
// the int32 extremes as infinities and rejects dates outside [-4713-11-24, 5874897-12-31].
func checkPublicDate(value pgsid.Date) checkruntime.DateValue {
  day, finite := value.Time()
  if !finite {
    if value.Infinity() > 0 { return checkruntime.MakeStoredDateValue(2147483647) }
    return checkruntime.MakeStoredDateValue(-2147483648)
  }
  tUnix := time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, time.UTC).Unix()
  days := int32((tUnix - 946684800) / 86400)
  if days == 2147483647 || days == -2147483648 {
    return checkruntime.MakeStoredDateValue(int(days))
  }
  if days < -2451545 || days > 2145031948 {
    return checkruntime.DateValue{Kind: checkruntime.DateValueError, Error: checkruntime.MakeSqlErrorMessage(3452552, "date out of range")}
  }
  return checkruntime.MakeStoredDateValue(int(days))
}`,
  },
  checkPublicInstant: {
    dependencies: [],
    packages: ['time'],
    source: `// Microseconds from 2000-01-01 as pgx encodes them in binary (wrapping int64 as pgx does), or
// false when timestamp_recv/timestamptz_recv rejects the wire int64 as out of range.
func checkPublicInstant(instant time.Time, discardZone bool) (int64, bool) {
  if discardZone {
    instant = time.Date(instant.Year(), instant.Month(), instant.Day(), instant.Hour(), instant.Minute(), instant.Second(), instant.Nanosecond(), time.UTC)
  }
  micros := instant.Unix()*1000000 + int64(instant.Nanosecond())/1000 - 946684800000000
  if micros == 9223372036854775807 || micros == -9223372036854775808 { return micros, true }
  return micros, micros >= -211813488000000000 && micros < 9223371331200000000
}`,
  },
  checkPublicTimestamp: {
    values: ['Timestamp'],
    dependencies: ['checkPublicInstant'],
    source: `func checkPublicTimestamp(value pgsid.Timestamp) checkruntime.TimestampValue {
  instant, finite := value.Time()
  if !finite {
    if value.Infinity() > 0 { return checkruntime.MakeStoredTimestampValue(9223372036854775807) }
    return checkruntime.MakeStoredTimestampValue(-9223372036854775808)
  }
  micros, ok := checkPublicInstant(instant, true)
  if !ok { return checkruntime.TimestampValue{Kind: checkruntime.TimestampValueError, Error: checkruntime.MakeSqlErrorMessage(3452552, "timestamp out of range")} }
  return checkruntime.MakeStoredTimestampValue(micros)
}`,
  },
  checkPublicTimestamptz: {
    values: ['Timestamptz'],
    dependencies: ['checkPublicInstant'],
    source: `func checkPublicTimestamptz(value pgsid.Timestamptz) checkruntime.TimestamptzValue {
  instant, finite := value.Time()
  if !finite {
    if value.Infinity() > 0 { return checkruntime.MakeStoredTimestamptzValue(9223372036854775807) }
    return checkruntime.MakeStoredTimestamptzValue(-9223372036854775808)
  }
  micros, ok := checkPublicInstant(instant, false)
  if !ok { return checkruntime.TimestamptzValue{Kind: checkruntime.TimestamptzValueError, Error: checkruntime.MakeSqlErrorMessage(3452552, "timestamp out of range")} }
  return checkruntime.MakeStoredTimestamptzValue(micros)
}`,
  },
  checkPublicInterval: {
    values: ['Interval'],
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
    values: ['Time'],
    dependencies: [],
    source: `func checkPublicTime(value pgsid.Time) checkruntime.TimeValue {
  return checkruntime.MakeTimeValue(value.Microseconds())
}`,
  },
  checkPublicTimetz: {
    values: ['Timetz'],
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
    values: ['Point'],
    dependencies: ['checkPublicFloatBits'],
    source: `func checkPublicPoint(value pgsid.Point) checkruntime.PointValue {
  return checkruntime.MakePointBits(checkPublicFloatBits(value.X), checkPublicFloatBits(value.Y))
}`,
  },
  checkPublicLine: {
    values: ['Line'],
    dependencies: ['checkPublicFloatBits'],
    source: `// line_recv rejects coefficients A and B that are both within 1e-6 of zero with 22P03.
func checkPublicLine(value pgsid.Line) checkruntime.LineValue {
  if math.Abs(value.A) <= 1e-6 && math.Abs(value.B) <= 1e-6 {
    return checkruntime.LineValue{Kind: checkruntime.LineValueError, Error: checkruntime.MakeSqlErrorMessage(3484947, "invalid line specification: A and B cannot both be zero")}
  }
  return checkruntime.MakeLineBits(checkPublicFloatBits(value.A), checkPublicFloatBits(value.B), checkPublicFloatBits(value.C))
}`,
  },
  checkPublicLseg: {
    values: ['Lseg'],
    dependencies: ['checkPublicFloatBits'],
    source: `func checkPublicLseg(value pgsid.Lseg) checkruntime.LsegValue {
  return checkruntime.MakeLsegBits(checkPublicFloatBits(value.Start.X), checkPublicFloatBits(value.Start.Y), checkPublicFloatBits(value.End.X), checkPublicFloatBits(value.End.Y))
}`,
  },
  checkPublicBox: {
    values: ['Box'],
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
    values: ['Point'],
    dependencies: ['checkPublicFloatBits'],
    source: `func checkPublicPoints(points []pgsid.Point) []checkruntime.PointPayload {
  result := make([]checkruntime.PointPayload, len(points))
  for index, point := range points {
    result[index] = checkruntime.PointPayload{X: checkPublicFloatBits(point.X), Y: checkPublicFloatBits(point.Y), WireKnown: true}
  }
  return result
}`,
  },
  checkPublicPath: {
    values: ['Path'],
    dependencies: ['checkPublicPoints'],
    source: `// pgx sends an empty path in binary; path_recv rejects npts <= 0 with 22P03.
func checkPublicPath(value pgsid.Path) checkruntime.PathValue {
  npts := int32(len(value.Points))
  if npts <= 0 || npts >= 134217726 {
    return checkruntime.PathValue{Kind: checkruntime.PathValueError, Error: checkruntime.MakeSqlErrorMessage(3484947, "invalid number of points in external \\"path\\" value")}
  }
  return checkruntime.MakePathValue(checkruntime.PathPayload{Closed: value.Closed, Points: checkPublicPoints(value.Points)})
}`,
  },
  checkPublicPolygon: {
    values: ['Polygon'],
    dependencies: ['checkPublicPoints'],
    source: `// poly_recv rejects npts <= 0 with 22P03 and caches the bounding box make_bound_box computes.
func checkPublicPolygon(value pgsid.Polygon) checkruntime.PolygonValue {
  npts := int32(len(value.Points))
  if npts <= 0 || npts >= 134217725 {
    return checkruntime.PolygonValue{Kind: checkruntime.PolygonValueError, Error: checkruntime.MakeSqlErrorMessage(3484947, "invalid number of points in external \\"polygon\\" value")}
  }
  points := checkPublicPoints(value.Points)
  low, high := value.Points[0], value.Points[0]
  for _, point := range value.Points[1:] {
    if checkPublicFloat8Lt(point.X, low.X) { low.X = point.X }
    if checkPublicFloat8Lt(high.X, point.X) { high.X = point.X }
    if checkPublicFloat8Lt(point.Y, low.Y) { low.Y = point.Y }
    if checkPublicFloat8Lt(high.Y, point.Y) { high.Y = point.Y }
  }
  bounds := checkruntime.MakeBoxBits(checkPublicFloatBits(high.X), checkPublicFloatBits(high.Y), checkPublicFloatBits(low.X), checkPublicFloatBits(low.Y))
  return checkruntime.MakePolygonValue(checkruntime.PolygonPayload{Points: points, Bounds: bounds})
}`,
  },
  checkPublicCircle: {
    values: ['Circle'],
    dependencies: ['checkPublicFloatBits'],
    source: `// circle_recv rejects a negative radius with 22P03.
func checkPublicCircle(value pgsid.Circle) checkruntime.CircleValue {
  if value.Radius < 0 {
    return checkruntime.CircleValue{Kind: checkruntime.CircleValueError, Error: checkruntime.MakeSqlErrorMessage(3484947, "invalid radius in external \\"circle\\" value")}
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
    values: ['Numeric'],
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
      if nullable, ok := value.(interface{ IsNull() bool }); ok {
        if nullable.IsNull() { return nil, true }
        return value, false
      }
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
// the one rejected. A converter gives, beside a part's error, the server's message and domain
// constraint for it where that names more than the error does, such as a domain's rejection of
// the part.
type checkPublicParts struct {
  failed bool
  // The kind of the first failed part: an error, Unknown or Unimplemented.
  kind checkruntime.ArrayElementKind
  failure checkruntime.SqlError
  note checkReadNote
}
func (p *checkPublicParts) read(part checkruntime.ArrayElement, note checkReadNote) checkruntime.ArrayElement {
  switch part.Kind {
  case checkruntime.ArrayElementError, checkruntime.ArrayElementUnknown, checkruntime.ArrayElementUnimplemented: p.fail(part.Kind, part.Error, note)
  }
  return part
}
func (p *checkPublicParts) fail(kind checkruntime.ArrayElementKind, failure checkruntime.SqlError, note checkReadNote) {
  if p.failed { return }
  p.failed, p.kind, p.failure, p.note = true, kind, failure, note
}`,
  },
  checkPublicRange: {
    dependencies: ['checkPublicParts'],
    packages: ['pgtype'],
    source: `// A range's bounds go through the subtype's input, then the evaluator's range constructor orders
// and canonicalizes them as range input does.
func checkPublicRange(value any, bound func(any) (checkruntime.ArrayElement, checkReadNote, bool), empty func() checkruntime.RangeValue, construct func(lower, upper checkruntime.ArrayElement, flags checkruntime.TextValue) checkruntime.RangeValue) (checkruntime.RangeValue, checkReadNote, bool) {
  span, ok := value.(interface{ BoundTypes() (pgtype.BoundType, pgtype.BoundType); Bounds() (any, any) })
  if !ok { return checkruntime.RangeValue{}, checkReadNote{}, false }
  lowerType, upperType := span.BoundTypes()
  if lowerType == pgtype.Empty { return empty(), checkReadNote{}, true }
  if (lowerType != pgtype.Inclusive && lowerType != pgtype.Exclusive && lowerType != pgtype.Unbounded) ||
    (upperType != pgtype.Inclusive && upperType != pgtype.Exclusive && upperType != pgtype.Unbounded) {
    return checkruntime.RangeValue{}, checkReadNote{}, false
  }
  lowerValue, upperValue := span.Bounds()
  var parts checkPublicParts
  cell := func(kind pgtype.BoundType, item any) (checkruntime.ArrayElement, bool) {
    if kind == pgtype.Unbounded { return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementNull}, true }
    part, note, ok := bound(item)
    if !ok || part.Kind == checkruntime.ArrayElementNull { return checkruntime.ArrayElement{}, false }
    return parts.read(part, note), true
  }
  lower, ok := cell(lowerType, lowerValue)
  if !ok { return checkruntime.RangeValue{}, checkReadNote{}, false }
  upper, ok := cell(upperType, upperValue)
  if !ok { return checkruntime.RangeValue{}, checkReadNote{}, false }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.RangeUnknown(), parts.note, true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.RangeValue{Kind: checkruntime.RangeValueUnimplemented}, checkReadNote{}, true }
    return checkruntime.RangeValue{Kind: checkruntime.RangeValueError, Error: parts.failure}, parts.note, true
  }
  flags := "("
  if lowerType == pgtype.Inclusive { flags = "[" }
  if upperType == pgtype.Inclusive { flags += "]" } else { flags += ")" }
  return construct(lower, upper, checkruntime.MakeTextValue(flags)), checkReadNote{}, true
}`,
  },
  checkPublicMultirange: {
    dependencies: ['checkPublicParts'],
    source: `// The evaluator's multirange constructor sorts, drops empty ranges and merges as multirange input does.
func checkPublicMultirange(value any, rangeType string, span func(any) (checkruntime.RangeValue, checkReadNote, bool), construct func(checkruntime.ArrayValue) checkruntime.MultirangeValue) (checkruntime.MultirangeValue, checkReadNote, bool) {
  items, ok := value.(interface{ Len() int; Index(int) any })
  if !ok { return checkruntime.MultirangeValue{}, checkReadNote{}, false }
  members := checkruntime.MakeArrayArguments(rangeType, 42)
  var parts checkPublicParts
  for index := 0; index < items.Len(); index++ {
    member, note, ok := span(items.Index(index))
    if !ok { return checkruntime.MultirangeValue{}, checkReadNote{}, false }
    members = checkruntime.AppendArrayArgument(members, parts.read(checkruntime.ArrayElementFromRange(member), note))
  }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.MultirangeUnknown(), parts.note, true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.MultirangeValue{Kind: checkruntime.MultirangeValueUnimplemented}, checkReadNote{}, true }
    return checkruntime.MultirangeValue{Kind: checkruntime.MultirangeValueError, Error: parts.failure}, parts.note, true
  }
  return construct(checkruntime.FinishArrayConstructor(members)), checkReadNote{}, true
}`,
  },
  checkPublicArray: {
    dependencies: ['checkPublicParts'],
    packages: ['reflect', 'strconv', 'strings'],
    source: `// An array has the dimension count its column declares, each level a slice, or one of several
// declared counts as the dimension type it holds; below the declared levels a slice is one element.
// Array input's rules apply: sub-arrays must match and an array without elements has no dimensions.
func checkPublicArray(value any, counts []int, elementType string, kind int, element func(any) (checkruntime.ArrayElement, checkReadNote, bool)) (checkruntime.ArrayValue, checkReadNote, bool) {
  depth := counts[0]
  native := reflect.ValueOf(value)
  if len(counts) > 1 {
    // The dimension types are named for their counts.
    name := native.Type().Name()
    count, err := strconv.Atoi(strings.TrimPrefix(name[:max(strings.IndexByte(name, '['), 0)], "D"))
    if err != nil { return checkruntime.ArrayValue{}, checkReadNote{}, false }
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
      parts.fail(checkruntime.ArrayElementError, checkruntime.MakeSqlError(3484946), checkReadNote{})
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
  if !walk(native, 0) { return checkruntime.ArrayValue{}, checkReadNote{}, false }
  arguments := checkruntime.MakeArrayArguments(elementType, kind)
  if len(cells) > 0 {
    for _, length := range lengths { arguments = checkruntime.AppendArrayDimension(arguments, 1, length) }
  }
  for _, cell := range cells {
    part, note, ok := element(cell)
    if !ok { return checkruntime.ArrayValue{}, checkReadNote{}, false }
    arguments = checkruntime.AppendArrayArgument(arguments, parts.read(part, note))
  }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.ArrayUnknown(), parts.note, true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.ArrayValue{Kind: checkruntime.ArrayValueUnimplemented}, checkReadNote{}, true }
    return checkruntime.ArrayValue{Kind: checkruntime.ArrayValueError, Error: parts.failure}, parts.note, true
  }
  return checkruntime.FinishArrayArguments(arguments), checkReadNote{}, true
}`,
  },
  checkPublicComposite: {
    dependencies: ['checkPublicParts'],
    packages: ['reflect'],
    source: `// A composite is the struct of its fields, read in attribute order.
func checkPublicComposite(value any, typeName string, fields []string, convert []func(any) (checkruntime.ArrayElement, checkReadNote, bool)) (checkruntime.CompositeValue, checkReadNote, bool) {
  native := reflect.ValueOf(value)
  if native.Kind() != reflect.Struct { return checkruntime.CompositeValue{}, checkReadNote{}, false }
  composite := checkruntime.MakeCompositeFields(typeName)
  var parts checkPublicParts
  for index, name := range fields {
    field := native.FieldByName(name)
    if !field.IsValid() { return checkruntime.CompositeValue{}, checkReadNote{}, false }
    part, note, ok := convert[index](field.Interface())
    if !ok { return checkruntime.CompositeValue{}, checkReadNote{}, false }
    composite = checkruntime.AppendCompositeField(composite, parts.read(part, note))
  }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.CompositeUnknown(), parts.note, true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.CompositeValue{Kind: checkruntime.CompositeValueUnimplemented}, checkReadNote{}, true }
    return checkruntime.CompositeValue{Kind: checkruntime.CompositeValueError, Error: parts.failure}, parts.note, true
  }
  return composite, checkReadNote{}, true
}`,
  },
  checkPublicDomainCell: {
    values: ['Unsupported', 'UndecidedDatabase', 'SQLError'],
    dependencies: ['checkPublicCell'],
    source: `// The server reads a part of a domain type through the domain's input: it plans the domain's
// CHECKs on its first read of a value of the domain, so the leading planned checks, which fail
// there, come before the base type's input; the domain's NOT NULL and its other CHECKs follow it,
// base domains first. A rejection names domain, the domain the part is read as, as the server's
// message prints it.
func checkPublicDomainCell(value any, domain string, notNull bool, base func(any) (checkruntime.ArrayElement, checkReadNote, bool), evaluate func(any) ([]checkEvaluation, bool, bool), planned int) (checkruntime.ArrayElement, checkReadNote, bool) {
  element, note, ok := base(value)
  if !ok { return checkruntime.ArrayElement{}, checkReadNote{}, false }
  var results []checkEvaluation
  evaluated := evaluate == nil
  // The first check in the range, which ends at the last where its end is negative, that rejects
  // the value or leaves it undecided, if any.
  first := func(from, to int) (checkruntime.ArrayElement, checkReadNote, bool, bool) {
    if !evaluated {
      var decided, ok bool
      results, decided, ok = evaluate(value)
      if !ok { return checkruntime.ArrayElement{}, checkReadNote{}, false, true }
      // A domain whose checks take no public value is one the evaluator does not read.
      if !decided { return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnimplemented}, checkReadNote{}, true, true }
      evaluated = true
    }
    if to < 0 { to = len(results) }
    for _, result := range results[from:to] {
      value, failure := result.Result()
      switch failure := failure.(type) {
      case *pgsid.Unsupported: return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnimplemented}, checkReadNote{}, true, true
      case *pgsid.UndecidedDatabase: return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnknown}, checkReadNote{}, true, true
      case *pgsid.SQLError:
        state, ok := checkRustState(failure.SQLState())
        if !ok { panic("invalid Rust CHECK outcome") }
        return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementError, Error: state}, checkReadNote{message: failure.Message(), owner: result.readOwner, constraint: result.readConstraint}, true, true
      }
      if value.Valid && !value.V {
        return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementError, Error: checkruntime.MakeSqlError(${parseInt('23514', 36)})}, checkReadNote{message: "value for domain " + domain + " violates check constraint \\"" + result.Constraint() + "\\"", owner: result.Owner(), constraint: result.Constraint()}, true, true
      }
    }
    return checkruntime.ArrayElement{}, checkReadNote{}, true, false
  }
  planCount := planned
  if planned < 0 {
    if !evaluated {
      var decided, ok bool
      results, decided, ok = evaluate(value)
      if !ok { return checkruntime.ArrayElement{}, checkReadNote{}, false }
      if !decided { return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnimplemented}, checkReadNote{}, true }
      evaluated = true
    }
    planCount = 0
    for planCount < len(results) && results[planCount].planned { planCount++ }
  }
  if planCount > 0 {
    if failed, note, ok, done := first(0, planCount); done { return failed, note, ok }
  }
  if element.Kind == checkruntime.ArrayElementError || element.Kind == checkruntime.ArrayElementUnknown || element.Kind == checkruntime.ArrayElementUnimplemented { return element, note, true }
  if _, null := checkPublicCell(value); null && notNull {
    return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementError, Error: checkruntime.MakeSqlError(${parseInt('23502', 36)})}, checkReadNote{message: "domain " + domain + " does not allow null values"}, true
  }
  if evaluate == nil { return element, checkReadNote{}, true }
  if failed, note, ok, done := first(planCount, -1); done { return failed, note, ok }
  return element, checkReadNote{}, true
}`,
  },
  checkPublicOptional: {
    dependencies: [],
    source: `// A domain's own checks take its value as its input field holds it.
func checkPublicOptional[X any](cell any, null bool) (pgsid.CheckValue[X], bool) {
  if null { return pgsid.NullCheckValue[X](), true }
  value, ok := cell.(X)
  if !ok { return pgsid.CheckValue[X]{}, false }
  return pgsid.KnownCheckValue(value), true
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
  values: ReadonlySet<string>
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
    values: new Set(names.flatMap((name) => converters[name]!.values ?? [])),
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

// The families whose converter is written for the Go type pgsid gives them, by runtime value type:
// a type of the value package, or a builtin one. With them, the input function reading the text of
// a value pgx sends as a Go string; none where that input reads session settings or a type
// modifier the converter does not have.
const ownTypeFamilies: Readonly<
  Record<
    string,
    {
      type: { package: 'pgsid' | null; name: string }
      input: { callable: string; args: [] } | null
    }
  >
> = {
  DateValue: { type: { package: 'pgsid', name: 'Date' }, input: null },
  TimestampValue: { type: { package: 'pgsid', name: 'Timestamp' }, input: null },
  TimestamptzValue: { type: { package: 'pgsid', name: 'Timestamptz' }, input: null },
  IntervalValue: { type: { package: 'pgsid', name: 'Interval' }, input: null },
  TimeValue: { type: { package: 'pgsid', name: 'Time' }, input: null },
  TimetzValue: { type: { package: 'pgsid', name: 'Timetz' }, input: null },
  PointValue: {
    type: { package: 'pgsid', name: 'Point' },
    input: { callable: 'point_from_text', args: [] },
  },
  LineValue: {
    type: { package: 'pgsid', name: 'Line' },
    input: { callable: 'line_from_text', args: [] },
  },
  LsegValue: {
    type: { package: 'pgsid', name: 'Lseg' },
    input: { callable: 'lseg_from_text', args: [] },
  },
  BoxValue: {
    type: { package: 'pgsid', name: 'Box' },
    input: { callable: 'box_from_text', args: [] },
  },
  PathValue: {
    type: { package: 'pgsid', name: 'Path' },
    input: { callable: 'path_from_text', args: [] },
  },
  PolygonValue: {
    type: { package: 'pgsid', name: 'Polygon' },
    input: { callable: 'polygon_from_text', args: [] },
  },
  CircleValue: {
    type: { package: 'pgsid', name: 'Circle' },
    input: { callable: 'circle_from_text', args: [] },
  },
  NumericValue: {
    type: { package: 'pgsid', name: 'Numeric' },
    input: { callable: 'scalar_numeric_from_text', args: [] },
  },
  XidValue: { type: { package: null, name: 'uint32' }, input: null },
  CidValue: { type: { package: null, name: 'uint32' }, input: null },
  Xid8Value: { type: { package: null, name: 'uint64' }, input: null },
  InternalCharValue: { type: { package: null, name: 'string' }, input: null },
}

// Whether a Go type is the one named, as pgsid writes it or a type mapping spells it.
const isGoType = (type: GoExpression, named: { package: 'pgsid' | null; name: string }): boolean =>
  named.package === null
    ? (type.kind === 'parsed' && type.value.trim() === named.name) ||
      (type.kind === 'ident' && type.name === named.name)
    : type.kind === 'selector' &&
      type.left.kind === 'ident' &&
      type.left.name === named.package &&
      type.name === named.name

// Whether the values of a family come in a Go type other than the one its converter is written
// for, as a type mapping makes them.
export const goCheckMappedFamily = (runtimeType: string, publicBase: GoExpression): boolean => {
  const family = ownTypeFamilies[runtimeType]
  return family !== undefined && !isGoType(publicBase, family.type)
}

// A type sent as text, read through its input function with the declared server settings, once
// the server has validated the text as it validates any, with the server's message for a refusal.
export const goCheckTextConversion = (
  runtimeType: string,
  goBase: GoExpression,
  read: (value: GoExpression) => GoExpression,
  call: { module: 'operations' | 'runtime'; callable: string; args: (boolean | number)[] },
  context: CheckExecutionContext = {},
): GoCheckPublicConversion => ({
  convert: {
    kind: 'function-literal',
    parameters: [{ names: ['value'], type: goBase }],
    results: [
      { type: go.selector(go.ident('checkruntime'), runtimeType) },
      { type: go.ident('checkReadNote') },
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
        go.composite(go.ident('checkReadNote'), [go.keyValue('message', go.ident('message'))]),
        go.ident('true'),
      ),
    ],
  },
  message: true,
  converters: ['checkPublicTextValue'],
  packages: call.module === 'operations' ? ['operations'] : [],
})

// A public value the evaluator does not read: a value of it is unsupported, and NULL stays NULL.
// A container's converter gives the read note and whether the value is malformed beside it.
export const goCheckUnreadConversion = (
  runtimeType: string,
  goBase: GoExpression,
  container: boolean,
): GoCheckPublicConversion => {
  const unimplemented = go.composite(go.selector(go.ident('checkruntime'), runtimeType), [
    go.keyValue('Kind', go.selector(go.ident('checkruntime'), `${runtimeType}Unimplemented`)),
  ])
  return {
    convert: {
      kind: 'function-literal',
      parameters: [{ names: ['_'], type: goBase }],
      results: [
        { type: go.selector(go.ident('checkruntime'), runtimeType) },
        ...(container ? [{ type: go.ident('checkReadNote') }, { type: go.ident('bool') }] : []),
      ],
      body: [
        go.return(
          unimplemented,
          ...(container ? [go.composite(go.ident('checkReadNote')), go.ident('true')] : []),
        ),
      ],
    },
    converters: [],
    packages: [],
  }
}

// How a catalog vector (oidvector, int2vector) is converted from its public value: through its text,
// which its input reads, as pgx sends the value pgsid's type gives it, or a Go string, as text.
// Another type's value is one the evaluator does not read.
export function goCheckCatalogVectorConversion(
  type: string,
  goBase: GoExpression,
  publicBase: GoExpression,
  context: CheckExecutionContext = {},
): GoCheckPublicConversion {
  const input = checkRustTextInput(type, context)
  const own = type === 'pg_catalog.oidvector' ? 'Oidvector' : 'Int2vector'
  if (input && isGoType(publicBase, { package: 'pgsid', name: own }))
    return goCheckTextConversion(
      'ArrayValue',
      goBase,
      (value) => go.call(go.selector(value, 'String'), []),
      input,
      context,
    )
  if (input && isGoType(publicBase, { package: null, name: 'string' }))
    return goCheckTextConversion(
      'ArrayValue',
      goBase,
      (value) => go.call(go.ident('string'), [value]),
      input,
      context,
    )
  return goCheckUnreadConversion('ArrayValue', goBase, true)
}

/**
 * How an input of a scalar family is converted from its public value, or null where the input
 * still takes the runtime value. `goBase` is the public type, set; `publicBase` the Go type beneath
 * any domain type naming it, which a type mapping may have made another than pgsid's own.
 */
export function goCheckPublicConversion(
  runtimeType: string,
  baseOid: number | undefined,
  goBase: GoExpression,
  publicBase: GoExpression,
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
  const text = (
    read: (value: GoExpression) => GoExpression,
    call: { module: 'operations' | 'runtime'; callable: string; args: (boolean | number)[] },
  ): GoCheckPublicConversion => goCheckTextConversion(runtimeType, goBase, read, call, context)
  // JSON and JSONB values are marshaled by pgx via encoding/json.Marshal (unless string/[]byte/RawMessage),
  // failing locally before sending if marshaling fails.
  const jsonText = (call: {
    module: 'operations' | 'runtime'
    callable: string
    args: (boolean | number)[]
  }): GoCheckPublicConversion => ({
    convert: {
      kind: 'function-literal',
      parameters: [{ names: ['value'], type: goBase }],
      results: [
        { type: go.selector(go.ident('checkruntime'), runtimeType) },
        { type: go.ident('checkReadNote') },
        { type: go.ident('bool') },
      ],
      body: [
        go.assign(
          [go.ident('raw'), go.ident('ok')],
          [go.call(go.ident('checkPublicJsonText'), [go.ident('value'), go.ident('false')])],
        ),
        go.if(go.not(go.ident('ok')), [
          go.return(
            go.composite(go.selector(go.ident('checkruntime'), runtimeType)),
            go.composite(go.ident('checkReadNote')),
            go.ident('false'),
          ),
        ]),
        go.assign(
          [go.ident('text'), go.ident('message')],
          [go.call(go.ident('checkPublicTextValue'), [go.ident('raw'), ...textEncoding(context)])],
        ),
        go.return(
          go.call(
            go.selector(
              go.ident(call.module === 'runtime' ? 'checkruntime' : 'pg_catalog'),
              goCallable(call.callable),
            ),
            [go.ident('text'), ...call.args.map(literal)],
          ),
          go.composite(go.ident('checkReadNote'), [go.keyValue('message', go.ident('message'))]),
          go.ident('true'),
        ),
      ],
    },
    malformable: true,
    message: true,
    converters: ['checkPublicJsonText', 'checkPublicTextValue'],
    packages: [
      ...(call.module === 'operations' ? (['operations'] as const) : []),
      'json',
      'pgtype',
    ],
  })
  const asString = (value: GoExpression) => go.call(go.ident('string'), [value])
  const utf8 = context.serverEncoding === 'UTF8'
  // A value of a mapped type is sent as pgx encodes that type. pgx sends a Go string as text, which
  // the type's input reads; how it sends any other type depends on the codecs the application
  // registers, so the evaluator does not read it.
  const family = ownTypeFamilies[runtimeType]
  const oid = runtimeType === 'OidValue' && baseType === undefined
  if (
    (family && !isGoType(publicBase, family.type)) ||
    (oid && !isGoType(publicBase, { package: null, name: 'uint32' }))
  ) {
    if (family?.input && isGoType(publicBase, { package: null, name: 'string' }))
      return text(asString, { module: 'operations', ...family.input })
    return {
      convert: {
        kind: 'function-literal',
        parameters: [{ names: ['_'], type: goBase }],
        results: [{ type: go.selector(go.ident('checkruntime'), runtimeType) }],
        body: [
          go.return(
            go.composite(go.selector(go.ident('checkruntime'), runtimeType), [
              go.keyValue(
                'Kind',
                go.selector(go.ident('checkruntime'), `${runtimeType}Unimplemented`),
              ),
            ]),
          ),
        ],
      },
      converters: [],
      packages: [],
    }
  }
  switch (runtimeType) {
    case 'DateValue':
      return named('checkPublicDate', ['time'])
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
      return named('checkPublicPath', ['math'])
    case 'PolygonValue':
      return named('checkPublicPolygon', ['math'])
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
      return jsonText(checkRustTextInput(baseType!, context)!)
    case 'JsonpathValue':
      return text(asString, checkRustJsonpathTextInput(context))
  }
  const input = baseType ? checkRustTextInput(baseType, context) : null
  if (input) return text(asString, input)
  if (runtimeType === 'OidValue') return generic('checkPublicOid')
  return null
}

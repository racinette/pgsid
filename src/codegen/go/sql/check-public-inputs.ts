import type { DomainInfo } from '../../../catalog/types.js'
import {
  checkRustJsonpathTextInput,
  checkRustTextInput,
  type TextInput,
} from '../../shared/check-rust-value-types.js'
import { go, type GoExpression } from '../ast.js'
import { goSettingArgument, goSettings } from '../setting-parameter.js'

// An input's arguments beside its text.
const textInputArguments = ({ args }: TextInput): GoExpression[] =>
  args.map((value) =>
    typeof value === 'object'
      ? goSettingArgument(value.setting)
      : typeof value === 'string'
        ? go.string(value)
        : literal(value),
  )

// The input adapters that report a supplied value no server input reads, beside the value they
// read: such a value is malformed, and ends the whole evaluation.
const goMalformableAdapters: ReadonlySet<string> = new Set([
  'checkRustConverted',
  'checkRustArray',
  'checkRustArrayNullness',
  'checkRustBool',
  'checkRustComposite',
  'checkRustCompositeArray',
  'checkRustCompositeArrayNullness',
  'checkRustFloat4',
  'checkRustFloat8',
  'checkRustInt2',
  'checkRustInt4',
  'checkRustInt8',
  'checkRustJson',
  'checkRustJsonb',
  'checkRustJsonpath',
  'checkRustMultirange',
  'checkRustName',
  'checkRustRange',
  'checkRustRefcursor',
  'checkRustSnapshot',
  'checkRustText',
  'checkRustTsquery',
  'checkRustTsvector',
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
type GoPublicPackage = 'time' | 'operations' | 'reflect' | 'pgtype' | 'slices'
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
  checkBeneath: {
    dependencies: [],
    source: `// checkBeneath is an input of a domain as one of the type beneath every domain it is over. The zero
// value, which the domain has not made, is told of, and read as one that is not given.
func checkBeneath[V, D any](unmade *[]string, input string, field checkOptional[D]) checkOptional[V] {
  if !field.set { return checkOptional[V]{} }
  if field.null { return checkOptional[V]{set: true, null: true} }
  held, made, _ := pgsid.DomainHeld(any(field.value))
  if !made {
    *unmade = append(*unmade, input)
    return checkOptional[V]{}
  }
  if held == nil {
    // V is an interface that holds nothing.
    return checkOptional[V]{set: true}
  }
  return checkKnownValue(held.(V))
}
func checkUnmade(unmade []string, input string) bool {
  for _, name := range unmade {
    if name == input { return true }
  }
  return false
}`,
  },
  checkUnmadeReason: {
    dependencies: [],
    source: `func checkUnmadeReason(input string) string {
  return "The value given for " + input + " is the zero value of its domain, which is no value of it."
}`,
  },
  checkPublicNilable: {
    dependencies: [],
    packages: ['reflect'],
    source: `// A nil pointer, slice, map or interface is NULL, as pgx sends it.
func checkPublicNilable[P any](field checkOptional[P]) checkOptional[P] {
  if !field.set || field.null { return field }
  native := reflect.ValueOf(any(field.value))
  if !native.IsValid() { return checkOptional[P]{set: true, null: true} }
  switch native.Kind() {
  case reflect.Pointer, reflect.Interface, reflect.Slice, reflect.Map:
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
  checkPublicTextValue: {
    dependencies: [],
    source: `// Raw bytes reach the server as sent, which converts them from the client's encoding before any
// input function reads them, refusing some there; where the encodings decide that, the value is
// undecided and the message names them. Under a known non-UTF8 server encoding (SQL_ASCII or
// LATIN1), valid non-ASCII text is accepted by conversion but left unsupported by the evaluator.
func checkPublicTextValue(value string, settings pgsid.Settings) (checkruntime.TextValue, string) {
  code, message, decided := checkTextRefusal(value, settings)
  if !decided { return checkruntime.TextUnknown(), message }
  if message != "" {
    state := 3452617
    if code == "22P05" { state = 3484949 }
    return checkruntime.TextValue{Kind: checkruntime.TextValueError, Error: checkruntime.MakeSqlError(state)}, message
  }
  if serverEncoding := pgsid.CheckServerEncodingName(settings); serverEncoding == "SQL_ASCII" || serverEncoding == "LATIN1" {
    for i := 0; i < len(value); i++ {
      if value[i] >= 0x80 { return checkruntime.TextUnresolved(2), "" }
    }
  }
  return pgsid.WrapText(value), ""
}`,
  },
  checkPublicDate: {
    values: ['Date'],
    dependencies: [],
    source: `// A date the server holds and date_recv refuses, a few days before 4714-11-24 BC, which a cast of a
// timestamp in a zone west of UTC gives, reads as the refusal.
func checkPublicDate(value pgsid.Date) checkruntime.DateValue {
  read := pgsid.WrapDate(value)
  if read.Value < -2451545 && value.IsFinite() {
    return checkruntime.DateValue{Kind: checkruntime.DateValueError, Error: checkruntime.MakeSqlErrorMessage(3452552, "date out of range")}
  }
  return read
}`,
  },
  checkPublicTimestamp: {
    values: ['Timestamp'],
    dependencies: [],
    source: `// A timestamp the server holds and timestamp_recv refuses, the moment after the last or one a few days
// before the first, reads as the refusal.
func checkPublicTimestamp(value pgsid.Timestamp) checkruntime.TimestampValue {
  return checkruntime.MakeTimestampValue(pgsid.WrapTimestamp(value).Value)
}`,
  },
  checkPublicTimestamptz: {
    values: ['Timestamptz'],
    dependencies: [],
    source: `// A timestamptz the server holds and timestamptz_recv refuses, the moment after the last, reads as the
// refusal.
func checkPublicTimestamptz(value pgsid.Timestamptz) checkruntime.TimestamptzValue {
  return checkruntime.MakeTimestamptzValue(pgsid.WrapTimestamptz(value).Value)
}`,
  },
  checkPublicInterval: {
    values: ['Interval'],
    dependencies: [],
    source: `func checkPublicInterval(value pgsid.Interval) checkruntime.IntervalValue { return pgsid.WrapInterval(value) }`,
  },
  checkPublicTime: {
    values: ['Time'],
    dependencies: [],
    source: `func checkPublicTime(value pgsid.Time) checkruntime.TimeValue { return pgsid.WrapTime(value) }`,
  },
  checkPublicTimetz: {
    values: ['Timetz'],
    dependencies: [],
    source: `func checkPublicTimetz(value pgsid.Timetz) checkruntime.TimetzValue { return pgsid.WrapTimetz(value) }`,
  },
  checkPublicPoint: {
    values: ['Point'],
    dependencies: [],
    source: `func checkPublicPoint(value pgsid.Point) checkruntime.PointValue { return pgsid.WrapPoint(value) }`,
  },
  checkPublicLine: {
    values: ['Line'],
    dependencies: [],
    source: `func checkPublicLine(value pgsid.Line) checkruntime.LineValue { return pgsid.ReceiveLine(value) }`,
  },
  checkPublicLseg: {
    values: ['Lseg'],
    dependencies: [],
    source: `func checkPublicLseg(value pgsid.Lseg) checkruntime.LsegValue { return pgsid.WrapLseg(value) }`,
  },
  checkPublicBox: {
    values: ['Box'],
    dependencies: [],
    source: `func checkPublicBox(value pgsid.Box) checkruntime.BoxValue { return pgsid.WrapBox(value) }`,
  },
  checkPublicPath: {
    values: ['Path'],
    dependencies: [],
    source: `func checkPublicPath(value pgsid.Path) checkruntime.PathValue { return pgsid.ReceivePath(value) }`,
  },
  checkPublicPolygon: {
    values: ['Polygon'],
    dependencies: [],
    source: `func checkPublicPolygon(value pgsid.Polygon) checkruntime.PolygonValue { return pgsid.ReceivePolygon(value) }`,
  },
  checkPublicCircle: {
    values: ['Circle'],
    dependencies: [],
    source: `func checkPublicCircle(value pgsid.Circle) checkruntime.CircleValue { return pgsid.ReceiveCircle(value) }`,
  },
  checkPublicTsvector: {
    values: ['Tsvector', 'InputTsvector', 'ValueSettings'],
    dependencies: ['checkPublicTextValue'],
    source: `// The server converts a text search value's text from the client's encoding before it reads it. The
// settings' encoding decides that, or where they have none, the one the value carries.
func checkPublicTsvector(value pgsid.Tsvector, settings pgsid.Settings) (checkruntime.TsvectorValue, checkReadNote, bool) {
  text, message := checkPublicTextValue(value.String(), pgsid.ValueSettings(settings, value))
  read := pgsid.InputTsvector(text, value)
  if read.Kind == checkruntime.TsvectorValueUnknown && message == "" { message = checkServerEncoding }
  return read, checkReadNote{message: message}, true
}`,
  },
  checkPublicTsquery: {
    values: ['Tsquery', 'InputTsquery', 'ValueSettings'],
    dependencies: ['checkPublicTextValue'],
    source: `// As checkPublicTsvector reads a vector.
func checkPublicTsquery(value pgsid.Tsquery, settings pgsid.Settings) (checkruntime.TsqueryValue, checkReadNote, bool) {
  text, message := checkPublicTextValue(value.String(), pgsid.ValueSettings(settings, value))
  read := pgsid.InputTsquery(text, value)
  if read.Kind == checkruntime.TsqueryValueUnknown && message == "" { message = checkServerEncoding }
  return read, checkReadNote{message: message}, true
}`,
  },
  checkPublicJson: {
    values: ['AnyJSON', 'InputJSON', 'ValueSettings'],
    dependencies: ['checkPublicTextValue'],
    source: `// A document is sent as its text, which is converted as a text search value's is and is not parsed
// again. The server's stack decides whether it reads one nested deep.
func checkPublicJson(value pgsid.AnyJSON, settings pgsid.Settings) (checkruntime.JsonValue, checkReadNote, bool) {
  text, message := checkPublicTextValue(value.String(), pgsid.ValueSettings(settings, value))
  read := pgsid.InputJSON(text, value)
  if read.Kind == checkruntime.JsonValueUnknown && message == "" { message = checkServerStack }
  return read, checkReadNote{message: message}, true
}`,
  },
  checkPublicJsonb: {
    values: ['AnyJSONB', 'InputJSONB', 'ValueSettings'],
    dependencies: ['checkPublicTextValue'],
    source: `// As checkPublicJson reads a json value.
func checkPublicJsonb(value pgsid.AnyJSONB, settings pgsid.Settings) (checkruntime.JsonbValue, checkReadNote, bool) {
  text, message := checkPublicTextValue(value.String(), pgsid.ValueSettings(settings, value))
  read := pgsid.InputJSONB(text, value)
  if read.Kind == checkruntime.JsonbValueUnknown && message == "" { message = checkServerStack }
  return read, checkReadNote{message: message}, true
}`,
  },
  checkPublicXml: {
    values: ['XML', 'InputXML', 'ValueSettings'],
    dependencies: ['checkPublicTextValue'],
    source: `// An xml value's text is converted as a text search value's is, and is not parsed again. The session's
// XML option decides whether a value that is no document is taken.
func checkPublicXml(value pgsid.XML, settings pgsid.Settings) (checkruntime.XmlValue, checkReadNote, bool) {
  raw, _ := value.Value()
  text, message := checkPublicTextValue(raw.(string), pgsid.ValueSettings(settings, value))
  read := pgsid.InputXML(settings, text, value)
  if read.Kind == checkruntime.XmlValueNonNull {
    message := checkXMLOption
    if read.NonNull.Document.Kind != checkruntime.BoolValueValue { message = checkXMLLibrary }
    return checkruntime.XmlUnknown(), checkReadNote{message: message}, true
  }
  return read, checkReadNote{message: message}, true
}`,
  },
  checkPublicXid: {
    values: ['XID'],
    dependencies: [],
    source: `func checkPublicXid(value pgsid.XID) checkruntime.XidValue { return pgsid.WrapXID(value) }`,
  },
  checkPublicCid: {
    values: ['CID'],
    dependencies: [],
    source: `func checkPublicCid(value pgsid.CID) checkruntime.CidValue { return pgsid.WrapCID(value) }`,
  },
  checkPublicOid: {
    values: ['OID'],
    dependencies: [],
    source: `func checkPublicOid(value pgsid.OID) checkruntime.OidValue { return pgsid.WrapOID(value) }`,
  },
  checkPublicXid8: {
    values: ['XID8'],
    dependencies: [],
    source: `func checkPublicXid8(value pgsid.XID8) checkruntime.Xid8Value { return pgsid.WrapXID8(value) }`,
  },
  checkPublicUuid: {
    values: ['UUID'],
    dependencies: [],
    source: `func checkPublicUuid(value pgsid.UUID) checkruntime.UuidValue { return pgsid.WrapUUID(value) }`,
  },
  checkPublicInet: {
    values: ['Inet'],
    dependencies: [],
    source: `func checkPublicInet(value pgsid.Inet) checkruntime.NetworkValue { return pgsid.WrapInet(value) }`,
  },
  checkPublicCidr: {
    values: ['Cidr'],
    dependencies: [],
    source: `func checkPublicCidr(value pgsid.Cidr) checkruntime.NetworkValue { return pgsid.WrapCidr(value) }`,
  },
  checkPublicMacaddr: {
    values: ['Macaddr'],
    dependencies: [],
    source: `func checkPublicMacaddr(value pgsid.Macaddr) checkruntime.MacaddrValue { return pgsid.WrapMacaddr(value) }`,
  },
  checkPublicMoney: {
    values: ['Money'],
    dependencies: [],
    source: `func checkPublicMoney(value pgsid.Money) checkruntime.MoneyValue { return pgsid.WrapMoney(value) }`,
  },
  checkPublicMacaddr8: {
    values: ['Macaddr8'],
    dependencies: [],
    source: `func checkPublicMacaddr8(value pgsid.Macaddr8) checkruntime.Macaddr8Value { return pgsid.WrapMacaddr8(value) }`,
  },
  checkPublicBit: {
    values: ['Bit'],
    dependencies: [],
    source: `func checkPublicBit(value pgsid.Bit) checkruntime.BitValue { return pgsid.WrapBit(value) }`,
  },
  checkPublicVarbit: {
    values: ['Varbit'],
    dependencies: [],
    source: `func checkPublicVarbit(value pgsid.Varbit) checkruntime.BitValue { return pgsid.WrapVarbit(value) }`,
  },
  checkPublicNumeric: {
    values: ['Numeric'],
    dependencies: [],
    source: `func checkPublicNumeric(value pgsid.Numeric) checkruntime.NumericValue { return pgsid.WrapNumeric(value) }`,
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
// The text of a value sent as text.
func checkPublicString(cell any) (string, bool) {
  native := reflect.ValueOf(cell)
  if native.Kind() != reflect.String { return "", false }
  return native.String(), true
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
    values: ['RangeCells', 'RangeForm', 'Bound', 'Inclusive', 'Exclusive'],
    dependencies: ['checkPublicParts'],
    packages: ['pgtype'],
    source: `// A range's bounds go through the subtype's input, then the evaluator's range constructor orders
// and canonicalizes them as range input does. A value of the Go type a mapping gives the range type gives
// them as pgx reads them. A range of this package keeps what was made of it under the name kept, where there
// is one, and gives it again under the same settings.
func checkPublicRange(value any, bound func(any) (checkruntime.ArrayElement, checkReadNote, bool), empty func() checkruntime.RangeValue, construct func(lower, upper checkruntime.ArrayElement, flags checkruntime.TextValue) checkruntime.RangeValue, kept string, settings pgsid.Settings) (checkruntime.RangeValue, checkReadNote, bool) {
  _, own := value.(interface{ IsEmpty() bool; MarshalText() ([]byte, error) })
  var parts checkPublicParts
  wellFormed := true
  form := func() (checkruntime.RangeValue, bool) {
    none, lower, upper, ok := pgsid.RangeCells(value)
    if !own { none, lower, upper, ok = checkPublicMappedRange(value) }
    if !ok { wellFormed = false; return checkruntime.RangeValue{}, false }
    if none { return empty(), true }
    cell := func(end pgsid.Bound[any]) checkruntime.ArrayElement {
      item, present := end.Value()
      if !present { return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementNull} }
      part, note, ok := bound(item)
      if !ok || part.Kind == checkruntime.ArrayElementNull { wellFormed = false }
      return parts.read(part, note)
    }
    first, second := cell(lower), checkruntime.ArrayElement{}
    if wellFormed { second = cell(upper) }
    if !wellFormed || parts.failed { return checkruntime.RangeValue{}, false }
    flags := "("
    if lower.Inclusive() { flags = "[" }
    if upper.Inclusive() { flags += "]" } else { flags += ")" }
    return construct(first, second, checkruntime.MakeTextValue(flags)), true
  }
  var made checkruntime.RangeValue
  if own && kept != "" { made = pgsid.RangeForm(value, kept, settings, form) } else { made, _ = form() }
  if !wellFormed { return checkruntime.RangeValue{}, checkReadNote{}, false }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.RangeUnknown(), parts.note, true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.RangeValue{Kind: checkruntime.RangeValueUnimplemented}, checkReadNote{}, true }
    return checkruntime.RangeValue{Kind: checkruntime.RangeValueError, Error: parts.failure}, parts.note, true
  }
  return made, checkReadNote{}, true
}
func checkPublicMappedRange(value any) (empty bool, lower, upper pgsid.Bound[any], ok bool) {
  span, ok := value.(interface{ BoundTypes() (pgtype.BoundType, pgtype.BoundType); Bounds() (any, any) })
  if !ok { return false, lower, upper, false }
  lowerType, upperType := span.BoundTypes()
  if lowerType == pgtype.Empty { return true, lower, upper, true }
  end := func(kind pgtype.BoundType, item any) (bound pgsid.Bound[any]) {
    switch kind {
    case pgtype.Inclusive: return pgsid.Inclusive(item)
    case pgtype.Exclusive: return pgsid.Exclusive(item)
    case pgtype.Unbounded: return bound
    }
    ok = false
    return bound
  }
  lowerValue, upperValue := span.Bounds()
  lower, upper = end(lowerType, lowerValue), end(upperType, upperValue)
  return false, lower, upper, ok
}`,
  },
  checkPublicMultirange: {
    values: ['MultirangeCells', 'MultirangeForm'],
    dependencies: ['checkPublicParts'],
    source: `// The evaluator's multirange constructor sorts, drops empty ranges and merges as multirange input does. A
// value of the Go type a mapping gives the multirange type gives its ranges as pgx reads them. A multirange
// of this package keeps what was made of it as a range does.
func checkPublicMultirange(value any, rangeType string, span func(any) (checkruntime.RangeValue, checkReadNote, bool), construct func(checkruntime.ArrayValue) checkruntime.MultirangeValue, kept string, settings pgsid.Settings) (checkruntime.MultirangeValue, checkReadNote, bool) {
  _, own := value.(interface{ IsEmpty() bool; MarshalText() ([]byte, error) })
  var parts checkPublicParts
  wellFormed := true
  form := func() (checkruntime.MultirangeValue, bool) {
    ranges, ok := pgsid.MultirangeCells(value)
    if items, mapped := value.(interface{ Len() int; Index(int) any }); !own && mapped {
      ok = true
      for index := 0; index < items.Len(); index++ { ranges = append(ranges, items.Index(index)) }
    }
    members := checkruntime.MakeArrayArguments(rangeType, 42)
    for _, item := range ranges {
      member, note, read := span(item)
      if !read { ok = false; break }
      members = checkruntime.AppendArrayArgument(members, parts.read(checkruntime.ArrayElementFromRange(member), note))
    }
    if !ok { wellFormed = false }
    if !ok || parts.failed { return checkruntime.MultirangeValue{}, false }
    return construct(checkruntime.FinishArrayConstructor(members)), true
  }
  var made checkruntime.MultirangeValue
  if own && kept != "" { made = pgsid.MultirangeForm(value, kept, settings, form) } else { made, _ = form() }
  if !wellFormed { return checkruntime.MultirangeValue{}, checkReadNote{}, false }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.MultirangeUnknown(), parts.note, true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.MultirangeValue{Kind: checkruntime.MultirangeValueUnimplemented}, checkReadNote{}, true }
    return checkruntime.MultirangeValue{Kind: checkruntime.MultirangeValueError, Error: parts.failure}, parts.note, true
  }
  return made, checkReadNote{}, true
}`,
  },
  checkPublicArray: {
    values: ['ArrayCells', 'ArrayForm', 'ArrayDimension', 'NewArrayDimension'],
    dependencies: ['checkPublicParts'],
    packages: ['reflect', 'slices'],
    source: `// An array has one of the numbers of dimensions its column declares, or none where it is empty. A
// slice is a value of the Go type a mapping gives the array type as a whole, which has one. The array
// keeps what was made of it under the name kept, where there is one, and gives it again under the same
// settings.
func checkPublicArray(value any, counts []int, elementType string, kind int, element func(any) (checkruntime.ArrayElement, checkReadNote, bool), kept string, settings pgsid.Settings) (checkruntime.ArrayValue, checkReadNote, bool) {
  held, own := value.(interface{ DimensionCount() int })
  native := reflect.ValueOf(value)
  if own {
    if count := held.DimensionCount(); count > 0 && !slices.Contains(counts, count) { return checkruntime.ArrayValue{}, checkReadNote{}, false }
  } else if native.Kind() != reflect.Slice {
    return checkruntime.ArrayValue{}, checkReadNote{}, false
  }
  var parts checkPublicParts
  wellFormed := true
  form := func() (checkruntime.ArrayValue, bool) {
    var dimensions []pgsid.ArrayDimension
    var cells []any
    if own {
      dimensions, cells, _ = pgsid.ArrayCells(value)
    } else if native.Len() > 0 {
      dimensions = []pgsid.ArrayDimension{pgsid.NewArrayDimension(1, int32(native.Len()))}
      for index := 0; index < native.Len(); index++ { cells = append(cells, native.Index(index).Interface()) }
    }
    arguments := checkruntime.MakeArrayArguments(elementType, kind)
    for _, dimension := range dimensions { arguments = checkruntime.AppendArrayDimension(arguments, int(dimension.Lower()), int(dimension.Length())) }
    for _, cell := range cells {
      part, note, ok := element(cell)
      if !ok { wellFormed = false; return checkruntime.ArrayValue{}, false }
      arguments = checkruntime.AppendArrayArgument(arguments, parts.read(part, note))
    }
    return checkruntime.FinishArrayArguments(arguments), !parts.failed
  }
  var array checkruntime.ArrayValue
  if own && kept != "" { array = pgsid.ArrayForm(value, kept, settings, form) } else { array, _ = form() }
  if !wellFormed { return checkruntime.ArrayValue{}, checkReadNote{}, false }
  if parts.failed {
    if parts.kind == checkruntime.ArrayElementUnknown { return checkruntime.ArrayUnknown(), parts.note, true }
    if parts.kind == checkruntime.ArrayElementUnimplemented { return checkruntime.ArrayValue{Kind: checkruntime.ArrayValueUnimplemented}, checkReadNote{}, true }
    return checkruntime.ArrayValue{Kind: checkruntime.ArrayValueError, Error: parts.failure}, parts.note, true
  }
  return array, checkReadNote{}, true
}`,
  },
  checkPublicComposite: {
    values: ['CompositeCells', 'CompositeForm'],
    dependencies: ['checkPublicParts'],
    source: `// A composite's fields are read in the type's order. It keeps what was made of it under the name kept, where
// there is one, and gives it again under the same settings.
func checkPublicComposite(value any, typeName string, convert []func(any) (checkruntime.ArrayElement, checkReadNote, bool), kept string, settings pgsid.Settings) (checkruntime.CompositeValue, checkReadNote, bool) {
  fields, ok := pgsid.CompositeCells(value)
  if !ok || len(fields) != len(convert) { return checkruntime.CompositeValue{}, checkReadNote{}, false }
  var parts checkPublicParts
  wellFormed := true
  form := func() (checkruntime.CompositeValue, bool) {
    composite := checkruntime.MakeCompositeFields(typeName)
    for index, field := range fields {
      part, note, ok := convert[index](field)
      if !ok { wellFormed = false; return checkruntime.CompositeValue{}, false }
      composite = checkruntime.AppendCompositeField(composite, parts.read(part, note))
    }
    return composite, !parts.failed
  }
  var composite checkruntime.CompositeValue
  if kept != "" { composite = pgsid.CompositeForm(value, kept, settings, form) } else { composite, _ = form() }
  if !wellFormed { return checkruntime.CompositeValue{}, checkReadNote{}, false }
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
  if cell, null := checkPublicCell(value); !null {
    // A value the domain has made is read as one of the type beneath, and is not checked again.
    if held, made, domain := pgsid.DomainHeld(cell); domain {
      if !made { return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnknown}, checkReadNote{}, true }
      return base(held)
    }
  }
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
  checkPublicLSN: {
    values: ['LSN'],
    dependencies: [],
    source: `func checkPublicLSN(value pgsid.LSN) checkruntime.PgLsnValue { return pgsid.WrapLSN(value) }`,
  },
  checkPublicTID: {
    values: ['TID'],
    dependencies: [],
    source: `func checkPublicTID(value pgsid.TID) checkruntime.TidValue { return pgsid.WrapTID(value) }`,
  },
  checkPublicChar: {
    values: ['Char'],
    dependencies: [],
    source: `func checkPublicChar(value pgsid.Char) checkruntime.InternalCharValue { return pgsid.WrapChar(value) }`,
  },
  checkPublicPgSnapshot: {
    values: ['PgSnapshot'],
    dependencies: [],
    source: `func checkPublicPgSnapshot(value pgsid.PgSnapshot) checkruntime.SnapshotValue { return pgsid.WrapPgSnapshot(value) }`,
  },
  checkPublicTxidSnapshot: {
    values: ['TxidSnapshot'],
    dependencies: [],
    source: `func checkPublicTxidSnapshot(value pgsid.TxidSnapshot) checkruntime.SnapshotValue { return pgsid.WrapTxidSnapshot(value) }`,
  },
  checkPublicInt2vector: {
    values: ['Int2vector'],
    dependencies: [],
    source: `func checkPublicInt2vector(value pgsid.Int2vector) checkruntime.ArrayValue { return pgsid.WrapInt2vector(value) }`,
  },
  checkPublicOIDVector: {
    values: ['OIDVector'],
    dependencies: [],
    source: `func checkPublicOIDVector(value pgsid.OIDVector) checkruntime.ArrayValue { return pgsid.WrapOIDVector(value) }`,
  },
  checkPublicRefcursor: {
    values: ['Refcursor'],
    dependencies: ['checkPublicTextValue'],
    source: `func checkPublicRefcursor(value pgsid.Refcursor, settings pgsid.Settings) (checkruntime.TextValue, checkReadNote, bool) {
  text, message := checkPublicTextValue(value.Name(), settings)
  if text.Kind == checkruntime.TextValueValue { text = checkruntime.MakeRefcursorTextValue(text.Value) }
  return text, checkReadNote{message: message}, true
}`,
  },
  checkPublicJSONPath: {
    values: ['JSONPath', 'InputJSONPath', 'ValueSettings'],
    dependencies: ['checkPublicTextValue'],
    source: `// A path is sent as its text, which is converted as a text search value's is and is not parsed again.
func checkPublicJSONPath(value pgsid.JSONPath, settings pgsid.Settings) (checkruntime.JsonpathValue, checkReadNote, bool) {
  text, message := checkPublicTextValue(value.String(), pgsid.ValueSettings(settings, value))
  return pgsid.InputJSONPath(text, value), checkReadNote{message: message}, true
}`,
  },
  checkPublicACLItem: {
    values: ['ACLItem', 'InputACLItem', 'ValueSettings'],
    dependencies: ['checkPublicTextValue'],
    source: `// An aclitem is sent as its text, which the server's input reads.
func checkPublicACLItem(value pgsid.ACLItem, settings pgsid.Settings) (checkruntime.AclitemValue, checkReadNote, bool) {
  text, message := checkPublicTextValue(value.String(), pgsid.ValueSettings(settings, value))
  return pgsid.InputACLItem(settings, text, value), checkReadNote{message: message}, true
}`,
  },
  checkPublicOIDAlias: {
    values: ['OIDAlias', 'InputOIDAlias'],
    dependencies: ['checkPublicTextValue'],
    source: `// An alias that holds a name is one the server alone resolves, but for a name no object can have.
func checkPublicOIDAlias(value pgsid.OIDAlias, settings pgsid.Settings) (checkruntime.OidValue, checkReadNote, bool) {
  text, message := checkPublicTextValue(value.String(), settings)
  read := pgsid.InputOIDAlias(settings, text, value)
  if read.Kind == checkruntime.OidValueUnknown && message == "" { message = checkServerCatalog }
  return read, checkReadNote{message: message}, true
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
  // Whether it reads no value of the type at all.
  unread?: true
  converters: readonly string[]
  packages: readonly GoPublicPackage[]
}

// A family of this name whose text the type's input reads.
const ownText = (name: string, type: string) => ({
  type: { package: 'pgsid' as const, name },
  input: checkRustTextInput(type),
})

// The families whose converter is written for the Go type pgsid gives them, by runtime value type:
// a type of the value package, or a builtin one. With them, the input function reading the text of
// a value pgx sends as a Go string; none where that input reads session settings or a type
// modifier the converter does not have.
const ownTypeFamilies: Readonly<
  Record<
    string,
    {
      type: { package: 'pgsid' | null; name: string }
      input: {
        callable: string
        args: TextInput['args']
        module?: TextInput['module']
      } | null
    }
  >
> = {
  JsonValue: {
    type: { package: 'pgsid', name: 'JSON' },
    input: { callable: 'json_from_text', args: [] },
  },
  JsonbValue: {
    type: { package: 'pgsid', name: 'JSONB' },
    input: {
      callable: 'jsonb_from_text_context',
      args: [{ setting: 'server_utf8' }],
      module: 'runtime',
    },
  },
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
  TsvectorValue: {
    type: { package: 'pgsid', name: 'Tsvector' },
    input: { callable: 'tsvector_from_text_context', args: [{ setting: 'server_utf8' }] },
  },
  TsqueryValue: {
    type: { package: 'pgsid', name: 'Tsquery' },
    input: { callable: 'tsquery_from_text_context', args: [{ setting: 'server_utf8' }] },
  },
  XmlValue: {
    type: { package: 'pgsid', name: 'XML' },
    input: {
      callable: 'xml_from_text_context',
      args: [{ setting: 'xml_option' }, { setting: 'server_utf8' }],
    },
  },
  XidValue: { type: { package: 'pgsid', name: 'XID' }, input: null },
  CidValue: { type: { package: 'pgsid', name: 'CID' }, input: null },
  Xid8Value: { type: { package: 'pgsid', name: 'XID8' }, input: null },
  UuidValue: {
    type: { package: 'pgsid', name: 'UUID' },
    input: { callable: 'uuid_from_text', args: [], module: 'runtime' },
  },
  'pg_catalog.inet': {
    type: { package: 'pgsid', name: 'Inet' },
    input: { callable: 'network_from_text', args: [], module: 'runtime' },
  },
  'pg_catalog.cidr': {
    type: { package: 'pgsid', name: 'Cidr' },
    input: { callable: 'cidr_from_text', args: [], module: 'runtime' },
  },
  MacaddrValue: {
    type: { package: 'pgsid', name: 'Macaddr' },
    input: { callable: 'macaddr_from_text', args: [], module: 'runtime' },
  },
  MoneyValue: { type: { package: 'pgsid', name: 'Money' }, input: null },
  Macaddr8Value: {
    type: { package: 'pgsid', name: 'Macaddr8' },
    input: { callable: 'macaddr8_from_text', args: [], module: 'runtime' },
  },
  'pg_catalog."bit"': {
    type: { package: 'pgsid', name: 'Bit' },
    input: { callable: 'bit_from_text', args: [], module: 'runtime' },
  },
  'pg_catalog.varbit': {
    type: { package: 'pgsid', name: 'Varbit' },
    input: { callable: 'bit_from_text', args: [], module: 'runtime' },
  },
  PgLsnValue: ownText('LSN', 'pg_catalog.pg_lsn'),
  TidValue: ownText('TID', 'pg_catalog.tid'),
  InternalCharValue: ownText('Char', 'pg_catalog."char"'),
  JsonpathValue: {
    type: { package: 'pgsid', name: 'JSONPath' },
    input: checkRustJsonpathTextInput(),
  },
  AclitemValue: ownText('ACLItem', 'pg_catalog.aclitem'),
  'pg_catalog.pg_snapshot': ownText('PgSnapshot', 'pg_catalog.pg_snapshot'),
  'pg_catalog.txid_snapshot': ownText('TxidSnapshot', 'pg_catalog.txid_snapshot'),
  'pg_catalog.refcursor': { type: { package: 'pgsid', name: 'Refcursor' }, input: null },
  'pg_catalog.int2vector': ownText('Int2vector', 'pg_catalog.int2vector'),
  'pg_catalog.oidvector': ownText('OIDVector', 'pg_catalog.oidvector'),
  'pg_catalog.regproc': ownText('Regproc', 'pg_catalog.regproc'),
  'pg_catalog.regprocedure': ownText('Regprocedure', 'pg_catalog.regprocedure'),
  'pg_catalog.regoper': ownText('Regoper', 'pg_catalog.regoper'),
  'pg_catalog.regoperator': ownText('Regoperator', 'pg_catalog.regoperator'),
  'pg_catalog.regclass': ownText('Regclass', 'pg_catalog.regclass'),
  'pg_catalog.regtype': ownText('Regtype', 'pg_catalog.regtype'),
  'pg_catalog.regconfig': ownText('Regconfig', 'pg_catalog.regconfig'),
  'pg_catalog.regdictionary': ownText('Regdictionary', 'pg_catalog.regdictionary'),
  'pg_catalog.regnamespace': ownText('Regnamespace', 'pg_catalog.regnamespace'),
  'pg_catalog.regrole': ownText('Regrole', 'pg_catalog.regrole'),
  'pg_catalog.regcollation': ownText('Regcollation', 'pg_catalog.regcollation'),
}

// A family by the evaluator's value type, or by its own type where two types share a value type.
export const goCheckFamily = (runtimeType: string, type: string | undefined): string =>
  type !== undefined && Object.hasOwn(ownTypeFamilies, type) ? type : runtimeType

const sharedValueTypes: Readonly<Record<number, string>> = {
  650: 'pg_catalog.cidr',
  869: 'pg_catalog.inet',
  1560: 'pg_catalog."bit"',
  1562: 'pg_catalog.varbit',
  1790: 'pg_catalog.refcursor',
  2970: 'pg_catalog.txid_snapshot',
  5038: 'pg_catalog.pg_snapshot',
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

// Whether a Go type is the one named, as pgsid writes it or a type mapping spells it.
const isGoType = (type: GoExpression, named: { package: 'pgsid' | null; name: string }): boolean =>
  type.kind === 'index'
    ? isGoType(type.left, named)
    : named.package === null
      ? (type.kind === 'parsed' && type.value.trim() === named.name) ||
        (type.kind === 'ident' && type.name === named.name)
      : type.kind === 'selector' &&
        type.left.kind === 'ident' &&
        type.left.name === named.package &&
        type.name === named.name

// Whether the values of a family come in a Go type other than the one its converter is written
// for, as a type mapping makes them.
export const goCheckMappedFamily = (familyName: string, publicBase: GoExpression): boolean => {
  const family = ownTypeFamilies[familyName]
  return family !== undefined && !isGoType(publicBase, family.type)
}

// A type sent as text, read through its input function with the server settings given, once
// the server has validated the text as it validates any, with the server's message for a refusal.
export const goCheckTextConversion = (
  runtimeType: string,
  goBase: GoExpression,
  read: (value: GoExpression) => GoExpression,
  call: TextInput,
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
        [go.call(go.ident('checkPublicTextValue'), [read(go.ident('value')), goSettings()])],
      ),
      go.return(
        go.call(
          go.selector(
            go.ident(call.module === 'runtime' ? 'checkruntime' : 'pg_catalog'),
            goCallable(call.callable),
          ),
          [go.ident('text'), ...textInputArguments(call)],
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
    unread: true,
    converters: [],
    packages: [],
  }
}

// How a catalog vector (oidvector, int2vector) is converted from its public value: pgsid's own is the
// evaluator's array, and pgx sends a Go string as text, which the type's input reads. Another type's
// value is one the evaluator does not read.
export function goCheckCatalogVectorConversion(
  type: string,
  goBase: GoExpression,
  publicBase: GoExpression,
): GoCheckPublicConversion {
  const own = type === 'pg_catalog.oidvector' ? 'OIDVector' : 'Int2vector'
  if (isGoType(publicBase, { package: 'pgsid', name: own }))
    return {
      convert: {
        kind: 'function-literal',
        parameters: [{ names: ['value'], type: goBase }],
        results: [
          { type: go.selector(go.ident('checkruntime'), 'ArrayValue') },
          { type: go.ident('checkReadNote') },
          { type: go.ident('bool') },
        ],
        body: [
          go.return(
            go.call(go.ident(`checkPublic${own}`), [go.ident('value')]),
            go.composite(go.ident('checkReadNote')),
            go.ident('true'),
          ),
        ],
      },
      message: true,
      converters: [`checkPublic${own}`],
      packages: [],
    }
  const input = checkRustTextInput(type)
  if (input && isGoType(publicBase, { package: null, name: 'string' }))
    return goCheckTextConversion(
      'ArrayValue',
      goBase,
      (value) => go.call(go.ident('string'), [value]),
      input,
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
): GoCheckPublicConversion | null {
  const named = (
    name: string,
    packages: GoCheckPublicConversion['packages'] = [],
  ): GoCheckPublicConversion => ({ convert: go.ident(name), converters: [name], packages })
  const text = (
    read: (value: GoExpression) => GoExpression,
    call: TextInput,
  ): GoCheckPublicConversion => goCheckTextConversion(runtimeType, goBase, read, call)
  // A type sent as text, whose converter gives the server's message beside its value.
  const noted = (converter: string): GoCheckPublicConversion => ({
    convert: {
      kind: 'function-literal',
      parameters: [{ names: ['value'], type: goBase }],
      results: [
        { type: go.selector(go.ident('checkruntime'), runtimeType) },
        { type: go.ident('checkReadNote') },
        { type: go.ident('bool') },
      ],
      body: [go.return(go.call(go.ident(converter), [go.ident('value'), goSettings()]))],
    },
    message: true,
    converters: ['checkPublicTextValue', converter],
    packages: [],
  })
  const asString = (value: GoExpression) => go.call(go.ident('string'), [value])
  // A value of a mapped type is sent as pgx encodes that type. pgx sends a Go string as text, which
  // the type's input reads; how it sends any other type depends on the codecs the application
  // registers, so the evaluator does not read it.
  const shared = goCheckFamily(
    runtimeType,
    baseOid === undefined ? undefined : sharedValueTypes[baseOid],
  )
  const family = ownTypeFamilies[shared]
  const oid = runtimeType === 'OidValue' && !family
  if (
    (family && !isGoType(publicBase, family.type)) ||
    (oid && !isGoType(publicBase, { package: 'pgsid', name: 'OID' }))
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
      unread: true,
      converters: [],
      packages: [],
    }
  }
  switch (runtimeType) {
    case 'DateValue':
      return named('checkPublicDate')
    case 'TimestampValue':
      return named('checkPublicTimestamp')
    case 'TimestamptzValue':
      return named('checkPublicTimestamptz')
    case 'IntervalValue':
      return named('checkPublicInterval')
    case 'TimeValue':
      return named('checkPublicTime')
    case 'TimetzValue':
      return named('checkPublicTimetz')
    case 'PointValue':
      return named('checkPublicPoint')
    case 'LineValue':
      return named('checkPublicLine')
    case 'LsegValue':
      return named('checkPublicLseg')
    case 'BoxValue':
      return named('checkPublicBox')
    case 'PathValue':
      return named('checkPublicPath')
    case 'PolygonValue':
      return named('checkPublicPolygon')
    case 'CircleValue':
      return named('checkPublicCircle')
    case 'XidValue':
      return named('checkPublicXid')
    case 'CidValue':
      return named('checkPublicCid')
    case 'Xid8Value':
      return named('checkPublicXid8')
    case 'UuidValue':
      return named('checkPublicUuid')
    case 'NetworkValue':
      return named(shared === 'pg_catalog.cidr' ? 'checkPublicCidr' : 'checkPublicInet')
    case 'MacaddrValue':
      return named('checkPublicMacaddr')
    case 'MoneyValue':
      return named('checkPublicMoney')
    case 'Macaddr8Value':
      return named('checkPublicMacaddr8')
    case 'BitValue':
      return named(shared === 'pg_catalog.varbit' ? 'checkPublicVarbit' : 'checkPublicBit')
    case 'NumericValue':
      return named('checkPublicNumeric')
    case 'TsvectorValue':
    case 'TsqueryValue':
    case 'JsonValue':
    case 'JsonbValue':
    case 'XmlValue':
    case 'JsonpathValue':
    case 'AclitemValue': {
      const converter = {
        JsonpathValue: 'checkPublicJSONPath',
        AclitemValue: 'checkPublicACLItem',
        JsonValue: 'checkPublicJson',
        JsonbValue: 'checkPublicJsonb',
        TsvectorValue: 'checkPublicTsvector',
        TsqueryValue: 'checkPublicTsquery',
        XmlValue: 'checkPublicXml',
      }[runtimeType]
      return noted(converter)
    }
    case 'OidValue':
      return oid ? named('checkPublicOid') : noted('checkPublicOIDAlias')
    case 'PgLsnValue':
      return named('checkPublicLSN')
    case 'TidValue':
      return named('checkPublicTID')
    case 'InternalCharValue':
      return named('checkPublicChar')
    case 'SnapshotValue':
      return named(
        shared === 'pg_catalog.txid_snapshot' ? 'checkPublicTxidSnapshot' : 'checkPublicPgSnapshot',
      )
  }
  return null
}

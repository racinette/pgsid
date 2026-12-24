package pgsid

import (
	"bytes"
	"database/sql/driver"
	"encoding/binary"
	"errors"
	"fmt"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
)

// ArrayDimensionError is an array the server sent of a number of dimensions its type, or its column's
// declaration, does not allow. Query, Column and Setting, which names what declares the number, are empty
// for an array read into a value directly.
type ArrayDimensionError struct {
	Query, Column, Setting string
	Allowed                []int
	Actual                 int
}

func (e *ArrayDimensionError) Error() string {
	allowed := make([]string, len(e.Allowed))
	for index, count := range e.Allowed {
		allowed[index] = strconv.Itoa(count)
	}
	place, declares := "pgsid", "its type"
	if e.Column != "" {
		place = e.Query + "." + e.Column
	}
	if e.Setting != "" {
		declares = e.Setting
	}
	return fmt.Sprintf("%s: the server returned an array of %d dimensions where %s allows %s", place, e.Actual, declares, strings.Join(allowed, " or "))
}

// ErrArrayNulls is why an array holding NULL is not sent as text.
var ErrArrayNulls = errors.New("pgsid: an array holding NULL is not sent as text, where the server may read NULL as a string: the setting arrayNulls is not known to be on")

// arrayExchange is what the array codecs of one type map share: the settings of its connection's server,
// whether the server reads NULL in the text of an array as a NULL element, and the map the elements of
// arrays already read are read through. That one is a copy: a type map is for one goroutine at a time, and
// an array may be read by any while its connection is used by another.
type arrayExchange struct {
	given atomic.Pointer[carriedSettings]
	nulls atomic.Bool

	mu    sync.Mutex
	types atomic.Pointer[pgtype.Map]
}

// learn has the copy read the element type as the map does. The map is in use by its caller alone.
func (x *arrayExchange) learn(m *pgtype.Map, element *pgtype.Type) {
	if x.types.Load() == m {
		// The map is the copy itself, reading an array within an element.
		return
	}
	x.mu.Lock()
	defer x.mu.Unlock()
	if known := x.types.Load(); known != nil {
		if held, ok := known.TypeForOID(element.OID); ok && held == element {
			return
		}
	}
	types := m.Copy()
	types.TryWrapScanPlanFuncs = slices.Clone(m.TryWrapScanPlanFuncs)
	types.RegisterType(element)
	x.types.Store(types)
}

// arrayCodec exchanges the arrays of this package as the server's own form of them, and any other Go type
// as the codec of pgx it holds does.
type arrayCodec struct {
	pgtype.Codec
	element *pgtype.Type
	// The type beneath every domain the elements are of, 0 where it is not known.
	base     uint32
	exchange *arrayExchange
}

// ArrayCodec is the codec of an array type for a type map, given the type of its elements and the OID of
// the type beneath every domain that is, 0 where it is not known. It is for generated code.
func ArrayCodec(m *pgtype.Map, element *pgtype.Type, base uint32) pgtype.Codec {
	exchange := arrayExchangeOf(m)
	if exchange == nil {
		RegisterCodecs(m)
		exchange = arrayExchangeOf(m)
	}
	return newArrayCodec(exchange, element, base)
}

func newArrayCodec(exchange *arrayExchange, element *pgtype.Type, base uint32) *arrayCodec {
	plain := &pgtype.ArrayCodec{ElementType: element}
	if base == pgtype.BoxOID {
		return &arrayCodec{boxArrayCodec{plain}, element, base, exchange}
	}
	return &arrayCodec{plain, element, base, exchange}
}

// arrayExchangeOf is what a type map's array codecs share, nil where it has none.
func arrayExchangeOf(m *pgtype.Map) *arrayExchange {
	if known, ok := m.TypeForOID(pgtype.Int4ArrayOID); ok {
		if codec, ok := known.Codec.(*arrayCodec); ok {
			return codec.exchange
		}
	}
	return nil
}

// The array types pgx or this package gives a type map.
var arrayOIDs = []uint32{
	pgtype.XMLArrayOID, pgtype.JSONArrayOID, pgtype.XID8ArrayOID, pgtype.LineArrayOID, pgtype.CIDRArrayOID, pgtype.CircleArrayOID, pgtype.BoolArrayOID, pgtype.QCharArrayOID, pgtype.NameArrayOID, pgtype.Int2ArrayOID, pgtype.Int4ArrayOID, pgtype.TextArrayOID, pgtype.TIDArrayOID, pgtype.ByteaArrayOID, pgtype.XIDArrayOID, pgtype.CIDArrayOID, pgtype.BPCharArrayOID, pgtype.VarcharArrayOID, pgtype.Int8ArrayOID, pgtype.PointArrayOID, pgtype.LsegArrayOID, pgtype.PathArrayOID, pgtype.BoxArrayOID, pgtype.Float4ArrayOID, pgtype.Float8ArrayOID, pgtype.PolygonArrayOID, pgtype.OIDArrayOID, pgtype.ACLItemArrayOID, pgtype.MacaddrArrayOID, pgtype.InetArrayOID, pgtype.TimestampArrayOID, pgtype.DateArrayOID, pgtype.TimeArrayOID, pgtype.TimestamptzArrayOID, pgtype.IntervalArrayOID, pgtype.NumericArrayOID, pgtype.TimetzArrayOID, pgtype.BitArrayOID, pgtype.VarbitArrayOID, pgtype.RecordArrayOID, pgtype.UUIDArrayOID, pgtype.TSVectorArrayOID, pgtype.JSONBArrayOID, pgtype.DaterangeArrayOID, pgtype.Int4rangeArrayOID, pgtype.NumrangeArrayOID, pgtype.TsrangeArrayOID, pgtype.TstzrangeArrayOID, pgtype.Int8rangeArrayOID, pgtype.JSONPathArrayOID, pgtype.Int4multirangeArrayOID, pgtype.NummultirangeArrayOID, pgtype.TsmultirangeArrayOID, pgtype.TstzmultirangeArrayOID, pgtype.DatemultirangeArrayOID, pgtype.Int8multirangeArrayOID,
	tsqueryArrayOID, moneyArrayOID,
	// Those of the system types.
	1003, 1006, 1008, 1013, 2201, 2207, 2208, 2209, 2210, 2211, 2949, 3221, 3735, 3770, 4090, 4097, 4192, 5039,
}

// registerArrays gives the array types of a map their codec here. Every other codec is registered first.
func registerArrays(m *pgtype.Map) {
	exchange := arrayExchangeOf(m)
	if exchange == nil {
		exchange = &arrayExchange{}
		m.TryWrapEncodePlanFuncs = append([]pgtype.TryWrapEncodePlanFunc{func(value any) (pgtype.WrappedEncodePlanNextSetter, any, bool) {
			if _, ok := value.(anyArray); !ok {
				return nil, nil, false
			}
			return &arrayTextPlan{m: m, exchange: exchange}, arrayAsText{}, true
		}}, m.TryWrapEncodePlanFuncs...)
	}
	// The types pgx gives a map without their arrays.
	for element, array := range map[uint32]uint32{
		pgtype.Int4multirangeOID: pgtype.Int4multirangeArrayOID, pgtype.NummultirangeOID: pgtype.NummultirangeArrayOID,
		pgtype.TsmultirangeOID: pgtype.TsmultirangeArrayOID, pgtype.TstzmultirangeOID: pgtype.TstzmultirangeArrayOID,
		pgtype.DatemultirangeOID: pgtype.DatemultirangeArrayOID, pgtype.Int8multirangeOID: pgtype.Int8multirangeArrayOID,
	} {
		held, ok := m.TypeForOID(element)
		if _, given := m.TypeForOID(array); ok && !given {
			m.RegisterType(&pgtype.Type{Name: "_" + held.Name, OID: array, Codec: &pgtype.ArrayCodec{ElementType: held}})
		}
	}
	for _, oid := range arrayOIDs {
		known, ok := m.TypeForOID(oid)
		if !ok {
			continue
		}
		if codec, ok := known.Codec.(*pgtype.ArrayCodec); ok {
			// The codec of pgx holds the element type it was made with, which may have been replaced since.
			element := codec.ElementType
			if held, ok := m.TypeForOID(element.OID); ok {
				element = held
			}
			m.RegisterType(&pgtype.Type{Name: known.Name, OID: known.OID, Codec: newArrayCodec(exchange, element, element.OID)})
		}
	}
}

func (c *arrayCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	if _, ok := value.(anyArray); ok {
		return arrayPlan{c, m, format}
	}
	return c.Codec.PlanEncode(m, oid, format, value)
}

func (c *arrayCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	if _, ok := target.(arrayTarget); ok {
		c.exchange.learn(m, c.element)
		return arrayPlan{c, m, format}
	}
	return c.Codec.PlanScan(m, oid, format, target)
}

type arrayPlan struct {
	codec  *arrayCodec
	m      *pgtype.Map
	format int16
}

func (p arrayPlan) Encode(value any, to []byte) ([]byte, error) {
	encoder := &arrayEncoder{
		elementEncoder: elementEncoder{m: p.m, oid: p.codec.element.OID, format: p.format, wrapped: wrappedElements(p.codec.element)},
		base:           p.codec.base,
		name:           p.codec.element.Name,
		nulls:          p.codec.exchange.nulls.Load(),
	}
	return value.(anyArray).appendArray(encoder, to)
}

func (p arrayPlan) Scan(raw []byte, target any) error {
	if raw == nil {
		return target.(arrayTarget).receiveArray(nil, nil)
	}
	count, err := sentDimensions(p.format, raw)
	if err != nil {
		return err
	}
	return target.(arrayTarget).receiveArray(&receivedArray{
		raw:      bytes.Clone(raw),
		format:   p.format,
		count:    count,
		element:  p.codec.element,
		base:     p.codec.base,
		exchange: p.codec.exchange,
		carried:  givenSettings(&p.codec.exchange.given),
	}, p.m)
}

// arrayTextPlan writes an array as text where the type map has no codec of its type: the simple protocol
// has no parameter type to plan by. The plan after it, of a value that is a text, writes what this gives it.
type arrayTextPlan struct {
	m        *pgtype.Map
	exchange *arrayExchange
	next     pgtype.EncodePlan
}

func (p *arrayTextPlan) SetNext(next pgtype.EncodePlan) { p.next = next }
func (p *arrayTextPlan) Encode(value any, to []byte) ([]byte, error) {
	encoder := &arrayEncoder{
		elementEncoder: elementEncoder{m: p.m, format: pgtype.TextFormatCode},
		nulls:          p.exchange.nulls.Load(),
	}
	text, err := value.(anyArray).appendArray(encoder, nil)
	if err != nil {
		return nil, err
	}
	return p.next.Encode(arrayAsText{string(text)}, to)
}

type arrayAsText struct{ text string }

func (t arrayAsText) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: t.text, Valid: true}, nil
}

// arrayArgument is an array sent under settings, which the type map of a pool's connection may lack.
type arrayArgument struct {
	anyArray
	nulls bool
}

func (a arrayArgument) appendArray(encoder *arrayEncoder, to []byte) ([]byte, error) {
	encoder.nulls = a.nulls
	return a.anyArray.appendArray(encoder, to)
}

// ArrayArgument is an array as a query's argument, sent under the settings. A nil, which a choice of arrays
// holds where it is given none, fails as it is sent. It is for generated code.
func ArrayArgument(settings Settings, value any) any {
	switch value := value.(type) {
	case nil:
		return missingArray{}
	case anyArray:
		return arrayArgument{value, ArrayNullsArgument(settings) == 1}
	}
	return value
}

// NullableArrayArgument is ArrayArgument for an array that may be NULL.
func NullableArrayArgument(settings Settings, value nullWrapperValue) any {
	if !value.SQLValid() {
		return nil
	}
	return ArrayArgument(settings, value.SQLUnderlying())
}

type missingArray struct{}

func (missingArray) Value() (driver.Value, error) {
	return nil, errors.New("pgsid: a parameter that takes arrays of several numbers of dimensions is given none; NULL is given as a Null that is not valid")
}

// receivedArray is an array the server sent, of which the parts are made when first needed.
type receivedArray struct {
	raw    []byte
	format int16
	// The number of dimensions, 0 where it is empty.
	count    int
	element  *pgtype.Type
	base     uint32
	exchange *arrayExchange
	carried  carriedSettings
}

// arrayTarget is where an array the server sent is read into, nil for NULL. The type map is the caller's
// to read elements through at once, and is not kept.
type arrayTarget interface {
	receiveArray(received *receivedArray, m *pgtype.Map) error
}

// receiveInto keeps what the server sent, of which nothing is read but the number of dimensions, except of
// text the session's settings may give a form that is not read here: its elements are read at once.
func (a *array[T]) receiveInto(received *receivedArray, m *pgtype.Map, declared int) error {
	element := elementOf[T]()
	if received == nil {
		return fmt.Errorf("cannot scan NULL into pgsid.Array%d of %s", declared, reflect.TypeFor[T]())
	}
	if received.count > 0 && received.count != declared {
		return &ArrayDimensionError{Allowed: []int{declared}, Actual: received.count}
	}
	held := &heldArray[T]{received: received, count: received.count}
	if element.kind != noText {
		held.text = &arrayText{kind: receivedKind(received.base, element), encoding: received.carried.encoding}
	}
	if received.format == pgtype.TextFormatCode && received.inSession(element) {
		held.once.Do(func() { held.parts, held.failure = readArray[T](received, m) })
		if held.failure != nil {
			return held.failure
		}
	}
	a.held = held
	return nil
}

func receivedKind(base uint32, element ElementType) textKind {
	switch base {
	case pgtype.TextOID:
		return plainText
	case pgtype.VarcharOID:
		return varcharText
	case pgtype.BPCharOID:
		return bpcharText
	case pgtype.NameOID:
		return nameText
	}
	if element.domain {
		return element.kind
	}
	return unknownText
}

// inSession is whether a setting of the session changes the text the server writes for an element.
func (r *receivedArray) inSession(element ElementType) bool {
	switch r.base {
	case pgtype.DateOID, pgtype.TimestampOID, pgtype.TimestamptzOID, pgtype.IntervalOID, moneyOID:
		return true
	}
	return element.session
}

// readParts reads the elements through the exchange's own type map, one array at a time.
func readParts[T any](received *receivedArray) (arrayParts[T], error) {
	received.exchange.mu.Lock()
	defer received.exchange.mu.Unlock()
	return readArray[T](received, received.exchange.types.Load())
}

// sentDimensions is the number of dimensions of an array the server sent, 0 for an empty one.
func sentDimensions(format int16, raw []byte) (int, error) {
	if format == pgtype.BinaryFormatCode {
		if len(raw) < 12 || int32(binary.BigEndian.Uint32(raw)) < 0 {
			return 0, errors.New("pgsid: the server sent an array whose header is cut short")
		}
		return int(binary.BigEndian.Uint32(raw)), nil
	}
	text := raw
	if len(text) > 0 && text[0] == '[' {
		text = text[bytes.IndexByte(text, '=')+1:]
	}
	count := 0
	for count < len(text) && text[count] == '{' {
		count++
	}
	if count == 0 {
		return 0, malformed("array", raw)
	}
	if count == 1 && len(text) > 1 && text[1] == '}' {
		return 0, nil
	}
	return count, nil
}

// wrappedElements is whether the elements are exchanged in their null wrappers: the generated code's codec
// of a json type exchanges other Go types so.
func wrappedElements(element *pgtype.Type) bool {
	_, wraps := element.Codec.(interface{ Unwrap() pgtype.Codec })
	return wraps
}

func readArray[T any](received *receivedArray, m *pgtype.Map) (arrayParts[T], error) {
	settle := elementOf[T]().settle
	wrapped := wrappedElements(received.element)
	planned := func() any {
		if wrapped {
			return new(Null[T])
		}
		return new(T)
	}
	plan := m.PlanScan(received.element.OID, received.format, planned())
	read := func(raw []byte) (Null[T], error) {
		value := Null[T]{Valid: true}
		target := any(&value.V)
		if wrapped {
			target = &value
		}
		if err := plan.Scan(raw, target); err != nil {
			return value, err
		}
		if settle != nil && value.Valid {
			settle(&value.V)
		}
		return value, nil
	}
	if received.format == pgtype.TextFormatCode {
		return readArrayText(received, read)
	}
	return readArrayBytes(received.raw, read)
}

func readArrayText[T any](received *receivedArray, read func(raw []byte) (Null[T], error)) (arrayParts[T], error) {
	var parts arrayParts[T]
	plan := checkruntime.PrepareArrayText(checkruntime.MakeTextValue(string(received.raw)), received.base == pgtype.BoxOID, 1)
	for index := 0; checkruntime.ArrayTextHasEvent(&plan, checkruntime.MakeInt4Value(index)); index++ {
		var value Null[T]
		switch item := checkruntime.ArrayTextEventAt(&plan, checkruntime.MakeInt4Value(index)); item.Kind {
		case checkruntime.TextValueNull:
		case checkruntime.TextValueValue:
			var err error
			if value, err = read([]byte(item.Value)); err != nil {
				return parts, err
			}
		case checkruntime.TextValueError:
			return parts, refusal(item.Error)
		default:
			return parts, errors.New("its text is not read here")
		}
		parts.elements = append(parts.elements, value)
	}
	if plan.State != 1 {
		return parts, errors.New("its text is not read here")
	}
	if len(parts.elements) > 0 {
		for _, dimension := range plan.Dimensions {
			parts.dimensions = append(parts.dimensions, ArrayDimension{int32(dimension.Lower), int32(dimension.Length)})
		}
	}
	return parts, nil
}

// The binary format is the dimension count, a NULL flag and the element type, each dimension's length and
// lower bound, then each element's length and bytes, -1 for NULL.
func readArrayBytes[T any](raw []byte, read func(raw []byte) (Null[T], error)) (arrayParts[T], error) {
	var parts arrayParts[T]
	count := int(int32(binary.BigEndian.Uint32(raw)))
	raw = raw[12:]
	if len(raw)/8 < count {
		return parts, errors.New("its dimensions are cut short")
	}
	total := boolIndex(count > 0)
	for range count {
		length, lower := int32(binary.BigEndian.Uint32(raw)), int32(binary.BigEndian.Uint32(raw[4:]))
		raw = raw[8:]
		// Each element has a length of four bytes.
		if length < 0 || int64(total)*int64(length) > int64(len(raw)/4) {
			return parts, errors.New("it has fewer elements than its dimensions say")
		}
		total *= int(length)
		parts.dimensions = append(parts.dimensions, ArrayDimension{lower, length})
	}
	if total == 0 {
		parts.dimensions = nil
	}
	parts.elements = make([]Null[T], total)
	for index := range parts.elements {
		if len(raw) < 4 {
			return parts, errors.New("its elements are cut short")
		}
		length := int32(binary.BigEndian.Uint32(raw))
		raw = raw[4:]
		if length == -1 {
			continue
		}
		if length < 0 || int(length) > len(raw) {
			return parts, errors.New("an element is cut short")
		}
		var err error
		if parts.elements[index], err = read(raw[:length:length]); err != nil {
			return parts, err
		}
		raw = raw[length:]
	}
	if len(raw) > 0 {
		return parts, errors.New("bytes follow its elements")
	}
	return parts, nil
}

// arrayEncoder writes one array in a format. The type of its elements is not known where the simple
// protocol sends it.
type arrayEncoder struct {
	elementEncoder
	base uint32
	name string
	// Whether the server reads NULL in the text as a NULL element.
	nulls bool
}

func (e *arrayEncoder) nullsRead(hasNull bool) error {
	if !hasNull || e.nulls {
		return nil
	}
	return ErrArrayNulls
}

// appendArray writes the array: what the server sent, where it is of the same element type and format and
// is read alike by every session, or its parts.
func (a array[T]) appendArray(encoder *arrayEncoder, to []byte) ([]byte, error) {
	held := a.state()
	element := elementOf[T]()
	text := encoder.format == pgtype.TextFormatCode
	separator := element.separator()
	if encoder.base != 0 {
		separator = ElementType{semicolons: encoder.base == pgtype.BoxOID}.separator()
	}
	if sent := held.received; sent != nil && sent.format == encoder.format && (encoder.oid == 0 || sent.element.OID == encoder.oid) && !(text && sent.inSession(element)) {
		if text {
			if err := encoder.nullsRead(textHasNull(sent.raw, separator)); err != nil {
				return nil, err
			}
		}
		return append(to, sent.raw...), nil
	}
	parts := held.whole()
	hasNull := slices.ContainsFunc(parts.elements, func(element Null[T]) bool { return !element.Valid })
	if text {
		if err := encoder.nullsRead(hasNull); err != nil {
			return nil, err
		}
		return parts.written(to, separator, func(to []byte, value T) ([]byte, error) {
			text, err := encoder.append(Null[T]{V: value, Valid: true}, value, []byte{})
			if err != nil {
				return nil, err
			}
			return quotedItem(to, string(text)), nil
		})
	}
	to = binary.BigEndian.AppendUint32(to, uint32(len(parts.dimensions)))
	to = binary.BigEndian.AppendUint32(to, uint32(boolIndex(hasNull)))
	to = binary.BigEndian.AppendUint32(to, encoder.oid)
	for _, dimension := range parts.dimensions {
		to = binary.BigEndian.AppendUint32(to, uint32(dimension.length))
		to = binary.BigEndian.AppendUint32(to, uint32(dimension.lower))
	}
	for _, element := range parts.elements {
		start := len(to)
		to = binary.BigEndian.AppendUint32(to, 1<<32-1)
		if !element.Valid {
			continue
		}
		var err error
		if to, err = encoder.append(element, element.V, to); err != nil {
			return nil, err
		}
		binary.BigEndian.PutUint32(to[start:], uint32(len(to)-start-4))
	}
	return to, nil
}

// textHasNull is whether the server's text of an array has a NULL element, which alone it writes as NULL
// without quotes.
func textHasNull(raw []byte, separator byte) bool {
	quoted := false
	for index := 0; index < len(raw); index++ {
		switch {
		case raw[index] == '\\':
			index++
		case raw[index] == '"':
			quoted = !quoted
		case !quoted && (raw[index] == separator || raw[index] == '{') && bytes.HasPrefix(raw[index+1:], []byte("NULL")):
			if end := index + 5; end < len(raw) && (raw[end] == separator || raw[end] == '}') {
				return true
			}
		}
	}
	return false
}

// elementEncoder writes elements in a format, by the plan of their Go type, made once for those of one.
type elementEncoder struct {
	m      *pgtype.Map
	oid    uint32
	format int16
	// Whether the elements are written in their null wrappers.
	wrapped bool
	planned reflect.Type
	plan    pgtype.EncodePlan
}

func (e *arrayEncoder) append(wrapper, value any, to []byte) ([]byte, error) {
	if nilValue(value) {
		return nil, errors.New("pgsid: an element of an array that is a value cannot be nil")
	}
	if e.wrapped {
		value = wrapper
	}
	if kind := reflect.TypeOf(value); kind != e.planned {
		e.planned, e.plan = kind, e.m.PlanEncode(e.oid, e.format, value)
	}
	failure := fmt.Errorf("pgsid: a %T is not sent as an element of an array of %s in this format", value, e.name)
	if e.plan != nil {
		written, err := e.plan.Encode(value, to)
		if err == nil && written != nil {
			return written, nil
		}
		if err != nil {
			failure = err
		}
	}
	if e.format == pgtype.TextFormatCode {
		return nil, failure
	}
	// COPY sends a value that has a text alone as the type's own value of that text, as pgx does with one
	// that is no array. Given the whole array to do that with, pgx would drop its lower bounds.
	text, err := e.m.Encode(e.oid, pgtype.TextFormatCode, value, []byte{})
	if err != nil {
		return nil, failure
	}
	var own any
	if err := e.m.Scan(e.oid, pgtype.TextFormatCode, text, &own); err != nil {
		return nil, failure
	}
	if written, err := e.m.Encode(e.oid, pgtype.BinaryFormatCode, own, to); err == nil && written != nil {
		return written, nil
	}
	return nil, failure
}

// nilValue is whether pgx would send a value as NULL. One that says it is never NULL, such as a multirange
// of no ranges, is a value.
func nilValue(value any) bool {
	if kept, ok := value.(interface{ IsNull() bool }); ok {
		return kept.IsNull()
	}
	native := reflect.ValueOf(value)
	switch native.Kind() {
	case reflect.Invalid:
		return true
	case reflect.Pointer, reflect.Slice, reflect.Map, reflect.Interface:
		return native.IsNil()
	}
	return false
}

// ArrayColumn is what the reading of an array knows of its column: the names an error has, with the
// setting that declares the numbers of dimensions, and an array of text's collation, the zero one where it
// is not known. It is for generated code, as are ArrayTarget and ArrayChoiceTarget.
type ArrayColumn struct {
	Query, Column, Setting string
	Collation              Collation
}

// ArrayTarget reads an array column into an array, or into a null wrapper of one.
func ArrayTarget(target any, column ArrayColumn) any {
	return &arrayColumnTarget{target: target, column: column}
}

type arrayColumnTarget struct {
	target any
	column ArrayColumn
}

func (t *arrayColumnTarget) receiveArray(received *receivedArray, m *pgtype.Map) error {
	target := t.target
	if nullable, ok := target.(nullWrapperTarget); ok {
		nullable.SetSQLValid(received != nil)
		if received == nil {
			return nil
		}
		target = nullable.SQLTarget()
	}
	if received == nil {
		return fmt.Errorf("%s.%s: SQL NULL array is not allowed", t.column.Query, t.column.Column)
	}
	own, ok := target.(arrayTarget)
	if !ok {
		return fmt.Errorf("%s.%s: a %T holds no array", t.column.Query, t.column.Column, target)
	}
	if err := own.receiveArray(received, m); err != nil {
		var dimensions *ArrayDimensionError
		if errors.As(err, &dimensions) {
			dimensions.Query, dimensions.Column, dimensions.Setting = t.column.Query, t.column.Column, t.column.Setting
		}
		return err
	}
	if t.column.Collation.parts.Name != "" {
		CarryCollation(target, t.column.Collation)
	}
	return nil
}

// ArrayChoiceTarget reads an array column declared to have one of several numbers of dimensions into the
// interface its arrays share, given an empty array of each, that of the fewest first. An empty array is
// read as one of the fewest.
func ArrayChoiceTarget[U any](target any, column ArrayColumn, members ...U) any {
	if nullable, ok := target.(*Null[U]); ok {
		return &arrayColumnTarget{target: &nullableChoice[U]{arrayChoice[U]{&nullable.V, members}, nullable}, column: column}
	}
	return &arrayColumnTarget{target: &arrayChoice[U]{target.(*U), members}, column: column}
}

type arrayChoice[U any] struct {
	target  *U
	members []U
}

type nullableChoice[U any] struct {
	arrayChoice[U]
	nullable *Null[U]
}

func (c *nullableChoice[U]) SQLTarget() any         { return &c.arrayChoice }
func (c *nullableChoice[U]) SetSQLValid(valid bool) { c.nullable.SetSQLValid(valid) }

func (c *arrayChoice[U]) receiveArray(received *receivedArray, m *pgtype.Map) error {
	allowed := make([]int, len(c.members))
	for index, member := range c.members {
		choice := any(member).(interface {
			declared() int
			receivedAs(received *receivedArray, m *pgtype.Map) (any, error)
		})
		allowed[index] = choice.declared()
		if received.count == 0 || received.count == allowed[index] {
			chosen, err := choice.receivedAs(received, m)
			if err == nil {
				*c.target = chosen.(U)
			}
			return err
		}
	}
	return &ArrayDimensionError{Allowed: allowed, Actual: received.count}
}

func (c *arrayChoice[U]) carryCollation(collation Collation) { CarryCollation(*c.target, collation) }

// collationTarget is an array just read, which takes its column's collation.
type collationTarget interface{ carryCollation(Collation) }

func (a array[T]) carryCollation(collation Collation) {
	if a.held == nil || a.held.text == nil || a.held.text.collation.Valid {
		return
	}
	if collation.IsDefault() && a.held.received != nil {
		// The default collation has the parts the settings of the connection gave.
		collation = a.held.received.carried.defaultCollation()
	}
	a.held.text.collation = Null[Collation]{V: collation, Valid: true}
}

func (c carriedSettings) defaultCollation() Collation {
	if c.collation.IsDefault() {
		return c.collation
	}
	return CollationDefault()
}

// CarryCollation gives an array of text just read the collation of what it was read from. It is for
// generated code, as is SettleCollations.
func CarryCollation(target any, collation Collation) {
	if nullable, ok := target.(nullWrapperTarget); ok {
		target = nullable.SQLTarget()
	}
	if target, ok := target.(collationTarget); ok {
		target.carryCollation(collation)
	}
}

// SettleCollations gives the arrays of text within a value just read the collations the types of its
// composites declare.
func SettleCollations(target any) {
	if nullable, ok := target.(nullWrapperTarget); ok {
		target = nullable.SQLTarget()
	}
	var element ElementType
	switch target := target.(type) {
	case declaredElement:
		element = target.Array_element()
	case ownElement:
		element = target.arrayElement()
	default:
		return
	}
	if element.settle != nil {
		element.settle(target)
	}
}

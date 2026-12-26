package pgsid

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
)

// rangeCodec exchanges the ranges of this package, or the multiranges, as the server's own form of them, and
// any other Go type as the codec of pgx it holds does.
type rangeCodec struct {
	pgtype.Codec
	// The type's name, by which a range of another type over the same subtype is told apart.
	name     string
	subtype  *pgtype.Type
	exchange *containerExchange
}

// RangeCodec is the codec of a range type for a type map, given the names of its schema and the type, and the
// type of its bounds. It is for generated code, as is MultirangeCodec, which is given the range type.
func RangeCodec(m *pgtype.Map, schema, name string, subtype *pgtype.Type) pgtype.Codec {
	return newRangeCodec(containersOf(m), printedTypeName(schema, name), subtype)
}
func MultirangeCodec(m *pgtype.Map, schema, name string, rangeType *pgtype.Type) pgtype.Codec {
	return newMultirangeCodec(containersOf(m), printedTypeName(schema, name), rangeType)
}

var plainName = regexp.MustCompile(`^[a-z_][a-z0-9_$]*$`)

// printedTypeName is the name generated code gives a range type or a composite type, with its schema's but for one of pg_catalog.
func printedTypeName(schema, name string) string {
	if schema == "pg_catalog" {
		return name
	}
	return quotedTypeName(schema) + "." + quotedTypeName(name)
}

func quotedTypeName(name string) string {
	if plainName.MatchString(name) {
		return name
	}
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func newRangeCodec(exchange *containerExchange, name string, subtype *pgtype.Type) *rangeCodec {
	return &rangeCodec{&pgtype.RangeCodec{ElementType: subtype}, name, subtype, exchange}
}
func newMultirangeCodec(exchange *containerExchange, name string, rangeType *pgtype.Type) pgtype.Codec {
	plain := &pgtype.MultirangeCodec{ElementType: rangeType}
	held, ok := rangeType.Codec.(*rangeCodec)
	if !ok {
		return plain
	}
	return &rangeCodec{plain, name, held.subtype, exchange}
}

// PostgreSQL's own range types, each with its subtype and its multirange type.
var rangeOIDs = [][3]uint32{
	{pgtype.Int4rangeOID, pgtype.Int4OID, pgtype.Int4multirangeOID},
	{pgtype.Int8rangeOID, pgtype.Int8OID, pgtype.Int8multirangeOID},
	{pgtype.NumrangeOID, pgtype.NumericOID, pgtype.NummultirangeOID},
	{pgtype.DaterangeOID, pgtype.DateOID, pgtype.DatemultirangeOID},
	{pgtype.TsrangeOID, pgtype.TimestampOID, pgtype.TsmultirangeOID},
	{pgtype.TstzrangeOID, pgtype.TimestamptzOID, pgtype.TstzmultirangeOID},
}

func registerRanges(m *pgtype.Map, exchange *containerExchange) {
	for _, oids := range rangeOIDs {
		known, ok := m.TypeForOID(oids[0])
		subtype, held := m.TypeForOID(oids[1])
		if !ok || !held {
			continue
		}
		if _, plain := known.Codec.(*pgtype.RangeCodec); plain {
			known = &pgtype.Type{Name: known.Name, OID: known.OID, Codec: newRangeCodec(exchange, known.Name, subtype)}
			m.RegisterType(known)
		}
		if multirange, ok := m.TypeForOID(oids[2]); ok {
			if _, plain := multirange.Codec.(*pgtype.MultirangeCodec); plain {
				m.RegisterType(&pgtype.Type{Name: multirange.Name, OID: multirange.OID, Codec: newMultirangeCodec(exchange, multirange.Name, known)})
			}
		}
	}
}

func (c *rangeCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	if _, ok := value.(sentRange); ok {
		return rangePlan{c, m, format}
	}
	return c.Codec.PlanEncode(m, oid, format, value)
}

func (c *rangeCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	if _, ok := target.(rangeTarget); ok {
		c.exchange.learn(m, c.subtype)
		return rangePlan{c, m, format}
	}
	return c.Codec.PlanScan(m, oid, format, target)
}

type rangePlan struct {
	codec  *rangeCodec
	m      *pgtype.Map
	format int16
}

func (p rangePlan) Encode(value any, to []byte) ([]byte, error) {
	if value.(sentRange).rangeName() != p.codec.name {
		return nil, fmt.Errorf("pgsid: a %T is not sent as %s", value, p.codec.name)
	}
	encoder := encoderOf(p.m, p.codec.subtype, p.format, "a bound of a range")
	return value.(sentRange).appendRange(&encoder, to)
}

func (p rangePlan) Scan(raw []byte, target any) error {
	if raw == nil {
		return fmt.Errorf("cannot scan NULL into %T", target)
	}
	if target.(rangeTarget).rangeName() != p.codec.name {
		return fmt.Errorf("pgsid: %s is not read into %T", p.codec.name, target)
	}
	if len(raw) == 0 {
		return fmt.Errorf("pgsid: the server sent %s of no bytes", p.codec.name)
	}
	return target.(rangeTarget).receiveRange(&receivedRange{
		raw:      bytes.Clone(raw),
		format:   p.format,
		subtype:  p.codec.subtype,
		exchange: p.codec.exchange,
	}, givenSettings(&p.codec.exchange.given), p.m)
}

// receivedRange is a range or a multirange the server sent, of which the bounds are made when first needed.
type receivedRange struct {
	raw      []byte
	format   int16
	subtype  *pgtype.Type
	exchange *containerExchange
}

// part is a range of a multirange.
func (r *receivedRange) part(raw []byte) *receivedRange {
	part := *r
	part.raw = raw
	return &part
}

// rangeTarget is where a range or a multirange the server sent is read into. The type map is the caller's to
// read bounds through at once, and is not kept.
type rangeTarget interface {
	rangeName() string
	receiveRange(received *receivedRange, carried carriedSettings, m *pgtype.Map) error
}

// sentRange is a range or a multirange of any type.
type sentRange interface {
	String() string
	rangeName() string
	appendRange(encoder *elementEncoder, to []byte) ([]byte, error)
}

func (Range[B, M]) rangeName() string               { return checkedParts[B, M]().Name }
func (Multirange[B, M]) rangeName() string          { return checkedParts[B, M]().Multirange }
func (UncheckedRange[B, M]) rangeName() string      { return uncheckedParts[B, M]().Name }
func (UncheckedMultirange[B, M]) rangeName() string { return uncheckedParts[B, M]().Multirange }

func (r *Range[B, M]) receiveRange(received *receivedRange, carried carriedSettings, m *pgtype.Map) (err error) {
	r.rangeOf, err = receivedRangeOf[B](checkedParts[B, M]().kind(), carried, received, m)
	return err
}
func (r *UncheckedRange[B, M]) receiveRange(received *receivedRange, carried carriedSettings, m *pgtype.Map) (err error) {
	r.rangeOf, err = receivedRangeOf[B](uncheckedParts[B, M]().kind(), carried, received, m)
	return err
}
func (r *Multirange[B, M]) receiveRange(received *receivedRange, carried carriedSettings, m *pgtype.Map) (err error) {
	r.multirangeOf, err = receivedMultirangeOf[B](checkedParts[B, M]().kind(), carried, received, m)
	return err
}
func (r *UncheckedMultirange[B, M]) receiveRange(received *receivedRange, carried carriedSettings, m *pgtype.Map) (err error) {
	r.multirangeOf, err = receivedMultirangeOf[B](uncheckedParts[B, M]().kind(), carried, received, m)
	return err
}

// inSession is whether a session's settings give the text of the bounds a form that is not read here.
func (r *receivedRange) inSession(element elementType) bool {
	return r.format == pgtype.TextFormatCode && element.session
}

// receivedRangeOf keeps what the server sent, of which nothing is read but whether it is the empty range,
// except of text the session's settings may give another form, and where a bound may be a value its type does
// not hold: its bounds are read at once.
func receivedRangeOf[B any](kind *rangeKind, carried carriedSettings, received *receivedRange, m *pgtype.Map) (rangeOf[B], error) {
	empty := string([]byte{rangeEmpty})
	if received.format == pgtype.TextFormatCode {
		empty = "empty"
	}
	if string(received.raw) == empty {
		return rangeOf[B]{}, nil
	}
	held := &heldRange[B]{kind: kind, carried: carried, received: received}
	if element := elementOf[B](); element.partial || received.inSession(element) {
		held.once.Do(func() { held.lower, held.upper, held.failure = readRange[B](received, m) })
		if held.failure != nil {
			return rangeOf[B]{}, held.failure
		}
	}
	return rangeOf[B]{held: held}, nil
}

func receivedMultirangeOf[B any](kind *rangeKind, carried carriedSettings, received *receivedRange, m *pgtype.Map) (multirangeOf[B], error) {
	empty := "\x00\x00\x00\x00"
	if received.format == pgtype.TextFormatCode {
		empty = "{}"
	}
	if string(received.raw) == empty {
		return multirangeOf[B]{}, nil
	}
	held := &heldMultirange[B]{kind: kind, carried: carried, received: received}
	if element := elementOf[B](); element.partial || received.inSession(element) {
		held.once.Do(func() { held.ranges, held.failure = readMultirange[B](kind, carried, received, m) })
		if held.failure != nil {
			return multirangeOf[B]{}, held.failure
		}
	}
	return multirangeOf[B]{held: held}, nil
}

// The bits of a range's flags in the binary format.
const (
	rangeEmpty          = 0x01
	rangeLowerInclusive = 0x02
	rangeUpperInclusive = 0x04
	rangeLowerUnbounded = 0x08
	rangeUpperUnbounded = 0x10
)

// The binary format is the flags, then each present bound's length and bytes.
func readRange[B any](received *receivedRange, m *pgtype.Map) (lower, upper Bound[B], err error) {
	read := elementReader[B](m, received.subtype, received.format)
	bound := func(raw []byte, inclusive bool) (Bound[B], error) {
		value, err := read(raw)
		if err == nil && !value.Valid {
			err = errors.New("a bound is NULL")
		}
		return Bound[B]{value.V, true, inclusive}, err
	}
	if received.format == pgtype.TextFormatCode {
		empty, first, second, err := rangeTextBounds(checkruntime.MakeTextValue(string(received.raw)))
		if err == nil && empty {
			err = errors.New("the server does not write the empty range so")
		}
		if err == nil && first.present {
			lower, err = bound([]byte(first.value), first.inclusive)
		}
		if err == nil && second.present {
			upper, err = bound([]byte(second.value), second.inclusive)
		}
		return lower, upper, err
	}
	flags, raw := received.raw[0], received.raw[1:]
	if flags&rangeEmpty != 0 {
		return lower, upper, errors.New("it is empty and has bounds")
	}
	for _, end := range []struct {
		bound                *Bound[B]
		unbounded, inclusive byte
	}{{&lower, rangeLowerUnbounded, rangeLowerInclusive}, {&upper, rangeUpperUnbounded, rangeUpperInclusive}} {
		if flags&end.unbounded != 0 {
			continue
		}
		var part []byte
		if part, raw, err = sentPart(raw, "a bound"); err != nil {
			return lower, upper, err
		}
		if *end.bound, err = bound(part, flags&end.inclusive != 0); err != nil {
			return lower, upper, err
		}
	}
	if len(raw) > 0 {
		return lower, upper, errors.New("bytes follow its bounds")
	}
	return lower, upper, nil
}

// sentPart is the bytes of a part that come after their length, and the rest.
func sentPart(raw []byte, name string) (part, rest []byte, err error) {
	if len(raw) < 4 {
		return nil, nil, errors.New(name + " is absent")
	}
	length := int32(binary.BigEndian.Uint32(raw))
	raw = raw[4:]
	if length < 0 || int(length) > len(raw) {
		return nil, nil, errors.New(name + " is cut short")
	}
	return raw[:length:length], raw[length:], nil
}

// The binary format is the number of ranges, then each one's length and bytes. The type map is read through
// where the bounds are read at once.
func readMultirange[B any](kind *rangeKind, carried carriedSettings, received *receivedRange, m *pgtype.Map) ([]rangeOf[B], error) {
	if received.format == pgtype.TextFormatCode {
		return parsedRanges(checkruntime.MakeTextValue(string(received.raw)), func(text string) (rangeOf[B], error) {
			return receivedRangeOf[B](kind, carried, received.part([]byte(text)), m)
		})
	}
	raw := received.raw
	if len(raw) < 4 {
		return nil, errors.New("its header is cut short")
	}
	count := int32(binary.BigEndian.Uint32(raw))
	raw = raw[4:]
	// Each range has a length of four bytes.
	if count < 0 || int64(count) > int64(len(raw)/4) {
		return nil, errors.New("it has fewer ranges than it says")
	}
	ranges := make([]rangeOf[B], count)
	for index := range ranges {
		var part []byte
		var err error
		if part, raw, err = sentPart(raw, "a range"); err != nil {
			return nil, err
		}
		if ranges[index], err = receivedRangeOf[B](kind, carried, received.part(part), m); err != nil {
			return nil, err
		}
	}
	if len(raw) > 0 {
		return nil, errors.New("bytes follow its ranges")
	}
	return ranges, nil
}

// resent is whether what the server sent is sent again as it came: to the same subtype, in the same format,
// where every session reads it alike.
func (r *receivedRange) resent(encoder *elementEncoder, element elementType) bool {
	return r != nil && r.format == encoder.format && (encoder.oid == 0 || r.subtype.OID == encoder.oid) && !r.inSession(element)
}

// appendRange writes the range: what the server sent, or its bounds.
func (r rangeOf[B]) appendRange(encoder *elementEncoder, to []byte) ([]byte, error) {
	text := encoder.format == pgtype.TextFormatCode
	switch {
	case r.held == nil && text:
		return append(to, "empty"...), nil
	case r.held == nil:
		return append(to, rangeEmpty), nil
	case r.held.received.resent(encoder, elementOf[B]()):
		return append(to, r.held.received.raw...), nil
	}
	lower, upper := r.held.bounds()
	if text {
		var failure error
		written := writtenRange(lower, upper, func(value B) string {
			text, err := encoder.append(Null[B]{V: value, Valid: true}, value, []byte{})
			if err != nil {
				failure = err
			}
			return quotedPart(string(text), "[]")
		})
		return append(to, written...), failure
	}
	start := len(to)
	to = append(to, 0)
	for _, end := range []struct {
		bound                Bound[B]
		unbounded, inclusive byte
	}{{lower, rangeLowerUnbounded, rangeLowerInclusive}, {upper, rangeUpperUnbounded, rangeUpperInclusive}} {
		if !end.bound.present {
			to[start] |= end.unbounded
			continue
		}
		if end.bound.inclusive {
			to[start] |= end.inclusive
		}
		var err error
		if to, err = sizedPart(to, func(to []byte) ([]byte, error) {
			return encoder.append(Null[B]{V: end.bound.value, Valid: true}, end.bound.value, to)
		}); err != nil {
			return nil, err
		}
	}
	return to, nil
}

// sizedPart writes a part after its length.
func sizedPart(to []byte, write func(to []byte) ([]byte, error)) ([]byte, error) {
	start := len(to)
	to, err := write(binary.BigEndian.AppendUint32(to, 0))
	if err != nil {
		return nil, err
	}
	binary.BigEndian.PutUint32(to[start:], uint32(len(to)-start-4))
	return to, nil
}

func (m multirangeOf[B]) appendRange(encoder *elementEncoder, to []byte) ([]byte, error) {
	text := encoder.format == pgtype.TextFormatCode
	if m.held != nil && m.held.received.resent(encoder, elementOf[B]()) {
		return append(to, m.held.received.raw...), nil
	}
	ranges := m.list()
	if !text {
		to = binary.BigEndian.AppendUint32(to, uint32(len(ranges)))
	} else {
		to = append(to, '{')
	}
	for index, item := range ranges {
		var err error
		if !text {
			to, err = sizedPart(to, func(to []byte) ([]byte, error) { return item.appendRange(encoder, to) })
		} else {
			if index > 0 {
				to = append(to, ',')
			}
			to, err = item.appendRange(encoder, to)
		}
		if err != nil {
			return nil, err
		}
	}
	if text {
		to = append(to, '}')
	}
	return to, nil
}

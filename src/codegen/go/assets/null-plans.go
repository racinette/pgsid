package pgsidpgx

import (
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	"reflect"
)

type nullableTarget interface {
	SQLTarget() any
	SetSQLValid(bool)
}
type nullableValue interface {
	SQLValue() any
	SQLValid() bool
	SQLUnderlying() any
}

// A wrapper's value as pgx is to send it: nil for NULL, and a failure for a nil it holds as a
// value, which pgx would send as NULL. A nil of a type that says it is never NULL, such as a
// multirange of no ranges, is a value, sent through a pointer so that pgx reads it as one.
func nullValue(value nullableValue) any {
	if !value.SQLValid() {
		return nil
	}
	v := value.SQLValue()
	rv := reflect.ValueOf(v)
	if !rv.IsValid() {
		return invalidNullValue{}
	}
	switch rv.Kind() {
	case reflect.Ptr, reflect.Slice, reflect.Map, reflect.Interface:
		if !rv.IsNil() {
			return v
		}
		if kept, ok := v.(interface{ IsNull() bool }); ok && !kept.IsNull() {
			pointer := reflect.New(rv.Type())
			pointer.Elem().Set(rv)
			return pointer.Interface()
		}
		return invalidNullValue{}
	}
	return v
}

type invalidNullValue struct{}

func (invalidNullValue) Value() (driver.Value, error) {
	return nil, fmt.Errorf("a valid SQL value cannot be nil")
}

// Whether a value is one the pgsid module reads and writes itself, whatever the type's codec.
func ownValue(value any) bool {
	_, own := value.(pgsid.EncodedValue)
	return own
}

// Reads and writes the null wrappers and the values of the pgsid module through a type map, once.
func registerNulls(m *pgtype.Map) {
	typ, _ := m.TypeForOID(pgtype.JSONOID)
	if _, ok := typ.Codec.(*nullableJSONCodec); ok {
		return
	}
	pgsid.RegisterCodecs(m)
	m.TryWrapScanPlanFuncs = append([]pgtype.TryWrapScanPlanFunc{tryNullScan}, m.TryWrapScanPlanFuncs...)
	m.TryWrapEncodePlanFuncs = append([]pgtype.TryWrapEncodePlanFunc{tryNullEncode}, m.TryWrapEncodePlanFuncs...)
	for _, oid := range []uint32{pgtype.JSONOID, pgtype.JSONBOID} {
		typ, _ := m.TypeForOID(oid)
		m.RegisterType(&pgtype.Type{OID: typ.OID, Name: typ.Name, Codec: &nullableJSONCodec{Codec: typ.Codec}})
	}
}

type nullScanPlan struct{ next pgtype.ScanPlan }

func (p *nullScanPlan) SetNext(next pgtype.ScanPlan) { p.next = next }
func (p *nullScanPlan) Scan(src []byte, target any) error {
	n := target.(nullableTarget)
	if src == nil {
		n.SetSQLValid(false)
		return nil
	}
	if err := p.next.Scan(src, n.SQLTarget()); err != nil {
		return err
	}
	n.SetSQLValid(true)
	return nil
}
func tryNullScan(target any) (pgtype.WrappedScanPlanNextSetter, any, bool) {
	n, ok := target.(nullableTarget)
	if !ok {
		return nil, nil, false
	}
	return &nullScanPlan{}, n.SQLTarget(), true
}

type nullEncodePlan struct{ next pgtype.EncodePlan }

func (p *nullEncodePlan) SetNext(next pgtype.EncodePlan) { p.next = next }
func (p *nullEncodePlan) Encode(value any, buf []byte) ([]byte, error) {
	n := value.(nullableValue)
	if !n.SQLValid() {
		return nil, nil
	}
	if _, invalid := nullValue(n).(invalidNullValue); invalid {
		return nil, fmt.Errorf("a valid SQL value cannot be nil")
	}
	return p.next.Encode(n.SQLUnderlying(), buf)
}
func tryNullEncode(value any) (pgtype.WrappedEncodePlanNextSetter, any, bool) {
	n, ok := value.(nullableValue)
	if !ok {
		return nil, nil, false
	}
	return &nullEncodePlan{}, n.SQLUnderlying(), true
}

// nullableJSONCodec exchanges a wrapper of a Go type that a mapping gives json or jsonb, which
// encoding/json reads and writes. One of a pgsid value goes the way of any other wrapper.
type nullableJSONCodec struct{ pgtype.Codec }

func (c *nullableJSONCodec) Unwrap() pgtype.Codec { return c.Codec }

func (c *nullableJSONCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	if wrapper, ok := target.(nullableTarget); ok && !ownValue(wrapper.SQLTarget()) {
		return &jsonNullScanPlan{codec: c.Codec, m: m, oid: oid, format: format}
	}
	return c.Codec.PlanScan(m, oid, format, target)
}
func (c *nullableJSONCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	if wrapper, ok := value.(nullableValue); ok && !ownValue(wrapper.SQLUnderlying()) {
		return &jsonEncodePlan{codec: c.Codec, m: m, oid: oid, format: format}
	}
	return c.Codec.PlanEncode(m, oid, format, value)
}

type jsonEncodePlan struct {
	codec  pgtype.Codec
	m      *pgtype.Map
	oid    uint32
	format int16
}

func (p *jsonEncodePlan) Encode(value any, buf []byte) ([]byte, error) {
	n := value.(nullableValue)
	if !n.SQLValid() {
		return nil, nil
	}
	raw, err := json.Marshal(n.SQLUnderlying())
	if err != nil {
		return nil, err
	}
	v := json.RawMessage(raw)
	return p.codec.PlanEncode(p.m, p.oid, p.format, v).Encode(v, buf)
}

type jsonScanTarget struct {
	target   any
	nullable nullableTarget
}

func (s jsonScanTarget) Scan(value any) error {
	if value == nil {
		if s.nullable == nil {
			return fmt.Errorf("cannot scan SQL NULL into a nonnullable JSON field")
		}
		s.nullable.SetSQLValid(false)
		return nil
	}
	var data []byte
	switch v := value.(type) {
	case []byte:
		data = v
	case string:
		data = []byte(v)
	default:
		return fmt.Errorf("cannot decode JSON from %T", value)
	}
	target := s.target
	if s.nullable != nil {
		target = s.nullable.SQLTarget()
	}
	next := reflect.New(reflect.TypeOf(target).Elem())
	if err := json.Unmarshal(data, next.Interface()); err != nil {
		return err
	}
	reflect.ValueOf(target).Elem().Set(next.Elem())
	if s.nullable != nil {
		s.nullable.SetSQLValid(true)
	}
	return nil
}

type jsonNullScanPlan struct {
	codec  pgtype.Codec
	m      *pgtype.Map
	oid    uint32
	format int16
}

func (p *jsonNullScanPlan) Scan(src []byte, target any) error {
	if src == nil {
		return jsonScanTarget{nullable: target.(nullableTarget)}.Scan(nil)
	}
	value, err := p.codec.DecodeDatabaseSQLValue(p.m, p.oid, p.format, src)
	if err != nil {
		return err
	}
	return jsonScanTarget{nullable: target.(nullableTarget)}.Scan(value)
}

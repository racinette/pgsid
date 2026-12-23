package pgsidpgx

import (
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	"reflect"
)

type nullTarget struct{ value nullableTarget }
type scanTargets struct {
	targets  []any
	settings *pgsid.Settings
}

func Nullable(target nullableTarget) any        { return nullTarget{value: target} }
func ScanTargets(targets ...any) pgx.RowScanner { return scanTargets{targets: targets} }

// EncodedTargets scans a row holding values that carry the encoding of their server, which the
// settings name.
func EncodedTargets(settings pgsid.Settings, targets ...any) pgx.RowScanner {
	return scanTargets{targets: targets, settings: &settings}
}
func (s scanTargets) ScanRow(rows pgx.Rows) error {
	if conn := rows.Conn(); conn != nil {
		RegisterNulls(conn.TypeMap())
		if s.settings != nil {
			pgsid.RegisterServerEncoding(conn.TypeMap(), s.settings.ServerEncoding)
		}
	}
	destinations := make([]any, len(s.targets))
	pointers := make([]reflect.Value, len(s.targets))
	fields := rows.FieldDescriptions()
	isJSON := func(i int) bool {
		oid := fields[i].DataTypeOID
		if oid == pgtype.JSONOID || oid == pgtype.JSONBOID {
			return true
		}
		if conn := rows.Conn(); conn != nil {
			if typ, ok := conn.TypeMap().TypeForOID(oid); ok {
				_, json := typ.Codec.(*nullableJSONCodec)
				return json
			}
		}
		return false
	}
	for i, target := range s.targets {
		if _, ok := target.(interface{ Scan(any) error }); ok {
			destinations[i] = target
			continue
		}
		if nullable, ok := target.(nullTarget); ok {
			if isJSON(i) {
				destinations[i] = jsonScanTarget{nullable: nullable.value}
				continue
			}
			pointer := reflect.New(reflect.TypeOf(nullable.value.SQLTarget()))
			pointers[i] = pointer
			destinations[i] = pointer.Interface()
		} else {
			if isJSON(i) {
				destinations[i] = jsonScanTarget{target: target}
			} else {
				destinations[i] = target
			}
		}
	}
	if err := rows.Scan(destinations...); err != nil {
		return err
	}
	for i, target := range s.targets {
		if nullable, ok := target.(nullTarget); ok {
			if !pointers[i].IsValid() {
				continue
			}
			pointer := pointers[i].Elem()
			if pointer.IsNil() {
				nullable.value.SetSQLValid(false)
			} else {
				reflect.ValueOf(nullable.value.SQLTarget()).Elem().Set(pointer.Elem())
				nullable.value.SetSQLValid(true)
			}
		}
	}
	return nil
}
func Value(value nullableValue) any     { return nullValue(value) }
func JSONValue(value nullableValue) any { return jsonValue{value: value} }

type jsonValue struct{ value nullableValue }

func (v jsonValue) Value() (driver.Value, error) {
	if !v.value.SQLValid() {
		return nil, nil
	}
	if document, ok := v.value.SQLValue().(jsonDocument); ok {
		return []byte(document.Text()), nil
	}
	return json.Marshal(v.value.SQLValue())
}

func Prepare(db DBTX) {
	if conn, ok := db.(interface{ TypeMap() *pgtype.Map }); ok {
		RegisterNulls(conn.TypeMap())
		return
	}
	if tx, ok := db.(interface{ Conn() *pgx.Conn }); ok {
		RegisterNulls(tx.Conn().TypeMap())
	}
}
func RegisterNulls(m *pgtype.Map) { registerNulls(m) }

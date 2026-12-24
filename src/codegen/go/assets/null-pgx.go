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
			pgsid.RegisterCarriedSettings(conn.TypeMap(), *s.settings)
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
	targets := make([]any, len(s.targets))
	for i, target := range s.targets {
		if checked, ok := target.(columnTarget); ok {
			target = checked.scanned()
		}
		targets[i] = target
		if _, ok := target.(interface{ Scan(any) error }); ok {
			destinations[i] = target
			continue
		}
		if nullable, ok := target.(nullTarget); ok {
			if isJSON(i) && !ownValue(nullable.value.SQLTarget()) {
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
	for i, target := range targets {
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
	for _, target := range targets {
		if nullable, ok := target.(nullTarget); ok {
			target = nullable.value
		}
		pgsid.SettleCollations(target)
	}
	for _, target := range s.targets {
		if checked, ok := target.(columnTarget); ok {
			if err := checked.bind(); err != nil {
				return err
			}
		}
	}
	return nil
}

// SchemaTarget is the target of a json or jsonb column with a JSON Schema: `bind` gives the value read
// the schema, which the value checks when it is asked for its document.
func SchemaTarget(target any, bind func(any) error) any { return columnTarget{target, bind} }

type columnTarget struct {
	target any
	check  func(any) error
}

func (t columnTarget) scanned() any {
	if nullable, ok := t.target.(nullableTarget); ok {
		return nullTarget{value: nullable}
	}
	return t.target
}
func (t columnTarget) bind() error {
	nullable, ok := t.target.(interface {
		nullableTarget
		nullableValue
	})
	if !ok {
		return t.check(t.target)
	}
	if !nullable.SQLValid() {
		return nil
	}
	return t.check(nullable.SQLTarget())
}

func Value(value nullableValue) any { return nullValue(value) }

// JSONValue is a wrapper of json or jsonb as pgx is to send it: a pgsid document as it is, and any
// other value as encoding/json writes it.
func JSONValue(value nullableValue) any {
	if value.SQLValid() && ownValue(value.SQLValue()) {
		return value.SQLValue()
	}
	return jsonValue{value: value}
}

type jsonValue struct{ value nullableValue }

func (v jsonValue) Value() (driver.Value, error) {
	if !v.value.SQLValid() {
		return nil, nil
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

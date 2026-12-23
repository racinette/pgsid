package pgsidpgx

import (
	"database/sql/driver"
	"encoding/json"
	"reflect"

	pgsid "github.com/racinette/pgsid/go"
)

type QueryValidationError = validation.QueryValidationError

// ValidatedJSON is the target of a column with a contract: the value read is checked where it is
// decoded.
func ValidatedJSON(target any, contract, query, column string) any {
	return SchemaTarget(target, func(read any) error {
		return pgsid.BindJSONSchema(read, contractSchema(contract), func(err error) error {
			return &QueryValidationError{Query: query, Column: column, Err: err}
		})
	})
}

// A contract as a json or jsonb value keeps whether it was checked against it.
func contractSchema(contract string) pgsid.JSONSchema {
	return pgsid.JSONSchema{
		Key:      validation.SchemaKey(contract),
		Validate: func(document []byte) error { return validation.ValidateJSON(document, contract) },
	}
}

// ValidateJSONInput checks a value on its way into a query: a pgsid document once, however often it is
// sent, and any other value as encoding/json writes it.
func ValidateJSONInput(value any, contract, query, column string, nullable bool) (any, error) {
	fail := func(err error) (any, error) {
		return nil, &QueryValidationError{Query: query, Column: column, Err: err}
	}
	if err, known := pgsid.CheckJSONSchema(value, contractSchema(contract)); known {
		if err != nil {
			return fail(err)
		}
		return value, nil
	}
	if valuer, ok := value.(driver.Valuer); ok {
		encoded, err := valuer.Value()
		if err != nil {
			return fail(err)
		}
		value = encoded
	}
	rv := reflect.ValueOf(value)
	isNull := value == nil || ((rv.Kind() == reflect.Pointer || rv.Kind() == reflect.Interface) && rv.IsNil())
	if isNull && nullable {
		return nil, nil
	}
	var data []byte
	var err error
	if raw, ok := value.([]byte); ok {
		data = raw
	} else {
		data, err = json.Marshal(value)
	}
	if err == nil {
		err = validation.ValidateJSON(data, contract)
	}
	if err != nil {
		return fail(err)
	}
	return json.RawMessage(data), nil
}

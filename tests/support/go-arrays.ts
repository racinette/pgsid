import { goSettings } from './expression-settings.js'

/** Go: elements makes an array of one dimension of values, none of them NULL, as a UTF8 server's. */
export const goElements = `${goSettings('elementSettings', { serverEncoding: 'UTF8' })}
func elements[T any](values []T) pgsid.Array1[T] {
	out := make([]pgsid.Null[T], len(values))
	for index, value := range values {
		out[index] = pgsid.Null[T]{V: value, Valid: true}
	}
	return pgsid.MustNewArray1WithSettings(elementSettings(), out)
}
`

/** Go: elements, and array, which wraps what elements makes, or makes a NULL of no slice. */
export const goArrays = `${goElements}
func array[T any](values []T) pgsid.Null[pgsid.Array1[T]] {
	if values == nil {
		return pgsid.Null[pgsid.Array1[T]]{}
	}
	return pgsid.Null[pgsid.Array1[T]]{V: elements(values), Valid: true}
}
`

/**
 * Go: alike is whether two values read alike: an array, a range or a multirange, or a wrapper of one, by its
 * text, as it keeps what it was read from beside its parts, and any other value by its fields.
 */
export const goAlike = `func alike(left, right any) bool {
	type container interface {
		String() string
		MarshalText() ([]byte, error)
	}
	first, second := reflect.ValueOf(left), reflect.ValueOf(right)
	if first.Kind() == reflect.Struct && first.NumField() == 2 && first.Type().Field(0).Name == "V" && first.Field(1).Bool() && second.Field(1).Bool() {
		left, right = first.Field(0).Interface(), second.Field(0).Interface()
	}
	switch left.(type) {
	case interface{ DimensionCount() int }, interface{ IsEmpty() bool }:
		return left.(container).String() == right.(container).String()
	}
	return reflect.DeepEqual(left, right)
}
`

/**
 * Go: received is a text[] of values as a connection reads it, whose elements no constructor has checked. It
 * needs goElements and pgtype.
 */
export const goReceived = `func received[T ~string](values []T) pgsid.Null[pgsid.Array1[T]] {
	types := pgtype.NewMap()
	pgsid.RegisterCarriedSettings(types, elementSettings())
	raw, err := types.Encode(pgtype.TextArrayOID, pgtype.BinaryFormatCode, values, nil)
	if err != nil {
		panic(err)
	}
	read := pgsid.Null[pgsid.Array1[T]]{Valid: true}
	if err := types.Scan(pgtype.TextArrayOID, pgtype.BinaryFormatCode, raw, &read.V); err != nil {
		panic(err)
	}
	return read
}
`

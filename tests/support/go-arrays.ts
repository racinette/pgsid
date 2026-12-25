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
 * Go: alike is whether two values read alike: an array, a range, a multirange or a composite, or a wrapper of
 * one, by its text, as it keeps what it was read from beside its parts, and any other value by its fields.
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
	case interface{ DimensionCount() int }, interface{ IsEmpty() bool }, interface{ Composite_type() pgsid.CompositeType }:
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

/**
 * Go: composite is a composite as a connection reads it, whose fields no constructor has checked. Each field
 * is the name of its type and its value, and the types are a connection's. It needs pgtype and binary.
 */
export const goComposites = `func composite[C any](types *pgtype.Map, name string, fields ...any) C {
	raw := binary.BigEndian.AppendUint32(nil, uint32(len(fields)/2))
	for index := 0; index < len(fields); index += 2 {
		field, ok := types.TypeForName(fields[index].(string))
		if !ok {
			panic(fields[index])
		}
		held, err := types.Encode(field.OID, pgtype.BinaryFormatCode, fields[index+1], []byte{})
		if err != nil {
			panic(err)
		}
		raw = binary.BigEndian.AppendUint32(raw, field.OID)
		raw = append(binary.BigEndian.AppendUint32(raw, uint32(len(held))), held...)
	}
	kind, ok := types.TypeForName(name)
	if !ok {
		panic(name)
	}
	var read C
	if err := types.Scan(kind.OID, pgtype.BinaryFormatCode, raw, &read); err != nil {
		panic(err)
	}
	return read
}
`

/**
 * Go: sentRange is a range as a server sends the bytes of its flags and its bounds, and sentRanges a multirange
 * of such bytes; no constructor has ordered the bounds or joined the ranges. It needs pgtype.
 */
export const goSentRanges = `const (
	lowerIncluded  = 0x02
	upperIncluded  = 0x04
	lowerUnbounded = 0x08
	upperUnbounded = 0x10
)

func rangeBytes(flags byte, bounds ...[]byte) []byte {
	raw := []byte{flags}
	for _, bound := range bounds {
		raw = append(binary.BigEndian.AppendUint32(raw, uint32(len(bound))), bound...)
	}
	return raw
}
func readSent[R any](oid uint32, raw []byte) (read R) {
	types := pgtype.NewMap()
	pgsid.RegisterCodecs(types)
	if err := types.Scan(oid, pgtype.BinaryFormatCode, raw, &read); err != nil {
		panic(err)
	}
	return read
}
func boundBytes[T any](oid uint32, value T) []byte {
	types := pgtype.NewMap()
	pgsid.RegisterCodecs(types)
	raw, err := types.Encode(oid, pgtype.BinaryFormatCode, value, nil)
	if err != nil {
		panic(err)
	}
	return raw
}
func sentRange[R any](oid uint32, flags byte, bounds ...[]byte) R {
	return readSent[R](oid, rangeBytes(flags, bounds...))
}
func sentRanges[R any](oid uint32, ranges ...[]byte) R {
	raw := binary.BigEndian.AppendUint32(nil, uint32(len(ranges)))
	for _, item := range ranges {
		raw = append(binary.BigEndian.AppendUint32(raw, uint32(len(item))), item...)
	}
	return readSent[R](oid, raw)
}
`

package pgsid

import "github.com/jackc/pgx/v5/pgtype"

// RegisterCodecs has a type map read and write this package's values as the server's own form of
// them, and gives it timetz, money, tsquery, the system types pgx leaves out, such as pg_lsn and regclass, and
// their arrays: an array or a composite of them has no codec without its element's. A map without its codecs exchanges a Numeric
// as text, reads neither a timestamp after the year 9999 nor an array of boxes from the text format,
// and exchanges no array of this package. It changes how no other Go type is read or written, replaces no codec the map
// has of a type pgx leaves out, and registering again changes nothing.
func RegisterCodecs(m *pgtype.Map) {
	registerMoney(m)
	registerTextSearch(m)
	registerXML(m)
	registerJSON(m)
	registerSystem(m)
	if known, ok := m.TypeForOID(pgtype.NumericOID); ok {
		if _, registered := known.Codec.(numericCodec); !registered {
			m.RegisterType(&pgtype.Type{Name: known.Name, OID: known.OID, Codec: numericCodec{known.Codec}})
		}
	}
	// The built-in types that hold one of the two, each with the type it is of, that one first.
	timestampContainers := [][2]uint32{
		{pgtype.TimestampArrayOID, pgtype.TimestampOID},
		{pgtype.TsrangeOID, pgtype.TimestampOID},
		{pgtype.TsrangeArrayOID, pgtype.TsrangeOID},
		{pgtype.TsmultirangeOID, pgtype.TsrangeOID},
		{pgtype.TsmultirangeArrayOID, pgtype.TsmultirangeOID},
	}
	timestamptzContainers := [][2]uint32{
		{pgtype.TimestamptzArrayOID, pgtype.TimestamptzOID},
		{pgtype.TstzrangeOID, pgtype.TimestamptzOID},
		{pgtype.TstzrangeArrayOID, pgtype.TstzrangeOID},
		{pgtype.TstzmultirangeOID, pgtype.TstzrangeOID},
		{pgtype.TstzmultirangeArrayOID, pgtype.TstzmultirangeOID},
	}
	wrapCodec(m, pgtype.TimestampOID, timestampContainers, func(codec pgtype.Codec) pgtype.Codec {
		return timestampCodec{codec}
	})
	wrapCodec(m, pgtype.TimestamptzOID, timestamptzContainers, func(codec pgtype.Codec) pgtype.Codec {
		return timestamptzCodec{codec}
	})
	timetz, ok := m.TypeForOID(pgtype.TimetzOID)
	if !ok {
		timetz = &pgtype.Type{
			Name:  "timetz",
			OID:   pgtype.TimetzOID,
			Codec: &pgtype.TextFormatOnlyCodec{Codec: pgtype.TextCodec{}},
		}
		m.RegisterType(timetz)
	}
	if _, ok := m.TypeForOID(pgtype.TimetzArrayOID); !ok {
		m.RegisterType(&pgtype.Type{
			Name:  "_timetz",
			OID:   pgtype.TimetzArrayOID,
			Codec: &pgtype.ArrayCodec{ElementType: timetz},
		})
	}
	registerContainers(m)
}

// wrapCodec gives a type its codec wrapped, and has the containers' codecs read by it: a container codec of pgx scans by the codec its element had when it was made.
func wrapCodec(m *pgtype.Map, oid uint32, containers [][2]uint32, wrap func(pgtype.Codec) pgtype.Codec) {
	known, ok := m.TypeForOID(oid)
	if !ok {
		return
	}
	switch known.Codec.(type) {
	case timestampCodec, timestamptzCodec:
		return
	}
	if _, carrying := carryingCodecOf(known.Codec); carrying {
		return
	}
	m.RegisterType(&pgtype.Type{Name: known.Name, OID: known.OID, Codec: wrap(known.Codec)})
	for _, container := range containers {
		held, ok := m.TypeForOID(container[0])
		element, known := m.TypeForOID(container[1])
		if !ok || !known {
			continue
		}
		var codec pgtype.Codec
		switch holding := held.Codec.(type) {
		case *pgtype.ArrayCodec:
			codec = &pgtype.ArrayCodec{ElementType: element}
		case *arrayCodec:
			codec = newArrayCodec(holding.exchange, element, holding.base)
		case *pgtype.RangeCodec:
			codec = &pgtype.RangeCodec{ElementType: element}
		case *pgtype.MultirangeCodec:
			codec = &pgtype.MultirangeCodec{ElementType: element}
		default:
			continue
		}
		m.RegisterType(&pgtype.Type{Name: held.Name, OID: held.OID, Codec: codec})
	}
}

// The simple protocol has no parameter type to plan by, so pgx sends these values as their text.
func codecText(codec pgtype.Codec, oid uint32, value any) (pgtype.Text, error) {
	text, err := codec.PlanEncode(nil, oid, pgtype.TextFormatCode, value).Encode(value, nil)
	if err != nil {
		return pgtype.Text{}, err
	}
	return pgtype.Text{String: string(text), Valid: true}, nil
}

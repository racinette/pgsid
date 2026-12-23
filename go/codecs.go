package pgsid

import "github.com/jackc/pgx/v5/pgtype"

// RegisterCodecs has a type map read and write this package's values as the server's own form of
// them, and gives it timetz and its array, which pgx leaves out: an array or a composite of them
// has no codec without its element's. A map without its codecs exchanges a Numeric as text. It
// changes how no other Go type is read or written, replaces no timetz codec the map has, and
// registering again changes nothing.
func RegisterCodecs(m *pgtype.Map) {
	if known, ok := m.TypeForOID(pgtype.NumericOID); ok {
		if _, registered := known.Codec.(numericCodec); !registered {
			m.RegisterType(&pgtype.Type{Name: known.Name, OID: known.OID, Codec: numericCodec{known.Codec}})
		}
	}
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
}

package pgsid

import (
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
)

// boxArrayCodec is pgx's codec of a box array with the text the server's: the elements of a box
// array are apart by semicolons, and the server quotes none, where pgx reads and writes commas.
type boxArrayCodec struct{ *pgtype.ArrayCodec }

func registerBoxArray(m *pgtype.Map) {
	known, ok := m.TypeForOID(pgtype.BoxArrayOID)
	if !ok {
		return
	}
	if codec, ok := known.Codec.(*pgtype.ArrayCodec); ok {
		m.RegisterType(&pgtype.Type{Name: known.Name, OID: known.OID, Codec: boxArrayCodec{codec}})
	}
}

func (c boxArrayCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	plan := c.ArrayCodec.PlanEncode(m, oid, format, value)
	if plan == nil || format != pgtype.TextFormatCode {
		return plan
	}
	return boxArrayEncodePlan{plan}
}

func (c boxArrayCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	plan := c.ArrayCodec.PlanScan(m, oid, format, target)
	if plan == nil || format != pgtype.TextFormatCode {
		return plan
	}
	return boxArrayScanPlan{plan}
}

func (c boxArrayCodec) DecodeValue(m *pgtype.Map, oid uint32, format int16, src []byte) (any, error) {
	if format == pgtype.TextFormatCode && src != nil {
		src = quotedBoxes(src)
	}
	return c.ArrayCodec.DecodeValue(m, oid, format, src)
}

type boxArrayEncodePlan struct{ next pgtype.EncodePlan }

func (p boxArrayEncodePlan) Encode(value any, to []byte) ([]byte, error) {
	start := len(to)
	to, err := p.next.Encode(value, to)
	quoted := false
	for index := start; index < len(to); index++ {
		switch {
		case to[index] == '"':
			quoted = !quoted
		case to[index] == ',' && !quoted:
			to[index] = ';'
		}
	}
	return to, err
}

type boxArrayScanPlan struct{ next pgtype.ScanPlan }

func (p boxArrayScanPlan) Scan(src []byte, target any) error {
	if src != nil {
		src = quotedBoxes(src)
	}
	return p.next.Scan(src, target)
}

// quotedBoxes is the server's text of a box array, whose elements hold no quote, as the text of an
// array of another type: each box quoted, with commas between.
func quotedBoxes(src []byte) []byte {
	var out strings.Builder
	text := string(src)
	// The bounds of dimensions that do not begin at 1 come first.
	if bounds := strings.IndexByte(text, '='); bounds >= 0 {
		out.WriteString(text[:bounds+1])
		text = text[bounds+1:]
	}
	for text != "" {
		switch text[0] {
		case '{', '}':
			out.WriteByte(text[0])
			text = text[1:]
		case ';':
			out.WriteByte(',')
			text = text[1:]
		default:
			end := strings.IndexAny(text, ";}")
			if end < 0 {
				end = len(text)
			}
			if text[:end] == "NULL" {
				out.WriteString("NULL")
			} else {
				out.WriteString(`"` + text[:end] + `"`)
			}
			text = text[end:]
		}
	}
	return []byte(out.String())
}

package pgsid

import (
	"encoding/binary"
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"
)

// systemCodec exchanges a system type's value as text wherever a format is chosen: the server writes an
// alias as a name in it alone, and takes from it the values that have no binary form. COPY sends every
// value in the binary format, which the values that have one write.
type systemCodec struct {
	encodedCodec
	// A new value of the type, as a target.
	target func() encodedTarget
}

func (c *systemCodec) FormatSupported(format int16) bool { return format == pgtype.TextFormatCode }
func (c *systemCodec) PreferredFormat() int16            { return pgtype.TextFormatCode }

// PlanEncode has no plan for another Go type's binary form: pgx's COPY then reads the value's text into
// one of the type's own, and sends that.
func (c *systemCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	if _, own := value.(encodedSource); !own && format == pgtype.BinaryFormatCode {
		return nil
	}
	return c.encodedCodec.PlanEncode(m, oid, format, value)
}

// DecodeValue is a value of the type's own, which holds what the others would lose.
func (c *systemCodec) DecodeValue(_ *pgtype.Map, _ uint32, format int16, raw []byte) (any, error) {
	if raw == nil {
		return nil, nil
	}
	target := c.target()
	if err := target.receiveEncoded(c.carried(), format, raw); err != nil {
		return nil, err
	}
	return target.(interface{ held() any }).held(), nil
}

// systemType is a type pgx has no codec for, or one whose codec here takes the place of pgx's.
type systemType struct {
	name       string
	oid, array uint32
	target     func() encodedTarget
}

// received is a target that is read back as the value it holds.
type received[T any, P interface {
	*T
	encodedTarget
}] struct{ value T }

func (r *received[T, P]) receiveEncoded(carried carriedSettings, format int16, raw []byte) error {
	return P(&r.value).receiveEncoded(carried, format, raw)
}
func (r *received[T, P]) held() any { return r.value }

func systemOf[T any, P interface {
	*T
	encodedTarget
}](name string, oid, array uint32) systemType {
	return systemType{name, oid, array, func() encodedTarget { return new(received[T, P]) }}
}

func systemTypes() []systemType {
	return []systemType{
		systemOf[ACLItem]("aclitem", pgtype.ACLItemOID, pgtype.ACLItemArrayOID),
		systemOf[JSONPath]("jsonpath", pgtype.JSONPathOID, pgtype.JSONPathArrayOID),
		systemOf[LSN]("pg_lsn", 3220, 3221),
		systemOf[PgSnapshot]("pg_snapshot", 5038, 5039),
		systemOf[TxidSnapshot]("txid_snapshot", 2970, 2949),
		systemOf[Refcursor]("refcursor", 1790, 2201),
		systemOf[Int2vector]("int2vector", 22, 1006),
		systemOf[OIDVector]("oidvector", 30, 1013),
		systemOf[Regproc]("regproc", 24, 1008),
		systemOf[Regprocedure]("regprocedure", 2202, 2207),
		systemOf[Regoper]("regoper", 2203, 2208),
		systemOf[Regoperator]("regoperator", 2204, 2209),
		systemOf[Regclass]("regclass", 2205, 2210),
		systemOf[Regtype]("regtype", 2206, 2211),
		systemOf[Regconfig]("regconfig", 3734, 3735),
		systemOf[Regdictionary]("regdictionary", 3769, 3770),
		systemOf[Regnamespace]("regnamespace", 4089, 4090),
		systemOf[Regrole]("regrole", 4096, 4097),
		systemOf[Regcollation]("regcollation", 4191, 4192),
	}
}

// registerSystem gives a type map the codecs of the system types. Of pgx's own it wraps those of tid and
// "char", which still exchange every other Go type, and takes the place of those of aclitem and jsonpath,
// which send any string's bytes as the binary form.
func registerSystem(m *pgtype.Map) {
	for oid, array := range map[uint32]uint32{pgtype.TIDOID: pgtype.TIDArrayOID, pgtype.QCharOID: pgtype.QCharArrayOID} {
		wrapCodec(m, oid, [][2]uint32{{array, oid}}, func(codec pgtype.Codec) pgtype.Codec {
			return &encodedCodec{Codec: codec}
		})
	}
	for _, item := range systemTypes() {
		codec := func(inner pgtype.Codec) pgtype.Codec {
			return &systemCodec{encodedCodec: encodedCodec{Codec: inner}, target: item.target}
		}
		if _, known := m.TypeForOID(item.oid); known {
			if item.oid == pgtype.ACLItemOID || item.oid == pgtype.JSONPathOID {
				wrapCodec(m, item.oid, [][2]uint32{{item.array, item.oid}}, codec)
			}
		} else {
			m.RegisterType(&pgtype.Type{Name: item.name, OID: item.oid, Codec: codec(pgtype.TextCodec{})})
		}
		if _, known := m.TypeForOID(item.array); !known {
			element, _ := m.TypeForOID(item.oid)
			m.RegisterType(&pgtype.Type{Name: "_" + item.name, OID: item.array, Codec: &pgtype.ArrayCodec{ElementType: element}})
		}
	}
}

// exactBytes is the big-endian number of a binary form of one size.
func exactBytes(name string, raw []byte, size int) (uint64, error) {
	if len(raw) != size {
		return 0, fmt.Errorf("pgsid: the server sent a %s of %d bytes, not %d", name, len(raw), size)
	}
	var whole [8]byte
	copy(whole[8-size:], raw)
	return binary.BigEndian.Uint64(whole[:]), nil
}

// malformed is the error of a text or a binary form from the server that is no value of the type.
func malformed(name string, raw []byte) error {
	return fmt.Errorf("pgsid: the server sent %q, which is no %s", raw, name)
}

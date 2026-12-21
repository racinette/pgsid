package pgsid

import (
	"encoding/json"
	"fmt"
	"strconv"

	"github.com/jackc/pgx/v5/pgtype"
)

// OID is a PostgreSQL object identifier. It is a type of its own, so that a transaction or command
// identifier, which has the same width, cannot be passed for one.
type OID struct{ value uint32 }

// XID is a PostgreSQL transaction identifier. PostgreSQL does not order them, and neither does
// this type: its field is unexported, so < does not compile on it.
type XID struct{ value uint32 }

// CID is a PostgreSQL command identifier. Like XID, it has no order.
type CID struct{ value uint32 }

// XID8 is a PostgreSQL full transaction identifier, with its epoch.
type XID8 struct{ value uint64 }

// NewOID is the object identifier with this number. Every uint32 is one.
func NewOID(value uint32) OID { return OID{value} }

// NewXID is the transaction identifier with this number. Every uint32 is one.
func NewXID(value uint32) XID { return XID{value} }

// NewCID is the command identifier with this number. Every uint32 is one.
func NewCID(value uint32) CID { return CID{value} }

// NewXID8 is the full transaction identifier with this number. Every uint64 is one.
func NewXID8(value uint64) XID8 { return XID8{value} }

// Uint32 is the identifier's number.
func (v OID) Uint32() uint32 { return v.value }

// Uint32 is the identifier's number.
func (v XID) Uint32() uint32 { return v.value }

// Uint32 is the identifier's number.
func (v CID) Uint32() uint32 { return v.value }

// Uint64 is the identifier's number.
func (v XID8) Uint64() uint64 { return v.value }

// String is the identifier's decimal number, as the server writes it.
func (v OID) String() string { return strconv.FormatUint(uint64(v.value), 10) }

// String is the identifier's decimal number, as the server writes it.
func (v XID) String() string { return strconv.FormatUint(uint64(v.value), 10) }

// String is the identifier's decimal number, as the server writes it.
func (v CID) String() string { return strconv.FormatUint(uint64(v.value), 10) }

// String is the identifier's decimal number, as the server writes it.
func (v XID8) String() string { return strconv.FormatUint(v.value, 10) }

func scanIdentifier32(name string, from pgtype.Uint32) (uint32, error) {
	if !from.Valid {
		return 0, fmt.Errorf("cannot scan NULL into pgsid.%s", name)
	}
	return from.Uint32, nil
}

// ScanUint32 reads the identifier from pgx's 32-bit unsigned codec.
func (v *OID) ScanUint32(from pgtype.Uint32) (err error) {
	v.value, err = scanIdentifier32("OID", from)
	return err
}

// ScanUint32 reads the identifier from pgx's 32-bit unsigned codec.
func (v *XID) ScanUint32(from pgtype.Uint32) (err error) {
	v.value, err = scanIdentifier32("XID", from)
	return err
}

// ScanUint32 reads the identifier from pgx's 32-bit unsigned codec.
func (v *CID) ScanUint32(from pgtype.Uint32) (err error) {
	v.value, err = scanIdentifier32("CID", from)
	return err
}

// ScanUint64 reads the identifier from pgx's 64-bit unsigned codec.
func (v *XID8) ScanUint64(from pgtype.Uint64) error {
	if !from.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.XID8")
	}
	v.value = from.Uint64
	return nil
}

// Uint32Value gives the identifier to pgx's 32-bit unsigned codec.
func (v OID) Uint32Value() (pgtype.Uint32, error) {
	return pgtype.Uint32{Uint32: v.value, Valid: true}, nil
}

// Uint32Value gives the identifier to pgx's 32-bit unsigned codec.
func (v XID) Uint32Value() (pgtype.Uint32, error) {
	return pgtype.Uint32{Uint32: v.value, Valid: true}, nil
}

// Uint32Value gives the identifier to pgx's 32-bit unsigned codec.
func (v CID) Uint32Value() (pgtype.Uint32, error) {
	return pgtype.Uint32{Uint32: v.value, Valid: true}, nil
}

// Uint64Value gives the identifier to pgx's 64-bit unsigned codec.
func (v XID8) Uint64Value() (pgtype.Uint64, error) {
	return pgtype.Uint64{Uint64: v.value, Valid: true}, nil
}

// An identifier is a JSON number, as the integer it holds would be.
func (v OID) MarshalJSON() ([]byte, error)  { return json.Marshal(v.value) }
func (v XID) MarshalJSON() ([]byte, error)  { return json.Marshal(v.value) }
func (v CID) MarshalJSON() ([]byte, error)  { return json.Marshal(v.value) }
func (v XID8) MarshalJSON() ([]byte, error) { return json.Marshal(v.value) }

func (v *OID) UnmarshalJSON(data []byte) error  { return json.Unmarshal(data, &v.value) }
func (v *XID) UnmarshalJSON(data []byte) error  { return json.Unmarshal(data, &v.value) }
func (v *CID) UnmarshalJSON(data []byte) error  { return json.Unmarshal(data, &v.value) }
func (v *XID8) UnmarshalJSON(data []byte) error { return json.Unmarshal(data, &v.value) }

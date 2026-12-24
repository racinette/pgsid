package pgsid

import (
	"database/sql/driver"
	"encoding/binary"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// snapshot is what the two types hold: the evaluator's payload, which is not changed.
type snapshot struct {
	_     [0]func()
	parts checkruntime.SnapshotPayload
}

// PgSnapshot is a PostgreSQL pg_snapshot: which transactions a snapshot sees. ParsePgSnapshot makes one.
// The zero value is none, and the server refuses it. Its fields are unexported, and it is not comparable
// with ==: the server has no equality for it. IsIdentical compares the parts.
type PgSnapshot struct{ snapshot }

// TxidSnapshot is a PostgreSQL txid_snapshot, the older form of pg_snapshot, whose functions give bigints:
// a number past the largest int64 is negative, as they give it. ParseTxidSnapshot makes one. The zero
// value is none, and the server refuses it. IsIdentical compares the parts, since the server has no
// equality for it.
type TxidSnapshot struct{ snapshot }

func parseSnapshot(text string) (snapshot, error) {
	switch read := pg_catalog.SnapshotFromText(WrapText(text)); read.Kind {
	case checkruntime.SnapshotValueValue:
		return snapshot{parts: read.Value}, nil
	case checkruntime.SnapshotValueError:
		return snapshot{}, refusal(read.Error)
	}
	panic("pgsid: the evaluator read no snapshot of a text")
}

// ParsePgSnapshot reads text as the server reads a pg_snapshot parameter: the oldest running transaction,
// the first not assigned and the running ones between, as 10:20:10,14,15. A transaction given twice is
// kept once. What the server refuses is refused with its error, a *SQLError.
func ParsePgSnapshot(text string) (PgSnapshot, error) {
	made, err := parseSnapshot(text)
	return PgSnapshot{made}, err
}

// MustParsePgSnapshot is ParsePgSnapshot for a text known to be a snapshot; it panics on any other.
func MustParsePgSnapshot(text string) PgSnapshot { return mustText(ParsePgSnapshot(text)) }

// ParseTxidSnapshot reads text as ParsePgSnapshot does.
func ParseTxidSnapshot(text string) (TxidSnapshot, error) {
	made, err := parseSnapshot(text)
	return TxidSnapshot{made}, err
}

// MustParseTxidSnapshot is ParseTxidSnapshot for a text known to be a snapshot; it panics on any other.
func MustParseTxidSnapshot(text string) TxidSnapshot { return mustText(ParseTxidSnapshot(text)) }

// Xmin is the oldest transaction that was still running: every one before it is over.
func (v PgSnapshot) Xmin() XID8 { return UnwrapXID8(v.parts.Xmin) }

// Xmax is the first transaction not yet assigned: none from it on is visible.
func (v PgSnapshot) Xmax() XID8 { return UnwrapXID8(v.parts.Xmax) }

// Running is the transactions between the two that were running, ascending.
func (v PgSnapshot) Running() []XID8 {
	running := make([]XID8, len(v.parts.Xip))
	for index, id := range v.parts.Xip {
		running[index] = UnwrapXID8(id.Bits)
	}
	return running
}

// Xmin is the oldest transaction that was still running: every one before it is over.
func (v TxidSnapshot) Xmin() int64 { return v.parts.Xmin }

// Xmax is the first transaction not yet assigned: none from it on is visible.
func (v TxidSnapshot) Xmax() int64 { return v.parts.Xmax }

// Running is the transactions between the two that were running, ascending as unsigned numbers.
func (v TxidSnapshot) Running() []int64 {
	running := make([]int64, len(v.parts.Xip))
	for index, id := range v.parts.Xip {
		running[index] = id.Bits
	}
	return running
}

// IsIdentical is whether the three parts are the same.
func (v PgSnapshot) IsIdentical(other PgSnapshot) bool { return v.identical(other.snapshot) }

// IsIdentical is whether the three parts are the same.
func (v TxidSnapshot) IsIdentical(other TxidSnapshot) bool { return v.identical(other.snapshot) }

func (v snapshot) identical(other snapshot) bool {
	return v.parts.Xmin == other.parts.Xmin && v.parts.Xmax == other.parts.Xmax && slices.Equal(v.parts.Xip, other.parts.Xip)
}

// String is the server's text: 10:20:10,14,15.
func (v snapshot) String() string {
	return pg_catalog.SnapshotToText(checkruntime.SnapshotValue{Kind: checkruntime.SnapshotValueValue, Value: v.parts}).Value
}

func (v snapshot) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

func (v snapshot) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	if format != pgtype.BinaryFormatCode {
		return append(to, v.String()...), nil
	}
	to = binary.BigEndian.AppendUint32(to, uint32(len(v.parts.Xip)))
	to = binary.BigEndian.AppendUint64(to, uint64(v.parts.Xmin))
	to = binary.BigEndian.AppendUint64(to, uint64(v.parts.Xmax))
	for _, id := range v.parts.Xip {
		to = binary.BigEndian.AppendUint64(to, uint64(id.Bits))
	}
	return to, nil
}
func (v *snapshot) receiveEncoded(_ carriedSettings, format int16, raw []byte) error {
	read := checkruntime.SnapshotValue{}
	if format == pgtype.BinaryFormatCode {
		read = pg_catalog.PgSnapshotRecv6omf(WrapBytea(raw), true)
	} else {
		read = pg_catalog.SnapshotFromText(WrapText(string(raw)))
	}
	if read.Kind != checkruntime.SnapshotValueValue {
		return malformed("snapshot", raw)
	}
	v.parts = read.Value
	return nil
}

// Value is the server's text.
func (v snapshot) Value() (driver.Value, error) { return valueEncoded(v) }

// Scan reads the server's text.
func (v *snapshot) Scan(source any) error { return scanEncoded(v, source) }

// UnmarshalText reads the text of a snapshot.
func (v *snapshot) UnmarshalText(text []byte) error { return v.Scan(string(text)) }

// The evaluator's value: for the zero value, which is no snapshot, the error of the server's input.
func (v snapshot) wrap() checkruntime.SnapshotValue {
	if v.parts.Xmin == 0 {
		return pg_catalog.SnapshotFromText(checkruntime.MakeTextValue(v.String()))
	}
	return checkruntime.SnapshotValue{Kind: checkruntime.SnapshotValueValue, Value: v.parts}
}

// WrapPgSnapshot is the evaluator's value, an error for the zero value.
func WrapPgSnapshot(value PgSnapshot) checkruntime.SnapshotValue { return value.wrap() }

// UnwrapPgSnapshot is the snapshot of the evaluator's payload.
func UnwrapPgSnapshot(payload checkruntime.SnapshotPayload) PgSnapshot {
	return PgSnapshot{snapshot{parts: payload}}
}

// WrapTxidSnapshot is the evaluator's value, an error for the zero value.
func WrapTxidSnapshot(value TxidSnapshot) checkruntime.SnapshotValue { return value.wrap() }

// UnwrapTxidSnapshot is the snapshot of the evaluator's payload.
func UnwrapTxidSnapshot(payload checkruntime.SnapshotPayload) TxidSnapshot {
	return TxidSnapshot{snapshot{parts: payload}}
}

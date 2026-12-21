package pgsid

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
	pg_catalog "github.com/racinette/pgsid/go/pg_catalog"
)

// UUID is a PostgreSQL uuid. It is made from text, read as the server reads a uuid parameter, from
// its sixteen bytes, or generated. Its field is unexported. The zero value is the all-zero uuid.
type UUID struct{ value checkruntime.Uuid }

// ParseUUID reads text as the server reads a uuid parameter: 32 hexadecimal digits in either case,
// a hyphen allowed after any group of four but the last, the whole optionally in one pair of
// braces. Anything else is refused with the server's error, a *SQLError.
func ParseUUID(text string) (UUID, error) {
	return uuidResult(checkruntime.UuidFromText(WrapText(text)))
}

// MustParseUUID is ParseUUID for text known to be a uuid; it panics on any other.
func MustParseUUID(text string) UUID {
	value, err := ParseUUID(text)
	if err != nil {
		panic(err)
	}
	return value
}

// UUIDFromBytes is the uuid of sixteen bytes, in the order its text writes them. Other lengths are
// refused as the server's uuid receive refuses them: fewer with 08P01, more with 22P03.
func UUIDFromBytes(b []byte) (UUID, error) {
	return uuidResult(pg_catalog.UuidRecvAac1(checkruntime.ByteaValue{Kind: checkruntime.ByteaValueValue, Value: bytes.Clone(b)}, true))
}

// MustUUIDFromBytes is UUIDFromBytes for sixteen bytes; it panics on any other length.
func MustUUIDFromBytes(b []byte) UUID {
	value, err := UUIDFromBytes(b)
	if err != nil {
		panic(err)
	}
	return value
}

// NewUUIDV4 is a random uuid of version 4.
func NewUUIDV4() UUID {
	b := uuidRandom()
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return MustUUIDFromBytes(b[:])
}

// The 60 bits of time of the last version 7 uuid made, which the next one exceeds.
var uuidV7 struct {
	sync.Mutex
	last uint64
}

// NewUUIDV7 is a uuid of version 7 laid out as the server's uuidv7(): the Unix time in
// milliseconds, twelve bits of the millisecond's fraction, and random bits. Each one this process
// makes is greater than the one before.
func NewUUIDV7() UUID {
	now := time.Now().UnixNano()
	clock := uint64(now/1_000_000)&0xffff_ffff_ffff<<12 | uint64(now%1_000_000)*4096/1_000_000
	uuidV7.Lock()
	if clock <= uuidV7.last {
		clock = uuidV7.last + 1
	}
	uuidV7.last = clock
	uuidV7.Unlock()
	b := uuidRandom()
	for index := 0; index < 6; index++ {
		b[index] = byte(clock >> (12 + 8*(5-index)))
	}
	b[6] = 0x70 | byte(clock>>8)&0x0f
	b[7] = byte(clock)
	b[8] = b[8]&0x3f | 0x80
	return MustUUIDFromBytes(b[:])
}

func uuidRandom() [16]byte {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return b
}

func uuidResult(value checkruntime.UuidValue) (UUID, error) {
	switch value.Kind {
	case checkruntime.UuidValueValue:
		return UUID{value.Value}, nil
	case checkruntime.UuidValueError:
		code := strings.ToUpper(strconv.FormatInt(int64(value.Error.State), 36))
		for len(code) < 5 {
			code = "0" + code
		}
		return UUID{}, NewSQLError(code, checkruntime.SqlErrorMessage(value.Error).Message)
	}
	panic("pgsid: the evaluator left a uuid constructor undecided")
}

// String is the server's text: lower case, hyphenated 8-4-4-4-12, without braces.
func (v UUID) String() string {
	return pg_catalog.UuidToText(checkruntime.UuidValue{Kind: checkruntime.UuidValueValue, Value: v.value}).Value
}

// Bytes is the sixteen bytes, in the order the text writes them.
func (v UUID) Bytes() [16]byte {
	words := [8]int{v.value.Word0, v.value.Word1, v.value.Word2, v.value.Word3, v.value.Word4, v.value.Word5, v.value.Word6, v.value.Word7}
	var b [16]byte
	for index, word := range words {
		b[2*index] = byte(word >> 8)
		b[2*index+1] = byte(word)
	}
	return b
}

// Version is the version as uuid_extract_version gives it; ok is false unless the variant is RFC
// 9562's.
func (v UUID) Version() (version int16, ok bool) {
	read := pg_catalog.UuidExtractVersionYdwe(checkruntime.UuidValue{Kind: checkruntime.UuidValueValue, Value: v.value})
	if read.Kind != checkruntime.Int2ValueValue {
		return 0, false
	}
	return int16(read.Value), true
}

// ScanUUID reads the uuid from pgx's uuid codec.
func (v *UUID) ScanUUID(from pgtype.UUID) error {
	if !from.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.UUID")
	}
	*v = MustUUIDFromBytes(from.Bytes[:])
	return nil
}

// UUIDValue gives the uuid to pgx's uuid codec.
func (v UUID) UUIDValue() (pgtype.UUID, error) {
	return pgtype.UUID{Bytes: v.Bytes(), Valid: true}, nil
}

// A uuid is a JSON string of its text.
func (v UUID) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseUUID reads text.
func (v *UUID) UnmarshalJSON(data []byte) error {
	var text string
	if err := json.Unmarshal(data, &text); err != nil {
		return err
	}
	value, err := ParseUUID(text)
	if err != nil {
		return err
	}
	*v = value
	return nil
}

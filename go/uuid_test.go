package pgsid

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
)

const uuidSample = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"

var uuidSampleBytes = [16]byte{0xa0, 0xee, 0xbc, 0x99, 0x9c, 0x0b, 0x4e, 0xf8, 0xbb, 0x6d, 0x6b, 0xb9, 0xbd, 0x38, 0x0a, 0x11}

func uuidOutcome(value UUID, err error) string {
	var refused *SQLError
	if errors.As(err, &refused) {
		return refused.SQLState() + " " + refused.Message()
	}
	if err != nil {
		return err.Error()
	}
	return "ok " + value.String()
}

// Each answer is PostgreSQL 18.1's for the same text read as a uuid parameter.
func TestUUIDTextIsReadAsTheServerReadsIt(t *testing.T) {
	for _, text := range []string{
		uuidSample,
		"A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11",
		"a0eebc999c0b4ef8bb6d6bb9bd380a11",
		"{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}",
		"a0ee-bc99-9c0b-4ef8-bb6d-6bb9-bd38-0a11",
		"a0eebc99-9c0b4ef8-bb6d6bb9-bd380a11",
	} {
		if got := uuidOutcome(ParseUUID(text)); got != "ok "+uuidSample {
			t.Errorf("%q: %s", text, got)
		}
	}
	for _, text := range []string{
		"a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1",
		"{a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
		"a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11}",
		" a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
		"a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11-",
		"a-0eebc999c0b4ef8bb6d6bb9bd380a11",
		"",
	} {
		if got, want := uuidOutcome(ParseUUID(text)), `22P02 invalid input syntax for type uuid: "`+text+`"`; got != want {
			t.Errorf("%q: %s, want %s", text, got, want)
		}
	}
	// The server refuses a NUL as it converts the parameter's text, before uuid input reads it.
	if got := uuidOutcome(ParseUUID("a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a1\x00")); got != `22021 invalid byte sequence for encoding "UTF8": 0x00` {
		t.Error(got)
	}
	defer func() {
		if recover() == nil {
			t.Error("MustParseUUID accepted malformed text")
		}
	}()
	MustParseUUID("not a uuid")
}

func TestUUIDBytesAreReadAsTheServerReceivesThem(t *testing.T) {
	value := MustUUIDFromBytes(uuidSampleBytes[:])
	if value.String() != uuidSample || value.Bytes() != uuidSampleBytes || value != MustParseUUID(uuidSample) {
		t.Fatal(value)
	}
	source := uuidSampleBytes
	value = MustUUIDFromBytes(source[:])
	source[0] = 0
	copied := value.Bytes()
	copied[1] = 0
	if value.String() != uuidSample {
		t.Fatal("the uuid shares its bytes")
	}
	for _, length := range []int{0, 15} {
		if got := uuidOutcome(UUIDFromBytes(make([]byte, length))); got != "08P01 insufficient data left in message" {
			t.Error(length, got)
		}
	}
	if got := uuidOutcome(UUIDFromBytes(make([]byte, 17))); got != "22P03 invalid message format" {
		t.Error(got)
	}
	if (UUID{}).String() != "00000000-0000-0000-0000-000000000000" {
		t.Error("the zero value", UUID{})
	}
	if MustParseUUID("ffffffff-ffff-ffff-ffff-ffffffffffff").Bytes() != [16]byte{0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff} {
		t.Error("all ones")
	}
}

func TestUUIDVersionIsReadAsUuidExtractVersionReadsIt(t *testing.T) {
	for text, version := range map[string]int16{
		"00000000-0000-0000-0000-000000000000": -1,
		"ffffffff-ffff-ffff-ffff-ffffffffffff": -1,
		uuidSample:                             4,
		"a0eebc99-9c0b-4ef8-3b6d-6bb9bd380a11": -1,
		"a0eebc99-9c0b-fef8-bb6d-6bb9bd380a11": 15,
		"018f4e9c-7a3b-7000-8000-000000000000": 7,
		"c232ab00-9414-11ec-b3c8-9f6bdeced846": 1,
		"ffffffff-ffff-7fff-bfff-ffffffffffff": 7,
	} {
		got, ok := MustParseUUID(text).Version()
		if !ok {
			got = -1
		}
		if got != version {
			t.Errorf("%s: %d, want %d", text, got, version)
		}
	}
}

func TestUUIDGenerationHasItsVersionAndOrder(t *testing.T) {
	seen := map[[16]byte]bool{}
	for range 1000 {
		value := NewUUIDV4()
		if version, ok := value.Version(); !ok || version != 4 || seen[value.Bytes()] {
			t.Fatal(value)
		}
		seen[value.Bytes()] = true
	}
	last := NewUUIDV7().Bytes()
	for range 2000 {
		next := NewUUIDV7()
		if version, ok := next.Version(); !ok || version != 7 {
			t.Fatal(next)
		}
		current := next.Bytes()
		if bytes.Compare(current[:], last[:]) <= 0 {
			t.Fatal("not increasing", next)
		}
		last = current
	}
	var stamp [8]byte
	copy(stamp[2:], last[:6])
	milliseconds := int64(stamp[2])<<40 | int64(stamp[3])<<32 | int64(stamp[4])<<24 | int64(stamp[5])<<16 | int64(stamp[6])<<8 | int64(stamp[7])
	if delta := time.Now().UnixMilli() - milliseconds; delta < -1000 || delta > 1000 {
		t.Fatal("the time is off by", delta)
	}
}

// The uuid crosses pgx's uuid codec in both formats and comes back unchanged.
func TestUUIDRoundTripsThroughPgx(t *testing.T) {
	m := pgtype.NewMap()
	for _, format := range []int16{pgtype.BinaryFormatCode, pgtype.TextFormatCode} {
		for _, text := range []string{uuidSample, "00000000-0000-0000-0000-000000000000", "ffffffff-ffff-ffff-ffff-ffffffffffff"} {
			sent := MustParseUUID(text)
			wire, err := m.Encode(pgtype.UUIDOID, format, sent, nil)
			if err != nil {
				t.Fatal(format, text, err)
			}
			if format == pgtype.TextFormatCode && string(wire) != text {
				t.Fatal("text sent as", string(wire))
			}
			var read UUID
			if err := m.Scan(pgtype.UUIDOID, format, wire, &read); err != nil || read != sent {
				t.Fatal(format, text, read, err)
			}
			var pointer *UUID
			if err := m.Scan(pgtype.UUIDOID, format, wire, &pointer); err != nil || *pointer != sent {
				t.Fatal(format, text, pointer, err)
			}
			if err := m.Scan(pgtype.UUIDOID, format, nil, &pointer); err != nil || pointer != nil {
				t.Fatal("NULL read as", pointer, err)
			}
		}
	}
	var read UUID
	if err := m.Scan(pgtype.UUIDOID, pgtype.BinaryFormatCode, nil, &read); err == nil {
		t.Fatal("a NULL scanned into a UUID")
	}
}

func TestUUIDJSON(t *testing.T) {
	data, err := json.Marshal(struct{ ID UUID }{MustParseUUID(uuidSample)})
	if err != nil || string(data) != `{"ID":"`+uuidSample+`"}` {
		t.Fatal(string(data), err)
	}
	var back struct{ ID UUID }
	if err := json.Unmarshal([]byte(`{"ID":"{A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11}"}`), &back); err != nil || back.ID != MustParseUUID(uuidSample) {
		t.Fatal(back, err)
	}
	var refused *SQLError
	if err := json.Unmarshal([]byte(`{"ID":"nope"}`), &back); !errors.As(err, &refused) || refused.SQLState() != "22P02" {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(`{"ID":42}`), &back); err == nil {
		t.Fatal("a number read as a uuid")
	}
}

func TestUUIDWrapsHoldThePayload(t *testing.T) {
	value := MustParseUUID(uuidSample)
	wrapped := WrapUUID(value)
	if wrapped != checkruntime.UuidFromText(checkruntime.MakeTextValue(uuidSample)) {
		t.Fatal(wrapped)
	}
	if UnwrapUUID(wrapped.Value) != value {
		t.Fatal("unwrap")
	}
}

package pgsid_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

func TestTimesAreMadeFromFieldsOrACount(t *testing.T) {
	for _, item := range []struct {
		value pgsid.Time
		count int64
		text  string
	}{
		{pgsid.MustNewTime(10, 11, 12, 500000), 36672500000, "10:11:12.500000"},
		{pgsid.MustNewTime(10, 0, 0, 0), 36000000000, "10:00:00.000000"},
		{pgsid.Time{}, 0, "00:00:00.000000"},
		{pgsid.MustNewTime(24, 0, 0, 0), 86400000000, "24:00:00.000000"},
		{pgsid.MustNewTime(10, 11, 60, 0), 36720000000, "10:12:00.000000"},
		{pgsid.MustNewTime(23, 59, 60, 0), 86400000000, "24:00:00.000000"},
	} {
		if item.value.Microseconds() != item.count || item.value.String() != item.text || item.value.Key() != item.text {
			t.Errorf("%s: %d %s", item.text, item.value.Microseconds(), item.value)
		}
		if pgsid.MustTimeFromMicroseconds(item.count) != item.value || pgsid.MustParseTime(item.text) != item.value {
			t.Errorf("%s is not read back", item.text)
		}
	}
	for want, fields := range map[string][4]int32{
		"23:59:60.000001": {23, 59, 60, 1},
		"24:00:00.000001": {24, 0, 0, 1},
		"25:00:00":        {25, 0, 0, 0},
		"-1:00:00":        {-1, 0, 0, 0},
		"10:60:00":        {10, 60, 0, 0},
	} {
		want = "22008 time field value out of range: " + want
		if got := shownNumeric(pgsid.NewTime(fields[0], fields[1], fields[2], fields[3])); got != want {
			t.Errorf("%s, want %s", got, want)
		}
		if got := shownNumeric(pgsid.NewTimetz(fields[0], fields[1], fields[2], fields[3], 0)); got != want {
			t.Errorf("%s, want %s", got, want)
		}
	}
	for _, count := range []int64{86400000001, -1} {
		if got := shownNumeric(pgsid.TimeFromMicroseconds(count)); got != "22008 time out of range" {
			t.Errorf("%d: %s", count, got)
		}
	}
}

func TestTimeTextIsReadAsTheServerRoundsIt(t *testing.T) {
	for text, want := range map[string]string{
		"10:11:12.5":       "ok 10:11:12.500000",
		"23:59:59.9999995": "ok 24:00:00.000000",
		"23:59:60":         "ok 24:00:00.000000",
		"24:00:00":         "ok 24:00:00.000000",
		"24:00:00.000001":  `22008 date/time field value out of range: "24:00:00.000001"`,
		"25:00:00":         `22008 date/time field value out of range: "25:00:00"`,
		"10:11:12+02":      `22007 invalid input syntax for type time: "10:11:12+02"`,
		"10:11:12Z":        `22007 invalid input syntax for type time: "10:11:12Z"`,
		"10:11":            `22007 invalid input syntax for type time: "10:11"`,
		"101112":           `22007 invalid input syntax for type time: "101112"`,
		"infinity":         `22007 invalid input syntax for type time: "infinity"`,
	} {
		if got := shownNumeric(pgsid.ParseTime(text)); got != want {
			t.Errorf("%s, want %s", got, want)
		}
	}
	for text, want := range map[string]string{
		"10:11:12+02:00":    "ok 10:11:12.000000+02:00",
		"10:11:12+05:30:15": "ok 10:11:12.000000+05:30:15",
		"08:00:00Z":         "ok 08:00:00.000000+00:00",
		"10:11:12":          `22007 invalid input syntax for type time with time zone: "10:11:12"`,
		"10:11:12+02":       `22007 invalid input syntax for type time with time zone: "10:11:12+02"`,
		"10:11:12z":         `22007 invalid input syntax for type time with time zone: "10:11:12z"`,
		"10:11:12+16:00":    `22009 time zone displacement out of range: "10:11:12+16:00"`,
	} {
		if got := shownNumeric(pgsid.ParseTimetz(text)); got != want {
			t.Errorf("%s, want %s", got, want)
		}
	}
}

func TestTimesHaveFieldsAndOrder(t *testing.T) {
	end := pgsid.MustNewTime(24, 0, 0, 0)
	if end.Fields() != (pgsid.TimeFields{Hour: 24}) {
		t.Error(end.Fields())
	}
	if end.Compare(pgsid.MustNewTime(23, 59, 59, 999999)) != 1 || end.Compare(end) != 0 || (pgsid.Time{}).Compare(end) != -1 ||
		end.Equal(pgsid.Time{}) || !end.Equal(end) {
		t.Error("24:00:00 is the greatest time")
	}
	value := pgsid.MustNewTimetz(10, 11, 12, 13, 7200)
	if value.Fields() != (pgsid.TimetzFields{Hour: 10, Minute: 11, Second: 12, Microsecond: 13, OffsetSeconds: 7200}) {
		t.Error(value.Fields())
	}
	if pgsid.WrapTimetz(value).Value.Zone != -7200 || value.OffsetSeconds() != 7200 || value.Microseconds() != 36672000013 {
		t.Error(value)
	}
	if value.Clock() != pgsid.MustNewTime(10, 11, 12, 13) || (pgsid.Timetz{}).String() != "00:00:00.000000+00:00" {
		t.Error(value.Clock())
	}
	for _, offset := range []int32{57599, -57599} {
		if got := pgsid.MustTimetzOf(value.Clock(), offset); got.OffsetSeconds() != offset {
			t.Error(got)
		}
	}
	for _, offset := range []int32{57600, -57600, -1 << 31, 1<<31 - 1} {
		if got := shownNumeric(pgsid.TimetzOf(value.Clock(), offset)); got != "22009 time zone displacement out of range" {
			t.Errorf("%d: %s", offset, got)
		}
	}
	for _, item := range []struct {
		left, right string
		order       int
	}{
		{"10:00:00+02:00", "08:00:00+00:00", -1},
		{"09:00:00+02:00", "08:00:00+00:00", -1},
		{"00:30:00+02:00", "23:00:00+00:00", -1},
		{"23:00:00-02:00", "01:00:00+00:00", 1},
		{"24:00:00+00:00", "00:00:00+00:00", 1},
		{"10:00:00+02:00", "10:00:00+02:00", 0},
	} {
		left, right := pgsid.MustParseTimetz(item.left), pgsid.MustParseTimetz(item.right)
		equal := item.order == 0
		if left.Compare(right) != item.order || right.Compare(left) != -item.order || left.Equal(right) != equal ||
			(left == right) != equal || (left.Key() == right.Key()) != equal {
			t.Errorf("%s against %s", left, right)
		}
	}
	for value, utc := range map[string]string{
		"10:00:00+02:00": "08:00:00", "00:30:00+02:00": "22:30:00", "24:00:00+00:00": "00:00:00",
		"24:00:00+02:00": "22:00:00", "23:30:00-02:00": "01:30:00",
	} {
		if got := pgsid.MustParseTimetz(value).UTC(); got != pgsid.MustParseTime(utc) {
			t.Errorf("%s at UTC is %s", value, got)
		}
	}
}

func TestTimesConvertWithTime(t *testing.T) {
	for _, location := range []*time.Location{time.UTC, time.FixedZone("", 7200)} {
		at := time.Date(2026, 12, 20, 10, 11, 12, 1999, location)
		if got := pgsid.TimeFromTime(at); got.Microseconds() != 36672000001 {
			t.Error(got)
		}
		_, offset := at.Zone()
		if got := pgsid.MustTimetzFromTime(at); got != pgsid.MustNewTimetz(10, 11, 12, 1, int32(offset)) {
			t.Error(got)
		}
	}
	if got := shownNumeric(pgsid.TimetzFromTime(time.Date(2026, 1, 1, 0, 0, 0, 0, time.FixedZone("", 57600)))); got != "22009 time zone displacement out of range" {
		t.Error(got)
	}
	at, ok := pgsid.MustParseTimetz("10:11:12+02:00").Time()
	if _, offset := at.Zone(); !ok || offset != 7200 || at.Format("2006-01-02T15:04:05") != "0000-01-01T10:11:12" {
		t.Error(at, ok)
	}
	if at, ok := pgsid.MustNewTime(10, 11, 12, 1).Time(); !ok || !at.Equal(time.Date(0, 1, 1, 10, 11, 12, 1000, time.UTC)) {
		t.Error(at, ok)
	}
	if _, ok := pgsid.MustNewTime(24, 0, 0, 0).Time(); ok {
		t.Error("24:00:00 has no time")
	}
	if _, ok := pgsid.MustParseTimetz("24:00:00Z").Time(); ok {
		t.Error("24:00:00 has no time")
	}
}

func TestTimesMoveThroughPgx(t *testing.T) {
	types := pgtype.NewMap()
	for _, value := range []pgsid.Time{{}, pgsid.MustNewTime(24, 0, 0, 0), pgsid.MustNewTime(23, 59, 59, 999999)} {
		for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
			sent, err := types.Encode(pgtype.TimeOID, format, value, nil)
			var read pgsid.Time
			if err != nil || types.Scan(pgtype.TimeOID, format, sent, &read) != nil || read != value {
				t.Errorf("%s in format %d: %q %v", value, format, sent, err)
			}
		}
	}
	if err := new(pgsid.Time).ScanTime(pgtype.Time{Microseconds: 86400000001, Valid: true}); err == nil {
		t.Error("a count past the day read as a time")
	}
	for from, want := range map[string]string{
		"10:11:12+02":        "10:11:12.000000+02:00",
		"10:11:12.5-05:30":   "10:11:12.500000-05:30",
		"10:11:12+05:30:15":  "10:11:12.000000+05:30:15",
		"24:00:00-15:59:59":  "24:00:00.000000-15:59:59",
		"00:00:00+15:59:59":  "00:00:00.000000+15:59:59",
		"08:00:00.000001+00": "08:00:00.000001+00:00",
	} {
		var read pgsid.Timetz
		if err := read.ScanText(pgtype.Text{String: from, Valid: true}); err != nil {
			t.Error(from, err)
		}
		if sent, err := read.TextValue(); err != nil || sent.String != want {
			t.Errorf("%s sent as %q, %v", from, sent.String, err)
		}
	}
	for _, refused := range []pgtype.Text{{}, {String: "10:11:12", Valid: true}, {String: "10:11:12+16", Valid: true}} {
		if new(pgsid.Timetz).ScanText(refused) == nil {
			t.Errorf("%q read as a timetz", refused.String)
		}
	}
}

func TestTimesAreJSONText(t *testing.T) {
	type row struct {
		At   pgsid.Time
		Zone pgsid.Timetz
	}
	written, err := json.Marshal(row{pgsid.MustNewTime(10, 11, 12, 0), pgsid.MustNewTimetz(10, 11, 12, 0, 0)})
	if err != nil || string(written) != `{"At":"10:11:12.000000","Zone":"10:11:12.000000+00:00"}` {
		t.Error(string(written), err)
	}
	var read row
	if err := json.Unmarshal(written, &read); err != nil || read.At.Microseconds() != 36672000000 || read.Zone.OffsetSeconds() != 0 {
		t.Error(read, err)
	}
	if json.Unmarshal([]byte(`"10:11"`), new(pgsid.Time)) == nil || json.Unmarshal([]byte(`"10:11:12"`), new(pgsid.Timetz)) == nil {
		t.Error("other text read")
	}
}

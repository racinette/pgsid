package pgsid_test

import (
	"encoding/json"
	"math"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
)

func dateDays(d pgsid.Date) int { return pgsid.WrapDate(d).Value }

func TestDatesAreMadeFromAnAstronomicalYearAMonthAndADay(t *testing.T) {
	for _, item := range []struct {
		value pgsid.Date
		text  string
		days  int
	}{
		{pgsid.MustNewDate(2026, 12, 20), "2026-12-20", 9850},
		{pgsid.MustNewDate(2000, 1, 1), "2000-01-01", 0},
		{pgsid.Date{}, "2000-01-01", 0},
		{pgsid.MustNewDate(2024, 2, 29), "2024-02-29", 8825},
		{pgsid.MustNewDate(-4713, 11, 24), "-004713-11-24", -2451545},
		{pgsid.MustNewDate(5874897, 12, 31), "+5874897-12-31", 2145031948},
		{pgsid.MustNewDate(0, 1, 1), "0000-01-01", -730485},
		{pgsid.MustNewDate(-43, 3, 15), "-000043-03-15", -746117},
		{pgsid.MustNewDate(10000, 1, 1), "+010000-01-01", 2921940},
		{pgsid.DateInfinity, "infinity", math.MaxInt32},
		{pgsid.DateNegInfinity, "-infinity", math.MinInt32},
	} {
		if item.value.String() != item.text || item.value.Key() != item.text || dateDays(item.value) != item.days {
			t.Errorf("%s: %s %s %d", item.text, item.value, item.value.Key(), dateDays(item.value))
		}
		if read := pgsid.MustParseDate(item.text); read != item.value || !read.Equal(item.value) {
			t.Errorf("%s read as %s", item.text, read)
		}
		if held := pgsid.UnwrapDate(item.days); held != item.value {
			t.Errorf("%d held as %s", item.days, held)
		}
	}
	for _, item := range []struct {
		year, month, day int32
		want             string
	}{
		{2026, 2, 30, "22008 date field value out of range: 2026-02-30"},
		{2026, 13, 1, "22008 date field value out of range: 2026-13-01"},
		{2026, 1, 0, "22008 date field value out of range: 2026-01-00"},
		{-43, 2, 30, "22008 date field value out of range: -43-02-30"},
		{-4713, 11, 23, "22008 date out of range: -4713-11-23"},
		{5874898, 1, 1, "22008 date out of range: 5874898-01-01"},
	} {
		if got := shownNumeric(pgsid.NewDate(item.year, item.month, item.day)); got != item.want {
			t.Errorf("%s, want %s", got, item.want)
		}
	}
	defer func() {
		if recover() == nil {
			t.Error("MustNewDate did not panic")
		}
	}()
	pgsid.MustNewDate(2026, 2, 30)
}

func TestOtherDateTextIsRefused(t *testing.T) {
	for _, text := range []string{"01/02/2026", "20261220", "0044-03-15 BC", " 2026-12-20", ""} {
		if got, want := shownNumeric(pgsid.ParseDate(text)), `22007 invalid input syntax for type date: "`+text+`"`; got != want {
			t.Errorf("%s, want %s", got, want)
		}
	}
	if got := shownNumeric(pgsid.ParseDate("2026-02-30")); got != `22008 date/time field value out of range: "2026-02-30"` {
		t.Error(got)
	}
	if got := shownNumeric(pgsid.ParseDate("-004713-11-17")); got != `22008 date out of range: "-004713-11-17"` {
		t.Error(got)
	}
}

func TestDatesReadTheirFields(t *testing.T) {
	if year, month, day, ok := pgsid.MustNewDate(0, 1, 2).YMD(); year != 0 || month != 1 || day != 2 || !ok {
		t.Error(year, month, day, ok)
	}
	for _, infinity := range []pgsid.Date{pgsid.DateInfinity, pgsid.DateNegInfinity} {
		if _, _, _, ok := infinity.YMD(); ok || infinity.IsFinite() {
			t.Errorf("%s has fields", infinity)
		}
		if _, ok := infinity.Time(); ok {
			t.Errorf("%s has a time", infinity)
		}
	}
	if !pgsid.MustNewDate(0, 1, 1).IsFinite() {
		t.Error("a day is finite")
	}
}

func TestDatesConvertWithTime(t *testing.T) {
	west := time.FixedZone("", -10*3600)
	at := time.Date(2026, 12, 20, 23, 30, 0, 0, west)
	if got := pgsid.MustDateFromTime(at); got != pgsid.MustNewDate(2026, 12, 20) {
		t.Error(got)
	}
	if got := pgsid.MustDateFromTime(at.UTC()); got != pgsid.MustNewDate(2026, 12, 21) {
		t.Error(got)
	}
	for _, day := range []pgsid.Date{
		pgsid.MustNewDate(-4713, 11, 24), pgsid.MustNewDate(-43, 3, 15), pgsid.MustNewDate(1969, 12, 31),
		pgsid.MustNewDate(2026, 12, 20), pgsid.MustNewDate(5874897, 12, 31),
	} {
		midnight, ok := day.Time()
		year, month, date, _ := day.YMD()
		if !ok || !midnight.Equal(time.Date(int(year), time.Month(month), int(date), 0, 0, 0, 0, time.UTC)) || midnight.Location() != time.UTC {
			t.Errorf("%s: %s %v", day, midnight, ok)
		}
		if back := pgsid.MustDateFromTime(midnight); back != day {
			t.Errorf("%s came back as %s", day, back)
		}
	}
	for _, year := range []int{-4714, 5874898, 5881580, -5877641, 1 << 40, -(1 << 40)} {
		if got := shownNumeric(pgsid.DateFromTime(time.Date(year, 7, 11, 0, 0, 0, 0, time.UTC))); got != "22008 date out of range" {
			t.Errorf("%d: %s", year, got)
		}
	}
}

func TestDateOrderIsTheServers(t *testing.T) {
	ordered := []pgsid.Date{
		pgsid.DateNegInfinity, pgsid.MustNewDate(-4713, 11, 24), pgsid.MustNewDate(0, 12, 31),
		pgsid.MustNewDate(1, 1, 1), pgsid.MustNewDate(2026, 12, 20), pgsid.MustNewDate(5874897, 12, 31),
		pgsid.DateInfinity,
	}
	for left, a := range ordered {
		for right, b := range ordered {
			want := 0
			if left < right {
				want = -1
			} else if left > right {
				want = 1
			}
			if got := a.Compare(b); got != want {
				t.Errorf("%s against %s: %d", a, b, got)
			}
			if a.Equal(b) != (left == right) || (a == b) != (left == right) || (a.Key() == b.Key()) != (left == right) {
				t.Errorf("%s and %s", a, b)
			}
		}
	}
}

// The codecs of pgx carry each date exactly, in both formats.
func TestDatesMoveThroughPgx(t *testing.T) {
	types := pgtype.NewMap()
	for _, item := range []struct {
		value pgsid.Date
		text  string
	}{
		{pgsid.MustNewDate(2000, 1, 1), "2000-01-01"},
		{pgsid.MustNewDate(1, 1, 1), "0001-01-01"},
		{pgsid.MustNewDate(0, 12, 31), "0001-12-31 BC"},
		{pgsid.MustNewDate(-4713, 11, 24), "4714-11-24 BC"},
		{pgsid.MustNewDate(5874897, 12, 31), "5874897-12-31"},
		{pgsid.MustNewDate(10000, 1, 1), "10000-01-01"},
		{pgsid.DateInfinity, "infinity"},
		{pgsid.DateNegInfinity, "-infinity"},
		// The server holds a few days before those it reads.
		{pgsid.UnwrapDate(-2451552), "4714-11-17 BC"},
	} {
		text, err := types.Encode(pgtype.DateOID, pgtype.TextFormatCode, item.value, nil)
		if err != nil || string(text) != item.text {
			t.Errorf("%s sent as %q, %v", item.value, text, err)
		}
		if spoken, err := item.value.TextValue(); err != nil || spoken.String != item.text {
			t.Errorf("%s sent as %q, %v", item.value, spoken.String, err)
		}
		binary, err := types.Encode(pgtype.DateOID, pgtype.BinaryFormatCode, item.value, nil)
		days := uint32(int32(dateDays(item.value)))
		if err != nil || len(binary) != 4 || uint32(binary[0])<<24|uint32(binary[1])<<16|uint32(binary[2])<<8|uint32(binary[3]) != days {
			t.Errorf("%s sent as %x, %v", item.value, binary, err)
		}
		for format, from := range map[int16][]byte{pgtype.TextFormatCode: text, pgtype.BinaryFormatCode: binary} {
			var date pgsid.Date
			if err := types.Scan(pgtype.DateOID, format, from, &date); err != nil || date != item.value {
				t.Errorf("%s in format %d read as %s, %v", item.value, format, date, err)
			}
		}
	}
	var date pgsid.Date
	if err := types.Scan(pgtype.DateOID, pgtype.BinaryFormatCode, nil, &date); err == nil {
		t.Error("NULL read as a date")
	}
	stored := pgsid.UnwrapDate(-2451552)
	if year, month, day, _ := stored.YMD(); year != -4713 || month != 11 || day != 17 || stored.String() != "-004713-11-17" {
		t.Error(stored)
	}
}

func TestDatesAreJSONText(t *testing.T) {
	written, err := json.Marshal(map[pgsid.Date]pgsid.Date{pgsid.MustNewDate(2026, 12, 20): pgsid.DateInfinity})
	if err != nil || string(written) != `{"2026-12-20":"infinity"}` {
		t.Error(string(written), err)
	}
	var read map[pgsid.Date]pgsid.Date
	if err := json.Unmarshal(written, &read); err != nil || read[pgsid.MustNewDate(2026, 12, 20)] != pgsid.DateInfinity {
		t.Error(read, err)
	}
	for _, refused := range []string{`"20261220"`, `null`, `1`} {
		if json.Unmarshal([]byte(refused), new(pgsid.Date)) == nil {
			t.Errorf("%s read as a date", refused)
		}
	}
}

// What a check reads is the count itself, whose making allocates nothing.
func TestAWrappedClockOrDateIsWhatTheValueHolds(t *testing.T) {
	date, clock, zoned := pgsid.MustNewDate(2026, 12, 20), pgsid.MustNewTime(10, 11, 12, 0), pgsid.MustNewTimetz(10, 11, 12, 0, 7200)
	var days checkruntime.DateValue
	var count checkruntime.TimeValue
	var both checkruntime.TimetzValue
	if allocated := testing.AllocsPerRun(100, func() {
		days, count, both = pgsid.WrapDate(date), pgsid.WrapTime(clock), pgsid.WrapTimetz(zoned)
	}); allocated != 0 {
		t.Errorf("wrapping allocates %v times", allocated)
	}
	if days.Kind != checkruntime.DateValueValue || days.Value != 9850 || count.Value != 36672000000 ||
		both.Value != (checkruntime.TimetzPayload{Time: 36672000000, Zone: -7200}) {
		t.Error(days, count, both)
	}
}

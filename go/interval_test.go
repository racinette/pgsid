package pgsid_test

import (
	"encoding/json"
	"math"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

func intervalValues() []pgsid.Interval {
	return []pgsid.Interval{
		{},
		pgsid.IntervalOf(1, 0, 0),
		pgsid.IntervalOf(0, 30, 0),
		pgsid.IntervalOf(1, -30, 0),
		pgsid.IntervalOf(0, 31, 0),
		pgsid.IntervalOf(0, 29, 86400000001),
		pgsid.IntervalOf(0, 1, 0),
		pgsid.IntervalOf(0, 0, 86400000000),
		pgsid.IntervalOf(0, 0, -1),
		pgsid.IntervalOf(1, 2, 3),
		pgsid.IntervalOf(14, 25, 18367500000),
		pgsid.IntervalOf(-14, 40, -91806500000),
		pgsid.IntervalOf(0, 0, math.MinInt64),
		pgsid.IntervalOf(math.MaxInt32, math.MaxInt32, math.MaxInt64-1),
		pgsid.IntervalOf(math.MinInt32, math.MinInt32, math.MinInt64+1),
		pgsid.IntervalInfinity,
		pgsid.IntervalNegInfinity,
	}
}

func hasCounts(t *testing.T, value pgsid.Interval, months, days int32, microseconds int64) {
	t.Helper()
	if m, d, us, ok := value.Parts(); !ok || m != months || d != days || us != microseconds {
		t.Errorf("%s: %d %d %d %t, want %d %d %d", value, m, d, us, ok, months, days, microseconds)
	}
}

func TestIntervalPartsFoldIntoThreeCounts(t *testing.T) {
	hasCounts(t, pgsid.MustNewInterval(pgsid.IntervalParts{}), 0, 0, 0)
	all := pgsid.MustNewInterval(pgsid.IntervalParts{
		Years: 1, Months: 2, Weeks: 3, Days: 4, Hours: 5, Minutes: 6, Seconds: 7, Microseconds: 500000,
	})
	hasCounts(t, all, 14, 25, 18367500000)
	if all.String() != "P1Y2M25DT5H6M7.5S" {
		t.Error(all)
	}
	for _, parts := range []pgsid.IntervalParts{
		{Years: 178956971},
		{Weeks: 306783378, Days: 2},
		{Months: math.MaxInt32, Days: math.MaxInt32, Microseconds: math.MaxInt64},
		{Seconds: 1, Microseconds: math.MaxInt64},
	} {
		if got := shownNumeric(pgsid.NewInterval(parts)); got != "22008 interval out of range" {
			t.Errorf("%v: %s", parts, got)
		}
	}
}

func TestReservedCountsAreTheInfinities(t *testing.T) {
	if !pgsid.IntervalOf(math.MaxInt32, math.MaxInt32, math.MaxInt64).IsIdentical(pgsid.IntervalInfinity) ||
		!pgsid.IntervalOf(math.MaxInt32, math.MaxInt32, math.MaxInt64-1).IsFinite() {
		t.Error("the greatest counts")
	}
	for text, value := range map[string]pgsid.Interval{
		"infinity": pgsid.IntervalInfinity, "-infinity": pgsid.IntervalNegInfinity,
	} {
		_, _, _, parts := value.Parts()
		_, fields := value.Fields()
		_, duration := value.Duration()
		if value.IsFinite() || parts || fields || duration || value.String() != text || value.Key() != text ||
			!pgsid.MustParseInterval(text).IsIdentical(value) {
			t.Errorf("%s: %s", text, value)
		}
	}
}

func TestIntervalTextIsReadInTheISOFormAlone(t *testing.T) {
	for text, want := range map[string]string{
		"P1Y2M3DT4H5M6.789S": "ok P1Y2M3DT4H5M6.789S",
		"P1Y2M3W4D":          "ok P1Y2M25D",
		"P1.5M":              "ok P1M15D",
		"PT0.0000015S":       "ok PT0.000001S",
		"1 year":             `22007 invalid input syntax for type interval: "1 year"`,
		"P":                  `22007 invalid input syntax for type interval: "P"`,
		"-P1Y":               `22007 invalid input syntax for type interval: "-P1Y"`,
		"p1y":                `22007 invalid input syntax for type interval: "p1y"`,
		"":                   `22007 invalid input syntax for type interval: ""`,
		"P2147483648M":       `22015 interval field value out of range: "P2147483648M"`,
		"P178956971Y":        "22008 interval out of range",
	} {
		if got := shownNumeric(pgsid.ParseInterval(text)); got != want {
			t.Errorf("%s, want %s", got, want)
		}
	}
	for _, value := range intervalValues() {
		if !pgsid.MustParseInterval(value.String()).IsIdentical(value) {
			t.Errorf("%s is not read back", value)
		}
	}
	if value := pgsid.MustParseInterval("PT0x1.23456789abcdefS"); !value.IsIdentical(pgsid.IntervalOf(0, 0, 1137778)) {
		t.Errorf("a long hexadecimal number reads as %s", value)
	}
	if _, err := pgsid.ParseInterval("PT1e-310S"); err == nil {
		t.Error("a number below the normal doubles is read")
	}
}

func TestIntervalFieldsHaveTheSignOfTheirCount(t *testing.T) {
	want := pgsid.IntervalFields{
		Years: -1, Months: -2, Days: 40, Hours: -25, Minutes: -30, Seconds: -6, Microseconds: -500000,
	}
	if fields, ok := pgsid.IntervalOf(-14, 40, -91806500000).Fields(); !ok || fields != want {
		t.Error(fields, ok)
	}
	if fields, _ := pgsid.IntervalOf(0, 0, math.MaxInt64).Fields(); fields.Hours != 2562047788 {
		t.Error(fields)
	}
}

func TestIntervalEqualityReckonsAndIdentityDoesNot(t *testing.T) {
	if reflect.TypeFor[pgsid.Interval]().Comparable() || reflect.TypeFor[pgsid.Null[pgsid.Interval]]().Comparable() {
		t.Error("intervals are compared by ==")
	}
	month, days := pgsid.IntervalOf(1, 0, 0), pgsid.IntervalOf(0, 30, 0)
	if !month.Equal(days) || month.IsIdentical(days) || month.Key() != "30/0" || days.Key() != "30/0" {
		t.Error(month.Key(), days.Key())
	}
	if key := pgsid.IntervalOf(0, 0, -1).Key(); key != "-1/86399999999" {
		t.Error(key)
	}
	for _, order := range []struct {
		left, right pgsid.Interval
		want        int
	}{
		{pgsid.IntervalOf(1, -30, 0), pgsid.Interval{}, 0},
		{month, pgsid.IntervalOf(0, 31, 0), -1},
		{month, pgsid.IntervalOf(0, 29, 86400000001), -1},
		{pgsid.IntervalInfinity, pgsid.IntervalOf(math.MaxInt32, math.MaxInt32, math.MaxInt64-1), 1},
		{pgsid.IntervalNegInfinity, pgsid.IntervalInfinity, -1},
	} {
		if got := order.left.Compare(order.right); got != order.want {
			t.Errorf("%s and %s: %d", order.left, order.right, got)
		}
	}
	for _, left := range intervalValues() {
		for _, right := range intervalValues() {
			equal := left.Equal(right)
			if (left.Compare(right) == 0) != equal || (left.Key() == right.Key()) != equal {
				t.Errorf("%s and %s", left, right)
			}
		}
	}
}

func TestADurationIsMicrosecondsAlone(t *testing.T) {
	for duration, microseconds := range map[time.Duration]int64{
		1999 * time.Nanosecond: 1,
		-1 * time.Nanosecond:   -1,
		-time.Microsecond:      -1,
		time.Hour:              3600000000,
		math.MinInt64:          -9223372036854776,
	} {
		hasCounts(t, pgsid.IntervalFromDuration(duration), 0, 0, microseconds)
	}
	if duration, ok := pgsid.IntervalOf(0, 0, 3600000000).Duration(); !ok || duration != time.Hour {
		t.Error(duration, ok)
	}
	for _, value := range []pgsid.Interval{
		pgsid.IntervalOf(0, 1, 0), pgsid.IntervalOf(1, 0, 0), pgsid.IntervalOf(0, 0, math.MaxInt64-1),
	} {
		if duration, ok := value.Duration(); ok {
			t.Errorf("%s: %s", value, duration)
		}
	}
}

func TestIntervalsAreReadAndWrittenByPgx(t *testing.T) {
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	for _, value := range intervalValues() {
		for _, format := range []int16{pgtype.BinaryFormatCode, pgtype.TextFormatCode} {
			wire, err := m.Encode(pgtype.IntervalOID, format, value, nil)
			if err != nil {
				t.Fatal(err)
			}
			var read pgsid.Interval
			if err := m.Scan(pgtype.IntervalOID, format, wire, &read); err != nil || !read.IsIdentical(value) {
				t.Errorf("%s in format %d: %s, %v", value, format, read, err)
			}
			if err := m.Scan(pgtype.IntervalOID, format, nil, &read); err == nil {
				t.Error("a NULL is read")
			}
		}
	}
	for text, want := range map[string]pgsid.Interval{
		"-1 years -2 mons +40 days -25:30:06.5": pgsid.IntervalOf(-14, 40, -91806500000),
		"00:00:00":                              {},
		"1 mon":                                 pgsid.IntervalOf(1, 0, 0),
		"-2562047788:00:54.775808":              pgsid.IntervalOf(0, 0, math.MinInt64),
		"178956970 years 7 mons 2147483647 days 2562047788:00:54.775806":     pgsid.IntervalOf(math.MaxInt32, math.MaxInt32, math.MaxInt64-1),
		"-178956970 years -8 mons -2147483648 days -2562047788:00:54.775807": pgsid.IntervalOf(math.MinInt32, math.MinInt32, math.MinInt64+1),
		"P178956970Y7M2147483647DT2562047788H54.775806S":                     pgsid.IntervalOf(math.MaxInt32, math.MaxInt32, math.MaxInt64-1),
	} {
		var read pgsid.Interval
		if err := m.Scan(pgtype.IntervalOID, pgtype.TextFormatCode, []byte(text), &read); err != nil || !read.IsIdentical(want) {
			t.Errorf("%s: %s, %v", text, read, err)
		}
	}
	for _, text := range []string{
		"", "@ 1 year", "1-2 3 4:05:06", "+1-2 +3 +4:05:06", "1 day ago", "4:05:06",
		"2562047788:00:54.775808", "2562047789:00:00", "178956970 years 8 mons", "9999999999999 days",
	} {
		read := pgsid.IntervalOf(1, 2, 3)
		if err := m.Scan(pgtype.IntervalOID, pgtype.TextFormatCode, []byte(text), &read); err == nil || !read.IsIdentical(pgsid.IntervalOf(1, 2, 3)) {
			t.Errorf("%q is read as %s", text, read)
		}
	}
}

func TestIntervalJSONIsItsText(t *testing.T) {
	written, err := json.Marshal([]pgsid.Interval{pgsid.IntervalOf(1, 2, 3), pgsid.IntervalInfinity})
	if err != nil || string(written) != `["P1M2DT0.000003S","infinity"]` {
		t.Fatal(string(written), err)
	}
	var read []pgsid.Interval
	if err := json.Unmarshal(written, &read); err != nil || !read[0].IsIdentical(pgsid.IntervalOf(1, 2, 3)) || read[1].IsFinite() {
		t.Error(read, err)
	}
	var one pgsid.Interval
	if err := json.Unmarshal([]byte(`"1 day"`), &one); err == nil || !strings.Contains(err.Error(), "interval") {
		t.Error(err)
	}
	if json.Unmarshal([]byte(`5`), &one) == nil {
		t.Error("a JSON number is read")
	}
}

package pgsid_test

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
)

func timestampCount(value pgsid.Timestamp) int64     { return pgsid.WrapTimestamp(value).Value }
func timestamptzCount(value pgsid.Timestamptz) int64 { return pgsid.WrapTimestamptz(value).Value }

func known[T any](value T) pgsid.Null[T] { return pgsid.Null[T]{V: value, Valid: true} }

const unixEpoch = 946684800000000

func epoch(count int64) pgsid.Timestamptz {
	return pgsid.MustTimestamptzFromEpochMicroseconds(pgsid.NumericFromInt64(count))
}

func TestTimestampsAreMadeAndWritten(t *testing.T) {
	for _, item := range []struct {
		value pgsid.Timestamp
		text  string
		count int64
	}{
		{pgsid.Timestamp{}, "2000-01-01T00:00:00.000000", 0},
		{pgsid.MustNewTimestamp(2026, 12, 20, 10, 11, 12, 500000), "2026-12-20T10:11:12.500000", 851076672500000},
		{pgsid.MustNewTimestamp(2026, 12, 20, 23, 59, 60, 0), "2026-12-21T00:00:00.000000", 851126400000000},
		{pgsid.MustNewTimestamp(2026, 12, 20, 24, 0, 0, 0), "2026-12-21T00:00:00.000000", 851126400000000},
		{pgsid.MustNewTimestamp(1970, 1, 1, 0, 0, 0, 0), "1970-01-01T00:00:00.000000", -unixEpoch},
		{pgsid.MustNewTimestamp(0, 1, 1, 0, 0, 0, 0), "0000-01-01T00:00:00.000000", -63113904000000000},
		{pgsid.MustNewTimestamp(-4713, 11, 24, 0, 0, 0, 0), "-004713-11-24T00:00:00.000000", -211813488000000000},
		{pgsid.MustNewTimestamp(294276, 12, 31, 23, 59, 59, 999999), "+294276-12-31T23:59:59.999999", 9223371331199999999},
		{pgsid.TimestampInfinity, "infinity", math.MaxInt64},
		{pgsid.TimestampNegInfinity, "-infinity", math.MinInt64},
	} {
		if item.value.String() != item.text || item.value.Key() != item.text || timestampCount(item.value) != item.count {
			t.Errorf("%s: %s %d", item.text, item.value, timestampCount(item.value))
		}
		if read := pgsid.MustParseTimestamp(item.text); read != item.value || !read.Equal(item.value) {
			t.Errorf("%s read as %s", item.text, read)
		}
		zoned := pgsid.UnwrapTimestamptz(item.count)
		text := item.text
		if item.value.IsFinite() {
			text += "Z"
		}
		if zoned.String() != text || zoned.Key() != text || pgsid.MustParseTimestamptz(text) != zoned {
			t.Errorf("%s: %s", text, zoned)
		}
		if counted := pgsid.MustTimestamptzFromEpochMicroseconds(zoned.EpochMicroseconds()); counted != zoned {
			t.Errorf("%s counted as %s", zoned, counted)
		}
		if clock, finite := item.value.Time(); finite != item.value.IsFinite() || finite && pgsid.MustTimestampFromTime(clock) != item.value {
			t.Errorf("%s: %s", item.text, clock)
		}
		if instant, finite := zoned.Time(); finite != zoned.IsFinite() || finite && pgsid.MustTimestamptzFromTime(instant) != zoned {
			t.Errorf("%s: %s", item.text, instant)
		}
		fields, finite := item.value.Fields()
		if finite != item.value.IsFinite() || finite && pgsid.MustNewTimestamp(
			fields.Year, fields.Month, fields.Day, fields.Hour, fields.Minute, fields.Second, fields.Microsecond,
		) != item.value {
			t.Errorf("%s: %v", item.text, fields)
		}
	}
	if fields, _ := pgsid.MustNewTimestamp(-43, 3, 15, 1, 2, 3, 4).Fields(); fields != (pgsid.TimestampFields{-43, 3, 15, 1, 2, 3, 4}) {
		t.Error(fields)
	}
}

func TestTimestampRefusals(t *testing.T) {
	for _, item := range []struct {
		fields [7]int32
		want   string
	}{
		{[7]int32{2026, 2, 30}, "22008 date field value out of range: 2026-02-30"},
		{[7]int32{2026, 12, 20, 25}, "22008 time field value out of range: 25:00:00"},
		{[7]int32{2026, 12, 20, 10, 60}, "22008 time field value out of range: 10:60:00"},
		{[7]int32{2026, 12, 20, 23, 59, 60, 1}, "22008 time field value out of range: 23:59:60.000001"},
		{[7]int32{2026, 12, 20, 24, 0, 0, 1}, "22008 time field value out of range: 24:00:00.000001"},
		{[7]int32{294277, 1, 1}, "22008 timestamp out of range: 294277-01-01 0:00:00"},
		{[7]int32{-4713, 11, 23, 23, 59, 59, 999999}, "22008 timestamp out of range: -4713-11-23 23:59:59.999999"},
	} {
		f := item.fields
		if got := shownNumeric(pgsid.NewTimestamp(f[0], f[1], f[2], f[3], f[4], f[5], f[6])); got != item.want {
			t.Errorf("%v gives %s", f, got)
		}
	}
	for _, text := range []string{"2026-12-20T10:11:12Z", "2026-12-20T10:11:12+05:30", "2026-12-20 10:11:12", ""} {
		if got, want := shownNumeric(pgsid.ParseTimestamp(text)), `22007 invalid input syntax for type timestamp: "`+text+`"`; got != want {
			t.Error(got)
		}
	}
	for text, want := range map[string]string{
		"2026-12-20T10:11:12":         "22007 invalid input syntax for type timestamp with time zone: ",
		"2026-12-20 10:11:12Z":        "22007 invalid input syntax for type timestamp with time zone: ",
		"2026-12-20T10:11:12+05":      "22007 invalid input syntax for type timestamp with time zone: ",
		"2026-12-20t10:11:12z":        "22007 invalid input syntax for type timestamp with time zone: ",
		"2026-12-20T10:11:12+16:00":   "22009 time zone displacement out of range: ",
		"2026-12-20T25:11:12Z":        "22008 date/time field value out of range: ",
		"+294277-01-01T00:00:00Z":     "22008 timestamp out of range: ",
		"-004713-11-23T23:59:59.999Z": "22008 timestamp out of range: ",
	} {
		if got := shownNumeric(pgsid.ParseTimestamptz(text)); got != want+`"`+text+`"` {
			t.Error(got)
		}
	}
	for text, want := range map[string]string{
		"9224318016000000000":  "22008 timestamp out of range",
		"-210866803200000001":  "22008 timestamp out of range",
		"9224318721654775807":  "22008 timestamp out of range",
		"18446744073709551616": "22008 timestamp out of range",
		"NaN":                  "22008 timestamp cannot be NaN",
		"1.5":                  "22023 timestamp cannot have a fraction of a microsecond",
	} {
		if got := shownNumeric(pgsid.TimestamptzFromEpochMicroseconds(pgsid.MustParseNumeric(text))); got != want {
			t.Errorf("%s gives %s", text, got)
		}
	}
	for _, far := range []time.Time{
		time.Date(294277, 1, 1, 0, 0, 0, 0, time.UTC),
		time.Date(-4713, 11, 23, 23, 59, 59, 999999999, time.UTC),
		time.Unix(math.MaxInt64, 0),
		time.Unix(math.MinInt64, 0),
		time.Unix(1<<40+946684800, 0),
		time.Unix(math.MaxInt64/1000000+946684800, 775807000),
		time.Unix(math.MinInt64/1000000+946684800-1, 224192000),
	} {
		if got := shownNumeric(pgsid.TimestamptzFromTime(far)); got != "22008 timestamp out of range" && far.Unix() != 1<<40+946684800 {
			t.Errorf("%s gives %s", far, got)
		}
	}
}

func TestInstantsAreCountedFromTheUnixEpoch(t *testing.T) {
	for text, want := range map[string]string{
		"0":                   "1970-01-01T00:00:00.000000Z",
		"-1":                  "1969-12-31T23:59:59.999999Z",
		"1797761472500000":    "2026-12-20T10:11:12.500000Z",
		"5.00":                "1970-01-01T00:00:00.000005Z",
		"-210866803200000000": "-004713-11-24T00:00:00.000000Z",
		"9223372036854775807": "+294247-01-10T04:00:54.775807Z",
		"9223372036854775808": "+294247-01-10T04:00:54.775808Z",
		"9224318015999999999": "+294276-12-31T23:59:59.999999Z",
		"Infinity":            "infinity",
		"-Infinity":           "-infinity",
	} {
		count := pgsid.MustParseNumeric(text)
		value := pgsid.MustTimestamptzFromEpochMicroseconds(count)
		if value.String() != want || !value.EpochMicroseconds().Equal(count) {
			t.Errorf("%s is %s, counted %s", text, value, value.EpochMicroseconds())
		}
	}
	highest := pgsid.MustParseTimestamptz("+294276-12-31T23:59:59.999999Z").EpochMicroseconds()
	var refused *pgsid.SQLError
	if count, err := highest.Int64(); !errors.As(err, &refused) || refused.SQLState() != "22003" {
		t.Error(count, err)
	}
	if count, err := pgsid.MustParseTimestamptz("+294247-01-10T04:00:54.775807Z").EpochMicroseconds().Int64(); err != nil || count != math.MaxInt64 {
		t.Error(count, err)
	}
	// The microsecond that contains the instant.
	for nanoseconds, want := range map[int64]int64{1999: 1, -1: -1, -1000: -1, -1001: -2} {
		if value := pgsid.MustTimestamptzFromTime(time.Unix(0, nanoseconds)); value != epoch(want) {
			t.Errorf("%d nanoseconds is %s", nanoseconds, value)
		}
	}
	zone := time.FixedZone("", 5*3600+1800)
	local := time.Date(2026, 12, 20, 10, 11, 12, 0, zone)
	if pgsid.MustTimestampFromTime(local) != pgsid.MustParseTimestamp("2026-12-20T10:11:12") ||
		pgsid.MustTimestampFromTime(local.UTC()) != pgsid.MustParseTimestamp("2026-12-20T04:41:12") ||
		pgsid.MustTimestamptzFromTime(local) != pgsid.MustParseTimestamptz("2026-12-20T10:11:12+05:30") {
		t.Error(local)
	}
}

func TestTimestampsAreOrdered(t *testing.T) {
	ordered := []int64{math.MinInt64, -211813488000000000, -unixEpoch, 0, 1, 9223371331199999999, math.MaxInt64}
	for i, left := range ordered {
		for j, right := range ordered {
			want := 0
			if i < j {
				want = -1
			} else if i > j {
				want = 1
			}
			a, b := pgsid.UnwrapTimestamp(left), pgsid.UnwrapTimestamp(right)
			c, d := pgsid.UnwrapTimestamptz(left), pgsid.UnwrapTimestamptz(right)
			if a.Compare(b) != want || c.Compare(d) != want || a.Equal(b) != (want == 0) || c.Equal(d) != (want == 0) ||
				(a.Key() == b.Key()) != (want == 0) || (c.Key() == d.Key()) != (want == 0) {
				t.Errorf("%s and %s", a, b)
			}
		}
	}
}

func TestTextIsReadByTheSettings(t *testing.T) {
	style := func(order pgsid.DateStyleOrder) pgsid.Null[pgsid.DateStyle] {
		return known(pgsid.DateStyle{Format: pgsid.DateStyleFormatISO, Order: order})
	}
	mdy := pgsid.Settings{TimeZone: known(pgsid.TimeZone("UTC")), DateStyle: style(pgsid.DateStyleOrderMDY)}
	dmy := pgsid.Settings{TimeZone: known(pgsid.TimeZone("America/New_York")), DateStyle: style(pgsid.DateStyleOrderDMY)}
	if got := pgsid.MustReadTimestamptz(mdy, "01/02/2026 10:00").String(); got != "2026-01-02T10:00:00.000000Z" {
		t.Error(got)
	}
	if got := pgsid.MustReadTimestamptz(dmy, "01/02/2026 10:00").String(); got != "2026-02-01T15:00:00.000000Z" {
		t.Error(got)
	}
	if got := pgsid.MustReadTimestamptz(pgsid.Settings{}, "2026-01-02 10:00+02").String(); got != "2026-01-02T08:00:00.000000Z" {
		t.Error(got)
	}
	if got := shownNumeric(pgsid.ReadTimestamptz(mdy, "2026-02-30 10:00")); got != `22008 date/time field value out of range: "2026-02-30 10:00"` {
		t.Error(got)
	}
	for _, item := range []struct {
		settings pgsid.Settings
		text     string
		waits    string
	}{
		{pgsid.Settings{}, "2026-01-02 10:00", "timeZone"},
		{pgsid.Settings{}, "01/02/2026 10:00", "timeZone,dateStyle"},
		{mdy, "2026-01-02 10:00 EST", "timeZoneAbbreviations"},
		{pgsid.Settings{}, "é", "serverEncoding"},
		{mdy, "now", ""},
	} {
		func() {
			defer func() {
				failure, ok := recover().(pgsid.UnansweredError)
				if !ok || failure.Function != "timestamptz" || strings.Join(failure.Settings, ",") != item.waits {
					t.Errorf("%s: %v", item.text, failure)
				}
			}()
			_, _ = pgsid.ReadTimestamptz(item.settings, item.text)
		}()
	}
}

// The codecs of pgx carry each value exactly in the binary format, and this package's the text one.
func TestTimestampsMoveThroughPgx(t *testing.T) {
	plain, registered := pgtype.NewMap(), pgtype.NewMap()
	pgsid.RegisterCodecs(registered)
	pgsid.RegisterCodecs(registered)
	for _, item := range []struct {
		count int64
		text  string
	}{
		{0, "2000-01-01 00:00:00"},
		{1, "2000-01-01 00:00:00.000001"},
		{-1, "1999-12-31 23:59:59.999999"},
		{-unixEpoch, "1970-01-01 00:00:00"},
		{-unixEpoch - 1, "1969-12-31 23:59:59.999999"},
		{-63108806399500000, "0001-02-29 00:00:00.5 BC"},
		{252455616000000000, "10000-01-01 00:00:00"},
		{-211813488000000000, "4714-11-24 00:00:00 BC"},
		{9223371331199999999, "294276-12-31 23:59:59.999999"},
		// The server holds the moment after the last it reads.
		{9223371331200000000, "294277-01-01 00:00:00"},
		{math.MaxInt64, "infinity"},
		{math.MinInt64, "-infinity"},
	} {
		local, instant := pgsid.UnwrapTimestamp(item.count), pgsid.UnwrapTimestamptz(item.count)
		zoned := item.text
		if local.IsFinite() {
			zoned = strings.Replace(item.text+"+00", " BC+00", "+00 BC", 1)
		}
		for name, types := range map[string]*pgtype.Map{"pgx": plain, "pgsid": registered} {
			for _, from := range []struct {
				oid   uint32
				value any
				text  string
			}{{pgtype.TimestampOID, local, item.text}, {pgtype.TimestamptzOID, instant, zoned}} {
				sent, err := types.Encode(from.oid, pgtype.BinaryFormatCode, from.value, nil)
				if err != nil || len(sent) != 8 || int64(binary.BigEndian.Uint64(sent)) != item.count {
					t.Errorf("%s: %v sent as %x, %v", name, from.value, sent, err)
				}
				for format, received := range map[int16][]byte{pgtype.BinaryFormatCode: sent, pgtype.TextFormatCode: []byte(from.text)} {
					if name == "pgx" && format == pgtype.TextFormatCode {
						continue
					}
					var a pgsid.Timestamp
					var b pgsid.Timestamptz
					if from.oid == pgtype.TimestampOID {
						err = types.Scan(from.oid, format, received, &a)
						b = instant
					} else {
						err = types.Scan(from.oid, format, received, &b)
						a = local
					}
					if err != nil || a != local || b != instant {
						t.Errorf("%s: %s in format %d read as %s %s, %v", name, from.text, format, a, b, err)
					}
				}
			}
		}
	}
	var zoned []pgsid.Timestamptz
	if err := registered.Scan(pgtype.TimestamptzArrayOID, pgtype.TextFormatCode,
		[]byte(`{"12026-12-20 15:41:12.5+05:30","0044-03-15 00:00:00-04:56:02 BC"}`), &zoned); err != nil ||
		zoned[0].String() != "+012026-12-20T10:11:12.500000Z" || zoned[1].String() != "-000043-03-15T04:56:02.000000Z" {
		t.Error(zoned, err)
	}
	for _, text := range []string{"20/12/2026 10:11:12 UTC", "2026-12-20 10:11:12", ""} {
		var instant pgsid.Timestamptz
		if err := registered.Scan(pgtype.TimestamptzOID, pgtype.TextFormatCode, []byte(text), &instant); err == nil {
			t.Errorf("%q read as %s", text, instant)
		}
	}
	for _, oid := range []uint32{pgtype.TimestampOID, pgtype.TimestamptzOID} {
		for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
			if registered.Scan(oid, format, nil, new(pgsid.Timestamp)) == nil && registered.Scan(oid, format, nil, new(pgsid.Timestamptz)) == nil {
				t.Error("NULL read as a timestamp")
			}
		}
	}
}

func TestTimestampsAreJSONText(t *testing.T) {
	written, err := json.Marshal(map[pgsid.Timestamp]pgsid.Timestamptz{pgsid.Timestamp{}: epoch(0), pgsid.TimestampInfinity: pgsid.TimestamptzNegInfinity})
	if err != nil || string(written) != `{"2000-01-01T00:00:00.000000":"1970-01-01T00:00:00.000000Z","infinity":"-infinity"}` {
		t.Error(string(written), err)
	}
	var read map[pgsid.Timestamp]pgsid.Timestamptz
	if err := json.Unmarshal(written, &read); err != nil || read[pgsid.Timestamp{}] != epoch(0) {
		t.Error(read, err)
	}
	var refused *pgsid.SQLError
	if err := json.Unmarshal([]byte(`"2026-12-20T10:11:12"`), new(pgsid.Timestamptz)); !errors.As(err, &refused) {
		t.Error(err)
	}
}

// What a check reads is the count itself, whose making allocates nothing.
func TestAWrappedTimestampIsWhatTheValueHolds(t *testing.T) {
	local, instant := pgsid.MustNewTimestamp(2026, 12, 20, 10, 11, 12, 500000), pgsid.MustParseTimestamptz("2026-12-20T10:11:12.5Z")
	var clock checkruntime.TimestampValue
	var moment checkruntime.TimestamptzValue
	if allocated := testing.AllocsPerRun(100, func() {
		clock, moment = pgsid.WrapTimestamp(local), pgsid.WrapTimestamptz(instant)
	}); allocated != 0 {
		t.Errorf("wrapping allocates %v times", allocated)
	}
	if clock.Kind != checkruntime.TimestampValueValue || clock.Value != 851076672500000 || moment.Value != clock.Value {
		t.Error(clock, moment)
	}
}

// A range's bounds in a text row are read by this package's codecs too, where pgx's stop.
func TestRangesOfTimestampsReadText(t *testing.T) {
	types := pgtype.NewMap()
	pgsid.RegisterCodecs(types)
	first, last := pgsid.MustParseTimestamptz("-000043-03-15T04:56:02Z"), pgsid.MustParseTimestamptz("+012026-12-20T10:11:12.5Z")
	want := pgsid.RangeOf(pgsid.Inclusive(first), pgsid.Exclusive(last))
	const text = `["0044-03-15 00:00:00-04:56:02 BC","12026-12-20 15:41:12.5+05:30")`
	var span pgsid.Range[pgsid.Timestamptz]
	if err := types.Scan(pgtype.TstzrangeOID, pgtype.TextFormatCode, []byte(text), &span); err != nil || span != want {
		t.Error(span, err)
	}
	var many pgsid.Multirange[pgsid.Timestamptz]
	if err := types.Scan(pgtype.TstzmultirangeOID, pgtype.TextFormatCode, []byte("{"+text+"}"), &many); err != nil || len(many) != 1 || many[0] != want {
		t.Error(many, err)
	}
	var local pgsid.Range[pgsid.Timestamp]
	if err := types.Scan(pgtype.TsrangeOID, pgtype.TextFormatCode, []byte(`["0001-02-29 00:00:00 BC",infinity)`), &local); err != nil ||
		local != pgsid.RangeOf(pgsid.Inclusive(pgsid.MustNewTimestamp(0, 2, 29, 0, 0, 0, 0)), pgsid.Exclusive(pgsid.TimestampInfinity)) {
		t.Error(local, err)
	}
	var spans []pgsid.Range[pgsid.Timestamptz]
	if err := types.Scan(pgtype.TstzrangeArrayOID, pgtype.TextFormatCode,
		[]byte(`{"[\"0044-03-15 00:00:00-04:56:02 BC\",\"12026-12-20 15:41:12.5+05:30\")"}`), &spans); err != nil || len(spans) != 1 || spans[0] != want {
		t.Error(spans, err)
	}
}

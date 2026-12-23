package pgsid

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
	pg_catalog "github.com/racinette/pgsid/go/pg_catalog"
)

// Interval is a PostgreSQL interval: a count of months, one of days and one of microseconds, which
// are kept apart, or one of the infinities. Its fields are unexported, and what makes one refuses
// what the server refuses, with the server's error, a *SQLError. The zero value is the interval of
// nothing.
//
// Two intervals can be equal and not the same: a month equals thirty days and a day twenty-four
// hours, as PostgreSQL compares them. So == does not compile on intervals, Equal and IsIdentical say
// which is meant, and Key gives a map its key.
type Interval struct {
	_            [0]func()
	months       int32
	days         int32
	microseconds int64
}

// IntervalParts are the parts an interval is made of, each with a sign of its own.
type IntervalParts struct {
	Years        int32
	Months       int32
	Weeks        int32
	Days         int32
	Hours        int32
	Minutes      int32
	Seconds      int32
	Microseconds int64
}

// IntervalFields are the fields PostgreSQL prints a finite interval by, each with the sign of the
// count it is of. The hours pass 24, and a 32-bit integer.
type IntervalFields struct {
	Years        int32
	Months       int32
	Days         int32
	Hours        int64
	Minutes      int32
	Seconds      int32
	Microseconds int32
}

var (
	IntervalInfinity    = IntervalOf(math.MaxInt32, math.MaxInt32, math.MaxInt64)
	IntervalNegInfinity = IntervalOf(math.MinInt32, math.MinInt32, math.MinInt64)
)

// NewInterval is the interval of the parts, as the server's make_interval folds them: years into
// months, weeks into days, and the rest into microseconds. Nothing passes from one of the three
// counts to another. Parts whose interval is out of range are refused.
func NewInterval(parts IntervalParts) (Interval, error) {
	return intervalResult(pg_catalog.IntervalFromFields(
		int(parts.Years), int(parts.Months), int(parts.Weeks), int(parts.Days),
		int(parts.Hours), int(parts.Minutes), int(parts.Seconds), parts.Microseconds,
	))
}

// MustNewInterval is NewInterval for parts known to be in range; it panics on any other.
func MustNewInterval(parts IntervalParts) Interval { return must(NewInterval(parts)) }

// IntervalOf is the interval of the three counts it holds. The counts that stand for an infinity,
// each at its greatest or each at its least, are that infinity.
func IntervalOf(months, days int32, microseconds int64) Interval {
	return Interval{months: months, days: days, microseconds: microseconds}
}

// ParseInterval reads an ISO 8601 duration, whatever begins with P, as the server reads it: with
// weeks, a sign and a fraction in any field, the form P0001-02-03T04:05:06, and seconds rounded to
// six digits; and infinity and -infinity. No other form the server takes is read, since those depend
// on the session. It panics with an UnansweredError where the server's C library decides the text: one
// with a number too small for a normal double.
func ParseInterval(text string) (Interval, error) {
	read := pg_catalog.IntervalFromIsoText(text)
	if read.Kind == checkruntime.IntervalValueUnknown {
		panic(UnansweredError{Function: "interval", Reason: "The server's C library decides how it reads a number below the normal doubles."})
	}
	return intervalResult(read)
}

// MustParseInterval is ParseInterval for text known to be an interval; it panics on any other.
func MustParseInterval(text string) Interval { return must(ParseInterval(text)) }

// IntervalFromDuration is the interval of a duration's microseconds, with no months and no days, at
// the microsecond that contains it.
func IntervalFromDuration(duration time.Duration) Interval {
	microseconds := duration / time.Microsecond
	if duration%time.Microsecond < 0 {
		microseconds--
	}
	return IntervalOf(0, 0, int64(microseconds))
}

func intervalResult(value checkruntime.IntervalValue) (Interval, error) {
	switch value.Kind {
	case checkruntime.IntervalValueValue:
		return UnwrapInterval(value.Value), nil
	case checkruntime.IntervalValueError:
		return Interval{}, refusal(value.Error)
	}
	panic("pgsid: the evaluator left an interval undecided")
}

func (v Interval) payload() checkruntime.IntervalPayload { return WrapInterval(v).Value }

// IsFinite is whether the interval is three counts, not an infinity.
func (v Interval) IsFinite() bool { return pg_catalog.IntervalSpecial(v.payload()) == 0 }

// Parts returns the counts of months, days and microseconds, and false for an infinity.
func (v Interval) Parts() (months, days int32, microseconds int64, ok bool) {
	if !v.IsFinite() {
		return 0, 0, 0, false
	}
	return v.months, v.days, v.microseconds, true
}

// Fields returns the years and months of the count of months, the days, and the clock of the count
// of microseconds, and false for an infinity.
func (v Interval) Fields() (IntervalFields, bool) {
	if !v.IsFinite() {
		return IntervalFields{}, false
	}
	fields := pg_catalog.IntervalFields(v.payload())
	return IntervalFields{
		Years:        int32(fields.Years),
		Months:       int32(fields.Months),
		Days:         int32(fields.Days),
		Hours:        fields.Hours,
		Minutes:      int32(fields.Minutes),
		Seconds:      int32(fields.Seconds),
		Microseconds: int32(fields.Microseconds),
	}, true
}

// Duration returns the interval as a duration, and false for an infinity, for one with months or
// days, which have no fixed length, and for one past the 292 years a duration holds.
func (v Interval) Duration() (time.Duration, bool) {
	if v.months != 0 || v.days != 0 ||
		v.microseconds > math.MaxInt64/1000 || v.microseconds < math.MinInt64/1000 {
		return 0, false
	}
	return time.Duration(v.microseconds) * time.Microsecond, true
}

// String is the ISO 8601 duration the server prints under the iso_8601 style, P1Y2M25DT5H6M7.5S,
// each field with its own sign and those of nothing left out, or infinity or -infinity.
func (v Interval) String() string { return pg_catalog.IntervalIsoText(v.payload()) }

// Key is a text two intervals share exactly when they are equal.
func (v Interval) Key() string { return pg_catalog.IntervalKey(v.payload()) }

// Equal is PostgreSQL's equality, in which a month is thirty days and a day twenty-four hours.
func (v Interval) Equal(other Interval) bool {
	return pg_catalog.IntervalEq3wnh(WrapInterval(v), WrapInterval(other)).Value
}

// Compare is -1, 0 or 1 in PostgreSQL's order, which reckons as Equal does, with the infinities at
// its ends.
func (v Interval) Compare(other Interval) int {
	return pg_catalog.IntervalCmpSwxt(WrapInterval(v), WrapInterval(other)).Value
}

// IsIdentical is whether the three counts are the same, as two intervals of one text have them.
func (v Interval) IsIdentical(other Interval) bool {
	return v.months == other.months && v.days == other.days && v.microseconds == other.microseconds
}

// ScanInterval reads the interval from pgx's interval codec.
func (v *Interval) ScanInterval(value pgtype.Interval) error {
	if !value.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Interval")
	}
	*v = IntervalOf(value.Months, value.Days, value.Microseconds)
	return nil
}

// IntervalValue gives pgx's interval codec the interval.
func (v Interval) IntervalValue() (pgtype.Interval, error) {
	return pgtype.Interval{Months: v.months, Days: v.days, Microseconds: v.microseconds, Valid: true}, nil
}

var postgresIntervalText = regexp.MustCompile(
	`^(?:([+-]?\d+) years? ?)?(?:([+-]?\d+) mons? ?)?(?:([+-]?\d+) days? ?)?(?:([+-])?(\d{2,10}):(\d\d):(\d\d)(?:\.(\d{1,6}))?)?$`,
)

// ScanText reads the text the server writes for an interval under the interval styles postgres and
// iso_8601. That of the others is refused, which pgx's own reading of it is not.
func (v *Interval) ScanText(text pgtype.Text) error {
	if !text.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Interval")
	}
	source := text.String
	if strings.HasPrefix(source, "P") || strings.HasSuffix(source, "infinity") {
		return v.UnmarshalText([]byte(source))
	}
	invalid := fmt.Errorf("invalid interval %q: not the postgres or iso_8601 interval style", source)
	parts := postgresIntervalText.FindStringSubmatch(source)
	if parts == nil || source == "" {
		return invalid
	}
	failed := false
	number := func(part int) int64 {
		if parts[part] == "" {
			return 0
		}
		value, err := strconv.ParseInt(parts[part], 10, 64)
		failed = failed || err != nil || value > math.MaxUint32 || value < -math.MaxUint32
		return value
	}
	months, days := number(1)*12+number(2), number(3)
	fraction, _ := strconv.ParseInt((parts[8] + "000000")[:6], 10, 64)
	counts := []int64{number(5) * 3_600_000_000, number(6) * 60_000_000, number(7) * 1_000_000, fraction}
	// The microseconds are summed with their sign, since the least of them has no opposite.
	var microseconds int64
	for _, count := range counts {
		if parts[4] == "-" {
			count = -count
		}
		sum := microseconds + count
		failed = failed || (count > 0 && sum < microseconds) || (count < 0 && sum > microseconds)
		microseconds = sum
	}
	if failed || number(5) > math.MaxInt64/3_600_000_000 || months != int64(int32(months)) || days != int64(int32(days)) {
		return invalid
	}
	*v = IntervalOf(int32(months), int32(days), microseconds)
	return nil
}

// TextValue is the text of the interval, which pgx's own encoding of it is not at the least count of
// microseconds.
func (v Interval) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: v.String(), Valid: true}, nil
}

func (v Interval) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

// UnmarshalText reads text as ParseInterval does.
func (v *Interval) UnmarshalText(text []byte) error {
	value, err := ParseInterval(string(text))
	if err == nil {
		*v = value
	}
	return err
}

func (v Interval) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON reads a JSON string as ParseInterval reads text.
func (v *Interval) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, v) }

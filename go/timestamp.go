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

// Timestamp is a PostgreSQL timestamp without time zone: a day and a clock from 4714-11-24 00:00:00
// BC to 294276-12-31 23:59:59.999999, or one of the infinities. It is no instant, and has no count
// from the Unix epoch. Its field is unexported, and what makes one refuses what the server refuses,
// with the server's error, a *SQLError. Two timestamps are equal under == exactly when Equal says
// so, so a timestamp is a map key. The zero value is 2000-01-01 00:00:00.
//
// Years are numbered astronomically everywhere: 1 BC is year 0, and 44 BC is year -43.
type Timestamp struct{ count int64 }

// TimestampFields are the fields of a finite timestamp, whose year is astronomical.
type TimestampFields struct {
	Year        int32
	Month       int32
	Day         int32
	Hour        int32
	Minute      int32
	Second      int32
	Microsecond int32
}

var (
	TimestampInfinity    = Timestamp{math.MaxInt64}
	TimestampNegInfinity = Timestamp{math.MinInt64}
)

// NewTimestamp is the timestamp of a year, a month, a day, an hour, a minute, a second and a
// microsecond, as the server's make_timestamp has it, but with an astronomical year. Second 60 with
// no microseconds is the next minute, and hour 24 is the end of the day. Fields that are no
// timestamp are refused.
func NewTimestamp(year, month, day, hour, minute, second, microsecond int32) (Timestamp, error) {
	return timestampResult(pg_catalog.TimestampFromFields(
		int(year), int(month), int(day), int(hour), int(minute), int(second), int(microsecond),
	))
}

// MustNewTimestamp is NewTimestamp for fields known to be a timestamp's; it panics on any other.
func MustNewTimestamp(year, month, day, hour, minute, second, microsecond int32) Timestamp {
	return must(NewTimestamp(year, month, day, hour, minute, second, microsecond))
}

// ParseTimestamp reads ISO 8601 text of the form String writes, 2026-12-20T10:11:12.500000, with a
// fraction of any length, which the server's rounding brings to six digits, or none. No other form
// the server takes is read, since those depend on the session, an offset least of all, which it
// ignores.
func ParseTimestamp(text string) (Timestamp, error) {
	return timestampResult(pg_catalog.TimestampFromIsoText(text))
}

// MustParseTimestamp is ParseTimestamp for text known to be a timestamp; it panics on any other.
func MustParseTimestamp(text string) Timestamp { return must(ParseTimestamp(text)) }

// TimestampFromTime is the day and clock t reads in its own location, which t.UTC() and t.Local()
// choose, at the microsecond that contains it. One a timestamp does not reach is refused.
func TimestampFromTime(t time.Time) (Timestamp, error) {
	count, ok := microsecondsOfTime(wallClock(t))
	if !ok {
		return Timestamp{}, NewSQLError("22008", "timestamp out of range")
	}
	return timestampResult(checkruntime.MakeTimestampValue(count))
}

// MustTimestampFromTime is TimestampFromTime for a time known to be in the range of timestamps; it
// panics on any other.
func MustTimestampFromTime(t time.Time) Timestamp { return must(TimestampFromTime(t)) }

func timestampResult(value checkruntime.TimestampValue) (Timestamp, error) {
	switch value.Kind {
	case checkruntime.TimestampValueValue:
		return Timestamp{value.Value}, nil
	case checkruntime.TimestampValueError:
		return Timestamp{}, refusal(value.Error)
	}
	panic("pgsid: the evaluator left a timestamp undecided")
}

// IsFinite is whether the timestamp is a day and a clock, not an infinity.
func (t Timestamp) IsFinite() bool { return t != TimestampInfinity && t != TimestampNegInfinity }

// Fields returns the astronomical year, the month, the day and the clock, and false for an infinity.
func (t Timestamp) Fields() (TimestampFields, bool) {
	if !t.IsFinite() {
		return TimestampFields{}, false
	}
	fields := pg_catalog.TimestampFields(t.count)
	return TimestampFields{
		Year:        int32(fields.Year),
		Month:       int32(fields.Month),
		Day:         int32(fields.Day),
		Hour:        int32(fields.Hour),
		Minute:      int32(fields.Minute),
		Second:      int32(fields.Second),
		Microsecond: int32(fields.Microsecond),
	}, true
}

// Time returns the time whose fields in UTC are the timestamp's, and false for an infinity.
func (t Timestamp) Time() (time.Time, bool) {
	if !t.IsFinite() {
		return time.Time{}, false
	}
	return timeOfMicroseconds(t.count), true
}

// String is ISO 8601 text with six fraction digits, 2026-12-20T10:11:12.500000, with a sign and at
// least six digits for a year outside 0 to 9999, or infinity or -infinity.
func (t Timestamp) String() string { return pg_catalog.TimestampCanonicalText(t.count) }

// Key is a text two timestamps share exactly when they are equal, which is the timestamp's own.
func (t Timestamp) Key() string { return t.String() }

// Equal is whether the timestamps are the same day and clock, or the same infinity.
func (t Timestamp) Equal(other Timestamp) bool {
	return pg_catalog.TimestampEqJd79(WrapTimestamp(t), WrapTimestamp(other)).Value
}

// Compare is -1, 0 or 1 in PostgreSQL's order, with the infinities at its ends.
func (t Timestamp) Compare(other Timestamp) int {
	return pg_catalog.TimestampCmpLpkm(WrapTimestamp(t), WrapTimestamp(other)).Value
}

// ScanTimestamp reads the timestamp from pgx's timestamp codec, whose finite value has the
// timestamp's fields in UTC.
func (t *Timestamp) ScanTimestamp(value pgtype.Timestamp) error {
	if !value.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Timestamp")
	}
	count, err := scannedMicroseconds(value.Time, value.InfinityModifier)
	if err != nil {
		return err
	}
	scanned, err := timestampResult(checkruntime.MakeStoredTimestampValue(count))
	if err == nil {
		*t = scanned
	}
	return err
}

// TimestampValue gives pgx's timestamp codec the timestamp.
func (t Timestamp) TimestampValue() (pgtype.Timestamp, error) {
	finite, modifier := pgxTime(t.count)
	return pgtype.Timestamp{Time: finite, InfinityModifier: modifier, Valid: true}, nil
}

// TextValue is the text of the timestamp where pgx has no parameter type to plan by.
func (t Timestamp) TextValue() (pgtype.Text, error) {
	return codecText(&pgtype.TimestampCodec{}, pgtype.TimestampOID, t)
}

func (t Timestamp) MarshalText() ([]byte, error) { return []byte(t.String()), nil }

// UnmarshalText reads text as ParseTimestamp does.
func (t *Timestamp) UnmarshalText(text []byte) error {
	value, err := ParseTimestamp(string(text))
	if err == nil {
		*t = value
	}
	return err
}

func (t Timestamp) MarshalJSON() ([]byte, error) { return json.Marshal(t.String()) }

// UnmarshalJSON reads a JSON string as ParseTimestamp reads text.
func (t *Timestamp) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, t) }

// The payload of both timestamps counts microseconds from 2000-01-01 00:00:00, and its extremes are
// the infinities. A time.Time is converted by whole seconds and a remainder: its own count of
// microseconds, which is from 1970, leaves 64 bits within the range of timestamps.
const microsecondsPerSecond = 1_000_000

// microsecondsOfTime is the count of the microsecond that contains an instant, and false where it
// is far beyond any timestamp.
func microsecondsOfTime(t time.Time) (int64, bool) {
	seconds := t.Unix() - dateEpochSeconds
	if seconds > t.Unix() || seconds < math.MinInt64/microsecondsPerSecond || seconds >= math.MaxInt64/microsecondsPerSecond {
		return 0, false
	}
	return seconds*microsecondsPerSecond + int64(t.Nanosecond()/1000), true
}

// timeOfMicroseconds is the instant of a finite count, in UTC.
func timeOfMicroseconds(count int64) time.Time {
	seconds, rest := count/microsecondsPerSecond, count%microsecondsPerSecond
	return time.Unix(seconds+dateEpochSeconds, rest*1000).UTC()
}

// wallClock is the time whose fields in UTC are those t reads in its own location.
func wallClock(t time.Time) time.Time {
	year, month, day := t.Date()
	hour, minute, second := t.Clock()
	return time.Date(year, month, day, hour, minute, second, t.Nanosecond(), time.UTC)
}

// scannedMicroseconds is the count of a time pgx scanned.
func scannedMicroseconds(t time.Time, modifier pgtype.InfinityModifier) (int64, error) {
	switch modifier {
	case pgtype.Infinity:
		return math.MaxInt64, nil
	case pgtype.NegativeInfinity:
		return math.MinInt64, nil
	}
	count, ok := microsecondsOfTime(t)
	if !ok {
		return 0, NewSQLError("22008", "timestamp out of range")
	}
	return count, nil
}

// pgxTime is a count as pgx's codecs take it.
func pgxTime(count int64) (time.Time, pgtype.InfinityModifier) {
	switch count {
	case math.MaxInt64:
		return time.Time{}, pgtype.Infinity
	case math.MinInt64:
		return time.Time{}, pgtype.NegativeInfinity
	}
	return timeOfMicroseconds(count), pgtype.Finite
}

// The timestamp codecs of pgx, but for the text of a row read into a value of this package: pgx
// refuses a year after 9999 there and 29 February of a leap year BC.
type (
	timestampCodec   struct{ pgtype.Codec }
	timestamptzCodec struct{ pgtype.Codec }
)

func (c timestampCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	if _, ok := target.(interface{ timestampTarget() *Timestamp }); ok && format == pgtype.TextFormatCode {
		return timestampTextPlan{}
	}
	return c.Codec.PlanScan(m, oid, format, target)
}

func (c timestamptzCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	if _, ok := target.(interface{ timestamptzTarget() *Timestamptz }); ok && format == pgtype.TextFormatCode {
		return timestamptzTextPlan{}
	}
	return c.Codec.PlanScan(m, oid, format, target)
}

func (t *Timestamp) timestampTarget() *Timestamp       { return t }
func (t *Timestamptz) timestamptzTarget() *Timestamptz { return t }

type (
	timestampTextPlan   struct{}
	timestamptzTextPlan struct{}
)

func (timestampTextPlan) Scan(from []byte, target any) error {
	scanned := target.(interface{ timestampTarget() *Timestamp }).timestampTarget()
	if from == nil {
		return scanned.ScanTimestamp(pgtype.Timestamp{})
	}
	value, modifier, err := serverTime(string(from), false)
	if err != nil {
		return err
	}
	return scanned.ScanTimestamp(pgtype.Timestamp{Time: value, InfinityModifier: modifier, Valid: true})
}

func (timestamptzTextPlan) Scan(from []byte, target any) error {
	scanned := target.(interface{ timestamptzTarget() *Timestamptz }).timestamptzTarget()
	if from == nil {
		return scanned.ScanTimestamptz(pgtype.Timestamptz{})
	}
	value, modifier, err := serverTime(string(from), true)
	if err != nil {
		return err
	}
	return scanned.ScanTimestamptz(pgtype.Timestamptz{Time: value, InfinityModifier: modifier, Valid: true})
}

var serverTimeText = regexp.MustCompile(
	`^(\d{4,6})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(?:\.(\d{1,6}))?(?:([+-]\d\d)(?::(\d\d))?(?::(\d\d))?)?( BC)?$`,
)

// serverTime reads the text of the server's ISO date style, the one whose text tells every instant.
func serverTime(from string, zoned bool) (time.Time, pgtype.InfinityModifier, error) {
	switch from {
	case "infinity":
		return time.Time{}, pgtype.Infinity, nil
	case "-infinity":
		return time.Time{}, pgtype.NegativeInfinity, nil
	}
	parts := serverTimeText.FindStringSubmatch(from)
	if parts == nil || (parts[8] != "") != zoned {
		return time.Time{}, pgtype.Finite, fmt.Errorf("pgsid: the timestamp %q is not in the ISO date style", from)
	}
	number := func(part int) int {
		value, _ := strconv.Atoi(parts[part])
		return value
	}
	year := number(1)
	if parts[11] != "" {
		year = 1 - year
	}
	offset := number(9)*60 + number(10)
	if strings.HasPrefix(parts[8], "-") {
		offset = -offset
	}
	nanosecond, _ := strconv.Atoi((parts[7] + "000000000")[:9])
	return time.Date(
		year, time.Month(number(2)), number(3), number(4), number(5), number(6)-number(8)*3600-offset, nanosecond, time.UTC,
	), pgtype.Finite, nil
}

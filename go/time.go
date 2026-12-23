package pgsid

import (
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
	pg_catalog "github.com/racinette/pgsid/go/pg_catalog"
)

const microsecondsPerDay = 86_400_000_000

// Time is a PostgreSQL time: a time of day to the microsecond, from midnight to 24:00:00, which is
// a value of its own and the greatest. Its field is unexported, and what makes one refuses what the
// server refuses, with the server's error, a *SQLError. Two times are equal under == exactly when
// Equal says so. The zero value is midnight.
type Time struct{ microseconds int64 }

// TimeFields are the fields of a clock reading, which has hour 24 at the end of the day alone.
type TimeFields struct{ Hour, Minute, Second, Microsecond int32 }

// NewTime is the time of an hour, a minute, a second and a microsecond, as the server's make_time
// has it: second 60 with no microseconds is the next minute, and hour 24 is the end of the day.
func NewTime(hour, minute, second, microsecond int32) (Time, error) {
	return timeResult(pg_catalog.TimeFromFields(int(hour), int(minute), int(second), int(microsecond)))
}

// MustNewTime is NewTime for fields known to be a time; it panics on any other.
func MustNewTime(hour, minute, second, microsecond int32) Time {
	return must(NewTime(hour, minute, second, microsecond))
}

// TimeFromMicroseconds is the time of a count since midnight, up to 86400000000 inclusive.
func TimeFromMicroseconds(microseconds int64) (Time, error) {
	return timeResult(pg_catalog.TimeFromMicroseconds(microseconds))
}

// MustTimeFromMicroseconds is TimeFromMicroseconds for a count known to be within a day; it panics
// on any other.
func MustTimeFromMicroseconds(microseconds int64) Time {
	return must(TimeFromMicroseconds(microseconds))
}

// ParseTime reads ISO 8601 text, HH:MM:SS with an optional fraction, which the server's rounding
// brings to six digits. No other form the server takes is read, an offset least of all, which it
// ignores.
func ParseTime(text string) (Time, error) { return timeResult(pg_catalog.TimeFromIsoText(text)) }

// MustParseTime is ParseTime for text known to be a time; it panics on any other.
func MustParseTime(text string) Time { return must(ParseTime(text)) }

// TimeFromTime is the clock t reads in its own location, without its date and without the
// nanoseconds within its microsecond.
func TimeFromTime(t time.Time) Time {
	hour, minute, second := t.Clock()
	return Time{(int64(hour)*3600+int64(minute)*60+int64(second))*1_000_000 + int64(t.Nanosecond()/1000)}
}

func timeResult(value checkruntime.TimeValue) (Time, error) {
	switch value.Kind {
	case checkruntime.TimeValueValue:
		return Time{value.Value}, nil
	case checkruntime.TimeValueError:
		return Time{}, refusal(value.Error)
	}
	panic("pgsid: the evaluator left a time undecided")
}

// Microseconds is the count since midnight.
func (t Time) Microseconds() int64 { return t.microseconds }

func (t Time) Fields() TimeFields {
	fields := pg_catalog.ClockFields(t.microseconds)
	return TimeFields{int32(fields.Hour), int32(fields.Minute), int32(fields.Second), int32(fields.Microsecond)}
}

// Time returns the clock on 0000-01-01 UTC, the date time.Parse gives a layout with no date, and
// false for 24:00:00.
func (t Time) Time() (time.Time, bool) { return t.on(time.UTC) }

func (t Time) on(location *time.Location) (time.Time, bool) {
	if t.microseconds == microsecondsPerDay {
		return time.Time{}, false
	}
	fields := t.Fields()
	return time.Date(0, 1, 1, int(fields.Hour), int(fields.Minute), int(fields.Second), int(fields.Microsecond)*1000, location), true
}

// String is ISO 8601 text with six fraction digits: 10:11:12.500000.
func (t Time) String() string { return pg_catalog.TimeIsoText(t.microseconds) }

// Key is a text two times share exactly when they are equal, which is the time's own.
func (t Time) Key() string { return t.String() }

// Equal is whether the times are the same; 24:00:00 is not midnight.
func (t Time) Equal(other Time) bool {
	return pg_catalog.TimeEq6vbi(WrapTime(t), WrapTime(other)).Value
}

// Compare is -1, 0 or 1 in PostgreSQL's order, in which 24:00:00 is last.
func (t Time) Compare(other Time) int {
	return pg_catalog.TimeCmpRxkq(WrapTime(t), WrapTime(other)).Value
}

// ScanTime reads the time from pgx's time codec.
func (t *Time) ScanTime(value pgtype.Time) error {
	if !value.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Time")
	}
	scanned, err := TimeFromMicroseconds(value.Microseconds)
	if err == nil {
		*t = scanned
	}
	return err
}

// TimeValue gives pgx's time codec the time.
func (t Time) TimeValue() (pgtype.Time, error) {
	return pgtype.Time{Microseconds: t.microseconds, Valid: true}, nil
}

// TextValue is the text of the time where pgx has no parameter type to plan by.
func (t Time) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: t.String(), Valid: true}, nil
}

func (t Time) MarshalText() ([]byte, error) { return []byte(t.String()), nil }

// UnmarshalText reads text as ParseTime does.
func (t *Time) UnmarshalText(text []byte) error {
	value, err := ParseTime(string(text))
	if err == nil {
		*t = value
	}
	return err
}

func (t Time) MarshalJSON() ([]byte, error) { return json.Marshal(t.String()) }

// UnmarshalJSON reads a JSON string as ParseTime reads text.
func (t *Time) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, t) }

// Timetz is a PostgreSQL time with time zone: a time of day and the offset from UTC it was read at,
// within 15:59:59 either way. Its field is unexported, and what makes one refuses what the server
// refuses, with the server's error, a *SQLError. Two are equal, under == and Equal alike, when both
// parts are. The zero value is midnight at UTC.
type Timetz struct {
	// The reading in microseconds, and the server's zone field, seconds west of UTC.
	value checkruntime.TimetzPayload
}

// TimetzFields are the fields of a clock reading with its offset, in seconds east of UTC.
type TimetzFields struct{ Hour, Minute, Second, Microsecond, OffsetSeconds int32 }

// NewTimetz is the time of fields NewTime takes, at an offset in seconds east of UTC.
func NewTimetz(hour, minute, second, microsecond, offsetSeconds int32) (Timetz, error) {
	return timetzResult(pg_catalog.TimetzFromFields(int(hour), int(minute), int(second), int(microsecond), int(offsetSeconds)))
}

// MustNewTimetz is NewTimetz for fields known to be a timetz; it panics on any other.
func MustNewTimetz(hour, minute, second, microsecond, offsetSeconds int32) Timetz {
	return must(NewTimetz(hour, minute, second, microsecond, offsetSeconds))
}

// TimetzOf is a time at an offset in seconds east of UTC.
func TimetzOf(clock Time, offsetSeconds int32) (Timetz, error) {
	return timetzResult(pg_catalog.TimetzFromOffset(clock.microseconds, int(offsetSeconds)))
}

// MustTimetzOf is TimetzOf for an offset known to be within 15:59:59; it panics on any other.
func MustTimetzOf(clock Time, offsetSeconds int32) Timetz {
	return must(TimetzOf(clock, offsetSeconds))
}

// ParseTimetz reads a time's text followed by its offset, Z, +02:00 or +05:30:15. No other form the
// server takes is read, text without an offset least of all, which depends on the session.
func ParseTimetz(text string) (Timetz, error) {
	return timetzResult(pg_catalog.TimetzFromIsoText(text))
}

// MustParseTimetz is ParseTimetz for text known to be a timetz; it panics on any other.
func MustParseTimetz(text string) Timetz { return must(ParseTimetz(text)) }

// TimetzFromTime is the clock t reads in its own location, as TimeFromTime has it, at the offset in
// force there at that instant.
func TimetzFromTime(t time.Time) (Timetz, error) {
	_, offset := t.Zone()
	return TimetzOf(TimeFromTime(t), int32(offset))
}

// MustTimetzFromTime is TimetzFromTime for an offset known to be within 15:59:59; it panics on any
// other.
func MustTimetzFromTime(t time.Time) Timetz { return must(TimetzFromTime(t)) }

func timetzResult(value checkruntime.TimetzValue) (Timetz, error) {
	switch value.Kind {
	case checkruntime.TimetzValueValue:
		return Timetz{value.Value}, nil
	case checkruntime.TimetzValueError:
		return Timetz{}, refusal(value.Error)
	}
	panic("pgsid: the evaluator left a timetz undecided")
}

// Clock is the time of day as written, whatever the offset.
func (t Timetz) Clock() Time { return Time{t.value.Time} }

// Microseconds is the count since midnight of the time as written.
func (t Timetz) Microseconds() int64 { return t.value.Time }

// OffsetSeconds is the offset, east of UTC.
func (t Timetz) OffsetSeconds() int32 { return int32(-t.value.Zone) }

func (t Timetz) Fields() TimetzFields {
	clock := t.Clock().Fields()
	return TimetzFields{clock.Hour, clock.Minute, clock.Second, clock.Microsecond, t.OffsetSeconds()}
}

// UTC is the time of day at UTC, within one day: 24:00:00 at UTC is midnight.
func (t Timetz) UTC() Time { return must(timeResult(pg_catalog.TimetzToUtc(t.value))) }

// Time returns the clock on 0000-01-01 in a zone fixed at the offset, and false for 24:00:00.
func (t Timetz) Time() (time.Time, bool) {
	return t.Clock().on(time.FixedZone("", int(t.OffsetSeconds())))
}

// String is a time's text followed by the offset, with seconds only where it has them:
// 10:11:12.500000+02:00.
func (t Timetz) String() string { return pg_catalog.TimetzIsoText(t.value) }

// Key is a text two values share exactly when they are equal, which is the value's own.
func (t Timetz) Key() string { return t.String() }

// Equal is whether both the times and the offsets are the same.
func (t Timetz) Equal(other Timetz) bool {
	return pg_catalog.TimetzEqH04s(WrapTimetz(t), WrapTimetz(other)).Value
}

// Compare is -1, 0 or 1 in PostgreSQL's order: by the time less the offset, which is not brought
// within one day, then by the offset, the larger first.
func (t Timetz) Compare(other Timetz) int {
	return pg_catalog.TimetzCmpWy50(WrapTimetz(t), WrapTimetz(other)).Value
}

// ScanText reads the server's text, since pgx has no codec for time with time zone: its offset ends
// at the hours where nothing smaller is set.
func (t *Timetz) ScanText(value pgtype.Text) error {
	if !value.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Timetz")
	}
	text := value.String
	if offset := strings.LastIndexAny(text, "+-"); offset >= 0 && len(text)-offset == 3 {
		text += ":00"
	}
	return t.UnmarshalText([]byte(text))
}

// TextValue is the text sent as a parameter.
func (t Timetz) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: t.String(), Valid: true}, nil
}

func (t Timetz) MarshalText() ([]byte, error) { return []byte(t.String()), nil }

// UnmarshalText reads text as ParseTimetz does.
func (t *Timetz) UnmarshalText(text []byte) error {
	value, err := ParseTimetz(string(text))
	if err == nil {
		*t = value
	}
	return err
}

func (t Timetz) MarshalJSON() ([]byte, error) { return json.Marshal(t.String()) }

// UnmarshalJSON reads a JSON string as ParseTimetz reads text.
func (t *Timetz) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, t) }

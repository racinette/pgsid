package pgsid

import (
	"encoding/json"
	"fmt"
	"math"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
	pg_catalog "github.com/racinette/pgsid/go/pg_catalog"
)

// Date is a PostgreSQL date: a calendar day from 4714-11-24 BC to 5874897-12-31, or one of the
// infinities. Its field is unexported, and what makes one refuses what the server refuses, with
// the server's error, a *SQLError. Two dates are equal under == exactly when Equal says so, so a
// date is a map key. The zero value is 2000-01-01.
//
// Years are numbered astronomically everywhere: 1 BC is year 0, and 44 BC is year -43.
type Date struct{ days int32 }

var (
	DateInfinity    = Date{math.MaxInt32}
	DateNegInfinity = Date{math.MinInt32}
)

// The days and seconds of 2000-01-01, which a date counts from, on Unix time.
const (
	dateEpochDays    = 10957
	dateEpochSeconds = dateEpochDays * secondsPerDay
	secondsPerDay    = 86400
)

// NewDate is the day of a year, a month and a day, as the server's make_date has it, but with an
// astronomical year. A day the calendar does not have, or a date does not reach, is refused.
func NewDate(year, month, day int32) (Date, error) {
	return dateResult(checkruntime.DateFromFields(int(year), int(month), int(day)))
}

// MustNewDate is NewDate for a day known to be a date; it panics on any other.
func MustNewDate(year, month, day int32) Date { return must(NewDate(year, month, day)) }

// ParseDate reads ISO 8601 text of the forms String writes: 2026-12-20, a sign and at least six
// digits for a year four digits do not hold, -000043-03-15, infinity and -infinity. No other form
// the server takes is read, since those depend on the session.
func ParseDate(text string) (Date, error) { return dateResult(pg_catalog.DateFromIsoText(text)) }

// MustParseDate is ParseDate for text known to be a date; it panics on any other.
func MustParseDate(text string) Date { return must(ParseDate(text)) }

// DateFromTime is the calendar day t reads in its own location, which t.UTC() and t.Local() choose.
// One a date does not reach is refused.
func DateFromTime(t time.Time) (Date, error) {
	year, month, day := t.Date()
	days := time.Date(year, month, day, 0, 0, 0, 0, time.UTC).Unix()/secondsPerDay - dateEpochDays
	// The extremes of the count are the infinities.
	if days <= math.MinInt32 || days >= math.MaxInt32 {
		return Date{}, NewSQLError("22008", "date out of range")
	}
	return dateResult(checkruntime.MakeDateValue(int(days)))
}

// MustDateFromTime is DateFromTime for a time known to be in the range of dates; it panics on any
// other.
func MustDateFromTime(t time.Time) Date { return must(DateFromTime(t)) }

func dateResult(value checkruntime.DateValue) (Date, error) {
	switch value.Kind {
	case checkruntime.DateValueValue:
		return Date{int32(value.Value)}, nil
	case checkruntime.DateValueError:
		return Date{}, refusal(value.Error)
	}
	panic("pgsid: the evaluator left a date undecided")
}

// IsFinite is whether the date is a calendar day, not an infinity.
func (d Date) IsFinite() bool { return d != DateInfinity && d != DateNegInfinity }

// YMD returns the astronomical year, the month and the day, and false for an infinity.
func (d Date) YMD() (year, month, day int32, ok bool) {
	if !d.IsFinite() {
		return 0, 0, 0, false
	}
	fields := pg_catalog.DateFields(int(d.days))
	return int32(fields.Year), int32(fields.Month), int32(fields.Day), true
}

// Time returns midnight UTC of the day, and false for an infinity.
func (d Date) Time() (time.Time, bool) {
	if !d.IsFinite() {
		return time.Time{}, false
	}
	return time.Unix(dateEpochSeconds+int64(d.days)*secondsPerDay, 0).UTC(), true
}

// String is ISO 8601 text: 2026-12-20, with a sign and at least six digits for a year outside 0 to
// 9999, or infinity or -infinity.
func (d Date) String() string { return pg_catalog.DateCanonicalText(int(d.days)) }

// Key is a text two dates share exactly when they are equal, which is the date's own.
func (d Date) Key() string { return d.String() }

// Equal is whether the dates are the same day or infinity.
func (d Date) Equal(other Date) bool {
	return pg_catalog.DateEqD4us(WrapDate(d), WrapDate(other)).Value
}

// Compare is -1, 0 or 1 in PostgreSQL's order, with the infinities at its ends.
func (d Date) Compare(other Date) int {
	return pg_catalog.DateCmpU18z(WrapDate(d), WrapDate(other)).Value
}

// ScanDate reads the date from pgx's date codec, whose finite value is midnight UTC of the day.
func (d *Date) ScanDate(value pgtype.Date) error {
	if !value.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Date")
	}
	switch value.InfinityModifier {
	case pgtype.Infinity:
		*d = DateInfinity
		return nil
	case pgtype.NegativeInfinity:
		*d = DateNegInfinity
		return nil
	}
	// The server holds a few days before those it reads, which a cast of a timestamp in a zone west
	// of UTC reaches.
	days := value.Time.Unix()/secondsPerDay - dateEpochDays
	scanned, err := dateResult(checkruntime.MakeStoredDateValue(int(days)))
	if err == nil {
		*d = scanned
	}
	return err
}

// DateValue gives pgx's date codec the date.
func (d Date) DateValue() (pgtype.Date, error) {
	switch d {
	case DateInfinity:
		return pgtype.Date{InfinityModifier: pgtype.Infinity, Valid: true}, nil
	case DateNegInfinity:
		return pgtype.Date{InfinityModifier: pgtype.NegativeInfinity, Valid: true}, nil
	}
	midnight, _ := d.Time()
	return pgtype.Date{Time: midnight, Valid: true}, nil
}

// TextValue is the text of the date where pgx has no parameter type to plan by.
func (d Date) TextValue() (pgtype.Text, error) {
	return codecText(pgtype.DateCodec{}, pgtype.DateOID, d)
}

func (d Date) MarshalText() ([]byte, error) { return []byte(d.String()), nil }

// UnmarshalText reads text as ParseDate does.
func (d *Date) UnmarshalText(text []byte) error {
	value, err := ParseDate(string(text))
	if err == nil {
		*d = value
	}
	return err
}

func (d Date) MarshalJSON() ([]byte, error) { return json.Marshal(d.String()) }

// UnmarshalJSON reads a JSON string as ParseDate reads text.
func (d *Date) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, d) }

// unmarshalJSONText reads the text of a JSON string; null has none.
func unmarshalJSONText(data []byte, target interface{ UnmarshalText([]byte) error }) error {
	var text string
	if err := json.Unmarshal(data, &text); err != nil {
		return err
	}
	return target.UnmarshalText([]byte(text))
}

func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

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

// Timestamptz is a PostgreSQL timestamp with time zone: an instant from 4714-11-24 00:00:00 BC to
// 294276-12-31 23:59:59.999999, both at UTC, or one of the infinities. It holds no time zone, and so
// has no fields. Its field is unexported, and what makes one refuses what the server refuses, with
// the server's error, a *SQLError. Two values are equal under == exactly when Equal says so, so a
// timestamptz is a map key. The zero value is 2000-01-01 00:00:00 UTC.
type Timestamptz struct{ count int64 }

var (
	TimestamptzInfinity    = Timestamptz{math.MaxInt64}
	TimestamptzNegInfinity = Timestamptz{math.MinInt64}
)

// TimestamptzFromEpochMicroseconds is the instant of a count of whole microseconds since 1970-01-01
// 00:00:00 UTC; a numeric infinity gives that infinity. NaN, a fraction and a count out of range are
// refused.
//
// It takes a Numeric because the count of an instant after 294247-01-10T04:00:54.775807Z does not
// fit 64 bits, although the count from 2000-01-01 the server stores does. The server's
// extract(epoch from ...) is a numeric too, with infinities. That one is in seconds, which the
// server rounds near the top of the range; whole microseconds are exact everywhere.
func TimestamptzFromEpochMicroseconds(count Numeric) (Timestamptz, error) {
	return timestamptzResult(pg_catalog.TimestamptzFromUnixMicroseconds(count.payload()))
}

// MustTimestamptzFromEpochMicroseconds is TimestamptzFromEpochMicroseconds for a count known to be a
// timestamptz's; it panics on any other.
func MustTimestamptzFromEpochMicroseconds(count Numeric) Timestamptz {
	return must(TimestamptzFromEpochMicroseconds(count))
}

// ParseTimestamptz reads ISO 8601 text of the form String writes, 2026-12-20T10:11:12.500000Z, with
// Z or an offset of ±HH:MM or ±HH:MM:SS and a fraction of any length, which the server's rounding
// brings to six digits, or none. No other form the server takes is read, since those depend on the
// session, least of all one with no offset.
func ParseTimestamptz(text string) (Timestamptz, error) {
	return timestamptzResult(pg_catalog.TimestamptzFromIsoText(text))
}

// MustParseTimestamptz is ParseTimestamptz for text known to be a timestamptz; it panics on any
// other.
func MustParseTimestamptz(text string) Timestamptz { return must(ParseTimestamptz(text)) }

// ReadTimestamptz is the instant the server reads any text as, or its error. A text with no offset
// is read in the settings' time zone, a date whose order is ambiguous in that of their date style,
// and a zone's abbreviation by their abbreviations. It panics with an UnansweredError where the text
// turns on one the settings lack, or on the server's clock.
func ReadTimestamptz(settings Settings, text string) (Timestamptz, error) {
	switch converted := convertText(text, knownSetting(settings.ServerEncoding)); converted.Kind {
	case checkruntime.TextConversionRefused:
		return Timestamptz{}, refusal(converted.Refused)
	case checkruntime.TextConversionUnknown:
		panic(timestamptzUnanswered("The server's encoding is not known.", "serverEncoding"))
	}
	zone, order := TimeZoneArgument(settings), DateOrderArgument(settings)
	abbreviations := ZoneAbbreviationsArgument(settings)
	value := pg_catalog.TimestamptzFromTextContext(
		checkruntime.MakeTextValue(text), zone, order, abbreviations,
		IdentifierLimitArgument(settings), ServerUTF8Argument(settings), false,
	)
	if value.Kind != checkruntime.TimestamptzValueUnknown && value.Kind != checkruntime.TimestamptzValueUnimplemented {
		return timestamptzResult(value)
	}
	var waits []string
	for _, wait := range pg_catalog.TimestamptzTextWaits(text, zone, order, abbreviations) {
		waits = append(waits, wait.Value)
	}
	if waits == nil {
		panic(timestamptzUnanswered("The text's instant depends on the server's clock, or on rules not known here."))
	}
	panic(timestamptzUnanswered("The text's instant depends on a setting that is not known, or whose rules are not.", waits...))
}

// MustReadTimestamptz is ReadTimestamptz for text known to be a timestamptz; it panics on any other.
func MustReadTimestamptz(settings Settings, text string) Timestamptz {
	return must(ReadTimestamptz(settings, text))
}

func timestamptzUnanswered(reason string, settings ...string) UnansweredError {
	return UnansweredError{Function: "timestamptz", Reason: reason, Settings: settings}
}

// TimestamptzFromTime is the instant of t, at the microsecond that contains it. One a timestamptz
// does not reach is refused.
func TimestamptzFromTime(t time.Time) (Timestamptz, error) {
	count, ok := microsecondsOfTime(t)
	if !ok {
		return Timestamptz{}, NewSQLError("22008", "timestamp out of range")
	}
	return timestamptzResult(checkruntime.MakeTimestamptzValue(count))
}

// MustTimestamptzFromTime is TimestamptzFromTime for a time known to be in the range of
// timestamptz; it panics on any other.
func MustTimestamptzFromTime(t time.Time) Timestamptz { return must(TimestamptzFromTime(t)) }

func timestamptzResult(value checkruntime.TimestamptzValue) (Timestamptz, error) {
	switch value.Kind {
	case checkruntime.TimestamptzValueValue:
		return Timestamptz{value.Value}, nil
	case checkruntime.TimestamptzValueError:
		return Timestamptz{}, refusal(value.Error)
	}
	panic("pgsid: the evaluator left a timestamptz undecided")
}

// IsFinite is whether the timestamptz is an instant, not an infinity.
func (t Timestamptz) IsFinite() bool { return t != TimestamptzInfinity && t != TimestamptzNegInfinity }

// EpochMicroseconds is the whole microseconds since 1970-01-01 00:00:00 UTC, whose scale is 0; an
// infinity gives the numeric infinity.
//
// It is a Numeric because the count of an instant after 294247-01-10T04:00:54.775807Z does not fit
// 64 bits, although the count from 2000-01-01 the server stores does. The server's
// extract(epoch from ...) is a numeric too, with infinities. That one is in seconds, which the
// server rounds near the top of the range; whole microseconds are exact everywhere.
func (t Timestamptz) EpochMicroseconds() Numeric {
	return Numeric{pg_catalog.TimestamptzUnixMicroseconds(t.count)}
}

// Time returns the instant in UTC, and false for an infinity.
func (t Timestamptz) Time() (time.Time, bool) {
	if !t.IsFinite() {
		return time.Time{}, false
	}
	return timeOfMicroseconds(t.count), true
}

// String is ISO 8601 text at UTC with six fraction digits, 2026-12-20T10:11:12.500000Z, with a sign
// and at least six digits for a year outside 0 to 9999, or infinity or -infinity.
func (t Timestamptz) String() string { return pg_catalog.TimestamptzCanonicalText(t.count) }

// Key is a text two values share exactly when they are equal, which is the value's own.
func (t Timestamptz) Key() string { return t.String() }

// Equal is whether the values are the same instant, or the same infinity.
func (t Timestamptz) Equal(other Timestamptz) bool {
	return pg_catalog.TimestamptzEqK4n3(WrapTimestamptz(t), WrapTimestamptz(other)).Value
}

// Compare is -1, 0 or 1 in PostgreSQL's order, with the infinities at its ends.
func (t Timestamptz) Compare(other Timestamptz) int {
	return pg_catalog.TimestamptzCmpCa0r(WrapTimestamptz(t), WrapTimestamptz(other)).Value
}

// ScanTimestamptz reads the timestamptz from pgx's timestamptz codec.
func (t *Timestamptz) ScanTimestamptz(value pgtype.Timestamptz) error {
	if !value.Valid {
		return fmt.Errorf("cannot scan NULL into pgsid.Timestamptz")
	}
	count, err := scannedMicroseconds(value.Time, value.InfinityModifier)
	if err != nil {
		return err
	}
	scanned, err := timestamptzResult(checkruntime.MakeStoredTimestamptzValue(count))
	if err == nil {
		*t = scanned
	}
	return err
}

// TimestamptzValue gives pgx's timestamptz codec the timestamptz.
func (t Timestamptz) TimestamptzValue() (pgtype.Timestamptz, error) {
	finite, modifier := pgxTime(t.count)
	return pgtype.Timestamptz{Time: finite, InfinityModifier: modifier, Valid: true}, nil
}

// TextValue is the text of the timestamptz where pgx has no parameter type to plan by.
func (t Timestamptz) TextValue() (pgtype.Text, error) {
	return codecText(&pgtype.TimestamptzCodec{}, pgtype.TimestamptzOID, t)
}

func (t Timestamptz) MarshalText() ([]byte, error) { return []byte(t.String()), nil }

// UnmarshalText reads text as ParseTimestamptz does.
func (t *Timestamptz) UnmarshalText(text []byte) error {
	value, err := ParseTimestamptz(string(text))
	if err == nil {
		*t = value
	}
	return err
}

func (t Timestamptz) MarshalJSON() ([]byte, error) { return json.Marshal(t.String()) }

// UnmarshalJSON reads a JSON string as ParseTimestamptz reads text.
func (t *Timestamptz) UnmarshalJSON(data []byte) error { return unmarshalJSONText(data, t) }

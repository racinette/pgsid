# Date, timestamp and timestamptz

Files: `date.rs`, `date_iso.rs`, `datetime_*.rs`, `calendar_*.rs`, `timestamp.rs`, `timestamp_*.rs`, `timestamptz.rs`, `timestamptz_*.rs`, `timezone.rs`, `timezone_*.rs`, `time_zone.rs`, `zone_rules.rs`

## Output

SQL date/timestamp text output uses declared DateStyle format and field order, shared across
casts and containers; direct JSON conversion remains ISO. Infinities, NULLs and errors are
independent, and finite known values retain non-NULL state without context. Run the
calendar-output parity and inspection INSERT world.

## Date

Date payloads are signed day offsets from 2000-01-01. The signed int4 minimum and maximum
represent negative and positive infinity. Finite input ranges from -2451545 through 2145031948.
Already SQL-coerced timezone projections retain earlier stored days without text-input
revalidation. Public dates hold this payload, which a check wraps as it is. Calendar
construction and range validation live in Rust and return SQLSTATE 22008 for invalid values.
Negative `make_date` years mean BC and year zero is invalid; `date_from_fields` and
`date_fields` number years astronomically, as the public types do.

## Text to date

Text-to-date casts and date literals share the timestamp parser's date grammar after their own
Julian, epoch and infinity tokens. Year-first three-field dates need at least three year digits
and one repeated hyphen, slash or period separator; month and day fields take any width, except
that a three-digit month field from 1 through 366 defers because it is a day of year. A fourth
field returns 22007 unless a field overflows int4. A missing final day returns 22007, or 22008
after an int4 field overflow. Forms accept optional case-insensitive BC/AD suffixes, ASCII
whitespace, signed infinities, and the context-independent `epoch` token.

Julian days use case-insensitive J/JD/julian labels, optional ASCII whitespace and leading
zeroes; BC/AD does not alter their absolute day. A fractional day supplies the clock, scaled to
microseconds in double precision and truncated, so a following clock returns 22007; an integer
day accepts the usual clock and zone tail.

Compact dates reserve the last four digits for month/day and interpret exactly two year digits
using the fixed 1970–2069 window, except under BC. Compact year fields outside int4 defer
because native atoi overflow is not portable.

Ordinal dates pair a year of at least three digits with a three-digit day of year from 1 through
366, separated by a hyphen, slash or period, or by whitespace after a three- to five-digit year.
The day normalizes through Julian-day arithmetic, so day 366 of a common year is the next
January 1. Days before the unsigned Julian split wrap as PostgreSQL's unsigned arithmetic does;
years whose signed intermediates leave int4 defer. One- and two-digit ordinal years defer
because DateStyle field order decides them.

Other two-field numeric dates return 22007, or 22008 when a field overflows int4 at the end of
input. A whitespace-separated year followed only by another number is a year and month: 22007
for months 1 through 12 or a field of six or more digits, otherwise 22008, including year zero.
Whitespace-separated year, month and day fields form a calendar date. A day of year followed by
a third field returns 22007 unless that field has four or six digits, which defers; a separator
ending the text after it is ignored.

English month names and abbreviations pair with two numbers, either around the month or after
it, separated by whitespace and commas or by one repeated hyphen, slash or period, or adjacent
where letters meet digits; an optional leading weekday is ignored, but any delimited date after
a weekday returns 22007. A first number of three or more digits is the year and the second the
day; otherwise a second number of three or more digits is the year. After two numbers, a three-
to five-digit year and a second number from 1 through 31 form the date; other second numbers
return SQLSTATE 22007.

Two short numbers defer because DateStyle assigns them, and a whitespace-separated field of six
or more digits returns 22007. A date followed by a timestamp clock and optional numeric zone
parses through the timestamp grammar: colon clock fields and offsets validate in timestamp
order, compact clock carry is ignored, and only date range checks apply.

A numeric zone or Z may follow any of these dates directly or after whitespace, with a midnight
clock or a clock after it; a zone before the clock reports its own error first. Weekday names
are ignored around the clock and zone, and AM or PM after either (or alone) maps twelve-hour
clocks once zone fields decode: hours above twelve return 22008 and a second meridian 22007;
after a slash- or period-separated ordinal date a minus sign also starts a zone.

Invalid supported calendar values return SQLSTATE 22008; empty text and a missing final day
return 22007. Other forms and text longer than PostgreSQL's date input buffer remain unknown. Do
not parse dates with a target's native date library or assume a session DateStyle.

## Timestamptz

Timestamptz payloads are signed UTC microseconds from 2000-01-01, using Rust i64, Go int64, and
TypeScript bigint. The signed minimum and maximum represent infinities. Text input and checked
constructors validate PostgreSQL's finite timestamp input range. SQL-coerced precision results
preserve the rounded upper boundary independently of text admission. Same-type comparisons
require no timezone context. Public instants hold the payload, which a check wraps as it is,
including for domains. They count from the Unix epoch in a numeric, which `timestamptz_unix.rs`
converts without passing through 64 bits; `timezone_text_waits.rs` names the settings an
undecided text waits on.

## Timestamp and time zones

Timestamp input uses the same range, epoch, and infinities as timestamptz. Stored values also
retain projected dates before the input minimum and rounded precision results at the upper
boundary. Calendar consumers apply their own native errors; pure clock arithmetic can recover an
admissible result.

Local calendars have no implicit timezone interpretation. Explicit `timezone(text, timestamp)`
and `timezone(text, timestamptz)` callables accept case-insensitive UTC/GMT or POSIX fixed
offsets, either bare or appended to UTC/GMT. Offset fields accept hours, hours:minutes, and
hours:minutes:seconds, with optional sign; positive signs mean west of UTC. Hours range through
167, minutes through 59, and seconds through 60. Invalid supported offsets return SQLSTATE
22023; conversions outside the timestamp range return 22008. Known infinities bypass zone
lookup, following PostgreSQL.

Named zones containing a slash use the bundled TZif data, including aliases and case-insensitive
lookup. Rust evaluates recurring footer rules after the stored transitions. Forward gaps choose
the preceding offset; backward overlaps choose the following one. Bare abbreviations, other zone
spellings, and implicit conversions remain unknown. Explicit precision callables round signed
halves away from zero; infinities bypass invalid precision.

## Text to timestamp

Timestamp text casts and literals accept the same year-first ISO date/time fields as
timestamptz, plus a date alone and a time without an offset. An explicit Z or numeric offset is
validated and then ignored, matching PostgreSQL. Both parsers share calendar construction and
text decoding in Rust. Fractional input uses nearest-even microsecond rounding and can carry
into the next day; epoch denotes the Unix epoch without session interpretation. Compact and
ordinal dates share that year policy. Ordinal days convert after numeric offsets validate and
before missing-timezone deferral.

Compact four/six-digit clocks retain their native arithmetic normalization, including fields
beyond ordinary clock limits and carry across days; colon-separated clocks remain range-checked.
Fractional compact clocks share nearest-even rounding. Fixed numeric offsets validate before
calendar fields on this compact path; missing timezone still defers after calendar validation.
Timestamp range checks follow clock carry. Named zones, context-dependent spellings, precision
coercions, other formats, and oversized text remain unknown.

## Text to timestamptz

Text-to-timestamptz casts and literals use the same Rust parser. It accepts the shared
year-first date grammar, a time separated by T or ASCII whitespace, and an explicit Z or numeric
offset. Fractional seconds round to microseconds using nearest-even binary fractional
conversion; seconds may be omitted. Numeric offsets accept hour, compact hour/minute, or
colon-separated hour/minute/second forms. BC/AD suffixes, ASCII whitespace, signed infinities,
and epoch are supported. Invalid supported calendar/time values return 22008, offsets return
22009, and empty text returns 22007. Named or implicit timezones, other formats, timestamp
precision modifiers and oversized input remain unknown. Range checks apply after offset
adjustment. Keep timezone databases, session settings, and native date libraries out of target
adapters.

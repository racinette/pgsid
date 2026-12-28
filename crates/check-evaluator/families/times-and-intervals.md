# Time, timetz and interval

Files: `clock_*.rs`, `time_*.rs`, `interval_*.rs`, `iso_text.rs`, `temporal_*.rs`

Time values carry microseconds since midnight, including the distinct end-of-day marker. Timetz
adds signed seconds west of UTC; comparisons order the adjusted clock then the offset. Interval
values retain months, days and microseconds; comparisons use thirty-day months without changing
the stored components. Infinity uses PostgreSQL's reserved component triples. Arithmetic
preserves component overflow, infinity errors and clock wrapping. Public times and intervals
hold the payload, which a check wraps as it is.

`clock_fields.rs` makes a time from integer fields, a count or an offset, refusing what
`make_time_value` leaves unresolved, and gives a count's fields; `clock_iso.rs` and
`date_iso.rs` read and write the one ISO 8601 text of the public types, sharing `iso_text.rs`,
and take no setting; `timestamp_fields.rs` and `timestamp_iso.rs` build the timestamps' on them.
`interval_fields.rs` folds an interval's parts into its three components, refusing a sum past
their widths, and gives its fields and the key that equal intervals share; `interval_iso.rs`
holds the ISO 8601 duration, which interval input reads after ParseDateTime refuses a text and
the public types read alone.

Date, time, timestamp and interval text follow ParseDateTime and the Decode routines step by
step, errors in their order included. Where the session zone, its abbreviation table, the date
order, the IntervalStyle, the deployment's zone files or the platform decide a step, each choice
is read and the answer is the one they all give. Nothing is assumed of what is not declared:
without the session zone and the table any word may be an abbreviation, keywords included, and a
zone name the bundled data lack may be a file of the deployment unless no file can have its
name.

Clock output preserves fractional seconds and numeric offsets across DateStyle settings.
SQL-coerced timetz payloads preserve the complete stored offset; text parsing applies its own
narrower bounds. Fixed interval timezone conversion preserves stored-width arithmetic, including
offset extraction and unsigned output components at the signed minimum. Scaling cascades
fractional months and days downward; justification carries units upward and aligns signs.
Precision truncates lower fields then rounds signed fractional seconds, preserving intermediate
overflow. Typed interval precision controls input units; runtime text casts parse with the full
range before precision.

Calendar arithmetic clips month ends and validates each month/day/time step.

Clock and interval extraction preserve numeric display scales and the separate floating
arithmetic of legacy field calls. Legacy timestamp fields retain separate fractional, Julian-day
and epoch floating arithmetic. Interval hashes use the low bits of their comparison span; seeded
hashes preserve every seed bit. Binning requires positive finite day/time strides and rounds
toward negative infinity. Interval truncation preserves component signs. Calendar age borrows
days from the earlier timestamp's month rather than converting months to elapsed days.

Period overlap normalizes endpoint order and uses half-open bounds, except that equal endpoints
denote a point. A NULL endpoint can still establish a known overlap; do not replace non-strict
calls with strict NULL folding. Duration forms derive endpoints through the family's maintained
arithmetic.

Explicit-zone calendar adjustments re-resolve offsets after each month and day step, preserving
gaps, folds and intermediate bounds. Zone lookup precedes infinity handling and subtraction's
interval negation.

Range checks reject negative offsets according to the family's comparison. Clock ranges ignore
calendar fields and keep boundaries unwrapped; calendar ranges preserve date promotion,
component overflow and infinity rules.

Date-plus-clock constructors preserve fixed offsets and timestamp bounds; timestamp infinities
become NULL when cast to time. Typed clock and interval literals prepare before lazy branches;
runtime text casts retain branch laziness.

Catalog reads normalize interval rendering and re-deparse domain defaults from stored
expressions, restoring caller settings afterward. Interval output uses explicit postgres,
postgres_verbose, sql_standard or ISO context across scalar casts, containers and JSON,
preserving independent signs. Split clock components before taking absolute values to retain the
signed minimum.

Run the clock/interval suites and shift schedule INSERT world.

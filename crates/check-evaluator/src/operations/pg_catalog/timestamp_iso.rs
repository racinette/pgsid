// A timestamp in ISO 8601 extended text: a day, T and a clock, and for a timestamptz an offset.

// The characters of the buffer timestamp input cuts text into fields in, with an end after each
// field: the day, T, the clock and the offset.
const ISO_TIMESTAMP_BUFFER: usize = 153;

// A count read from text, or why it is refused.
#[derive(Clone, Copy)]
struct IsoTimestamp {
    refusal: i32,
    count: i64,
}

fn iso_timestamp_refused(refusal: i32) -> IsoTimestamp {
    IsoTimestamp {
        refusal: refusal,
        count: 0i64,
    }
}

// The count of a finite text, which ends in an offset exactly where it is `zoned`. Of several
// faults the one the server meets first is given: it checks the clock, then the offset, then
// whether the day exists, and the range of the count they make last.
fn iso_read_timestamp(text: &str, zoned: bool) -> IsoTimestamp {
    let given = iso_characters(text);
    let date = iso_read_date(&given, 0);
    if date.refusal == ISO_REFUSED_SYNTAX || iso_is(&given, date.end, 'T') == false {
        return iso_timestamp_refused(ISO_REFUSED_SYNTAX);
    };
    let clock = iso_read_clock(&given, date.end + 1);
    if clock.refusal == ISO_REFUSED_SYNTAX {
        return iso_timestamp_refused(ISO_REFUSED_SYNTAX);
    };
    let mut end = clock.end;
    let mut fields: usize = 3;
    let mut offset = IsoOffset {
        refusal: ISO_ACCEPTED,
        end: end,
        zone: 0,
    };
    if zoned {
        offset = iso_read_offset(&given, end);
        if offset.refusal == ISO_REFUSED_SYNTAX {
            return iso_timestamp_refused(ISO_REFUSED_SYNTAX);
        };
        end = offset.end;
        fields = 4;
    };
    if end != given.chars.len() || end + fields > ISO_TIMESTAMP_BUFFER {
        return iso_timestamp_refused(ISO_REFUSED_SYNTAX);
    };
    if clock.refusal != ISO_ACCEPTED || clock.time > 86400000000i64 {
        return iso_timestamp_refused(ISO_REFUSED_FIELD);
    };
    if offset.refusal != ISO_ACCEPTED {
        return iso_timestamp_refused(offset.refusal);
    };
    if date.refusal == ISO_REFUSED_FIELD {
        return iso_timestamp_refused(ISO_REFUSED_FIELD);
    };
    let read = timestamp_on_day(
        date.days as i64,
        clock.time + (offset.zone as i64) * 1000000i64,
    );
    if let TimestampValue::Value(count) = read {
        return IsoTimestamp {
            refusal: ISO_ACCEPTED,
            count: count,
        };
    };
    iso_timestamp_refused(ISO_REFUSED_RANGE)
}

// The timestamp of the forms its canonical text has, with a fraction of any length or none, read as
// the server reads it, and of no other text.
pub fn timestamp_from_iso_text(text: &str) -> TimestampValue {
    if text == "infinity" {
        return TimestampValue::Value(9223372036854775807i64);
    };
    if text == "-infinity" {
        return TimestampValue::Value(-9223372036854775808i64);
    };
    let read = iso_read_timestamp(text, false);
    if read.refusal != ISO_ACCEPTED {
        return TimestampValue::Error(iso_refusal(read.refusal, "timestamp", "timestamp", text));
    };
    TimestampValue::Value(read.count)
}

// The timestamptz of the same forms followed by an offset, Z, ±HH:MM or ±HH:MM:SS, and of no other
// text.
pub fn timestamptz_from_iso_text(text: &str) -> TimestamptzValue {
    if text == "infinity" {
        return TimestamptzValue::Value(9223372036854775807i64);
    };
    if text == "-infinity" {
        return TimestamptzValue::Value(-9223372036854775808i64);
    };
    let read = iso_read_timestamp(text, true);
    if read.refusal != ISO_ACCEPTED {
        return TimestamptzValue::Error(iso_refusal(
            read.refusal,
            "timestamp with time zone",
            "timestamp",
            text,
        ));
    };
    TimestamptzValue::Value(read.count)
}

// The canonical text of a finite count.
fn timestamp_iso_text(count: i64) -> String {
    let day = timestamp_day(count);
    let mut output = date_iso_text(day as i32);
    output.push('T');
    output.push_str(time_iso_text(count - day * TIMESTAMP_DAY_COUNT).as_str());
    output
}

// The canonical text of a timestamp.
pub fn timestamp_canonical_text(count: i64) -> String {
    if count == 9223372036854775807i64 {
        return "infinity".to_owned();
    };
    if count == -9223372036854775808i64 {
        return "-infinity".to_owned();
    };
    timestamp_iso_text(count)
}

// The canonical text of a timestamptz, which is at UTC.
pub fn timestamptz_canonical_text(count: i64) -> String {
    let mut output = timestamp_canonical_text(count);
    if count != 9223372036854775807i64 && count != -9223372036854775808i64 {
        output.push('Z');
    };
    output
}

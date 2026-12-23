// A clock reading in ISO 8601 extended text: HH:MM:SS with a fraction, and an offset of hours and
// minutes, with seconds only where PostgreSQL holds them.

// The characters of the buffer time input cuts text into fields in, with an end after each field.
const ISO_CLOCK_BUFFER: usize = 129;

// A reading in text: where it ends, why it is refused, and its count of microseconds, which can
// pass the end of the day.
#[derive(Clone, Copy)]
struct IsoClock {
    refusal: i32,
    end: usize,
    time: i64,
}

// An offset in text: where it ends, why it is refused, and the zone field it is, seconds west.
#[derive(Clone, Copy)]
struct IsoOffset {
    refusal: i32,
    end: usize,
    zone: i32,
}

// The microseconds of a fraction's digits, which the server reads as a double and rounds to the
// nearest, ties to even.
fn iso_fraction(text: &IsoText, start: usize, end: usize) -> i32 {
    let mut decimal = "0.".to_owned();
    let mut index = start;
    while index < end {
        decimal.push(text.chars[index]);
        index = index + 1;
    }
    let scaled = decimal.as_str().parse::<f64>().unwrap_or(0.0f64) * 1000000.0f64;
    let mut whole = scaled as i32;
    let rest = scaled - (whole as f64);
    if rest > 0.5f64 || (rest == 0.5f64 && whole % 2 != 0) {
        whole = whole + 1;
    };
    whole
}

// The reading written at a place of the text: second 60 carries, whatever its fraction.
fn iso_read_clock(text: &IsoText, start: usize) -> IsoClock {
    let hour = iso_read_number(text, start, 2);
    let minute = iso_read_number(text, start + 3, 2);
    let second = iso_read_number(text, start + 6, 2);
    if hour.end != start + 2
        || iso_is(text, start + 2, ':') == false
        || minute.end != start + 5
        || iso_is(text, start + 5, ':') == false
        || second.end != start + 8
    {
        return IsoClock {
            refusal: ISO_REFUSED_SYNTAX,
            end: start,
            time: 0i64,
        };
    };
    let mut end = start + 8;
    let mut fraction: i32 = 0;
    if iso_is(text, end, '.') {
        let first = end + 1;
        end = first;
        while iso_digit(text, end) >= 0 {
            end = end + 1;
        }
        if end == first {
            return IsoClock {
                refusal: ISO_REFUSED_SYNTAX,
                end: start,
                time: 0i64,
            };
        };
        fraction = iso_fraction(text, first, end);
    };
    let time = (((hour.value as i64) * 60i64 + (minute.value as i64)) * 60i64
        + (second.value as i64))
        * 1000000i64
        + (fraction as i64);
    let mut refusal = ISO_ACCEPTED;
    if minute.value > 59 || second.value > 60 {
        refusal = ISO_REFUSED_FIELD;
    };
    IsoClock {
        refusal: refusal,
        end: end,
        time: time,
    }
}

// The offset written at a place of the text: Z, ±HH:MM or ±HH:MM:SS.
fn iso_read_offset(text: &IsoText, start: usize) -> IsoOffset {
    if iso_is(text, start, 'Z') {
        return IsoOffset {
            refusal: ISO_ACCEPTED,
            end: start + 1,
            zone: 0,
        };
    };
    let east = iso_is(text, start, '+');
    let hour = iso_read_number(text, start + 1, 2);
    let minute = iso_read_number(text, start + 4, 2);
    if (east == false && iso_is(text, start, '-') == false)
        || hour.end != start + 3
        || iso_is(text, start + 3, ':') == false
        || minute.end != start + 6
    {
        return IsoOffset {
            refusal: ISO_REFUSED_SYNTAX,
            end: start,
            zone: 0,
        };
    };
    let mut end = start + 6;
    let mut seconds: i32 = 0;
    if iso_is(text, end, ':') {
        let second = iso_read_number(text, end + 1, 2);
        if second.end != end + 3 {
            return IsoOffset {
                refusal: ISO_REFUSED_SYNTAX,
                end: start,
                zone: 0,
            };
        };
        seconds = second.value;
        end = second.end;
    };
    if hour.value > 15 || minute.value > 59 || seconds > 59 {
        return IsoOffset {
            refusal: ISO_REFUSED_OFFSET,
            end: end,
            zone: 0,
        };
    };
    let mut zone = (hour.value * 60 + minute.value) * 60 + seconds;
    if east {
        zone = 0 - zone;
    };
    IsoOffset {
        refusal: ISO_ACCEPTED,
        end: end,
        zone: zone,
    }
}

// The time of HH:MM:SS with a fraction, read as the server reads it, and of no other text.
pub fn time_from_iso_text(text: &str) -> TimeValue {
    let given = iso_characters(text);
    let read = iso_read_clock(&given, 0);
    let mut refusal = read.refusal;
    if refusal != ISO_REFUSED_SYNTAX
        && (read.end != given.chars.len() || read.end + 1 > ISO_CLOCK_BUFFER)
    {
        refusal = ISO_REFUSED_SYNTAX;
    };
    if refusal == ISO_ACCEPTED && read.time > 86400000000i64 {
        refusal = ISO_REFUSED_FIELD;
    };
    if refusal != ISO_ACCEPTED {
        return TimeValue::Error(iso_refusal(refusal, "time", "time", text));
    };
    TimeValue::Value(read.time)
}

// The timetz of a time's text followed by its offset, read as the server reads it, and of no other
// text.
pub fn timetz_from_iso_text(text: &str) -> TimetzValue {
    let given = iso_characters(text);
    let clock = iso_read_clock(&given, 0);
    let mut refusal = clock.refusal;
    let mut zone: i32 = 0;
    if refusal != ISO_REFUSED_SYNTAX {
        let offset = iso_read_offset(&given, clock.end);
        if offset.refusal == ISO_REFUSED_SYNTAX
            || offset.end != given.chars.len()
            || offset.end + 2 > ISO_CLOCK_BUFFER
        {
            refusal = ISO_REFUSED_SYNTAX;
        } else if refusal == ISO_ACCEPTED {
            refusal = offset.refusal;
        };
        zone = offset.zone;
    };
    if refusal == ISO_ACCEPTED && clock.time > 86400000000i64 {
        refusal = ISO_REFUSED_FIELD;
    };
    if refusal != ISO_ACCEPTED {
        return TimetzValue::Error(iso_refusal(refusal, "time with time zone", "time", text));
    };
    TimetzValue::Value(TimetzPayload {
        time: clock.time,
        zone: zone,
    })
}

// The canonical text of a count of microseconds since midnight.
pub fn time_iso_text(time: i64) -> String {
    let fields = clock_fields(time);
    let mut output = iso_padded(fields.hour, 10);
    output.push(':');
    output.push_str(iso_padded(fields.minute, 10).as_str());
    output.push(':');
    output.push_str(iso_padded(fields.second, 10).as_str());
    output.push('.');
    output.push_str(iso_padded(fields.microsecond, 100000).as_str());
    output
}

// The canonical text of a timetz: its reading, and its offset, +00:00 at UTC.
pub fn timetz_iso_text(value: TimetzPayload) -> String {
    let mut output = time_iso_text(value.time);
    let mut seconds = value.zone;
    if seconds > 0 {
        output.push('-');
    } else {
        output.push('+');
        seconds = 0 - seconds;
    };
    output.push_str(iso_padded(seconds / 3600, 10).as_str());
    output.push(':');
    output.push_str(iso_padded(seconds / 60 % 60, 10).as_str());
    if seconds % 60 != 0 {
        output.push(':');
        output.push_str(iso_padded(seconds % 60, 10).as_str());
    };
    output
}

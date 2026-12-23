// A clock reading from its fields and back: a count of microseconds since midnight, to the end of
// the day inclusive, as time and timetz hold it, and the zone field of a timetz, seconds west of
// UTC.

const CLOCK_FIELDS_OVERFLOW: u32 = 3452552;
const CLOCK_ZONE_OVERFLOW: u32 = 3452553;
const CLOCK_DAY: i64 = 86400000000i64;
// 15:59:59, the largest displacement either way.
const CLOCK_ZONE_LIMIT: i32 = 57599;

#[derive(Clone, Copy)]
pub struct ClockReading {
    pub hour: i32,
    pub minute: i32,
    pub second: i32,
    pub microsecond: i32,
}

// The fields of a count, which has hour 24 at the end of the day.
pub fn clock_fields(time: i64) -> ClockReading {
    ClockReading {
        hour: (time / 3600000000i64) as i32,
        minute: ((time / 60000000i64) % 60i64) as i32,
        second: ((time / 1000000i64) % 60i64) as i32,
        microsecond: (time % 1000000i64) as i32,
    }
}

// The count of fields make_time takes, whose seconds are given here as a second and a microsecond:
// second 60 with nothing after it carries, and hour 24 is the end of the day. -1 for others.
fn clock_count(hour: i32, minute: i32, second: i32, microsecond: i32) -> i64 {
    if hour < 0 || hour > 24 || minute < 0 || minute > 59 || second < 0 || second > 60 {
        return -1i64;
    };
    if microsecond < 0 || microsecond > 999999 || (second == 60 && microsecond != 0) {
        return -1i64;
    };
    if hour == 24 && (minute != 0 || second != 0 || microsecond != 0) {
        return -1i64;
    };
    (((hour as i64) * 60i64 + (minute as i64)) * 60i64 + (second as i64)) * 1000000i64
        + (microsecond as i64)
}

// The fields as an error prints them: make_time's text, with a microsecond there is in six digits.
fn clock_fields_text(hour: i32, minute: i32, second: i32, microsecond: i32) -> String {
    let mut output = sql_error_i64_text(hour as i64);
    output.push(':');
    output.push_str(sql_error_two_digits(minute).as_str());
    output.push(':');
    output.push_str(sql_error_two_digits(second).as_str());
    if microsecond > 0 {
        output.push('.');
        let mut bound: i32 = 100000;
        while bound > microsecond {
            output.push('0');
            bound = bound / 10;
        }
        output.push_str(sql_error_i64_text(microsecond as i64).as_str());
    };
    if microsecond < 0 {
        output.push('.');
        output.push_str(sql_error_i64_text(microsecond as i64).as_str());
    };
    output
}

pub fn time_from_fields(hour: i32, minute: i32, second: i32, microsecond: i32) -> TimeValue {
    let time = clock_count(hour, minute, second, microsecond);
    if time < 0i64 {
        let fields = clock_fields_text(hour, minute, second, microsecond);
        return TimeValue::Error(sql_error_with_text(
            CLOCK_FIELDS_OVERFLOW,
            "time field value out of range: ",
            fields.as_str(),
            "",
        ));
    };
    TimeValue::Value(time)
}

// The time of a count, which time_recv refuses past either end of the day.
pub fn time_from_microseconds(time: i64) -> TimeValue {
    if time < 0i64 || time > CLOCK_DAY {
        return TimeValue::Error(make_sql_error_message(
            CLOCK_FIELDS_OVERFLOW,
            "time out of range",
        ));
    };
    TimeValue::Value(time)
}

// The timetz of a count and a zone field, which timetz_recv refuses past the day or 15:59:59.
pub fn timetz_from_microseconds(time: i64, zone: i32) -> TimetzValue {
    if time < 0i64 || time > CLOCK_DAY {
        return TimetzValue::Error(make_sql_error_message(
            CLOCK_FIELDS_OVERFLOW,
            "time out of range",
        ));
    };
    if zone < 0 - CLOCK_ZONE_LIMIT || zone > CLOCK_ZONE_LIMIT {
        return TimetzValue::Error(make_sql_error_message(
            CLOCK_ZONE_OVERFLOW,
            "time zone displacement out of range",
        ));
    };
    TimetzValue::Value(TimetzPayload {
        time: time,
        zone: zone,
    })
}

// The timetz of a count and an offset, which is east of UTC.
pub fn timetz_from_offset(time: i64, offset: i32) -> TimetzValue {
    // The one offset with no negation is refused as its neighbour is.
    if offset < 0 - CLOCK_ZONE_LIMIT {
        return timetz_from_microseconds(time, CLOCK_ZONE_LIMIT + 1);
    };
    timetz_from_microseconds(time, 0 - offset)
}

pub fn timetz_from_fields(
    hour: i32,
    minute: i32,
    second: i32,
    microsecond: i32,
    offset: i32,
) -> TimetzValue {
    let clock = time_from_fields(hour, minute, second, microsecond);
    if let TimeValue::Error(error) = clock {
        return TimetzValue::Error(error);
    };
    if let TimeValue::Value(time) = clock {
        return timetz_from_offset(time, offset);
    };
    TimetzValue::Unimplemented
}

// timezone(interval '0', value)::time: the reading at offset 0, within one day.
pub fn timetz_to_utc(value: TimetzPayload) -> TimeValue {
    let mut time = (value.time + (value.zone as i64) * 1000000i64) % CLOCK_DAY;
    if time < 0i64 {
        time = time + CLOCK_DAY;
    };
    TimeValue::Value(time)
}

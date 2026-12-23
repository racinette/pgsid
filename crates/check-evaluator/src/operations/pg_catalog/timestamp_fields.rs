// A timestamp from its fields and back: a count of microseconds since 2000-01-01 00:00:00, read as if
// the clock were at UTC.

const TIMESTAMP_FIELDS_OVERFLOW: u32 = 3452552;
const TIMESTAMP_DAY_COUNT: i64 = 86400000000i64;

// The year is in astronomical numbering: 1 BC is year 0.
#[derive(Clone, Copy)]
pub struct TimestampReading {
    pub year: i32,
    pub month: i32,
    pub day: i32,
    pub hour: i32,
    pub minute: i32,
    pub second: i32,
    pub microsecond: i32,
}

// The day a finite count is in, counted from 2000-01-01.
fn timestamp_day(count: i64) -> i64 {
    let day = count / TIMESTAMP_DAY_COUNT;
    if count % TIMESTAMP_DAY_COUNT < 0i64 {
        return day - 1i64;
    };
    day
}

// The fields of a finite count.
pub fn timestamp_fields(count: i64) -> TimestampReading {
    let day = timestamp_day(count);
    let date = date_fields(day as i32);
    let clock = clock_fields(count - day * TIMESTAMP_DAY_COUNT);
    TimestampReading {
        year: date.year,
        month: date.month,
        day: date.day,
        hour: clock.hour,
        minute: clock.minute,
        second: clock.second,
        microsecond: clock.microsecond,
    }
}

// The timestamp of a day and the microseconds after it, at most two days either way; refused where
// none is.
fn timestamp_on_day(day: i64, time: i64) -> TimestampValue {
    // Beyond these days no such count is in range, and the product would leave 64 bits.
    if day < -2451548i64 || day > 106751985i64 {
        return TimestampValue::Error(make_sql_error_message(
            TIMESTAMP_FIELDS_OVERFLOW,
            "timestamp out of range",
        ));
    };
    make_timestamp_value(day * TIMESTAMP_DAY_COUNT + time)
}

// Whether the server converts the days of a month of an astronomical year, from 4714-11 BC to
// 5874898-05.
fn timestamp_day_convertible(year: i32, month: i32) -> bool {
    if year < -4713 || (year == -4713 && month < 11) {
        return false;
    };
    year < 5874898 || (year == 5874898 && month < 6)
}

fn timestamp_fields_range_error(year: i32, month: i32, day: i32, clock: &str) -> SqlError {
    let mut fields = sql_error_i64_text(year as i64);
    fields.push('-');
    fields.push_str(sql_error_two_digits(month).as_str());
    fields.push('-');
    fields.push_str(sql_error_two_digits(day).as_str());
    fields.push(' ');
    fields.push_str(clock);
    sql_error_with_text(
        TIMESTAMP_FIELDS_OVERFLOW,
        "timestamp out of range: ",
        fields.as_str(),
        "",
    )
}

// The timestamp make_timestamp gives for the fields, whose year is astronomical here and whose
// seconds are a second and a microsecond. Its checks are in the server's order: the day, the days
// the server converts, the clock, then the count.
pub fn timestamp_from_fields(
    year: i32,
    month: i32,
    day: i32,
    hour: i32,
    minute: i32,
    second: i32,
    microsecond: i32,
) -> TimestampValue {
    // The calendar repeats every 400 years, so a year in range tells whether the day exists.
    let near = date_from_fields(2000 + year % 400, month, day);
    if let DateValue::Error(_) = near {
        return TimestampValue::Error(sql_error_date_ymd(
            TIMESTAMP_FIELDS_OVERFLOW,
            "date field value out of range: ",
            year,
            month,
            day,
        ));
    };
    if timestamp_day_convertible(year, month) == false {
        return TimestampValue::Error(sql_error_date_ymd(
            TIMESTAMP_FIELDS_OVERFLOW,
            "date out of range: ",
            year,
            month,
            day,
        ));
    };
    let clock = time_from_fields(hour, minute, second, microsecond);
    if let TimeValue::Error(error) = clock {
        return TimestampValue::Error(error);
    };
    if let TimeValue::Value(time) = clock {
        let days = temporal_julian_from_calendar(year, month, day) - 2451545i64;
        let made = timestamp_on_day(days, time);
        if let TimestampValue::Error(_) = made {
            return TimestampValue::Error(timestamp_fields_range_error(
                year,
                month,
                day,
                clock_fields_text(hour, minute, second, microsecond).as_str(),
            ));
        };
        return made;
    };
    TimestampValue::Unimplemented
}

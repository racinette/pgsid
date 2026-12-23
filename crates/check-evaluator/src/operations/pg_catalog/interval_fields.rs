// An interval from its parts and back: months, days and microseconds, kept apart as interval holds
// them.

const INTERVAL_FIELDS_OVERFLOW: u32 = 3452552;

// The fields interval output prints and extract gives, each with the sign of the count it is of.
#[derive(Clone, Copy)]
pub struct IntervalReading {
    pub years: i32,
    pub months: i32,
    pub days: i32,
    pub hours: i64,
    pub minutes: i32,
    pub seconds: i32,
    pub microseconds: i32,
}

// The fields of a finite interval.
pub fn interval_fields(value: IntervalPayload) -> IntervalReading {
    IntervalReading {
        years: value.months / 12,
        months: value.months % 12,
        days: value.days,
        hours: value.time / 3600000000i64,
        minutes: ((value.time / 60000000i64) % 60i64) as i32,
        seconds: ((value.time / 1000000i64) % 60i64) as i32,
        microseconds: (value.time % 1000000i64) as i32,
    }
}

fn interval_fields_refused() -> IntervalValue {
    IntervalValue::Error(make_sql_error_message(
        INTERVAL_FIELDS_OVERFLOW,
        "interval out of range",
    ))
}

fn interval_fields_count_fits(value: i64) -> bool {
    value >= -2147483648i64 && value <= 2147483647i64
}

// The interval make_interval gives for the parts, whose seconds are whole seconds and microseconds
// here. It refuses the counts that stand for the infinities.
pub fn interval_from_fields(
    years: i32,
    months: i32,
    weeks: i32,
    days: i32,
    hours: i32,
    minutes: i32,
    seconds: i32,
    microseconds: i64,
) -> IntervalValue {
    // As make_interval has it, a year or a week count that leaves 32 bits by itself is refused, whatever
    // the months or days would bring it back to.
    let year_months = (years as i64) * 12i64;
    let week_days = (weeks as i64) * 7i64;
    let month_count = year_months + (months as i64);
    let day_count = week_days + (days as i64);
    if interval_fields_count_fits(year_months) == false
        || interval_fields_count_fits(week_days) == false
        || interval_fields_count_fits(month_count) == false
        || interval_fields_count_fits(day_count) == false
    {
        return interval_fields_refused();
    };
    // The clock parts stay within 64 bits whatever they are.
    let clock = (hours as i64) * 3600000000i64
        + (minutes as i64) * 60000000i64
        + (seconds as i64) * 1000000i64;
    if (microseconds > 0i64 && clock > 9223372036854775807i64 - microseconds)
        || (microseconds < 0i64 && clock < -9223372036854775808i64 - microseconds)
    {
        return interval_fields_refused();
    };
    let result = IntervalPayload {
        months: month_count as i32,
        days: day_count as i32,
        time: clock + microseconds,
    };
    if interval_special(result) != 0 {
        return interval_fields_refused();
    };
    IntervalValue::Value(result)
}

// A text two intervals share exactly when they are equal: the length they compare by, or the name of
// an infinity.
pub fn interval_key(value: IntervalPayload) -> String {
    let special = interval_special(value);
    if special < 0 {
        return "-infinity".to_owned();
    };
    if special > 0 {
        return "infinity".to_owned();
    };
    let length = interval_length(value);
    let mut output = text_signed_number(length.days);
    output.push('/');
    output.push_str(text_signed_number(length.microseconds).as_str());
    output
}

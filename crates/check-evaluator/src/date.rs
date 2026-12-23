const DATE_FIELD_OVERFLOW: u32 = 3452552;

// The date of make_date's fields: there is no year 0, and a negative year is BC.
pub fn date_from_ymd(year: i32, month: i32, day: i32) -> DateValue {
    calendar_date(calendar_days_from_ymd(year, month, day))
}

// The date of a year in astronomical numbering, which is the one make_date's errors print, a month
// and a day.
pub fn date_from_fields(year: i32, month: i32, day: i32) -> DateValue {
    calendar_date(calendar_days_from_fields(year, month, day))
}

fn calendar_date(days: Int4Value) -> DateValue {
    let unresolved_flavor: i32 = 0;
    if let Int4Value::Error(error) = days {
        return DateValue::Error(error);
    }
    if let Int4Value::Value(value) = days {
        return make_date_value(value);
    }
    let mut local_flavor_984_4: i32 = unresolved_flavor; if let Int4Value::Unknown = days { if local_flavor_984_4 < 1 { local_flavor_984_4 = 1; }; }; if let Int4Value::Unimplemented = days { local_flavor_984_4 = 2; }; date_unresolved(local_flavor_984_4)
}

fn calendar_days_from_ymd(year: i32, month: i32, day: i32) -> Int4Value {
    if year == 0 {
        return Int4Value::Error(sql_error_date_ymd(
            DATE_FIELD_OVERFLOW,
            "date field value out of range: ",
            year,
            month,
            day,
        ));
    }
    if year == -2147483647 - 1 {
        return Int4Value::Error(sql_error_date_ymd(
            DATE_FIELD_OVERFLOW,
            "date field value out of range: ",
            year,
            month,
            day,
        ));
    }
    let mut calendar_year: i32 = year;
    if year < 0 {
        calendar_year = year + 1;
    }
    calendar_days_from_fields(calendar_year, month, day)
}

fn calendar_days_from_fields(calendar_year: i32, month: i32, day: i32) -> Int4Value {
    if month < 1 || month > 12 || day < 1 || day > 31 {
        return Int4Value::Error(sql_error_date_ymd(
            DATE_FIELD_OVERFLOW,
            "date field value out of range: ",
            calendar_year,
            month,
            day,
        ));
    }
    let mut month_days: i32 = 31;
    if month == 4 || month == 6 || month == 9 || month == 11 {
        month_days = 30;
    } else if month == 2 {
        month_days = 28;
        if calendar_year % 4 == 0 && (calendar_year % 100 != 0 || calendar_year % 400 == 0) {
            month_days = 29;
        }
    }
    if day > month_days {
        return Int4Value::Error(sql_error_date_ymd(
            DATE_FIELD_OVERFLOW,
            "date field value out of range: ",
            calendar_year,
            month,
            day,
        ));
    }
    if calendar_year < -4713 || calendar_year > 5874897 {
        return Int4Value::Error(sql_error_date_ymd(
            DATE_FIELD_OVERFLOW,
            "date out of range: ",
            calendar_year,
            month,
            day,
        ));
    }
    let mut julian_year: i32 = calendar_year + 4799;
    let mut julian_month: i32 = month + 13;
    if month > 2 {
        julian_year = calendar_year + 4800;
        julian_month = month + 1;
    }
    let century = julian_year / 100;
    let base = julian_year * 365 - 32167;
    let leap_adjustment = julian_year / 4 - century + century / 4;
    let month_adjustment = 7834 * julian_month / 256 + day;
    let julian = base + leap_adjustment + month_adjustment;
    let days = julian - 2451545;
    if days < -2451545 || days >= 2145031949 {
        return Int4Value::Error(sql_error_date_ymd(
            DATE_FIELD_OVERFLOW,
            "date out of range: ",
            calendar_year,
            month,
            day,
        ));
    }
    make_int4_value(days)
}

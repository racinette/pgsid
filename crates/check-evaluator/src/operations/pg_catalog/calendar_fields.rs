// The calendar fields of a day, with the year in astronomical numbering: 1 BC is year 0.
#[derive(Clone, Copy)]
pub struct TemporalCalendarFields {
    pub year: i32,
    pub month: i32,
    pub day: i32,
}

fn temporal_calendar_from_julian(day: i64) -> TemporalCalendarFields {
    let mut julian = day + 32044i64;
    let mut quad = julian / 146097i64;
    let extra = (julian - quad * 146097i64) * 4i64 + 3i64;
    julian = julian + 60i64 + quad * 3i64 + extra / 146097i64;
    quad = julian / 1461i64;
    julian = julian - quad * 1461i64;
    let mut year = julian * 4i64 / 1461i64;
    if year != 0i64 {
        julian = (julian + 305i64) % 365i64 + 123i64;
    } else {
        julian = (julian + 306i64) % 366i64 + 123i64;
    };
    year = year + quad * 4i64;
    quad = julian * 2141i64 / 65536i64;
    TemporalCalendarFields {
        year: (year - 4800i64) as i32,
        month: ((quad + 10i64) % 12i64 + 1i64) as i32,
        day: (julian - 7834i64 * quad / 256i64) as i32,
    }
}

// The Julian day of an astronomical year, a month and a day.
fn temporal_julian_from_calendar(year: i32, month: i32, day: i32) -> i64 {
    let mut y = year as i64;
    let mut m = month as i64;
    if month > 2 {
        m = m + 1i64;
        y = y + 4800i64;
    } else {
        m = m + 13i64;
        y = y + 4799i64;
    };
    let century = y / 100i64;
    let d = day as i64;
    y * 365i64 - 32167i64 + y / 4i64 - century + century / 4i64 + 7834i64 * m / 256i64 + d
}

// The fields of a finite count of days since 2000-01-01, as a date holds it.
pub fn date_fields(days: i32) -> TemporalCalendarFields {
    temporal_calendar_from_julian(days as i64 + 2451545i64)
}

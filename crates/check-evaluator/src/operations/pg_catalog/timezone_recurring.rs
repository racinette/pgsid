fn zone_rule_leap_year(year: i32) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

fn zone_rule_month_days(year: i32, month: i32) -> i32 {
    if month == 2 {
        if zone_rule_leap_year(year) {
            return 29;
        }
        return 28;
    }
    if month == 4 || month == 6 || month == 9 || month == 11 {
        return 30;
    }
    31
}

fn zone_rule_year_days(year: i32) -> i32 {
    (temporal_julian_from_calendar(year, 1, 1) - 2451545i64) as i32
}

fn zone_rule_year_seconds(year: i32) -> i64 {
    let days = zone_rule_year_days(year) as i64;
    days * 86400i64
}

fn zone_rule_transition_seconds(year: i32, rule: ZoneDateRule, offset: i32) -> i64 {
    let mut day = rule.day;
    if rule.kind == 1 {
        day = day - 1;
        if zone_rule_leap_year(year) && rule.day >= 60 {
            day = day + 1;
        }
    } else if rule.kind == 2 {
        let mut month: i32 = 1;
        let mut month_start: i32 = 0;
        while month < rule.month {
            month_start = month_start + zone_rule_month_days(year, month);
            month = month + 1;
        }
        let mut weekday = (zone_rule_year_days(year) + month_start + 6) % 7;
        if weekday < 0 {
            weekday = weekday + 7;
        }
        let first = (rule.day - weekday + 7) % 7;
        day = first + (rule.week - 1) * 7;
        if day >= zone_rule_month_days(year, rule.month) {
            day = day - 7;
        }
        day = month_start + day;
    }
    let relative = day * 86400 + rule.seconds + offset;
    let relative_wide = relative as i64;
    zone_rule_year_seconds(year) + relative_wide
}

fn zone_rule_boundary_microseconds(seconds: i64) -> i64 {
    // Future rules can name the next year beyond the finite timestamp range.
    if seconds > 9223372036854i64 {
        return 9223372036854775807i64;
    }
    seconds * 1000000i64
}

fn zone_rule_year_at(microseconds: i64) -> i32 {
    let mut day = microseconds / 86400000000i64;
    if microseconds % 86400000000i64 < 0i64 { day = day - 1i64; };
    temporal_calendar_from_julian(day + 2451545i64).year
}

struct RecurringBoundary {
    valid: bool,
    boundary: i64,
    before: i32,
    after: i32,
    before_daylight: bool,
}

fn next_recurring_boundary(
    rules: RecurringZone,
    probe: i64,
    cutoff: i64,
    initial: i32,
) -> RecurringBoundary {
    if rules.valid == false {
        return RecurringBoundary {
            valid: false,
            boundary: 0i64,
            before: 0,
            after: 0,
            before_daylight: false,
        };
    }
    let current_year = zone_rule_year_at(probe);
    let mut year = current_year - 1;
    let mut next = 9223372036854775807i64;
    let mut latest = cutoff;
    let mut preceding = initial;
    let mut before = initial;
    let mut after = initial;
    let mut before_daylight = false;
    let mut preceding_daylight = false;
    while year <= current_year + 1 {
        let mut part: i32 = 0;
        while part < 2 {
            let mut seconds = zone_rule_transition_seconds(year, rules.start, rules.standard);
            let mut west = rules.standard;
            let mut following = 0 - rules.daylight;
            if part == 1 {
                seconds = zone_rule_transition_seconds(year, rules.end, rules.daylight);
                west = rules.daylight;
                following = 0 - rules.standard;
            }
            let boundary = zone_rule_boundary_microseconds(seconds);
            if boundary > cutoff {
                if boundary <= probe && boundary > latest {
                    latest = boundary;
                    preceding = following;
                    preceding_daylight = part == 0;
                }
                if boundary > probe && boundary < next {
                    next = boundary;
                    before = 0 - west;
                    after = following;
                    before_daylight = part == 1;
                }
            }
            part = part + 1;
        }
        year = year + 1;
    }
    if next == 9223372036854775807i64 {
        before = preceding;
        after = preceding;
        before_daylight = preceding_daylight;
    }
    RecurringBoundary {
        valid: true,
        boundary: next,
        before: before,
        after: after,
        before_daylight: before_daylight,
    }
}

fn recurring_zone_abbreviation(value: &str, daylight: bool) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let text = ZoneRuleText { chars: value.chars().collect() };
    let mut start: usize = 0;
    let mut end = skip_zone_rule_name(&text, start);
    if daylight {
        let standard = read_zone_rule_clock(&text, end);
        if standard.valid == false { return text_unresolved(resolution_context(unresolved_flavor)); };
        start = standard.next;
        end = skip_zone_rule_name(&text, start);
    };
    if end > text.chars.len() || end == start { return text_unresolved(resolution_context(unresolved_flavor)); };
    if text.chars[start] == '<' { start += 1; end = end - 1; };
    let mut result = String::new();
    while start < end {
        result.push(text.chars[start]);
        start += 1;
    }
    TextValue::Value(result)
}

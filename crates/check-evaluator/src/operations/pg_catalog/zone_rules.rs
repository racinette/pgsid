struct ZoneRuleText {
    chars: Vec<char>,
}

struct ZoneRuleNumber {
    next: usize,
    value: i32,
    valid: bool,
}

#[derive(Clone, Copy)]
struct ZoneDateRule {
    kind: i32,
    month: i32,
    week: i32,
    day: i32,
    seconds: i32,
}

struct ZoneRuleRead {
    next: usize,
    rule: ZoneDateRule,
    valid: bool,
}

struct RecurringZone {
    standard: i32,
    daylight: i32,
    start: ZoneDateRule,
    end: ZoneDateRule,
    valid: bool,
}

fn zone_rule_digit(value: char) -> i32 {
    if value == '0' {
        return 0;
    }
    if value == '1' {
        return 1;
    }
    if value == '2' {
        return 2;
    }
    if value == '3' {
        return 3;
    }
    if value == '4' {
        return 4;
    }
    if value == '5' {
        return 5;
    }
    if value == '6' {
        return 6;
    }
    if value == '7' {
        return 7;
    }
    if value == '8' {
        return 8;
    }
    if value == '9' {
        return 9;
    }
    -1
}

fn read_zone_rule_number(text: &ZoneRuleText, start: usize, maximum: i32) -> ZoneRuleNumber {
    let mut index = start;
    let mut value: i32 = 0;
    while index < text.chars.len() && zone_rule_digit(text.chars[index]) >= 0 {
        value = value * 10 + zone_rule_digit(text.chars[index]);
        if value > maximum {
            return ZoneRuleNumber {
                next: index,
                value: 0,
                valid: false,
            };
        }
        index += 1;
    }
    ZoneRuleNumber {
        next: index,
        value: value,
        valid: index > start,
    }
}

fn skip_zone_rule_name(text: &ZoneRuleText, start: usize) -> usize {
    // A zone named with a leading colon is only ever a file of the zone database, never a rule.
    if start == 0 && text.chars.len() > 0 && text.chars[0] == ':' {
        return text.chars.len() + 1;
    }
    let mut index = start;
    if index < text.chars.len() && text.chars[index] == '<' {
        index += 1;
        let begin = index;
        while index < text.chars.len() && text.chars[index] != '>' {
            index += 1;
        }
        if index == text.chars.len() || index == begin {
            return text.chars.len() + 1;
        }
        return index + 1;
    }
    while index < text.chars.len()
        && zone_rule_digit(text.chars[index]) < 0
        && text.chars[index] != '+'
        && text.chars[index] != '-'
        && text.chars[index] != ','
    {
        index += 1;
    }
    if index == start {
        return text.chars.len() + 1;
    }
    index
}

fn read_zone_rule_clock(text: &ZoneRuleText, start: usize) -> ZoneRuleNumber {
    let mut index = start;
    let mut negative = false;
    if index < text.chars.len() && text.chars[index] == '-' {
        negative = true;
        index += 1;
    } else if index < text.chars.len() && text.chars[index] == '+' {
        index += 1;
    }
    let hours = read_zone_rule_number(text, index, 167);
    if hours.valid == false {
        return hours;
    }
    index = hours.next;
    let mut value = hours.value * 3600;
    if index < text.chars.len() && text.chars[index] == ':' {
        let minutes = read_zone_rule_number(text, index + 1, 59);
        if minutes.valid == false {
            return minutes;
        }
        value = value + minutes.value * 60;
        index = minutes.next;
        if index < text.chars.len() && text.chars[index] == ':' {
            let seconds = read_zone_rule_number(text, index + 1, 60);
            if seconds.valid == false {
                return seconds;
            }
            value = value + seconds.value;
            index = seconds.next;
        }
    }
    if negative {
        value = 0 - value;
    }
    ZoneRuleNumber {
        next: index,
        value: value,
        valid: true,
    }
}

fn read_zone_date_rule(text: &ZoneRuleText, start: usize) -> ZoneRuleRead {
    let result = ZoneRuleRead {
        next: start,
        rule: ZoneDateRule {
            kind: 0,
            month: 0,
            week: 0,
            day: 0,
            seconds: 7200,
        },
        valid: false,
    };
    let mut index = start;
    if index >= text.chars.len() {
        return result;
    }
    let mut kind: i32 = 0;
    let mut month: i32 = 0;
    let mut week: i32 = 0;
    let mut maximum: i32 = 365;
    if text.chars[index] == 'M' {
        kind = 2;
        index += 1;
        let read_month = read_zone_rule_number(text, index, 12);
        if read_month.valid == false || read_month.value < 1 {
            return result;
        }
        month = read_month.value;
        index = read_month.next;
        if index >= text.chars.len() || text.chars[index] != '.' {
            return result;
        }
        let read_week = read_zone_rule_number(text, index + 1, 5);
        if read_week.valid == false || read_week.value < 1 {
            return result;
        }
        week = read_week.value;
        index = read_week.next;
        if index >= text.chars.len() || text.chars[index] != '.' {
            return result;
        }
        index += 1;
        maximum = 6;
    } else if text.chars[index] == 'J' {
        kind = 1;
        index += 1;
    }
    let day = read_zone_rule_number(text, index, maximum);
    if day.valid == false || (kind == 1 && day.value < 1) {
        return result;
    }
    index = day.next;
    let mut clock: i32 = 7200;
    if index < text.chars.len() && text.chars[index] == '/' {
        let time = read_zone_rule_clock(text, index + 1);
        if time.valid == false {
            return result;
        }
        index = time.next;
        clock = time.value;
    }
    ZoneRuleRead {
        next: index,
        rule: ZoneDateRule {
            kind: kind,
            month: month,
            week: week,
            day: day.value,
            seconds: clock,
        },
        valid: true,
    }
}

fn parse_recurring_zone(value: &str) -> RecurringZone {
    let empty = ZoneDateRule {
        kind: 0,
        month: 0,
        week: 0,
        day: 0,
        seconds: 0,
    };
    let invalid = RecurringZone {
        standard: 0,
        daylight: 0,
        start: empty,
        end: empty,
        valid: false,
    };
    let chars: Vec<char> = value.chars().collect();
    let text = ZoneRuleText { chars: chars };
    let standard_start = skip_zone_rule_name(&text, 0);
    let standard = read_zone_rule_clock(&text, standard_start);
    if standard.valid == false {
        return invalid;
    }
    let mut index = skip_zone_rule_name(&text, standard.next);
    if index > text.chars.len() || (index == text.chars.len() && index == standard.next) {
        return invalid;
    }
    let mut daylight = standard.value - 3600;
    if index < text.chars.len() && text.chars[index] != ',' && text.chars[index] != ';' {
        let clock = read_zone_rule_clock(&text, index);
        if clock.valid == false {
            return invalid;
        }
        daylight = clock.value;
        index = clock.next;
    }
    // A daylight name without rules takes the United States rules PostgreSQL fixes in its own
    // zone code rather than any rules file of the installed zone database.
    let mut source = String::new();
    if index == text.chars.len() {
        source.push_str(",M3.2.0,M11.1.0");
        index = 0;
    } else {
        source.push_str(value);
    }
    let rules = ZoneRuleText {
        chars: source.chars().collect(),
    };
    if index >= rules.chars.len() || (rules.chars[index] != ',' && rules.chars[index] != ';') {
        return invalid;
    }
    let start = read_zone_date_rule(&rules, index + 1);
    if start.valid == false || start.next >= rules.chars.len() || rules.chars[start.next] != ',' {
        return invalid;
    }
    let end = read_zone_date_rule(&rules, start.next + 1);
    if end.valid == false || end.next != rules.chars.len() {
        return invalid;
    }
    RecurringZone {
        standard: standard.value,
        daylight: daylight,
        start: start.rule,
        end: end.rule,
        valid: true,
    }
}

// Where a step of tzparse stopped reading a zone rule, or that it refused the text.
#[derive(Clone, Copy)]
struct ZoneParseStep {
    ok: bool,
    next: usize,
}

fn zone_parse_failed() -> ZoneParseStep {
    ZoneParseStep { ok: false, next: 0 }
}

fn zone_parse_digit(value: char) -> bool {
    zone_rule_digit(value) >= 0
}

// getnum: digits whose value stays within min and max.
fn zone_parse_number(text: &ZoneRuleText, at: usize, min: i32, max: i32) -> ZoneParseStep {
    if at >= text.chars.len() || zone_parse_digit(text.chars[at]) == false {
        return zone_parse_failed();
    };
    let mut number: i32 = 0;
    let mut index = at;
    while index < text.chars.len() && zone_parse_digit(text.chars[index]) {
        number = number * 10 + zone_rule_digit(text.chars[index]);
        if number > max {
            return zone_parse_failed();
        };
        index = index + 1;
    }
    if number < min {
        return zone_parse_failed();
    };
    ZoneParseStep { ok: true, next: index }
}

// getsecs: hours up to a week, then maybe minutes and seconds after colons.
fn zone_parse_seconds(text: &ZoneRuleText, at: usize) -> ZoneParseStep {
    let hours = zone_parse_number(text, at, 0, 167);
    if hours.ok == false {
        return hours;
    };
    if hours.next < text.chars.len() && text.chars[hours.next] == ':' {
        let minutes = zone_parse_number(text, hours.next + 1, 0, 59);
        if minutes.ok == false {
            return minutes;
        };
        if minutes.next < text.chars.len() && text.chars[minutes.next] == ':' {
            return zone_parse_number(text, minutes.next + 1, 0, 60);
        };
        return minutes;
    };
    hours
}

// getoffset: an optional sign before getsecs.
fn zone_parse_offset(text: &ZoneRuleText, at: usize) -> ZoneParseStep {
    let mut index = at;
    if index < text.chars.len() && (text.chars[index] == '-' || text.chars[index] == '+') {
        index = index + 1;
    };
    zone_parse_seconds(text, index)
}

// getrule: a Julian day, a day of the year or a month, week and weekday, then maybe a time.
fn zone_parse_rule(text: &ZoneRuleText, at: usize) -> ZoneParseStep {
    if at >= text.chars.len() {
        return zone_parse_failed();
    };
    let mut step = zone_parse_failed();
    if text.chars[at] == 'J' {
        step = zone_parse_number(text, at + 1, 1, 365);
    } else if text.chars[at] == 'M' {
        let month = zone_parse_number(text, at + 1, 1, 12);
        if month.ok == false || month.next >= text.chars.len() || text.chars[month.next] != '.' {
            return zone_parse_failed();
        };
        let week = zone_parse_number(text, month.next + 1, 1, 5);
        if week.ok == false || week.next >= text.chars.len() || text.chars[week.next] != '.' {
            return zone_parse_failed();
        };
        step = zone_parse_number(text, week.next + 1, 0, 6);
    } else if zone_parse_digit(text.chars[at]) {
        step = zone_parse_number(text, at, 0, 365);
    };
    if step.ok == false {
        return step;
    };
    if step.next < text.chars.len() && text.chars[step.next] == '/' {
        return zone_parse_offset(text, step.next + 1);
    };
    step
}

// getzname: up to a digit, a comma or a sign.
fn zone_parse_name_end(text: &ZoneRuleText, at: usize) -> usize {
    let mut index = at;
    while index < text.chars.len()
        && zone_parse_digit(text.chars[index]) == false
        && text.chars[index] != ','
        && text.chars[index] != '-'
        && text.chars[index] != '+'
    {
        index = index + 1;
    }
    index
}

// getqzname: up to the closing angle bracket.
fn zone_parse_quoted_end(text: &ZoneRuleText, at: usize) -> usize {
    let mut index = at;
    while index < text.chars.len() && text.chars[index] != '>' {
        index = index + 1;
    }
    index
}

// Whether tzparse, not as a last resort, accepts a name in capitals: a standard name and offset,
// then maybe a daylight name and offset and the rules of its start and end. The names fit its
// buffer, as pg_tzset passes no more than its own name limit.
fn zone_tzparse_accepts(upper: &str) -> bool {
    let text = ZoneRuleText {
        chars: upper.chars().collect(),
    };
    let length = text.chars.len();
    let mut at = zone_parse_name_end(&text, 0);
    if length > 0 && text.chars[0] == '<' {
        at = zone_parse_quoted_end(&text, 1);
        if at >= length {
            return false;
        };
        at = at + 1;
    };
    if at >= length {
        return false;
    };
    let standard = zone_parse_offset(&text, at);
    if standard.ok == false {
        return false;
    };
    at = standard.next;
    if at >= length {
        return true;
    };
    let quoted = text.chars[at] == '<';
    let mut end = zone_parse_name_end(&text, at);
    let mut named = end - at;
    if quoted {
        end = zone_parse_quoted_end(&text, at + 1);
        if end >= length {
            return false;
        };
        named = end - (at + 1);
        end = end + 1;
    };
    at = end;
    if named == 0 {
        return false;
    };
    if at < length && text.chars[at] != ',' && text.chars[at] != ';' {
        let daylight = zone_parse_offset(&text, at);
        if daylight.ok == false {
            return false;
        };
        at = daylight.next;
    };
    if at >= length {
        return true;
    };
    if text.chars[at] != ',' && text.chars[at] != ';' {
        return false;
    };
    let start = zone_parse_rule(&text, at + 1);
    if start.ok == false || start.next >= length || text.chars[start.next] != ',' {
        return false;
    };
    let finish = zone_parse_rule(&text, start.next + 1);
    finish.ok && finish.next >= length
}

// The length of text in UTF-8 bytes.
fn zone_name_bytes(name: &str) -> usize {
    let chars: Vec<char> = name.chars().collect();
    let mut bytes: usize = 0;
    let mut index: usize = 0;
    while index < chars.len() {
        let code = chars[index] as i32;
        if code < 128 {
            bytes = bytes + 1;
        } else if code < 2048 {
            bytes = bytes + 2;
        } else if code < 65536 {
            bytes = bytes + 3;
        } else {
            bytes = bytes + 4;
        };
        index = index + 1;
    }
    bytes
}

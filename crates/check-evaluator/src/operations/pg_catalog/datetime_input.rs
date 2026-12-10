const DT_STATE_INVALID: u32 = 3452551;
const DT_STATE_FIELD_OVERFLOW: u32 = 3452552;
const DT_STATE_TZDISP_OVERFLOW: u32 = 3452553;
const DT_STATE_INTERVAL_OVERFLOW: u32 = 3452585;
const DT_STATE_BAD_TIMEZONE: u32 = 3452619;
const DT_STATE_BAD_ZONE_ABBREV: u32 = 25194240;

const DT_FAILURE_NONE: i32 = 0;
const DT_FAILURE_INVALID: i32 = 1;
const DT_FAILURE_FIELD_OVERFLOW: i32 = 2;
const DT_FAILURE_TZDISP_OVERFLOW: i32 = 3;
const DT_FAILURE_INTERVAL_OVERFLOW: i32 = 4;
const DT_FAILURE_BAD_TIMEZONE: i32 = 5;
const DT_FAILURE_BAD_ZONE_ABBREV: i32 = 6;

const DTERR_BAD_FORMAT: i32 = 1;
const DTERR_FIELD_OVERFLOW: i32 = 2;
const DTERR_MD_FIELD_OVERFLOW: i32 = 3;
const DTERR_INTERVAL_OVERFLOW: i32 = 4;
const DTERR_TZDISP_OVERFLOW: i32 = 5;
const DTERR_BAD_TIMEZONE: i32 = 6;
const DTERR_BAD_ZONE_ABBREV: i32 = 7;
// DecodeDateTime's answer that the text gives only a time.
const DT_ONLY_TIME: i32 = 8;
// The answer depends on what the database, the session or the platform decides.
const DT_UNDECIDED: i32 = 100;
// The answer is one the evaluator does not compute.
const DT_UNIMPLEMENTED: i32 = 101;
// One of two things the platform or the database decides is to be chosen first.
const DT_PENDING: i32 = 102;

const DTK_NUMBER: i32 = 0;
const DTK_STRING: i32 = 1;
const DTK_DATE: i32 = 2;
const DTK_TIME: i32 = 3;
const DTK_TZ: i32 = 4;
const DTK_SPECIAL: i32 = 6;
const DTK_EARLY: i32 = 9;
const DTK_LATE: i32 = 10;
const DTK_EPOCH: i32 = 11;
const DTK_NOW: i32 = 12;
const DTK_YESTERDAY: i32 = 13;
const DTK_TODAY: i32 = 14;
const DTK_TOMORROW: i32 = 15;
const DTK_ZULU: i32 = 16;
const DTK_DELTA: i32 = 17;
const DTK_SECOND: i32 = 18;
const DTK_MINUTE: i32 = 19;
const DTK_HOUR: i32 = 20;
const DTK_DAY: i32 = 21;
const DTK_WEEK: i32 = 22;
const DTK_MONTH: i32 = 23;
const DTK_YEAR: i32 = 25;
const DTK_DECADE: i32 = 26;
const DTK_CENTURY: i32 = 27;
const DTK_MILLENNIUM: i32 = 28;
const DTK_MILLISEC: i32 = 29;
const DTK_MICROSEC: i32 = 30;
const DTK_JULIAN: i32 = 31;

const DT_RESERV: i32 = 0;
const DT_MONTH: i32 = 1;
const DT_YEAR: i32 = 2;
const DT_DAY: i32 = 3;
const DT_TZ: i32 = 5;
const DT_DTZ: i32 = 6;
const DT_DYNTZ: i32 = 7;
const DT_IGNORE: i32 = 8;
const DT_AMPM: i32 = 9;
const DT_HOUR: i32 = 10;
const DT_MINUTE: i32 = 11;
const DT_SECOND: i32 = 12;
const DT_MILLISECOND: i32 = 13;
const DT_MICROSECOND: i32 = 14;
const DT_DOY: i32 = 15;
const DT_DOW: i32 = 16;
const DT_UNITS: i32 = 17;
const DT_ADBC: i32 = 18;
const DT_AGO: i32 = 19;
const DT_ISOTIME: i32 = 23;
const DT_WEEK: i32 = 24;
const DT_DECADE: i32 = 25;
const DT_CENTURY: i32 = 26;
const DT_MILLENNIUM: i32 = 27;
const DT_DTZMOD: i32 = 28;
const DT_UNKNOWN_FIELD: i32 = 31;

const DT_AM: i32 = 0;
const DT_PM: i32 = 1;
const DT_HR24: i32 = 2;

const DT_DATE_MASK: i32 = 14;
const DT_TIME_MASK: i32 = 31744;
const DT_ALL_SECONDS_MASK: i32 = 28672;
const DT_FULL_RANGE: i32 = 32767;

// The keywords of date and time text, the table the server searches; each one's type and value.
const DT_DATE_TOKENS: &[&str] = &[
    "+infinity", "-infinity", "ad", "allballs", "am", "apr", "april", "at", "aug", "august", "bc",
    "d", "dec", "december", "dow", "doy", "dst", "epoch", "feb", "february", "fri", "friday", "h",
    "infinity", "isodow", "isoyear", "j", "jan", "january", "jd", "jul", "julian", "july", "jun",
    "june", "m", "mar", "march", "may", "mm", "mon", "monday", "nov", "november", "now", "oct",
    "october", "on", "pm", "s", "sat", "saturday", "sep", "sept", "september", "sun", "sunday",
    "t", "thu", "thur", "thurs", "thursday", "today", "tomorrow", "tue", "tues", "tuesday", "wed",
    "wednesday", "weds", "y", "yesterday",
];
const DT_DATE_TOKEN_TYPES: &[i32] = &[
    0, 0, 18, 0, 9, 1, 1, 8, 1, 1, 18, 17, 1, 1, 17, 17, 28, 0, 1, 1, 16, 16, 17, 0, 17, 17, 17,
    1, 1, 17, 1, 17, 1, 1, 1, 17, 1, 1, 1, 17, 16, 16, 1, 1, 0, 1, 1, 8, 9, 17, 16, 16, 1, 1, 1,
    16, 16, 23, 16, 16, 16, 16, 0, 0, 16, 16, 16, 16, 16, 16, 17, 0,
];
const DT_DATE_TOKEN_VALUES: &[i32] = &[
    10, 9, 0, 16, 0, 4, 4, 0, 8, 8, 1, 21, 12, 12, 32, 33, 3600, 11, 2, 2, 5, 5, 20, 10, 37, 36,
    31, 1, 1, 31, 7, 31, 7, 6, 6, 23, 3, 3, 5, 19, 1, 1, 11, 11, 12, 10, 10, 0, 1, 18, 6, 6, 9, 9,
    9, 0, 0, 3, 4, 4, 4, 4, 14, 15, 2, 2, 2, 3, 3, 3, 25, 13,
];

// The keywords of interval text.
const DT_DELTA_TOKENS: &[&str] = &[
    "@", "ago", "c", "cent", "centuries", "century", "d", "day", "days", "dec", "decade",
    "decades", "decs", "h", "hour", "hours", "hr", "hrs", "m", "microsecon", "mil", "millennia",
    "millennium", "millisecon", "mils", "min", "mins", "minute", "minutes", "mon", "mons", "month",
    "months", "ms", "msec", "msecond", "mseconds", "msecs", "qtr", "quarter", "s", "sec", "second",
    "seconds", "secs", "timezone", "timezone_h", "timezone_m", "us", "usec", "usecond", "useconds",
    "usecs", "w", "week", "weeks", "y", "year", "years", "yr", "yrs",
];
const DT_DELTA_TOKEN_TYPES: &[i32] = &[
    8, 19, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17,
    17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17,
    17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17, 17,
];
const DT_DELTA_TOKEN_VALUES: &[i32] = &[
    0, 0, 27, 27, 27, 27, 21, 21, 21, 26, 26, 26, 26, 20, 20, 20, 20, 20, 19, 30, 28, 28, 28, 29,
    28, 19, 19, 19, 19, 23, 23, 23, 23, 29, 29, 29, 29, 29, 24, 24, 18, 18, 18, 18, 18, 4, 34, 35,
    30, 30, 30, 30, 30, 22, 22, 22, 25, 25, 25, 25, 25,
];

#[derive(Clone, Copy)]
struct DtField {
    start: usize,
    end: usize,
    kind: i32,
}

// The text the readers work on: the fields ParseDateTime cut, or the input itself.
#[derive(Clone)]
struct DtText {
    chars: Vec<char>,
    fields: Vec<DtField>,
    error: i32,
}

fn dt_digit(value: char) -> bool {
    let code = value as i32;
    code >= 48 && code <= 57
}

fn dt_digit_value(value: char) -> i32 {
    (value as i32) - 48
}

fn dt_alpha(value: char) -> bool {
    let code = value as i32;
    (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

fn dt_alnum(value: char) -> bool {
    dt_digit(value) || dt_alpha(value)
}

fn dt_space(value: char) -> bool {
    value == ' '
        || value == '\t'
        || value == '\n'
        || value == '\r'
        || value == '\u{000b}'
        || value == '\u{000c}'
}

fn dt_punct(value: char) -> bool {
    let code = value as i32;
    code >= 33 && code <= 126 && dt_alnum(value) == false
}

fn dt_lower(value: char) -> char {
    value.to_ascii_lowercase()
}

fn dt_upper(value: char) -> char {
    let code = value as i32;
    if code >= 97 && code <= 122 {
        return char::from_u32((code - 32) as u32).unwrap_or(value);
    };
    value
}

fn dt_field_string(text: &DtText, start: usize, end: usize) -> String {
    let mut result = String::new();
    let mut index = start;
    while index < end {
        result.push(text.chars[index]);
        index = index + 1;
    }
    result
}

// strncmp over the first ten characters, the length the server keeps of a keyword.
fn dt_token_matches(key: &str, token: &str) -> bool {
    let left: Vec<char> = key.chars().collect();
    let right: Vec<char> = token.chars().collect();
    let mut index: usize = 0;
    while index < 10 {
        let mut a: i32 = 0;
        if index < left.len() {
            a = left[index] as i32;
        };
        let mut b: i32 = 0;
        if index < right.len() {
            b = right[index] as i32;
        };
        if a != b {
            return false;
        };
        if a == 0 {
            return true;
        };
        index = index + 1;
    }
    true
}

fn dt_date_token(key: &str) -> usize {
    let mut index: usize = 0;
    while index < DT_DATE_TOKENS.len() {
        if dt_token_matches(key, DT_DATE_TOKENS[index]) {
            return index;
        };
        index = index + 1;
    }
    DT_DATE_TOKENS.len()
}

fn dt_delta_token(key: &str) -> usize {
    let mut index: usize = 0;
    while index < DT_DELTA_TOKENS.len() {
        if dt_token_matches(key, DT_DELTA_TOKENS[index]) {
            return index;
        };
        index = index + 1;
    }
    DT_DELTA_TOKENS.len()
}

#[derive(Clone, Copy)]
struct DtToken {
    kind: i32,
    value: i32,
}

fn dt_decode_special(key: &str) -> DtToken {
    let found = dt_date_token(key);
    if found < DT_DATE_TOKENS.len() {
        return DtToken {
            kind: DT_DATE_TOKEN_TYPES[found],
            value: DT_DATE_TOKEN_VALUES[found],
        };
    };
    DtToken {
        kind: DT_UNKNOWN_FIELD,
        value: 0,
    }
}

fn dt_decode_units(key: &str) -> DtToken {
    let found = dt_delta_token(key);
    if found < DT_DELTA_TOKENS.len() {
        return DtToken {
            kind: DT_DELTA_TOKEN_TYPES[found],
            value: DT_DELTA_TOKEN_VALUES[found],
        };
    };
    DtToken {
        kind: DT_UNKNOWN_FIELD,
        value: 0,
    }
}

fn dt_bit(kind: i32) -> i32 {
    let mut result: i32 = 1;
    let mut index: i32 = 0;
    while index < kind {
        result = result * 2;
        index = index + 1;
    }
    result
}

fn dt_and(left: i32, right: i32) -> i32 {
    let mut a = left;
    let mut b = right;
    let mut bit: i32 = 1;
    let mut result: i32 = 0;
    let mut index: i32 = 0;
    while index < 31 && a > 0 && b > 0 {
        if a % 2 != 0 && b % 2 != 0 {
            result = result + bit;
        };
        a = a / 2;
        b = b / 2;
        if index < 30 {
            bit = bit * 2;
        };
        index = index + 1;
    }
    result
}

fn dt_or(left: i32, right: i32) -> i32 {
    left + right - dt_and(left, right)
}

fn dt_has(mask: i32, bits: i32) -> bool {
    dt_and(mask, bits) != 0
}

// ParseDateTime: the text cut into fields, each lowered and typed, within a buffer of `buffer`
// characters that also holds a terminator after each field.
fn dt_parse(input: &str, buffer: usize) -> DtText {
    let chars: Vec<char> = input.chars().collect();
    let mut out: Vec<char> = Vec::new();
    let mut fields: Vec<DtField> = Vec::new();
    let mut used: usize = 0;
    let mut error: i32 = 0;
    let mut position: usize = 0;
    while error == 0 && position < chars.len() {
        let current = chars[position];
        let starts_field = dt_digit(current)
            || current == '.'
            || dt_alpha(current)
            || current == '+'
            || current == '-';
        if dt_space(current) {
            position = position + 1;
        } else if fields.len() >= 25 {
            error = DTERR_BAD_FORMAT;
        } else if starts_field == false && dt_punct(current) {
            position = position + 1;
        } else if starts_field == false {
            error = DTERR_BAD_FORMAT;
        } else {
            let start = out.len();
            let mut kind: i32 = DTK_NUMBER;
            if used + 1 >= buffer {
                error = DTERR_BAD_FORMAT;
            } else if dt_digit(current) {
                out.push(current);
                used = used + 1;
                position = position + 1;
                while error == 0 && position < chars.len() && dt_digit(chars[position]) {
                    if used + 1 >= buffer {
                        error = DTERR_BAD_FORMAT;
                    } else {
                        out.push(chars[position]);
                        used = used + 1;
                        position = position + 1;
                    };
                }
                if error == 0 && position < chars.len() && chars[position] == ':' {
                    kind = DTK_TIME;
                    if used + 1 >= buffer {
                        error = DTERR_BAD_FORMAT;
                    } else {
                        out.push(':');
                        used = used + 1;
                        position = position + 1;
                    };
                    while error == 0
                        && position < chars.len()
                        && (dt_digit(chars[position])
                            || chars[position] == ':'
                            || chars[position] == '.')
                    {
                        if used + 1 >= buffer {
                            error = DTERR_BAD_FORMAT;
                        } else {
                            out.push(chars[position]);
                            used = used + 1;
                            position = position + 1;
                        };
                    }
                } else if error == 0
                    && position < chars.len()
                    && (chars[position] == '-' || chars[position] == '/' || chars[position] == '.')
                {
                    let delimiter = chars[position];
                    if used + 1 >= buffer {
                        error = DTERR_BAD_FORMAT;
                    } else {
                        out.push(delimiter);
                        used = used + 1;
                        position = position + 1;
                    };
                    if error == 0 && position < chars.len() && dt_digit(chars[position]) {
                        kind = DTK_DATE;
                        if delimiter == '.' {
                            kind = DTK_NUMBER;
                        };
                        while error == 0 && position < chars.len() && dt_digit(chars[position]) {
                            if used + 1 >= buffer {
                                error = DTERR_BAD_FORMAT;
                            } else {
                                out.push(chars[position]);
                                used = used + 1;
                                position = position + 1;
                            };
                        }
                        if error == 0 && position < chars.len() && chars[position] == delimiter {
                            kind = DTK_DATE;
                            if used + 1 >= buffer {
                                error = DTERR_BAD_FORMAT;
                            } else {
                                out.push(delimiter);
                                used = used + 1;
                                position = position + 1;
                            };
                            while error == 0
                                && position < chars.len()
                                && (dt_digit(chars[position]) || chars[position] == delimiter)
                            {
                                if used + 1 >= buffer {
                                    error = DTERR_BAD_FORMAT;
                                } else {
                                    out.push(chars[position]);
                                    used = used + 1;
                                    position = position + 1;
                                };
                            }
                        };
                    } else if error == 0 {
                        kind = DTK_DATE;
                        while error == 0
                            && position < chars.len()
                            && (dt_alnum(chars[position]) || chars[position] == delimiter)
                        {
                            if used + 1 >= buffer {
                                error = DTERR_BAD_FORMAT;
                            } else {
                                out.push(dt_lower(chars[position]));
                                used = used + 1;
                                position = position + 1;
                            };
                        }
                    };
                };
            } else if current == '.' {
                out.push(current);
                used = used + 1;
                position = position + 1;
                while error == 0 && position < chars.len() && dt_digit(chars[position]) {
                    if used + 1 >= buffer {
                        error = DTERR_BAD_FORMAT;
                    } else {
                        out.push(chars[position]);
                        used = used + 1;
                        position = position + 1;
                    };
                }
                kind = DTK_NUMBER;
            } else if dt_alpha(current) {
                kind = DTK_STRING;
                out.push(dt_lower(current));
                used = used + 1;
                position = position + 1;
                while error == 0 && position < chars.len() && dt_alpha(chars[position]) {
                    if used + 1 >= buffer {
                        error = DTERR_BAD_FORMAT;
                    } else {
                        out.push(dt_lower(chars[position]));
                        used = used + 1;
                        position = position + 1;
                    };
                }
                let mut is_date = false;
                if error == 0 && position < chars.len() {
                    let next = chars[position];
                    if next == '-' || next == '/' || next == '.' {
                        is_date = true;
                    } else if next == '+' || dt_digit(next) {
                        // Only the core keywords, not zone names, keep a word from starting one.
                        let mut word = String::new();
                        let mut letter = start;
                        while letter < out.len() {
                            word.push(out[letter]);
                            letter = letter + 1;
                        }
                        if dt_date_token(word.as_str()) == DT_DATE_TOKENS.len() {
                            is_date = true;
                        };
                    };
                };
                if is_date {
                    kind = DTK_DATE;
                    let mut first = true;
                    while error == 0
                        && position < chars.len()
                        && (first
                            || chars[position] == '+'
                            || chars[position] == '-'
                            || chars[position] == '/'
                            || chars[position] == '_'
                            || chars[position] == '.'
                            || chars[position] == ':'
                            || dt_alnum(chars[position]))
                    {
                        first = false;
                        if used + 1 >= buffer {
                            error = DTERR_BAD_FORMAT;
                        } else {
                            out.push(dt_lower(chars[position]));
                            used = used + 1;
                            position = position + 1;
                        };
                    }
                };
            } else {
                out.push(current);
                used = used + 1;
                position = position + 1;
                while position < chars.len() && dt_space(chars[position]) {
                    position = position + 1;
                }
                if position < chars.len() && dt_digit(chars[position]) {
                    kind = DTK_TZ;
                    let mut first = true;
                    while error == 0
                        && position < chars.len()
                        && (first
                            || dt_digit(chars[position])
                            || chars[position] == ':'
                            || chars[position] == '.'
                            || chars[position] == '-')
                    {
                        first = false;
                        if used + 1 >= buffer {
                            error = DTERR_BAD_FORMAT;
                        } else {
                            out.push(chars[position]);
                            used = used + 1;
                            position = position + 1;
                        };
                    }
                } else if position < chars.len() && dt_alpha(chars[position]) {
                    kind = DTK_SPECIAL;
                    while error == 0 && position < chars.len() && dt_alpha(chars[position]) {
                        if used + 1 >= buffer {
                            error = DTERR_BAD_FORMAT;
                        } else {
                            out.push(dt_lower(chars[position]));
                            used = used + 1;
                            position = position + 1;
                        };
                    }
                } else {
                    error = DTERR_BAD_FORMAT;
                };
            };
            if error == 0 {
                used = used + 1;
                fields.push(DtField {
                    start: start,
                    end: out.len(),
                    kind: kind,
                });
            };
        };
    }
    DtText {
        chars: out,
        fields: fields,
        error: error,
    }
}

#[derive(Clone, Copy)]
struct DtNumber {
    value: i64,
    next: usize,
    overflow: bool,
}

// strtol in base ten over a field's characters: blanks, a sign, then digits. When nothing is read
// the end is where reading started. `wide` gives int64's range, otherwise int's.
fn dt_strtol(text: &DtText, start: usize, end: usize, wide: bool) -> DtNumber {
    let mut index = start;
    while index < end && dt_space(text.chars[index]) {
        index = index + 1;
    }
    let mut negative = false;
    if index < end && (text.chars[index] == '+' || text.chars[index] == '-') {
        negative = text.chars[index] == '-';
        index = index + 1;
    };
    let first = index;
    let mut lowest: i64 = -2147483648i64;
    if wide {
        lowest = -9223372036854775807i64 - 1i64;
    };
    let mut accumulated: i64 = 0i64;
    let mut overflow = false;
    while index < end && dt_digit(text.chars[index]) {
        let digit = dt_digit_value(text.chars[index]) as i64;
        if overflow == false {
            if accumulated < lowest / 10i64 {
                overflow = true;
            } else {
                let scaled = accumulated * 10i64;
                if scaled < lowest + digit {
                    overflow = true;
                } else {
                    accumulated = scaled - digit;
                };
            };
        };
        index = index + 1;
    }
    if index == first {
        return DtNumber {
            value: 0i64,
            next: start,
            overflow: false,
        };
    };
    if overflow {
        return DtNumber {
            value: 0i64,
            next: index,
            overflow: true,
        };
    };
    if negative {
        return DtNumber {
            value: accumulated,
            next: index,
            overflow: false,
        };
    };
    if accumulated == lowest {
        return DtNumber {
            value: 0i64,
            next: index,
            overflow: true,
        };
    };
    DtNumber {
        value: 0i64 - accumulated,
        next: index,
        overflow: false,
    }
}

// strtol over digits only, as atoi reads them, held at long's largest value on 64 bits.
fn dt_atoi(text: &DtText, start: usize, end: usize) -> i64 {
    let mut value: i64 = 0i64;
    let mut index = start;
    while index < end {
        let digit = dt_digit_value(text.chars[index]) as i64;
        if value > (9223372036854775807i64 - digit) / 10i64 {
            value = 9223372036854775807i64;
        } else {
            value = value * 10i64 + digit;
        };
        index = index + 1;
    }
    value
}

// ParseFraction: a point and digits up to the end of the field.
fn dt_fraction_error(text: &DtText, start: usize, end: usize) -> i32 {
    let mut index = start + 1;
    while index < end {
        if dt_digit(text.chars[index]) == false {
            return DTERR_BAD_FORMAT;
        };
        index = index + 1;
    }
    0
}

fn dt_fraction_value(text: &DtText, start: usize, end: usize) -> f64 {
    if start + 1 >= end {
        return 0.0f64;
    };
    let mut decimal = "0".to_owned();
    let mut index = start;
    while index < end {
        decimal.push(text.chars[index]);
        index = index + 1;
    }
    decimal.as_str().parse::<f64>().unwrap_or(0.0f64)
}

// rint: to the nearest integer, ties to even.
fn dt_rint(value: f64) -> i32 {
    let mut whole = value as i32;
    let rest = value - (whole as f64);
    if rest > 0.5f64 || (rest == 0.5f64 && whole % 2 != 0) {
        whole = whole + 1;
    } else if rest < -0.5f64 || (rest == -0.5f64 && whole % 2 != 0) {
        whole = whole - 1;
    };
    whole
}

fn dt_wrap(value: i64) -> i64 {
    (value as i32) as i64
}

fn dt_date2j(year: i32, month: i32, day: i32) -> i32 {
    let mut y = year as i64;
    let mut m = month as i64;
    if m > 2i64 {
        m = m + 1i64;
        y = dt_wrap(y + 4800i64);
    } else {
        m = m + 13i64;
        y = dt_wrap(y + 4799i64);
    };
    let century = y / 100i64;
    let mut julian = dt_wrap(y * 365i64 - 32167i64);
    julian = dt_wrap(julian + (y / 4i64 - century + century / 4i64));
    julian = dt_wrap(julian + (7834i64 * m / 256i64 + (day as i64)));
    julian as i32
}

#[derive(Clone, Copy)]
struct DtYmd {
    year: i32,
    month: i32,
    day: i32,
}

// j2date, which reckons in unsigned 32-bit arithmetic.
fn dt_j2date(jd: i32) -> DtYmd {
    let modulus = 4294967296i64;
    let mut julian = jd as i64;
    if julian < 0i64 {
        julian = julian + modulus;
    };
    julian = (julian + 32044i64) % modulus;
    let mut quad = julian / 146097i64;
    let extra = (julian - quad * 146097i64) * 4i64 + 3i64;
    julian = (julian + 60i64 + quad * 3i64 + extra / 146097i64) % modulus;
    quad = julian / 1461i64;
    julian = julian - quad * 1461i64;
    let y = julian * 4i64 / 1461i64;
    if y != 0i64 {
        julian = (julian + 305i64) % 365i64;
    } else {
        julian = (julian + 306i64) % 366i64;
    };
    julian = julian + 123i64;
    let year = dt_wrap(dt_wrap((y + quad * 4i64) % modulus) - 4800i64);
    quad = julian * 2141i64 / 65536i64;
    let day = julian - 7834i64 * quad / 256i64;
    let month = (quad + 10i64) % 12i64 + 1i64;
    DtYmd {
        year: year as i32,
        month: month as i32,
        day: day as i32,
    }
}

fn dt_valid_julian(year: i32, month: i32) -> bool {
    (year > -4713 || (year == -4713 && month >= 11)) && (year < 5874898 || (year == 5874898 && month < 6))
}

fn dt_leap(year: i32) -> bool {
    year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
}

fn dt_month_days(year: i32, month: i32) -> i32 {
    if month == 2 {
        if dt_leap(year) {
            return 29;
        };
        return 28;
    };
    if month == 4 || month == 6 || month == 9 || month == 11 {
        return 30;
    };
    31
}

// The fields decoded so far, as each decoding step passes them on.
#[derive(Clone, Copy)]
struct DtStep {
    error: i32,
    tmask: i32,
    kind: i32,
    two_digits: bool,
    year: i32,
    mon: i32,
    mday: i32,
    hour: i32,
    minute: i32,
    sec: i32,
    fsec: i32,
    yday: i32,
    path: i64,
    length: i32,
    point: i32,
}

fn dt_step_failed(step: DtStep, error: i32) -> DtStep {
    DtStep {
        error: error,
        tmask: step.tmask,
        kind: step.kind,
        two_digits: step.two_digits,
        year: step.year,
        mon: step.mon,
        mday: step.mday,
        hour: step.hour,
        minute: step.minute,
        sec: step.sec,
        fsec: step.fsec,
        yday: step.yday,
        path: step.path,
        length: step.length,
        point: step.point,
    }
}

fn dt_step_start(path: i64, length: i32) -> DtStep {
    DtStep {
        error: 0,
        tmask: 0,
        kind: 0,
        two_digits: false,
        year: 0,
        mon: 0,
        mday: 0,
        hour: 0,
        minute: 0,
        sec: 0,
        fsec: 0,
        yday: 0,
        path: path,
        length: length,
        point: 0,
    }
}

fn dt_step_at(step: DtStep, point: i32) -> DtStep {
    DtStep {
        error: step.error,
        tmask: step.tmask,
        kind: step.kind,
        two_digits: step.two_digits,
        year: step.year,
        mon: step.mon,
        mday: step.mday,
        hour: step.hour,
        minute: step.minute,
        sec: step.sec,
        fsec: step.fsec,
        yday: step.yday,
        path: step.path,
        length: step.length,
        point: point,
    }
}

// DecodeNumberField: a run of digits, maybe with a fraction, as a date or a time. On success
// `kind` is DTK_DATE or DTK_TIME.
fn dt_decode_number_field(
    text: &DtText,
    start: usize,
    end: usize,
    fmask: i32,
    step: DtStep,
) -> DtStep {
    let mut index = start;
    let mut dot = end;
    while index < end {
        let current = text.chars[index];
        if dt_digit(current) == false && current != '.' {
            return dt_step_failed(step, DTERR_BAD_FORMAT);
        };
        if current == '.' && dot == end {
            dot = index;
        };
        index = index + 1;
    }
    let mut fsec = step.fsec;
    let mut stop = end;
    if dot < end {
        let error = dt_fraction_error(text, dot, end);
        if error != 0 {
            return dt_step_failed(step, error);
        };
        fsec = dt_rint(dt_fraction_value(text, dot, end) * 1000000.0f64);
        stop = dot;
    } else if dt_and(fmask, DT_DATE_MASK) != DT_DATE_MASK && end - start >= 6 {
        let digits = dt_atoi(text, start, end - 4);
        let mut year = digits as i32;
        let mut point = step.point;
        // Past int's range atoi gives int's largest value where long is 32 bits wide, and the low
        // 32 bits of the number, or of long's largest value, where it is 64 bits wide.
        if digits > 2147483647i64 {
            let choice = dt_choice(step.path, step.length, point);
            if choice < 0 {
                return dt_step_failed(step, DT_PENDING);
            };
            point = point + 1;
            if choice == 0 {
                year = 2147483647;
            };
        };
        let mut two_digits = step.two_digits;
        if end - start - 4 == 2 {
            two_digits = true;
        };
        return DtStep {
            error: 0,
            tmask: DT_DATE_MASK,
            kind: DTK_DATE,
            two_digits: two_digits,
            year: year,
            mon: dt_atoi(text, end - 4, end - 2) as i32,
            mday: dt_atoi(text, end - 2, end) as i32,
            hour: step.hour,
            minute: step.minute,
            sec: step.sec,
            fsec: fsec,
            yday: step.yday,
            path: step.path,
            length: step.length,
            point: point,
        };
    };
    let length = stop - start;
    if dt_and(fmask, DT_TIME_MASK) != DT_TIME_MASK && (length == 6 || length == 4) {
        let mut sec: i32 = 0;
        if length == 6 {
            sec = dt_atoi(text, start + 4, start + 6) as i32;
        };
        return DtStep {
            error: 0,
            tmask: DT_TIME_MASK,
            kind: DTK_TIME,
            two_digits: step.two_digits,
            year: step.year,
            mon: step.mon,
            mday: step.mday,
            hour: dt_atoi(text, start, start + 2) as i32,
            minute: dt_atoi(text, start + 2, start + 4) as i32,
            sec: sec,
            fsec: fsec,
            yday: step.yday,
            path: step.path,
            length: step.length,
            point: step.point,
        };
    };
    dt_step_failed(step, DTERR_BAD_FORMAT)
}

// DecodeNumber: one number, placed by what the earlier fields were and the field order.
fn dt_decode_number(
    text: &DtText,
    start: usize,
    end: usize,
    have_text_month: bool,
    fmask: i32,
    order: i32,
    step: DtStep,
) -> DtStep {
    let flen = end - start;
    let number = dt_strtol(text, start, end, false);
    if number.overflow {
        return dt_step_failed(step, DTERR_FIELD_OVERFLOW);
    };
    if number.next == start {
        return dt_step_failed(step, DTERR_BAD_FORMAT);
    };
    let value = number.value as i32;
    let mut fsec = step.fsec;
    if number.next < end && text.chars[number.next] == '.' {
        if number.next - start > 2 {
            let field = dt_decode_number_field(text, start, end, dt_or(fmask, DT_DATE_MASK), step);
            if field.error != 0 {
                return field;
            };
            return dt_step_failed(field, 0);
        };
        let error = dt_fraction_error(text, number.next, end);
        if error != 0 {
            return dt_step_failed(step, error);
        };
        fsec = dt_rint(dt_fraction_value(text, number.next, end) * 1000000.0f64);
    } else if number.next != end {
        return dt_step_failed(step, DTERR_BAD_FORMAT);
    };
    let date_bits = dt_and(fmask, DT_DATE_MASK);
    if flen == 3 && date_bits == dt_bit(DT_YEAR) && value >= 1 && value <= 366 {
        return DtStep {
            error: 0,
            tmask: dt_bit(DT_DOY) + dt_bit(DT_MONTH) + dt_bit(DT_DAY),
            kind: 0,
            two_digits: step.two_digits,
            year: step.year,
            mon: step.mon,
            mday: step.mday,
            hour: step.hour,
            minute: step.minute,
            sec: step.sec,
            fsec: fsec,
            yday: value,
            path: step.path,
            length: step.length,
            point: step.point,
        };
    };
    let mut tmask: i32 = 0;
    let mut year = step.year;
    let mut mon = step.mon;
    let mut mday = step.mday;
    let mut two_digits = step.two_digits;
    if date_bits == 0 {
        if flen >= 3 || order == 3 {
            tmask = dt_bit(DT_YEAR);
            year = value;
        } else if order == 2 {
            tmask = dt_bit(DT_DAY);
            mday = value;
        } else {
            tmask = dt_bit(DT_MONTH);
            mon = value;
        };
    } else if date_bits == dt_bit(DT_YEAR) {
        tmask = dt_bit(DT_MONTH);
        mon = value;
    } else if date_bits == dt_bit(DT_MONTH) {
        if have_text_month && (flen >= 3 || order == 3) {
            tmask = dt_bit(DT_YEAR);
            year = value;
        } else {
            tmask = dt_bit(DT_DAY);
            mday = value;
        };
    } else if date_bits == dt_bit(DT_YEAR) + dt_bit(DT_MONTH) {
        tmask = dt_bit(DT_DAY);
        if have_text_month && flen >= 3 && two_digits {
            mday = year;
            year = value;
            two_digits = false;
        } else {
            mday = value;
        };
    } else if date_bits == dt_bit(DT_DAY) {
        tmask = dt_bit(DT_MONTH);
        mon = value;
    } else if date_bits == dt_bit(DT_MONTH) + dt_bit(DT_DAY) {
        tmask = dt_bit(DT_YEAR);
        year = value;
    } else if date_bits == DT_DATE_MASK {
        let field = dt_decode_number_field(
            text,
            start,
            end,
            fmask,
            dt_step_failed(
                DtStep {
                    error: 0,
                    tmask: 0,
                    kind: 0,
                    two_digits: step.two_digits,
                    year: step.year,
                    mon: step.mon,
                    mday: step.mday,
                    hour: step.hour,
                    minute: step.minute,
                    sec: step.sec,
                    fsec: fsec,
                    yday: step.yday,
                    path: step.path,
                    length: step.length,
                    point: step.point,
                },
                0,
            ),
        );
        if field.error != 0 {
            return field;
        };
        return dt_step_failed(field, 0);
    } else {
        return dt_step_failed(step, DTERR_BAD_FORMAT);
    };
    if tmask == dt_bit(DT_YEAR) {
        two_digits = flen <= 2;
    };
    DtStep {
        error: 0,
        tmask: tmask,
        kind: 0,
        two_digits: two_digits,
        year: year,
        mon: mon,
        mday: mday,
        hour: step.hour,
        minute: step.minute,
        sec: step.sec,
        fsec: fsec,
        yday: step.yday,
        path: step.path,
        length: step.length,
        point: step.point,
    }
}

// DecodeDate: a date of fields joined by any characters but letters and digits; the character
// right after each field is dropped with it.
fn dt_decode_date(
    text: &DtText,
    start: usize,
    end: usize,
    outer_fmask: i32,
    order: i32,
    step: DtStep,
) -> DtStep {
    let mut parts: Vec<DtField> = Vec::new();
    let mut position = start;
    while position < end && parts.len() < 25 {
        while position < end && dt_alnum(text.chars[position]) == false {
            position = position + 1;
        }
        if position == end {
            return dt_step_failed(step, DTERR_BAD_FORMAT);
        };
        let first = position;
        let mut kind: i32 = 0;
        if dt_digit(text.chars[position]) {
            while position < end && dt_digit(text.chars[position]) {
                position = position + 1;
            }
        } else {
            kind = 1;
            while position < end && dt_alpha(text.chars[position]) {
                position = position + 1;
            }
        };
        parts.push(DtField {
            start: first,
            end: position,
            kind: kind,
        });
        if position < end {
            position = position + 1;
        };
    }
    let mut fmask = outer_fmask;
    let mut tmask: i32 = 0;
    let mut have_text_month = false;
    let mut current = dt_step_failed(step, 0);
    let mut done: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    while index < parts.len() {
        done.push(0);
        let part = parts[index];
        if part.kind == 1 {
            let token = dt_decode_special(dt_field_string(text, part.start, part.end).as_str());
            if token.kind != DT_IGNORE {
                if token.kind != DT_MONTH {
                    return dt_step_failed(step, DTERR_BAD_FORMAT);
                };
                let dmask = dt_bit(DT_MONTH);
                current = DtStep {
                    error: 0,
                    tmask: current.tmask,
                    kind: current.kind,
                    two_digits: current.two_digits,
                    year: current.year,
                    mon: token.value,
                    mday: current.mday,
                    hour: current.hour,
                    minute: current.minute,
                    sec: current.sec,
                    fsec: current.fsec,
                    yday: current.yday,
                    path: current.path,
                    length: current.length,
                    point: current.point,
                };
                have_text_month = true;
                if dt_has(fmask, dmask) {
                    return dt_step_failed(step, DTERR_BAD_FORMAT);
                };
                fmask = dt_or(fmask, dmask);
                tmask = dt_or(tmask, dmask);
                done[index] = 1;
            };
        };
        index = index + 1;
    }
    index = 0;
    while index < parts.len() {
        if done[index] == 0 {
            let part = parts[index];
            let read = dt_decode_number(
                text,
                part.start,
                part.end,
                have_text_month,
                fmask,
                order,
                current,
            );
            if read.error != 0 {
                return read;
            };
            // The fraction a number here carries is the date's own and is dropped.
            current = DtStep {
                error: 0,
                tmask: current.tmask,
                kind: current.kind,
                two_digits: read.two_digits,
                year: read.year,
                mon: read.mon,
                mday: read.mday,
                hour: read.hour,
                minute: read.minute,
                sec: read.sec,
                fsec: step.fsec,
                yday: read.yday,
                path: read.path,
                length: read.length,
                point: read.point,
            };
            if dt_has(fmask, read.tmask) {
                return dt_step_failed(step, DTERR_BAD_FORMAT);
            };
            fmask = dt_or(fmask, read.tmask);
            tmask = dt_or(tmask, read.tmask);
        };
        index = index + 1;
    }
    let ignored = dt_bit(DT_DOY) + dt_bit(DT_TZ);
    if fmask - dt_and(fmask, ignored) != DT_DATE_MASK {
        return dt_step_failed(step, DTERR_BAD_FORMAT);
    };
    DtStep {
        error: 0,
        tmask: tmask,
        kind: 0,
        two_digits: current.two_digits,
        year: current.year,
        mon: current.mon,
        mday: current.mday,
        hour: current.hour,
        minute: current.minute,
        sec: current.sec,
        fsec: step.fsec,
        yday: current.yday,
        path: current.path,
        length: current.length,
        point: current.point,
    }
}

#[derive(Clone, Copy)]
struct DtClock {
    error: i32,
    hour: i64,
    minute: i32,
    sec: i32,
    usec: i32,
}

fn dt_clock_failed(error: i32) -> DtClock {
    DtClock {
        error: error,
        hour: 0i64,
        minute: 0,
        sec: 0,
        usec: 0,
    }
}

// DecodeTimeCommon: hours, minutes and maybe seconds with a fraction; two fields are minutes and
// seconds where the range is MINUTE TO SECOND or a fraction follows them.
fn dt_decode_time_common(text: &DtText, start: usize, end: usize, span: i32) -> DtClock {
    let hours = dt_strtol(text, start, end, true);
    if hours.overflow {
        return dt_clock_failed(DTERR_FIELD_OVERFLOW);
    };
    if hours.next >= end || text.chars[hours.next] != ':' {
        return dt_clock_failed(DTERR_BAD_FORMAT);
    };
    let minutes = dt_strtol(text, hours.next + 1, end, false);
    if minutes.overflow {
        return dt_clock_failed(DTERR_FIELD_OVERFLOW);
    };
    let mut hour = hours.value;
    let mut minute = minutes.value;
    let mut sec: i64 = 0i64;
    let mut fsec: i32 = 0;
    let cursor = minutes.next;
    if cursor >= end {
        if span == dt_bit(DT_MINUTE) + dt_bit(DT_SECOND) {
            if hour > 2147483647i64 || hour < -2147483648i64 {
                return dt_clock_failed(DTERR_FIELD_OVERFLOW);
            };
            sec = minute;
            minute = hour;
            hour = 0i64;
        };
    } else if text.chars[cursor] == '.' {
        let error = dt_fraction_error(text, cursor, end);
        if error != 0 {
            return dt_clock_failed(error);
        };
        fsec = dt_rint(dt_fraction_value(text, cursor, end) * 1000000.0f64);
        if hour > 2147483647i64 || hour < -2147483648i64 {
            return dt_clock_failed(DTERR_FIELD_OVERFLOW);
        };
        sec = minute;
        minute = hour;
        hour = 0i64;
    } else if text.chars[cursor] == ':' {
        let seconds = dt_strtol(text, cursor + 1, end, false);
        if seconds.overflow {
            return dt_clock_failed(DTERR_FIELD_OVERFLOW);
        };
        sec = seconds.value;
        if seconds.next < end && text.chars[seconds.next] == '.' {
            let error = dt_fraction_error(text, seconds.next, end);
            if error != 0 {
                return dt_clock_failed(error);
            };
            fsec = dt_rint(dt_fraction_value(text, seconds.next, end) * 1000000.0f64);
        } else if seconds.next != end {
            return dt_clock_failed(DTERR_BAD_FORMAT);
        };
    } else {
        return dt_clock_failed(DTERR_BAD_FORMAT);
    };
    if hour < 0i64
        || minute < 0i64
        || minute > 59i64
        || sec < 0i64
        || sec > 60i64
        || fsec < 0
        || fsec > 1000000
    {
        return dt_clock_failed(DTERR_FIELD_OVERFLOW);
    };
    DtClock {
        error: 0,
        hour: hour,
        minute: minute as i32,
        sec: sec as i32,
        usec: fsec,
    }
}

#[derive(Clone, Copy)]
struct DtZone {
    error: i32,
    tz: i32,
}

// DecodeTimezone: a sign, hours, and minutes and seconds after colons or run into the hours; the
// offset counts seconds west.
fn dt_decode_timezone(text: &DtText, start: usize, end: usize, tz: i32) -> DtZone {
    if start >= end || (text.chars[start] != '+' && text.chars[start] != '-') {
        return DtZone {
            error: DTERR_BAD_FORMAT,
            tz: tz,
        };
    };
    let hours = dt_strtol(text, start + 1, end, false);
    if hours.overflow {
        return DtZone {
            error: DTERR_TZDISP_OVERFLOW,
            tz: tz,
        };
    };
    let mut hour = hours.value;
    let mut minute: i64 = 0i64;
    let mut second: i64 = 0i64;
    let mut cursor = hours.next;
    if cursor < end && text.chars[cursor] == ':' {
        let minutes = dt_strtol(text, cursor + 1, end, false);
        if minutes.overflow {
            return DtZone {
                error: DTERR_TZDISP_OVERFLOW,
                tz: tz,
            };
        };
        minute = minutes.value;
        cursor = minutes.next;
        if cursor < end && text.chars[cursor] == ':' {
            let seconds = dt_strtol(text, cursor + 1, end, false);
            if seconds.overflow {
                return DtZone {
                    error: DTERR_TZDISP_OVERFLOW,
                    tz: tz,
                };
            };
            second = seconds.value;
            cursor = seconds.next;
        };
    } else if cursor >= end && end - start > 3 {
        minute = hour % 100i64;
        hour = hour / 100i64;
    };
    if hour < 0i64
        || hour > 15i64
        || minute < 0i64
        || minute >= 60i64
        || second < 0i64
        || second >= 60i64
    {
        return DtZone {
            error: DTERR_TZDISP_OVERFLOW,
            tz: tz,
        };
    };
    let mut offset = ((hour * 60i64 + minute) * 60i64 + second) as i32;
    if text.chars[start] == '-' {
        offset = 0 - offset;
    };
    if cursor < end {
        return DtZone {
            error: DTERR_BAD_FORMAT,
            tz: 0 - offset,
        };
    };
    DtZone {
        error: 0,
        tz: 0 - offset,
    }
}

// ValidateDate: the year by era and digits, a day of the year, then the month and day.
fn dt_validate_date(fmask: i32, julian: bool, two_digits: bool, bc: bool, step: DtStep) -> DtStep {
    let mut year = step.year;
    let mut mon = step.mon;
    let mut mday = step.mday;
    if dt_has(fmask, dt_bit(DT_YEAR)) && julian == false {
        if bc {
            if year <= 0 {
                return dt_step_failed(step, DTERR_FIELD_OVERFLOW);
            };
            year = 0 - (year - 1);
        } else if two_digits {
            if year < 0 {
                return dt_step_failed(step, DTERR_FIELD_OVERFLOW);
            };
            if year < 70 {
                year = year + 2000;
            } else if year < 100 {
                year = year + 1900;
            };
        } else if year <= 0 {
            return dt_step_failed(step, DTERR_FIELD_OVERFLOW);
        };
    };
    if dt_has(fmask, dt_bit(DT_DOY)) {
        let day = dt_wrap(dt_date2j(year, 1, 1) as i64 + (step.yday as i64) - 1i64) as i32;
        let date = dt_j2date(day);
        year = date.year;
        mon = date.month;
        mday = date.day;
    };
    if dt_has(fmask, dt_bit(DT_MONTH)) && (mon < 1 || mon > 12) {
        return dt_step_failed(step, DTERR_MD_FIELD_OVERFLOW);
    };
    if dt_has(fmask, dt_bit(DT_DAY)) && (mday < 1 || mday > 31) {
        return dt_step_failed(step, DTERR_MD_FIELD_OVERFLOW);
    };
    if dt_and(fmask, DT_DATE_MASK) == DT_DATE_MASK && mday > dt_month_days(year, mon) {
        return dt_step_failed(step, DTERR_FIELD_OVERFLOW);
    };
    DtStep {
        error: 0,
        tmask: step.tmask,
        kind: step.kind,
        two_digits: step.two_digits,
        year: year,
        mon: mon,
        mday: mday,
        hour: step.hour,
        minute: step.minute,
        sec: step.sec,
        fsec: step.fsec,
        yday: step.yday,
        path: step.path,
        length: step.length,
        point: step.point,
    }
}

fn dt_time_overflows(hour: i32, minute: i32, sec: i32, fsec: i32) -> bool {
    if hour < 0 || hour > 24 || minute < 0 || minute >= 60 || sec < 0 || sec > 60 || fsec < 0 || fsec > 1000000 {
        return true;
    };
    ((hour as i64) * 3600000000i64 + (minute as i64) * 60000000i64 + (sec as i64) * 1000000i64 + (fsec as i64)) > 86400000000i64
}

// A choice the readers make where the database decides: the path holds one digit in base eight
// for each such point met so far.
fn dt_choice(path: i64, length: i32, point: i32) -> i32 {
    if point >= length {
        return -1;
    };
    let mut rest = path;
    let mut index: i32 = 0;
    while index < point {
        rest = rest / 8i64;
        index = index + 1;
    }
    (rest % 8i64) as i32
}

// What a word is as a time zone abbreviation. `known` is whether its offset or zone is.
#[derive(Clone, Copy)]
struct DtAbbrev {
    state: i32,
    kind: i32,
    value: i32,
    source: i32,
    known: bool,
}

fn dt_make_abbrev(state: i32, kind: i32, value: i32, source: i32, known: bool) -> DtAbbrev {
    DtAbbrev {
        state: state,
        kind: kind,
        value: value,
        source: source,
        known: known,
    }
}

// What the zone data say of each field, read before the fields are decoded: as the session zone
// and the abbreviation table read a word (state 0 not one, 1 one, 2 not known), what pg_tzset makes
// of the field as a zone name (`set`) and whether that zone has one fixed offset (`fixed`: 0 no,
// 1 yes, 2 not known).
#[derive(Clone, Copy)]
struct DtFieldZone {
    session: DtAbbrev,
    table: DtAbbrev,
    set: i32,
    fixed: i32,
    seconds: i32,
}

#[derive(Clone)]
struct DtZones {
    fields: Vec<DtFieldZone>,
}

// Whether a zone's rules give one fixed offset (pg_get_timezone_offset): state 0 no, 1 yes, with
// the offset east of UTC.
#[derive(Clone, Copy)]
struct DtFixed {
    state: i32,
    seconds: i32,
}

fn dt_zone_rule_valid(upper: &str) -> bool {
    let text = ZoneRuleText {
        chars: upper.chars().collect(),
    };
    let start = skip_zone_rule_name(&text, 0);
    let standard = read_zone_rule_clock(&text, start);
    standard.valid && (standard.next == text.chars.len() || parse_recurring_zone(upper).valid)
}

// The same for a zone named by its rules, in capitals.
fn dt_rule_fixed(upper: &str) -> DtFixed {
    let text = ZoneRuleText {
        chars: upper.chars().collect(),
    };
    let start = skip_zone_rule_name(&text, 0);
    let standard = read_zone_rule_clock(&text, start);
    if standard.next == text.chars.len() {
        return DtFixed {
            state: 1,
            seconds: 0 - standard.value,
        };
    };
    let rules = parse_recurring_zone(upper);
    if rules.valid && rules.standard == rules.daylight {
        return DtFixed {
            state: 1,
            seconds: 0 - rules.standard,
        };
    };
    DtFixed {
        state: 0,
        seconds: 0,
    }
}

// Whether pg_open_tzfile can find a file of the name, after tzload drops one leading colon: it
// looks each component up among the directory's entries, which have no empty name and among which
// it skips those led by a dot. Any other name is the deployment's zone files' to decide.
fn dt_zone_file_possible(name: &str) -> bool {
    let chars: Vec<char> = name.chars().collect();
    let mut index: usize = 0;
    if chars.len() > 0 && chars[0] == ':' {
        index = 1;
    };
    let mut component = index;
    while index <= chars.len() {
        if index == chars.len() || chars[index] == '/' {
            if index == component || chars[component] == '.' {
                return false;
            };
            component = index + 1;
        };
        index = index + 1;
    }
    true
}

// pg_tzset of a name the zone tables do not have: 0 when no zone has the name, 1 when a rule names
// one, 2 when a zone has it but which rules it has is not known, 3 when the deployment's zone files
// decide whether one does. A name past its length limit fits no zone; any other is first looked up
// as a file, and only where none is found does a leading colon refuse it and tzparse read the rest.
fn dt_zone_set_rules(name: &str) -> i32 {
    if zone_name_bytes(name) > 255 {
        return 0;
    };
    let chars: Vec<char> = name.chars().collect();
    let colon = chars.len() > 0 && chars[0] == ':';
    let mut upper = String::new();
    let mut cursor: usize = 0;
    while cursor < chars.len() {
        upper.push(dt_upper(chars[cursor]));
        cursor = cursor + 1;
    }
    let rule = colon == false && zone_tzparse_accepts(upper.as_str());
    if dt_zone_file_possible(name) {
        if rule {
            return 2;
        };
        return 3;
    };
    if rule == false {
        return 0;
    };
    if dt_zone_rule_valid(upper.as_str()) {
        return 1;
    };
    2
}

// Without the zone tables a name is read as when they do not have it.
fn dt_zone_set_unlinked(name: &str) -> i32 {
    dt_zone_set_rules(name)
}

fn dt_field_zone_unlinked(set: i32) -> DtFieldZone {
    DtFieldZone {
        session: dt_make_abbrev(2, DT_UNKNOWN_FIELD, 0, 0, false),
        table: dt_make_abbrev(2, DT_UNKNOWN_FIELD, 0, 0, false),
        set: set,
        fixed: 2,
        seconds: 0,
    }
}

// Whether a field is read as a word or a zone name.
fn dt_field_named(text: &DtText, field: DtField) -> bool {
    field.kind == DTK_STRING
        || field.kind == DTK_SPECIAL
        || (field.kind == DTK_DATE && dt_alpha(text.chars[field.start]))
}

fn dt_zones_unlinked(text: &DtText) -> DtZones {
    let mut fields: Vec<DtFieldZone> = Vec::new();
    let mut index: usize = 0;
    while index < text.fields.len() {
        let field = text.fields[index];
        let mut zone = dt_field_zone_unlinked(0);
        if dt_field_named(text, field) {
            let name = dt_field_string(text, field.start, field.end);
            let set = dt_zone_set_unlinked(name.as_str());
            zone = dt_field_zone_unlinked(set);
            if set == 1 {
                let mut upper = String::new();
                let letters: Vec<char> = name.chars().collect();
                let mut cursor: usize = 0;
                while cursor < letters.len() {
                    upper.push(dt_upper(letters[cursor]));
                    cursor = cursor + 1;
                }
                let rules = dt_rule_fixed(upper.as_str());
                zone = DtFieldZone {
                    session: zone.session,
                    table: zone.table,
                    set: set,
                    fixed: rules.state,
                    seconds: rules.seconds,
                };
            };
        };
        fields.push(zone);
        index = index + 1;
    }
    DtZones { fields: fields }
}

// The fields of a constant's text, which the catalog prints from the value PostgreSQL stored when it
// read the constant: ISO output with numeric offsets writes no zone abbreviation, so none of its
// words is looked up as one.
fn dt_zones_constant(zones: DtZones) -> DtZones {
    let mut fields: Vec<DtFieldZone> = Vec::new();
    let mut index: usize = 0;
    while index < zones.fields.len() {
        let zone = zones.fields[index];
        fields.push(DtFieldZone {
            session: dt_make_abbrev(0, DT_UNKNOWN_FIELD, 0, 0, true),
            table: dt_make_abbrev(0, DT_UNKNOWN_FIELD, 0, 0, true),
            set: zone.set,
            fixed: zone.fixed,
            seconds: zone.seconds,
        });
        index = index + 1;
    }
    DtZones { fields: fields }
}

// Where the session or the table is not known, a word may be any kind of abbreviation; the choice
// picks one: 0 none, then a fixed, a daylight and a dynamic one of unknown meaning.
fn dt_unknown_abbrev(choice: i32) -> DtAbbrev {
    if choice == 1 {
        return dt_make_abbrev(1, DT_TZ, 0, 0, false);
    };
    if choice == 2 {
        return dt_make_abbrev(1, DT_DTZ, 0, 0, false);
    };
    if choice == 3 {
        return dt_make_abbrev(1, DT_DYNTZ, 0, -2, false);
    };
    dt_make_abbrev(0, DT_UNKNOWN_FIELD, 0, 0, true)
}

#[derive(Clone, Copy)]
struct DtDecoded {
    error: i32,
    pending: i32,
    dtype: i32,
    year: i32,
    mon: i32,
    mday: i32,
    hour: i32,
    minute: i32,
    sec: i32,
    fsec: i32,
    tz: i32,
    tz_known: bool,
    zone: i32,
    zone_field: usize,
    zone_source: i32,
    zone_rules: bool,
    has_date: bool,
    current: bool,
}

fn dt_decoded_failure(error: i32) -> DtDecoded {
    if error == DT_PENDING {
        return dt_decoded_pending(2);
    };
    DtDecoded {
        error: error,
        pending: 0,
        dtype: 0,
        year: 0,
        mon: 0,
        mday: 0,
        hour: 0,
        minute: 0,
        sec: 0,
        fsec: 0,
        tz: 0,
        tz_known: true,
        zone: 0,
        zone_field: 0,
        zone_source: 0,
        zone_rules: true,
        has_date: false,
        current: false,
    }
}

fn dt_decoded_pending(count: i32) -> DtDecoded {
    DtDecoded {
        error: 0,
        pending: count,
        dtype: 0,
        year: 0,
        mon: 0,
        mday: 0,
        hour: 0,
        minute: 0,
        sec: 0,
        fsec: 0,
        tz: 0,
        tz_known: true,
        zone: 0,
        zone_field: 0,
        zone_source: 0,
        zone_rules: true,
        has_date: false,
        current: false,
    }
}

// A word of a date or a time as DecodeTimezoneAbbrev and then DecodeSpecial read it, with the
// choice point it took; a choice still to make comes back in `pending`.
#[derive(Clone, Copy)]
struct DtWord {
    pending: i32,
    point: i32,
    chose: i32,
    error: i32,
    kind: i32,
    value: i32,
    source: i32,
    known: bool,
}

fn dt_read_word(
    token: &str,
    zone: DtFieldZone,
    path: i64,
    length: i32,
    start: i32,
    recalled: i32,
) -> DtWord {
    let mut point = start;
    let mut chose: i32 = -1;
    let mut abbrev = zone.session;
    // The session zone's abbreviations come first, then the table's. Where either is not known
    // the word may name any kind of abbreviation of a meaning not known, keywords among them; the
    // first choice is what the rest of the lookup makes of it.
    if abbrev.state != 1 {
        let fallback = zone.table;
        if abbrev.state == 2 || fallback.state == 2 {
            // The same word means the same in every field, so an earlier field's choice holds.
            chose = recalled;
            if recalled < 0 {
                chose = point;
                point = point + 1;
            };
            // An undeclared table may also name the word a dynamic abbreviation of a zone that
            // does not load: tznames files do not check the zones they name, and
            // DecodeTimezoneAbbrev fails then (DTERR_BAD_ZONE_ABBREV).
            let mut count: i32 = 4;
            if fallback.state == 2 {
                count = 5;
            };
            let choice = dt_choice(path, length, chose);
            if choice < 0 {
                return DtWord {
                    pending: count,
                    point: point,
                    chose: chose,
                    error: 0,
                    kind: 0,
                    value: 0,
                    source: 0,
                    known: false,
                };
            };
            if choice == 4 {
                return DtWord {
                    pending: 0,
                    point: point,
                    chose: chose,
                    error: DTERR_BAD_ZONE_ABBREV,
                    kind: 0,
                    value: 0,
                    source: 0,
                    known: false,
                };
            };
            abbrev = dt_unknown_abbrev(choice);
            if choice == 0 && fallback.state == 1 {
                abbrev = fallback;
            };
        } else {
            abbrev = fallback;
        };
    };
    if abbrev.state == 1 {
        return DtWord {
            pending: 0,
            point: point,
            chose: chose,
            error: 0,
            kind: abbrev.kind,
            value: abbrev.value,
            source: abbrev.source,
            known: abbrev.known,
        };
    };
    let special = dt_decode_special(token);
    DtWord {
        pending: 0,
        point: point,
        chose: chose,
        error: 0,
        kind: special.kind,
        value: special.value,
        source: 0,
        known: true,
    }
}

// A zone name as pg_tzset reads it, with the choice point it took: state 0 no zone, 1 a zone,
// and `rules` whether its rules are known.
#[derive(Clone, Copy)]
struct DtZoneName {
    pending: i32,
    point: i32,
    chose: i32,
    state: i32,
    rules: bool,
}

fn dt_read_zone_name(set: i32, path: i64, length: i32, start: i32, recalled: i32) -> DtZoneName {
    if set == 3 {
        // The same name finds the same file in every field.
        let mut chose = recalled;
        let mut point = start;
        if recalled < 0 {
            chose = start;
            point = start + 1;
        };
        let choice = dt_choice(path, length, chose);
        if choice < 0 {
            return DtZoneName {
                pending: 2,
                point: point,
                chose: chose,
                state: 0,
                rules: false,
            };
        };
        return DtZoneName {
            pending: 0,
            point: point,
            chose: chose,
            state: choice,
            rules: false,
        };
    };
    if set == 0 {
        return DtZoneName {
            pending: 0,
            point: start,
            chose: -1,
            state: 0,
            rules: true,
        };
    };
    DtZoneName {
        pending: 0,
        point: start,
        chose: -1,
        state: 1,
        rules: set == 1,
    }
}

// The earlier field with the same text, or the field itself where there is none.
fn dt_field_alias(text: &DtText, index: usize) -> usize {
    let field = text.fields[index];
    let token = dt_field_string(text, field.start, field.end);
    let mut earlier: usize = 0;
    while earlier < index {
        let other = text.fields[earlier];
        if dt_field_string(text, other.start, other.end) == token {
            return earlier;
        };
        earlier = earlier + 1;
    }
    index
}

// What an earlier field with the same text chose, or -1.
fn dt_recall(text: &DtText, index: usize, chosen: &DtChosen) -> i32 {
    let alias = dt_field_alias(text, index);
    if alias == index {
        return -1;
    };
    chosen.points[alias].value
}

// The choice point each field took, -1 where it took none.
#[derive(Clone, Copy)]
struct DtPoint {
    value: i32,
}

#[derive(Clone)]
struct DtChosen {
    points: Vec<DtPoint>,
}

fn dt_chosen_start(count: usize) -> DtChosen {
    let mut points: Vec<DtPoint> = Vec::new();
    let mut index: usize = 0;
    while index < count {
        points.push(DtPoint { value: -1 });
        index = index + 1;
    }
    DtChosen { points: points }
}

fn dt_chosen_set(chosen: DtChosen, index: usize, point: i32) -> DtChosen {
    let mut points: Vec<DtPoint> = Vec::new();
    let mut cursor: usize = 0;
    while cursor < chosen.points.len() {
        if cursor == index && point >= 0 {
            points.push(DtPoint { value: point });
        } else {
            points.push(chosen.points[cursor]);
        };
        cursor = cursor + 1;
    }
    DtChosen { points: points }
}

fn dt_find(text: &DtText, start: usize, end: usize, wanted: char) -> usize {
    let mut index = start;
    while index < end {
        if text.chars[index] == wanted {
            return index;
        };
        index = index + 1;
    }
    end
}

// A nonnegative number of microseconds below ten to the eleventh, truncated as C converts it.
fn dt_truncate_micros(value: f64) -> i64 {
    let high = (value / 1000000.0f64) as i32;
    let rest = value - (high as f64) * 1000000.0f64;
    (high as i64) * 1000000i64 + ((rest as i32) as i64)
}

fn dt_with_clock(step: DtStep, hour: i32, minute: i32, sec: i32, fsec: i32) -> DtStep {
    DtStep {
        error: 0,
        tmask: step.tmask,
        kind: step.kind,
        two_digits: step.two_digits,
        year: step.year,
        mon: step.mon,
        mday: step.mday,
        hour: hour,
        minute: minute,
        sec: sec,
        fsec: fsec,
        yday: step.yday,
        path: step.path,
        length: step.length,
        point: step.point,
    }
}

fn dt_with_date(step: DtStep, year: i32, mon: i32, mday: i32) -> DtStep {
    DtStep {
        error: 0,
        tmask: step.tmask,
        kind: step.kind,
        two_digits: step.two_digits,
        year: year,
        mon: mon,
        mday: mday,
        hour: step.hour,
        minute: step.minute,
        sec: step.sec,
        fsec: step.fsec,
        yday: step.yday,
        path: step.path,
        length: step.length,
        point: step.point,
    }
}

// The fraction of a Julian day, as dt2time breaks it into a clock.
fn dt_julian_clock(text: &DtText, start: usize, end: usize, step: DtStep) -> DtStep {
    let error = dt_fraction_error(text, start, end);
    if error != 0 {
        return dt_step_failed(step, error);
    };
    let micros = dt_truncate_micros(dt_fraction_value(text, start, end) * 86400000000.0f64);
    let hour = micros / 3600000000i64;
    let after_hours = micros - hour * 3600000000i64;
    let minute = after_hours / 60000000i64;
    let after_minutes = after_hours - minute * 60000000i64;
    let sec = after_minutes / 1000000i64;
    dt_with_clock(
        step,
        hour as i32,
        minute as i32,
        sec as i32,
        (after_minutes - sec * 1000000i64) as i32,
    )
}

fn dt_make_decoded(
    error: i32,
    dtype: i32,
    step: DtStep,
    tz: i32,
    tz_known: bool,
    zone: i32,
    zone_field: usize,
    zone_source: i32,
    zone_rules: bool,
    has_date: bool,
    current: bool,
) -> DtDecoded {
    DtDecoded {
        error: error,
        pending: 0,
        dtype: dtype,
        year: step.year,
        mon: step.mon,
        mday: step.mday,
        hour: step.hour,
        minute: step.minute,
        sec: step.sec,
        fsec: step.fsec,
        tz: tz,
        tz_known: tz_known,
        zone: zone,
        zone_field: zone_field,
        zone_source: zone_source,
        zone_rules: zone_rules,
        has_date: has_date,
        current: current,
    }
}

// DecodeDateTime, with what the zone data say of each field in `zones` and the date order `order`
// (1 MDY, 2 DMY, 3 YMD). The current transaction time stands as a value of its own, marked
// `current`.
fn dt_decode_date_time(
    text: &DtText,
    order: i32,
    zones: &DtZones,
    path: i64,
    length: i32,
) -> DtDecoded {
    let count = text.fields.len();
    let mut words = dt_chosen_start(count);
    let mut names = dt_chosen_start(count);
    let tz_bit = dt_bit(DT_TZ);
    let mut fmask: i32 = 0;
    let mut ptype: i32 = 0;
    let mut mer = DT_HR24;
    let mut have_text_month = false;
    let mut julian = false;
    let mut bc = false;
    let mut dtype = DTK_DATE;
    let mut step = dt_step_start(path, length);
    let mut tz: i32 = 0;
    let mut tz_known = true;
    let mut named = false;
    let mut dynamic = false;
    let mut zone_field: usize = 0;
    let mut zone_source: i32 = 0;
    let mut zone_rules = true;
    let mut current = false;
    let mut current_clock = false;
    let mut index: usize = 0;
    while index < count {
        let field = text.fields[index];
        let start = field.start;
        let end = field.end;
        let mut tmask: i32 = 0;
        let mut counted = true;
        if field.kind == DTK_DATE {
            if ptype == DTK_JULIAN {
                let number = dt_strtol(text, start, end, false);
                if number.overflow || number.value < 0i64 {
                    return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
                };
                let date = dt_j2date(number.value as i32);
                step = dt_with_date(step, date.year, date.month, date.day);
                julian = true;
                let zone = dt_decode_timezone(text, number.next, end, tz);
                if zone.error != 0 {
                    return dt_decoded_failure(zone.error);
                };
                tz = zone.tz;
                tz_known = true;
                tmask = DT_DATE_MASK + DT_TIME_MASK + tz_bit;
                ptype = 0;
            } else if ptype != 0
                || dt_and(fmask, dt_bit(DT_MONTH) + dt_bit(DT_DAY))
                    == dt_bit(DT_MONTH) + dt_bit(DT_DAY)
            {
                if dt_digit(text.chars[start]) || ptype != 0 {
                    if ptype != 0 {
                        if ptype != DTK_TIME {
                            return dt_decoded_failure(DTERR_BAD_FORMAT);
                        };
                        ptype = 0;
                    };
                    if dt_and(fmask, DT_TIME_MASK) == DT_TIME_MASK {
                        return dt_decoded_failure(DTERR_BAD_FORMAT);
                    };
                    let dash = dt_find(text, start, end, '-');
                    if dash == end {
                        return dt_decoded_failure(DTERR_BAD_FORMAT);
                    };
                    let zone = dt_decode_timezone(text, dash, end, tz);
                    if zone.error != 0 {
                        return dt_decoded_failure(zone.error);
                    };
                    tz = zone.tz;
                    tz_known = true;
                    let read = dt_decode_number_field(text, start, dash, fmask, step);
                    if read.error != 0 {
                        return dt_decoded_failure(read.error);
                    };
                    step = dt_step_failed(read, 0);
                    tmask = dt_or(read.tmask, tz_bit);
                } else {
                    let zone = dt_read_zone_name(
                        zones.fields[index].set,
                        path,
                        length,
                        step.point,
                        dt_recall(text, index, &names),
                    );
                    names = dt_chosen_set(names, index, zone.chose);
                    step = dt_step_at(step, zone.point);
                    if zone.pending > 0 {
                        return dt_decoded_pending(zone.pending);
                    };
                    if zone.state == 0 {
                        return dt_decoded_failure(DTERR_BAD_TIMEZONE);
                    };
                    named = true;
                    zone_field = index;
                    zone_rules = zone.rules;
                    tmask = tz_bit;
                };
            } else {
                let read = dt_decode_date(text, start, end, fmask, order, step);
                if read.error != 0 {
                    return dt_decoded_failure(read.error);
                };
                step = read;
                tmask = read.tmask;
            };
        } else if field.kind == DTK_TIME {
            if ptype != 0 {
                if ptype != DTK_TIME {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                ptype = 0;
            };
            let clock = dt_decode_time_common(text, start, end, DT_FULL_RANGE);
            if clock.error != 0 {
                return dt_decoded_failure(clock.error);
            };
            if clock.hour > 2147483647i64 {
                return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
            };
            step = dt_with_clock(step, clock.hour as i32, clock.minute, clock.sec, clock.usec);
            tmask = DT_TIME_MASK;
            if dt_time_overflows(step.hour, step.minute, step.sec, step.fsec) {
                return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
            };
        } else if field.kind == DTK_TZ {
            let zone = dt_decode_timezone(text, start, end, tz);
            if zone.error != 0 {
                return dt_decoded_failure(zone.error);
            };
            tz = zone.tz;
            tz_known = true;
            tmask = tz_bit;
        } else if field.kind == DTK_NUMBER {
            if ptype != 0 {
                let number = dt_strtol(text, start, end, false);
                if number.overflow {
                    return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
                };
                if number.next < end && text.chars[number.next] != '.' {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                if ptype == DTK_JULIAN {
                    if number.value < 0i64 {
                        return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
                    };
                    tmask = DT_DATE_MASK;
                    let date = dt_j2date(number.value as i32);
                    step = dt_with_date(step, date.year, date.month, date.day);
                    julian = true;
                    if number.next < end {
                        let clock = dt_julian_clock(text, number.next, end, step);
                        if clock.error != 0 {
                            return dt_decoded_failure(clock.error);
                        };
                        step = clock;
                        tmask = dt_or(tmask, DT_TIME_MASK);
                    };
                } else if ptype == DTK_TIME {
                    let read =
                        dt_decode_number_field(text, start, end, dt_or(fmask, DT_DATE_MASK), step);
                    if read.error != 0 {
                        return dt_decoded_failure(read.error);
                    };
                    step = dt_step_failed(read, 0);
                    tmask = read.tmask;
                    if tmask != DT_TIME_MASK {
                        return dt_decoded_failure(DTERR_BAD_FORMAT);
                    };
                } else {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                ptype = 0;
                dtype = DTK_DATE;
            } else {
                let dot = dt_find(text, start, end, '.');
                let flen = end - start;
                let mut read = step;
                if dot < end && dt_and(fmask, DT_DATE_MASK) == 0 {
                    read = dt_decode_date(text, start, end, fmask, order, step);
                } else if dot < end && dot - start > 2 {
                    read = dt_decode_number_field(text, start, end, fmask, step);
                } else if flen >= 6
                    && (dt_and(fmask, DT_DATE_MASK) == 0 || dt_and(fmask, DT_TIME_MASK) == 0)
                {
                    read = dt_decode_number_field(text, start, end, fmask, step);
                } else {
                    read = dt_decode_number(text, start, end, have_text_month, fmask, order, step);
                };
                if read.error != 0 {
                    return dt_decoded_failure(read.error);
                };
                step = dt_step_failed(read, 0);
                tmask = read.tmask;
            };
        } else if field.kind == DTK_STRING || field.kind == DTK_SPECIAL {
            let token = dt_field_string(text, start, end);
            let word = dt_read_word(
                token.as_str(),
                zones.fields[index],
                path,
                length,
                step.point,
                dt_recall(text, index, &words),
            );
            words = dt_chosen_set(words, index, word.chose);
            step = dt_step_at(step, word.point);
            if word.pending > 0 {
                return dt_decoded_pending(word.pending);
            };
            if word.error != 0 {
                return dt_decoded_failure(word.error);
            };
            let kind = word.kind;
            let value = word.value;
            if kind == DT_IGNORE {
                counted = false;
            } else if kind == DT_RESERV {
                if value == DTK_NOW {
                    tmask = DT_DATE_MASK + DT_TIME_MASK + tz_bit;
                    dtype = DTK_DATE;
                    step = dt_with_clock(dt_with_date(step, 2000, 1, 1), 12, 0, 0, 0);
                    tz_known = false;
                    current = true;
                    current_clock = true;
                } else if value == DTK_YESTERDAY || value == DTK_TODAY || value == DTK_TOMORROW {
                    tmask = DT_DATE_MASK;
                    dtype = DTK_DATE;
                    step = dt_with_date(step, 2000, 1, 1);
                    current = true;
                } else if value == DTK_ZULU {
                    tmask = DT_TIME_MASK + tz_bit;
                    dtype = DTK_DATE;
                    step = dt_with_clock(step, 0, 0, 0, step.fsec);
                    tz = 0;
                    tz_known = true;
                } else {
                    tmask = DT_DATE_MASK + DT_TIME_MASK + tz_bit;
                    dtype = value;
                };
            } else if kind == DT_MONTH {
                tmask = dt_bit(DT_MONTH);
                let mut mday = step.mday;
                if dt_has(fmask, dt_bit(DT_MONTH))
                    && have_text_month == false
                    && dt_has(fmask, dt_bit(DT_DAY)) == false
                    && step.mon >= 1
                    && step.mon <= 31
                {
                    mday = step.mon;
                    tmask = dt_bit(DT_DAY);
                };
                have_text_month = true;
                step = dt_with_date(step, step.year, value, mday);
            } else if kind == DT_DTZMOD {
                tmask = dt_bit(DT_DTZMOD) + dt_bit(DT_DTZ);
                tz = tz - value;
            } else if kind == DT_DTZ {
                tmask = dt_bit(DT_DTZ) + tz_bit;
                tz = 0 - value;
                tz_known = word.known;
            } else if kind == DT_TZ {
                tmask = tz_bit;
                tz = 0 - value;
                tz_known = word.known;
            } else if kind == DT_DYNTZ {
                tmask = dt_bit(DT_DYNTZ) + tz_bit;
                dynamic = true;
                zone_field = index;
                zone_source = word.source;
                zone_rules = word.known;
            } else if kind == DT_AMPM {
                tmask = dt_bit(DT_AMPM);
                mer = value;
            } else if kind == DT_ADBC {
                tmask = dt_bit(DT_ADBC);
                bc = value == 1;
            } else if kind == DT_DOW {
                tmask = dt_bit(DT_DOW);
            } else if kind == DT_UNITS {
                if ptype != 0 {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                ptype = value;
            } else if kind == DT_ISOTIME {
                if dt_and(fmask, DT_DATE_MASK) != DT_DATE_MASK || ptype != 0 {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                ptype = value;
            } else if kind == DT_UNKNOWN_FIELD {
                let zone = dt_read_zone_name(
                    zones.fields[index].set,
                    path,
                    length,
                    step.point,
                    dt_recall(text, index, &names),
                );
                names = dt_chosen_set(names, index, zone.chose);
                step = dt_step_at(step, zone.point);
                if zone.pending > 0 {
                    return dt_decoded_pending(zone.pending);
                };
                if zone.state == 0 {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                named = true;
                zone_field = index;
                zone_rules = zone.rules;
                tmask = tz_bit;
            } else {
                return dt_decoded_failure(DTERR_BAD_FORMAT);
            };
        } else {
            return dt_decoded_failure(DTERR_BAD_FORMAT);
        };
        if counted {
            if dt_has(tmask, fmask) {
                return dt_decoded_failure(DTERR_BAD_FORMAT);
            };
            fmask = dt_or(fmask, tmask);
        };
        index = index + 1;
    }
    if ptype != 0 {
        return dt_decoded_failure(DTERR_BAD_FORMAT);
    };
    let mut zone: i32 = 0;
    if dtype == DTK_DATE {
        // The era turns the current date's year, which decides whether its day exists.
        if current && bc {
            return dt_decoded_failure(DT_UNDECIDED);
        };
        let valid = dt_validate_date(fmask, julian, step.two_digits, bc, step);
        if valid.error != 0 {
            return dt_decoded_failure(valid.error);
        };
        step = valid;
        if mer != DT_HR24 && current_clock {
            return dt_decoded_failure(DT_UNDECIDED);
        };
        if mer != DT_HR24 && step.hour > 12 {
            return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
        };
        if mer == DT_AM && step.hour == 12 {
            step = dt_with_clock(step, 0, step.minute, step.sec, step.fsec);
        } else if mer == DT_PM && step.hour != 12 {
            step = dt_with_clock(step, step.hour + 12, step.minute, step.sec, step.fsec);
        };
        if dt_and(fmask, DT_DATE_MASK) != DT_DATE_MASK {
            if dt_and(fmask, DT_TIME_MASK) == DT_TIME_MASK {
                return dt_decoded_failure(DT_ONLY_TIME);
            };
            return dt_decoded_failure(DTERR_BAD_FORMAT);
        };
        let modified = dt_has(fmask, dt_bit(DT_DTZMOD));
        if named {
            if modified {
                return dt_decoded_failure(DTERR_BAD_FORMAT);
            };
            zone = 2;
        };
        if dynamic {
            if modified {
                return dt_decoded_failure(DTERR_BAD_FORMAT);
            };
            zone = 3;
        };
        if dt_has(fmask, tz_bit) == false {
            if modified {
                return dt_decoded_failure(DTERR_BAD_FORMAT);
            };
            zone = 1;
        };
    };
    dt_make_decoded(
        0,
        dtype,
        step,
        tz,
        tz_known,
        zone,
        zone_field,
        zone_source,
        zone_rules,
        true,
        current,
    )
}

// DecodeTimeOnly, read as DecodeDateTime is.
fn dt_decode_time_only(
    text: &DtText,
    order: i32,
    zones: &DtZones,
    path: i64,
    length: i32,
) -> DtDecoded {
    let count = text.fields.len();
    let mut words = dt_chosen_start(count);
    let mut names = dt_chosen_start(count);
    let tz_bit = dt_bit(DT_TZ);
    let mut fmask: i32 = 0;
    let mut ptype: i32 = 0;
    let mut mer = DT_HR24;
    let mut julian = false;
    let mut bc = false;
    let mut dtype = DTK_TIME;
    let mut step = dt_step_start(path, length);
    let mut tz: i32 = 0;
    let mut tz_known = true;
    let mut named = false;
    let mut dynamic = false;
    let mut zone_field: usize = 0;
    let mut zone_source: i32 = 0;
    let mut zone_rules = true;
    let mut current = false;
    let mut index: usize = 0;
    while index < count {
        let field = text.fields[index];
        let start = field.start;
        let end = field.end;
        let mut tmask: i32 = 0;
        let mut counted = true;
        if field.kind == DTK_DATE {
            if index == 0
                && count >= 2
                && (text.fields[count - 1].kind == DTK_DATE || text.fields[1].kind == DTK_TIME)
            {
                let read = dt_decode_date(text, start, end, fmask, order, step);
                if read.error != 0 {
                    return dt_decoded_failure(read.error);
                };
                step = read;
                tmask = read.tmask;
            } else if dt_digit(text.chars[start]) {
                if dt_and(fmask, DT_TIME_MASK) == DT_TIME_MASK {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                let dash = dt_find(text, start, end, '-');
                if dash == end {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                let zone = dt_decode_timezone(text, dash, end, tz);
                if zone.error != 0 {
                    return dt_decoded_failure(zone.error);
                };
                tz = zone.tz;
                tz_known = true;
                let read =
                    dt_decode_number_field(text, start, dash, dt_or(fmask, DT_DATE_MASK), step);
                if read.error != 0 {
                    return dt_decoded_failure(read.error);
                };
                step = dt_step_failed(read, 0);
                tmask = dt_or(read.tmask, tz_bit);
            } else {
                let zone = dt_read_zone_name(
                    zones.fields[index].set,
                    path,
                    length,
                    step.point,
                    dt_recall(text, index, &names),
                );
                names = dt_chosen_set(names, index, zone.chose);
                step = dt_step_at(step, zone.point);
                if zone.pending > 0 {
                    return dt_decoded_pending(zone.pending);
                };
                if zone.state == 0 {
                    return dt_decoded_failure(DTERR_BAD_TIMEZONE);
                };
                named = true;
                zone_field = index;
                zone_rules = zone.rules;
                tmask = tz_bit;
            };
        } else if field.kind == DTK_TIME {
            if ptype != 0 {
                if ptype != DTK_TIME {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                ptype = 0;
            };
            let clock = dt_decode_time_common(text, start, end, DT_FULL_RANGE);
            if clock.error != 0 {
                return dt_decoded_failure(clock.error);
            };
            if clock.hour > 2147483647i64 {
                return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
            };
            step = dt_with_clock(step, clock.hour as i32, clock.minute, clock.sec, clock.usec);
            tmask = DT_TIME_MASK;
        } else if field.kind == DTK_TZ {
            let zone = dt_decode_timezone(text, start, end, tz);
            if zone.error != 0 {
                return dt_decoded_failure(zone.error);
            };
            tz = zone.tz;
            tz_known = true;
            tmask = tz_bit;
        } else if field.kind == DTK_NUMBER {
            if ptype != 0 {
                let number = dt_strtol(text, start, end, false);
                if number.overflow {
                    return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
                };
                if number.next < end && text.chars[number.next] != '.' {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                if ptype == DTK_JULIAN {
                    if number.value < 0i64 {
                        return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
                    };
                    tmask = DT_DATE_MASK;
                    let date = dt_j2date(number.value as i32);
                    step = dt_with_date(step, date.year, date.month, date.day);
                    julian = true;
                    if number.next < end {
                        let clock = dt_julian_clock(text, number.next, end, step);
                        if clock.error != 0 {
                            return dt_decoded_failure(clock.error);
                        };
                        step = clock;
                        tmask = dt_or(tmask, DT_TIME_MASK);
                    };
                } else if ptype == DTK_TIME {
                    let read =
                        dt_decode_number_field(text, start, end, dt_or(fmask, DT_DATE_MASK), step);
                    if read.error != 0 {
                        return dt_decoded_failure(read.error);
                    };
                    step = dt_step_failed(read, 0);
                    tmask = read.tmask;
                    if tmask != DT_TIME_MASK {
                        return dt_decoded_failure(DTERR_BAD_FORMAT);
                    };
                } else {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                ptype = 0;
                dtype = DTK_DATE;
            } else {
                let dot = dt_find(text, start, end, '.');
                let flen = end - start;
                let mut read = step;
                if dot < end {
                    if index == 0 && count >= 2 && text.fields[count - 1].kind == DTK_DATE {
                        read = dt_decode_date(text, start, end, fmask, order, step);
                    } else if dot - start > 2 {
                        read = dt_decode_number_field(
                            text,
                            start,
                            end,
                            dt_or(fmask, DT_DATE_MASK),
                            step,
                        );
                    } else {
                        return dt_decoded_failure(DTERR_BAD_FORMAT);
                    };
                } else if flen > 4 {
                    read = dt_decode_number_field(text, start, end, dt_or(fmask, DT_DATE_MASK), step);
                } else {
                    read = dt_decode_number(
                        text,
                        start,
                        end,
                        false,
                        dt_or(fmask, DT_DATE_MASK),
                        order,
                        step,
                    );
                };
                if read.error != 0 {
                    return dt_decoded_failure(read.error);
                };
                step = dt_step_failed(read, 0);
                tmask = read.tmask;
            };
        } else if field.kind == DTK_STRING || field.kind == DTK_SPECIAL {
            let token = dt_field_string(text, start, end);
            let word = dt_read_word(
                token.as_str(),
                zones.fields[index],
                path,
                length,
                step.point,
                dt_recall(text, index, &words),
            );
            words = dt_chosen_set(words, index, word.chose);
            step = dt_step_at(step, word.point);
            if word.pending > 0 {
                return dt_decoded_pending(word.pending);
            };
            if word.error != 0 {
                return dt_decoded_failure(word.error);
            };
            let kind = word.kind;
            let value = word.value;
            if kind == DT_IGNORE {
                counted = false;
            } else if kind == DT_RESERV {
                if value == DTK_NOW {
                    tmask = DT_TIME_MASK;
                    dtype = DTK_TIME;
                    step = dt_with_clock(step, 12, 0, 0, 0);
                    current = true;
                } else if value == DTK_ZULU {
                    tmask = DT_TIME_MASK + tz_bit;
                    dtype = DTK_TIME;
                    step = dt_with_clock(step, 0, 0, 0, step.fsec);
                } else {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
            } else if kind == DT_DTZMOD {
                tmask = dt_bit(DT_DTZMOD) + dt_bit(DT_DTZ);
                tz = tz - value;
            } else if kind == DT_DTZ {
                tmask = dt_bit(DT_DTZ) + tz_bit;
                tz = 0 - value;
                tz_known = word.known;
            } else if kind == DT_TZ {
                tmask = tz_bit;
                tz = 0 - value;
                tz_known = word.known;
            } else if kind == DT_DYNTZ {
                tmask = dt_bit(DT_DYNTZ) + tz_bit;
                dynamic = true;
                zone_field = index;
                zone_source = word.source;
                zone_rules = word.known;
            } else if kind == DT_AMPM {
                tmask = dt_bit(DT_AMPM);
                mer = value;
            } else if kind == DT_ADBC {
                tmask = dt_bit(DT_ADBC);
                bc = value == 1;
            } else if kind == DT_UNITS || kind == DT_ISOTIME {
                if ptype != 0 {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                ptype = value;
            } else if kind == DT_UNKNOWN_FIELD {
                let zone = dt_read_zone_name(
                    zones.fields[index].set,
                    path,
                    length,
                    step.point,
                    dt_recall(text, index, &names),
                );
                names = dt_chosen_set(names, index, zone.chose);
                step = dt_step_at(step, zone.point);
                if zone.pending > 0 {
                    return dt_decoded_pending(zone.pending);
                };
                if zone.state == 0 {
                    return dt_decoded_failure(DTERR_BAD_FORMAT);
                };
                named = true;
                zone_field = index;
                zone_rules = zone.rules;
                tmask = tz_bit;
            } else {
                return dt_decoded_failure(DTERR_BAD_FORMAT);
            };
        } else {
            return dt_decoded_failure(DTERR_BAD_FORMAT);
        };
        if counted {
            if dt_has(tmask, fmask) {
                return dt_decoded_failure(DTERR_BAD_FORMAT);
            };
            fmask = dt_or(fmask, tmask);
        };
        index = index + 1;
    }
    if ptype != 0 {
        return dt_decoded_failure(DTERR_BAD_FORMAT);
    };
    let valid = dt_validate_date(fmask, julian, step.two_digits, bc, step);
    if valid.error != 0 {
        return dt_decoded_failure(valid.error);
    };
    step = valid;
    // The meridian's checks read the current clock's hour.
    if mer != DT_HR24 && current {
        return dt_decoded_failure(DT_UNDECIDED);
    };
    if mer != DT_HR24 && step.hour > 12 {
        return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
    };
    if mer == DT_AM && step.hour == 12 {
        step = dt_with_clock(step, 0, step.minute, step.sec, step.fsec);
    } else if mer == DT_PM && step.hour != 12 {
        step = dt_with_clock(step, step.hour + 12, step.minute, step.sec, step.fsec);
    };
    if dt_time_overflows(step.hour, step.minute, step.sec, step.fsec) {
        return dt_decoded_failure(DTERR_FIELD_OVERFLOW);
    };
    if dt_and(fmask, DT_TIME_MASK) != DT_TIME_MASK {
        return dt_decoded_failure(DTERR_BAD_FORMAT);
    };
    let date_bits = dt_and(fmask, DT_DATE_MASK);
    let has_date = date_bits == DT_DATE_MASK;
    let modified = dt_has(fmask, dt_bit(DT_DTZMOD));
    let mut zone: i32 = 0;
    if named {
        if modified {
            return dt_decoded_failure(DTERR_BAD_FORMAT);
        };
        let mut fixed = zones.fields[zone_field].fixed;
        let known = zone_rules && fixed != 2;
        if known == false {
            let choice = dt_choice(path, length, step.point);
            if choice < 0 {
                return dt_decoded_pending(2);
            };
            fixed = choice;
        };
        if fixed == 1 {
            tz = 0 - zones.fields[zone_field].seconds;
            tz_known = known;
        } else {
            if has_date == false {
                return dt_decoded_failure(DTERR_BAD_FORMAT);
            };
            zone = 2;
        };
    };
    if dynamic {
        if modified || (date_bits != 0 && has_date == false) {
            return dt_decoded_failure(DTERR_BAD_FORMAT);
        };
        zone = 3;
    };
    if dt_has(fmask, tz_bit) == false {
        if modified || (date_bits != 0 && has_date == false) {
            return dt_decoded_failure(DTERR_BAD_FORMAT);
        };
        zone = 1;
    };
    dt_make_decoded(
        0,
        dtype,
        step,
        tz,
        tz_known,
        zone,
        zone_field,
        zone_source,
        zone_rules,
        has_date,
        current,
    )
}

// An answer of a reader: state 0 a value (with a zone for timetz), 1 an error, 2 one the
// database, the session or the platform decides, 3 one the evaluator does not compute.
#[derive(Clone, Copy)]
struct DtOutcome {
    state: i32,
    value: i64,
    zone: i32,
    error: i32,
}

fn dt_make_outcome(state: i32, value: i64, zone: i32, error: i32) -> DtOutcome {
    DtOutcome {
        state: state,
        value: value,
        zone: zone,
        error: error,
    }
}

fn dt_value(value: i64) -> DtOutcome {
    dt_make_outcome(0, value, 0, DT_FAILURE_NONE)
}

fn dt_outcome_undecided() -> DtOutcome {
    dt_make_outcome(2, 0i64, 0, DT_FAILURE_NONE)
}

fn dt_outcome_unimplemented() -> DtOutcome {
    dt_make_outcome(3, 0i64, 0, DT_FAILURE_NONE)
}

fn dt_failed(failure: i32) -> DtOutcome {
    dt_make_outcome(1, 0i64, 0, failure)
}

// DateTimeParseError's failure kind for each code; any other one, such as DecodeDateTime's "only a
// time", is a syntax error.
fn dt_error_outcome(error: i32) -> DtOutcome {
    if error == DT_UNDECIDED {
        return dt_outcome_undecided();
    };
    if error == DT_UNIMPLEMENTED {
        return dt_outcome_unimplemented();
    };
    if error == DTERR_FIELD_OVERFLOW || error == DTERR_MD_FIELD_OVERFLOW {
        return dt_failed(DT_FAILURE_FIELD_OVERFLOW);
    };
    if error == DTERR_INTERVAL_OVERFLOW {
        return dt_failed(DT_FAILURE_INTERVAL_OVERFLOW);
    };
    if error == DTERR_TZDISP_OVERFLOW {
        return dt_failed(DT_FAILURE_TZDISP_OVERFLOW);
    };
    if error == DTERR_BAD_TIMEZONE {
        return dt_failed(DT_FAILURE_BAD_TIMEZONE);
    };
    if error == DTERR_BAD_ZONE_ABBREV {
        return dt_failed(DT_FAILURE_BAD_ZONE_ABBREV);
    };
    dt_failed(DT_FAILURE_INVALID)
}

fn dt_same(left: DtOutcome, right: DtOutcome) -> bool {
    left.state == right.state
        && left.value == right.value
        && left.zone == right.zone
        && left.error == right.error
}

// The local time of the decoded fields in microseconds from 2000-01-01, without the fraction, as
// the zone rules are probed; beyond the range of a timestamp it is not computed.
#[derive(Clone, Copy)]
struct DtLocal {
    state: i32,
    micros: i64,
}

fn dt_local_seconds(decoded: DtDecoded) -> DtLocal {
    let date = (dt_date2j(decoded.year, decoded.mon, decoded.mday) as i64) - 2451545i64;
    if date > 106751990i64 || date < -106751990i64 {
        return DtLocal {
            state: 3,
            micros: 0i64,
        };
    };
    let clock = (decoded.hour as i64) * 3600i64 + (decoded.minute as i64) * 60i64 + (decoded.sec as i64);
    DtLocal {
        state: 0,
        micros: date * 86400000000i64 + clock * 1000000i64,
    }
}

// tm2timestamp before the zone: state 0 the local microseconds, 1 out of range.
fn dt_local_timestamp(decoded: DtDecoded) -> DtOutcome {
    if dt_valid_julian(decoded.year, decoded.mon) == false {
        return dt_make_outcome(1, 0i64, 2, DT_FAILURE_FIELD_OVERFLOW);
    };
    let date = (dt_date2j(decoded.year, decoded.mon, decoded.mday) as i64) - 2451545i64;
    let time = (((decoded.hour as i64) * 60i64 + (decoded.minute as i64)) * 60i64
        + (decoded.sec as i64))
        * 1000000i64
        + (decoded.fsec as i64);
    if date > 106751991i64 || date < -106751991i64 {
        return dt_make_outcome(1, 0i64, 2, DT_FAILURE_FIELD_OVERFLOW);
    };
    let days = date * 86400000000i64;
    if (time > 0i64 && days > 9223372036854775807i64 - time)
        || (time < 0i64 && days < (-9223372036854775807i64 - 1i64) - time)
    {
        return dt_make_outcome(1, 0i64, 2, DT_FAILURE_FIELD_OVERFLOW);
    };
    dt_value(days + time)
}

fn dt_timestamp_in_range(value: i64) -> DtOutcome {
    if value < -211813488000000000i64 || value >= 9223371331200000000i64 {
        return dt_make_outcome(1, 0i64, 2, DT_FAILURE_FIELD_OVERFLOW);
    };
    dt_value(value)
}

// Whether the input function applies a zone offset to the decoded fields.
fn dt_needs_offset(kind: i32, decoded: DtDecoded) -> bool {
    decoded.error == 0
        && decoded.current == false
        && (kind == 4 || (kind == 2 && decoded.dtype == DTK_DATE))
}

// The offset where the fields give it, in seconds west.
fn dt_offset_unlinked(decoded: DtDecoded) -> DtOutcome {
    if decoded.zone == 0 && decoded.tz_known {
        return dt_value(decoded.tz as i64);
    };
    dt_outcome_undecided()
}

// What each input function makes of the decoded fields, given the zone offset where it applies
// one: kind 0 date, 1 timestamp, 2 timestamptz, 3 time, 4 timetz.
fn dt_finish(kind: i32, decoded: DtDecoded, offset: DtOutcome) -> DtOutcome {
    if decoded.error != 0 {
        return dt_error_outcome(decoded.error);
    };
    if kind == 3 || kind == 4 {
        if decoded.current {
            return dt_outcome_undecided();
        };
        let time = (((decoded.hour as i64) * 60i64 + (decoded.minute as i64)) * 60i64
            + (decoded.sec as i64))
            * 1000000i64
            + (decoded.fsec as i64);
        if kind == 3 {
            return dt_value(time);
        };
        if offset.state != 0 {
            return offset;
        };
        return dt_make_outcome(0, time, offset.value as i32, 0);
    };
    if decoded.dtype == DTK_EPOCH {
        if kind == 0 {
            return dt_value(-10957i64);
        };
        return dt_value(-946684800000000i64);
    };
    if decoded.dtype == DTK_LATE {
        if kind == 0 {
            return dt_value(2147483647i64);
        };
        return dt_value(9223372036854775807i64);
    };
    if decoded.dtype == DTK_EARLY {
        if kind == 0 {
            return dt_value(-2147483648i64);
        };
        return dt_value(-9223372036854775807i64 - 1i64);
    };
    if decoded.dtype != DTK_DATE {
        return dt_failed(DT_FAILURE_INVALID);
    };
    if decoded.current {
        return dt_outcome_undecided();
    };
    if kind == 0 {
        if dt_valid_julian(decoded.year, decoded.mon) == false {
            return dt_make_outcome(1, 0i64, 1, DT_FAILURE_FIELD_OVERFLOW);
        };
        let date = (dt_date2j(decoded.year, decoded.mon, decoded.mday) as i64) - 2451545i64;
        if date < -2451545i64 || date >= 2145031949i64 {
            return dt_make_outcome(1, 0i64, 1, DT_FAILURE_FIELD_OVERFLOW);
        };
        return dt_value(date);
    };
    let local = dt_local_timestamp(decoded);
    if local.state != 0 {
        return local;
    };
    if kind == 1 {
        return dt_timestamp_in_range(local.value);
    };
    if offset.state != 0 {
        return offset;
    };
    let shift = offset.value * 1000000i64;
    if (shift > 0i64 && local.value > 9223372036854775807i64 - shift)
        || (shift < 0i64 && local.value < (-9223372036854775807i64 - 1i64) - shift)
    {
        return dt_make_outcome(1, 0i64, 2, DT_FAILURE_FIELD_OVERFLOW);
    };
    dt_timestamp_in_range(local.value + shift)
}

#[derive(Clone, Copy)]
struct DtPath {
    path: i64,
    length: i32,
}

// Every way the fields decode: under each choice of what the database could make of a word or a
// name, and under each date order where the order is not known. `state` 3 is a reading the
// evaluator leaves after too many choices.
#[derive(Clone)]
struct DtRuns {
    state: i32,
    decoded: Vec<DtDecoded>,
}

fn dt_decode_all(text: &DtText, kind: i32, order: i32, zones: &DtZones) -> DtRuns {
    let mut decoded: Vec<DtDecoded> = Vec::new();
    let mut first: i32 = order;
    let mut last: i32 = order;
    if order < 1 || order > 3 {
        first = 1;
        last = 3;
    };
    let mut current = first;
    while current <= last {
        let mut queue: Vec<DtPath> = Vec::new();
        queue.push(DtPath {
            path: 0i64,
            length: 0,
        });
        let mut next: usize = 0;
        while next < queue.len() {
            if queue.len() > 512 {
                return DtRuns {
                    state: 3,
                    decoded: decoded,
                };
            };
            let item = queue[next];
            next = next + 1;
            let mut run = dt_decoded_failure(0);
            if kind <= 2 {
                run = dt_decode_date_time(text, current, zones, item.path, item.length);
            } else {
                run = dt_decode_time_only(text, current, zones, item.path, item.length);
            };
            if run.pending > 0 {
                if item.length >= 20 {
                    return DtRuns {
                        state: 3,
                        decoded: decoded,
                    };
                };
                let mut scale: i64 = 1i64;
                let mut digit: i32 = 0;
                while digit < item.length {
                    scale = scale * 8i64;
                    digit = digit + 1;
                }
                let mut choice: i32 = 0;
                while choice < run.pending {
                    queue.push(DtPath {
                        path: item.path + (choice as i64) * scale,
                        length: item.length + 1,
                    });
                    choice = choice + 1;
                }
            } else {
                decoded.push(run);
            };
        }
        current = current + 1;
    }
    DtRuns {
        state: 0,
        decoded: decoded,
    }
}

// The answer all readings give, or one the database decides where they differ. A caller that sees
// only whether the input fails, as a soft error, takes readings that all fail as one answer
// whatever their SQLSTATEs.
fn dt_agree(left: DtOutcome, right: DtOutcome, first: bool, failure_only: bool) -> DtOutcome {
    if first || dt_same(left, right) {
        return right;
    };
    if failure_only && left.state == 1 && right.state == 1 {
        return left;
    };
    if left.state == 3 || right.state == 3 {
        return dt_outcome_unimplemented();
    };
    dt_outcome_undecided()
}

fn dt_buffer(kind: i32) -> usize {
    if kind == 1 || kind == 2 {
        return 153;
    };
    129
}

// An input function reading a constant's text where the zone data are not linked: whatever they
// would decide, the database decides.
fn dt_read_unlinked(input: &str, kind: i32, order: i32) -> DtOutcome {
    let text = dt_parse(input, dt_buffer(kind));
    if text.error != 0 {
        return dt_error_outcome(text.error);
    };
    let zones = dt_zones_constant(dt_zones_unlinked(&text));
    let runs = dt_decode_all(&text, kind, order, &zones);
    if runs.state != 0 {
        return dt_outcome_unimplemented();
    };
    let mut agreed = dt_outcome_unimplemented();
    let mut index: usize = 0;
    while index < runs.decoded.len() {
        let decoded = runs.decoded[index];
        let mut offset = dt_outcome_undecided();
        if dt_needs_offset(kind, decoded) {
            offset = dt_offset_unlinked(decoded);
        };
        let outcome = dt_finish(kind, decoded, offset);
        agreed = dt_agree(agreed, outcome, index == 0, false);
        if agreed.state >= 2 {
            return agreed;
        };
        index = index + 1;
    }
    agreed
}

fn dt_input_flavor(input: TextValue) -> i32 {
    let mut flavor: i32 = 0;
    if let TextValue::Unknown = input {
        flavor = 1;
    };
    if let TextValue::NonNull = input {
        flavor = 1;
    };
    if let TextValue::Unimplemented = input {
        flavor = 2;
    };
    flavor
}

fn dt_outcome_flavor(outcome: DtOutcome) -> i32 {
    if outcome.state == 3 {
        return 2;
    };
    1
}

fn dt_outcome_sql_error(outcome: DtOutcome, datatype: &str, raw: &str) -> SqlError {
    if outcome.error == DT_FAILURE_FIELD_OVERFLOW {
        if outcome.zone == 1 {
            return sql_error_with_text(
                DT_STATE_FIELD_OVERFLOW,
                "date out of range: \"",
                raw,
                "\"",
            );
        };
        if outcome.zone == 2 {
            return sql_error_with_text(
                DT_STATE_FIELD_OVERFLOW,
                "timestamp out of range: \"",
                raw,
                "\"",
            );
        };
        return sql_error_with_text(
            DT_STATE_FIELD_OVERFLOW,
            "date/time field value out of range: \"",
            raw,
            "\"",
        );
    };
    if outcome.error == DT_FAILURE_INTERVAL_OVERFLOW {
        return sql_error_with_text(
            DT_STATE_INTERVAL_OVERFLOW,
            "interval field value out of range: \"",
            raw,
            "\"",
        );
    };
    if outcome.error == DT_FAILURE_TZDISP_OVERFLOW {
        return sql_error_with_text(
            DT_STATE_TZDISP_OVERFLOW,
            "time zone displacement out of range: \"",
            raw,
            "\"",
        );
    };
    if outcome.error == DT_FAILURE_BAD_TIMEZONE {
        return make_sql_error(DT_STATE_BAD_TIMEZONE);
    };
    if outcome.error == DT_FAILURE_BAD_ZONE_ABBREV {
        return make_sql_error(DT_STATE_BAD_ZONE_ABBREV);
    };
    sql_error_with_two_texts(
        DT_STATE_INVALID,
        "invalid input syntax for type ",
        datatype,
        ": \"",
        raw,
        "\"",
    )
}

fn dt_date_value(outcome: DtOutcome, raw: &str) -> DateValue {
    if outcome.state == 0 {
        return DateValue::Value(outcome.value as i32);
    };
    if outcome.state == 1 {
        return DateValue::Error(dt_outcome_sql_error(outcome, "date", raw));
    };
    date_unresolved(dt_outcome_flavor(outcome))
}

fn dt_timestamp_value(outcome: DtOutcome, raw: &str) -> TimestampValue {
    if outcome.state == 0 {
        return TimestampValue::Value(outcome.value);
    };
    if outcome.state == 1 {
        return TimestampValue::Error(dt_outcome_sql_error(outcome, "timestamp", raw));
    };
    timestamp_unresolved(dt_outcome_flavor(outcome))
}

fn dt_timestamptz_value(outcome: DtOutcome, raw: &str) -> TimestamptzValue {
    if outcome.state == 0 {
        return TimestamptzValue::Value(outcome.value);
    };
    if outcome.state == 1 {
        return TimestamptzValue::Error(dt_outcome_sql_error(outcome, "timestamp with time zone", raw));
    };
    timestamptz_unresolved(dt_outcome_flavor(outcome))
}

fn dt_time_value(outcome: DtOutcome, raw: &str) -> TimeValue {
    if outcome.state == 0 {
        return TimeValue::Value(outcome.value);
    };
    if outcome.state == 1 {
        return TimeValue::Error(dt_outcome_sql_error(outcome, "time", raw));
    };
    time_unresolved(dt_outcome_flavor(outcome))
}

fn dt_timetz_value(outcome: DtOutcome, raw: &str) -> TimetzValue {
    if outcome.state == 0 {
        return TimetzValue::Value(TimetzPayload {
            time: outcome.value,
            zone: outcome.zone,
        });
    };
    if outcome.state == 1 {
        return TimetzValue::Error(dt_outcome_sql_error(outcome, "time with time zone", raw));
    };
    timetz_unresolved(dt_outcome_flavor(outcome))
}

// The text of a constant, read where nothing of the session is known and the zone data are not
// linked.
pub fn date_from_constant_text(input: TextValue) -> DateValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return DateValue::Error(error);
    };
    if input == TextValue::Null {
        return DateValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_date_value(dt_read_unlinked(text.as_str(), 0, 0), text.as_str());
    };
    date_unresolved(flavor)
}

pub fn timestamp_from_constant_text(input: TextValue) -> TimestampValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimestampValue::Error(error);
    };
    if input == TextValue::Null {
        return TimestampValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_timestamp_value(dt_read_unlinked(text.as_str(), 1, 0), text.as_str());
    };
    timestamp_unresolved(flavor)
}

pub fn timestamptz_from_constant_text(input: TextValue) -> TimestamptzValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimestamptzValue::Error(error);
    };
    if input == TextValue::Null {
        return TimestamptzValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_timestamptz_value(dt_read_unlinked(text.as_str(), 2, 0), text.as_str());
    };
    timestamptz_unresolved(flavor)
}

pub fn time_from_constant_text(input: TextValue) -> TimeValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimeValue::Error(error);
    };
    if input == TextValue::Null {
        return TimeValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_time_value(dt_read_unlinked(text.as_str(), 3, 0), text.as_str());
    };
    time_unresolved(flavor)
}

pub fn timetz_from_constant_text(input: TextValue) -> TimetzValue {
    let flavor = dt_input_flavor(input.clone());
    if let TextValue::Error(error) = input {
        return TimetzValue::Error(error);
    };
    if input == TextValue::Null {
        return TimetzValue::Null;
    };
    if let TextValue::Value(text) = input {
        return dt_timetz_value(dt_read_unlinked(text.as_str(), 4, 0), text.as_str());
    };
    timetz_unresolved(flavor)
}

// The interval fields of struct pg_itm_in, with the code that stopped reading them.
#[derive(Clone, Copy)]
struct DtItm {
    error: i32,
    dtype: i32,
    year: i32,
    mon: i32,
    mday: i32,
    usec: i64,
}

fn dt_make_itm(error: i32, dtype: i32, year: i32, mon: i32, mday: i32, usec: i64) -> DtItm {
    DtItm {
        error: error,
        dtype: dtype,
        year: year,
        mon: mon,
        mday: mday,
        usec: usec,
    }
}

fn dt_itm_failed(itm: DtItm, error: i32) -> DtItm {
    dt_make_itm(error, itm.dtype, itm.year, itm.mon, itm.mday, itm.usec)
}

fn dt_itm_usec(itm: DtItm, usec: i64) -> DtItm {
    dt_make_itm(itm.error, itm.dtype, itm.year, itm.mon, itm.mday, usec)
}

fn dt_add_fits(left: i64, right: i64) -> bool {
    (right <= 0i64 || left <= 9223372036854775807i64 - right)
        && (right >= 0i64 || left >= (-9223372036854775807i64 - 1i64) - right)
}

// int64_multiply_add for a positive multiplier.
fn dt_multiply_add(itm: DtItm, value: i64, multiplier: i64) -> DtItm {
    if value > 9223372036854775807i64 / multiplier
        || value < (-9223372036854775807i64 - 1i64) / multiplier
    {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    let product = value * multiplier;
    if dt_add_fits(itm.usec, product) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_itm_usec(itm, itm.usec + product)
}

// AdjustFractMicroseconds: the fraction times the scale, truncated, then rounded off by the half
// microsecond left over. The product stays below ten to the eleventh.
fn dt_adjust_fract_micros(itm: DtItm, fraction: f64, scale: f64) -> DtItm {
    if fraction == 0.0f64 {
        return itm;
    };
    let scaled = fraction * scale;
    let high = (scaled / 1000000.0f64) as i32;
    let rest = scaled - (high as f64) * 1000000.0f64;
    let low = rest as i32;
    let left = rest - (low as f64);
    let mut usec = (high as i64) * 1000000i64 + (low as i64);
    if left > 0.5f64 {
        usec = usec + 1i64;
    } else if left < -0.5f64 {
        usec = usec - 1i64;
    };
    if dt_add_fits(itm.usec, usec) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_itm_usec(itm, itm.usec + usec)
}

fn dt_int_fits(value: i64) -> bool {
    value >= -2147483648i64 && value <= 2147483647i64
}

// AdjustFractDays: whole days of the fraction to the days, the rest to the microseconds.
fn dt_adjust_fract_days(itm: DtItm, fraction: f64, scale: i32) -> DtItm {
    if fraction == 0.0f64 {
        return itm;
    };
    let scaled = fraction * (scale as f64);
    let extra = scaled as i32;
    let days = (itm.mday as i64) + (extra as i64);
    if dt_int_fits(days) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_adjust_fract_micros(
        dt_make_itm(itm.error, itm.dtype, itm.year, itm.mon, days as i32, itm.usec),
        scaled - (extra as f64),
        86400000000.0f64,
    )
}

// AdjustFractYears: the fraction in months, rounded to even.
fn dt_adjust_fract_years(itm: DtItm, fraction: f64, scale: i32) -> DtItm {
    let extra = dt_rint(fraction * (scale as f64) * 12.0f64);
    let months = (itm.mon as i64) + (extra as i64);
    if dt_int_fits(months) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_make_itm(itm.error, itm.dtype, itm.year, months as i32, itm.mday, itm.usec)
}

fn dt_adjust_micros(itm: DtItm, value: i64, fraction: f64, scale: i64, float_scale: f64) -> DtItm {
    let whole = dt_multiply_add(itm, value, scale);
    if whole.error != 0 {
        return whole;
    };
    dt_adjust_fract_micros(whole, fraction, float_scale)
}

fn dt_adjust_days(itm: DtItm, value: i64, scale: i32) -> DtItm {
    if dt_int_fits(value) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    let days = value * (scale as i64);
    if dt_int_fits(days) == false || dt_int_fits((itm.mday as i64) + days) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_make_itm(itm.error, itm.dtype, itm.year, itm.mon, ((itm.mday as i64) + days) as i32, itm.usec)
}

fn dt_adjust_months(itm: DtItm, value: i64) -> DtItm {
    if dt_int_fits(value) == false || dt_int_fits((itm.mon as i64) + value) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_make_itm(itm.error, itm.dtype, itm.year, ((itm.mon as i64) + value) as i32, itm.mday, itm.usec)
}

fn dt_adjust_years(itm: DtItm, value: i64, scale: i32) -> DtItm {
    if dt_int_fits(value) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    let years = value * (scale as i64);
    if dt_int_fits(years) == false || dt_int_fits((itm.year as i64) + years) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_make_itm(itm.error, itm.dtype, ((itm.year as i64) + years) as i32, itm.mon, itm.mday, itm.usec)
}

// DecodeTimeForInterval: the clock replaces the microseconds read so far.
fn dt_time_for_interval(text: &DtText, start: usize, end: usize, span: i32, itm: DtItm) -> DtItm {
    let clock = dt_decode_time_common(text, start, end, span);
    if clock.error != 0 {
        return dt_itm_failed(itm, clock.error);
    };
    let mut result = dt_itm_usec(itm, clock.usec as i64);
    result = dt_multiply_add(result, clock.hour, 3600000000i64);
    if result.error != 0 {
        return result;
    };
    result = dt_multiply_add(result, clock.minute as i64, 60000000i64);
    if result.error != 0 {
        return result;
    };
    dt_multiply_add(result, clock.sec as i64, 1000000i64)
}

// The unit the typmod's field range gives the rightmost number that names none.
fn dt_range_unit(span: i32) -> i32 {
    let year = dt_bit(DT_YEAR);
    let month = dt_bit(DT_MONTH);
    let day = dt_bit(DT_DAY);
    let hour = dt_bit(DT_HOUR);
    let minute = dt_bit(DT_MINUTE);
    if span == year {
        return DTK_YEAR;
    };
    if span == month || span == year + month {
        return DTK_MONTH;
    };
    if span == day {
        return DTK_DAY;
    };
    if span == hour || span == day + hour {
        return DTK_HOUR;
    };
    if span == minute || span == hour + minute || span == day + hour + minute {
        return DTK_MINUTE;
    };
    DTK_SECOND
}

// DecodeInterval, where `standard` is the sql_standard IntervalStyle.
fn dt_decode_interval(text: &DtText, span: i32, standard: bool) -> DtItm {
    let count = text.fields.len();
    let mut itm = dt_make_itm(0, DTK_DELTA, 0, 0, 0, 0i64);
    let mut force_negative = false;
    if standard && count > 0 && text.chars[text.fields[0].start] == '-' {
        force_negative = true;
        let mut scan: usize = 1;
        while scan < count {
            let lead = text.chars[text.fields[scan].start];
            if lead == '-' || lead == '+' {
                force_negative = false;
            };
            scan = scan + 1;
        }
    };
    let mut unit = DT_IGNORE;
    let mut parsing_unit = false;
    let mut is_before = false;
    let mut fmask: i32 = 0;
    let mut index = count;
    while index > 0 {
        index = index - 1;
        let field = text.fields[index];
        let start = field.start;
        let end = field.end;
        let mut tmask: i32 = 0;
        let mut counted = true;
        let mut number = false;
        if field.kind == DTK_TIME {
            let read = dt_time_for_interval(text, start, end, span, itm);
            if read.error != 0 {
                return read;
            };
            itm = read;
            if force_negative && itm.usec > 0i64 {
                itm = dt_itm_usec(itm, 0i64 - itm.usec);
            };
            tmask = DT_TIME_MASK;
            unit = DTK_DAY;
            parsing_unit = false;
        } else if field.kind == DTK_TZ {
            let mut clock = false;
            if dt_find(text, start + 1, end, ':') < end {
                let read = dt_time_for_interval(text, start + 1, end, span, itm);
                if read.error == 0 {
                    clock = true;
                    itm = read;
                    if text.chars[start] == '-' {
                        if itm.usec == -9223372036854775807i64 - 1i64 {
                            return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
                        };
                        itm = dt_itm_usec(itm, 0i64 - itm.usec);
                    };
                    if force_negative && itm.usec > 0i64 {
                        itm = dt_itm_usec(itm, 0i64 - itm.usec);
                    };
                    tmask = DT_TIME_MASK;
                    unit = DTK_DAY;
                    parsing_unit = false;
                };
            };
            number = clock == false;
        } else if field.kind == DTK_DATE || field.kind == DTK_NUMBER {
            number = true;
        } else if field.kind == DTK_STRING || field.kind == DTK_SPECIAL {
            if parsing_unit {
                return dt_itm_failed(itm, DTERR_BAD_FORMAT);
            };
            let token = dt_field_string(text, start, end);
            let mut word = dt_decode_units(token.as_str());
            if word.kind == DT_UNKNOWN_FIELD {
                word = dt_decode_special(token.as_str());
            };
            if word.kind == DT_IGNORE {
                unit = DT_IGNORE;
                counted = false;
            } else if word.kind == DT_UNITS {
                unit = word.value;
                parsing_unit = true;
            } else if word.kind == DT_AGO {
                if index != count - 1 {
                    return dt_itm_failed(itm, DTERR_BAD_FORMAT);
                };
                is_before = true;
                unit = word.value;
            } else if word.kind == DT_RESERV {
                unit = DT_RESERV;
                tmask = DT_DATE_MASK + DT_TIME_MASK;
                if (word.value != DTK_LATE && word.value != DTK_EARLY) || index != count - 1 {
                    return dt_itm_failed(itm, DTERR_BAD_FORMAT);
                };
                itm = dt_make_itm(itm.error, word.value, itm.year, itm.mon, itm.mday, itm.usec);
            } else {
                return dt_itm_failed(itm, DTERR_BAD_FORMAT);
            };
        } else {
            return dt_itm_failed(itm, DTERR_BAD_FORMAT);
        };
        if number {
            if unit == DT_IGNORE {
                unit = dt_range_unit(span);
            };
            let read = dt_strtol(text, start, end, true);
            if read.overflow {
                return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
            };
            let mut value = read.value;
            let mut fraction = 0.0f64;
            let negative = text.chars[start] == '-';
            if read.next < end && text.chars[read.next] == '-' {
                let months = dt_strtol(text, read.next + 1, end, false);
                if months.overflow || months.value < 0i64 || months.value >= 12i64 {
                    return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
                };
                if months.next != end {
                    return dt_itm_failed(itm, DTERR_BAD_FORMAT);
                };
                unit = DTK_MONTH;
                let mut extra = months.value;
                if negative {
                    extra = 0i64 - extra;
                };
                if value > 9223372036854775807i64 / 12i64
                    || value < (-9223372036854775807i64 - 1i64) / 12i64
                {
                    return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
                };
                value = value * 12i64;
                if dt_add_fits(value, extra) == false {
                    return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
                };
                value = value + extra;
            } else if read.next < end && text.chars[read.next] == '.' {
                let error = dt_fraction_error(text, read.next, end);
                if error != 0 {
                    return dt_itm_failed(itm, error);
                };
                fraction = dt_fraction_value(text, read.next, end);
                if negative {
                    fraction = 0.0f64 - fraction;
                };
            } else if read.next != end {
                return dt_itm_failed(itm, DTERR_BAD_FORMAT);
            };
            if force_negative {
                if value > 0i64 {
                    value = 0i64 - value;
                };
                if fraction > 0.0f64 {
                    fraction = 0.0f64 - fraction;
                };
            };
            if unit == DTK_MICROSEC {
                itm = dt_adjust_micros(itm, value, fraction, 1i64, 1.0f64);
                tmask = dt_bit(DT_MICROSECOND);
            } else if unit == DTK_MILLISEC {
                itm = dt_adjust_micros(itm, value, fraction, 1000i64, 1000.0f64);
                tmask = dt_bit(DT_MILLISECOND);
            } else if unit == DTK_SECOND {
                itm = dt_adjust_micros(itm, value, fraction, 1000000i64, 1000000.0f64);
                if fraction == 0.0f64 {
                    tmask = dt_bit(DT_SECOND);
                } else {
                    tmask = DT_ALL_SECONDS_MASK;
                };
            } else if unit == DTK_MINUTE {
                itm = dt_adjust_micros(itm, value, fraction, 60000000i64, 60000000.0f64);
                tmask = dt_bit(DT_MINUTE);
            } else if unit == DTK_HOUR {
                itm = dt_adjust_micros(itm, value, fraction, 3600000000i64, 3600000000.0f64);
                tmask = dt_bit(DT_HOUR);
                unit = DTK_DAY;
            } else if unit == DTK_DAY {
                itm = dt_adjust_days(itm, value, 1);
                if itm.error == 0 {
                    itm = dt_adjust_fract_micros(itm, fraction, 86400000000.0f64);
                };
                tmask = dt_bit(DT_DAY);
            } else if unit == DTK_WEEK {
                itm = dt_adjust_days(itm, value, 7);
                if itm.error == 0 {
                    itm = dt_adjust_fract_days(itm, fraction, 7);
                };
                tmask = dt_bit(DT_WEEK);
            } else if unit == DTK_MONTH {
                itm = dt_adjust_months(itm, value);
                if itm.error == 0 {
                    itm = dt_adjust_fract_days(itm, fraction, 30);
                };
                tmask = dt_bit(DT_MONTH);
            } else if unit == DTK_YEAR
                || unit == DTK_DECADE
                || unit == DTK_CENTURY
                || unit == DTK_MILLENNIUM
            {
                let mut scale: i32 = 1;
                tmask = dt_bit(DT_YEAR);
                if unit == DTK_DECADE {
                    scale = 10;
                    tmask = dt_bit(DT_DECADE);
                } else if unit == DTK_CENTURY {
                    scale = 100;
                    tmask = dt_bit(DT_CENTURY);
                } else if unit == DTK_MILLENNIUM {
                    scale = 1000;
                    tmask = dt_bit(DT_MILLENNIUM);
                };
                itm = dt_adjust_years(itm, value, scale);
                if itm.error == 0 {
                    itm = dt_adjust_fract_years(itm, fraction, scale);
                };
            } else {
                return dt_itm_failed(itm, DTERR_BAD_FORMAT);
            };
            if itm.error != 0 {
                return itm;
            };
            parsing_unit = false;
        };
        if counted {
            if dt_has(tmask, fmask) {
                return dt_itm_failed(itm, DTERR_BAD_FORMAT);
            };
            fmask = dt_or(fmask, tmask);
        };
    }
    if fmask == 0 || parsing_unit {
        return dt_itm_failed(itm, DTERR_BAD_FORMAT);
    };
    if is_before {
        if itm.usec == -9223372036854775807i64 - 1i64
            || itm.mday == -2147483647 - 1
            || itm.mon == -2147483647 - 1
            || itm.year == -2147483647 - 1
        {
            return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
        };
        itm = dt_make_itm(
            itm.error,
            itm.dtype,
            0 - itm.year,
            0 - itm.mon,
            0 - itm.mday,
            0i64 - itm.usec,
        );
    };
    itm
}

fn dt_hex_digit(value: char) -> i32 {
    let code = value.to_ascii_lowercase() as i32;
    if code >= 48 && code <= 57 {
        return code - 48;
    };
    if code >= 97 && code <= 102 {
        return code - 87;
    };
    -1
}

fn dt_word_at(text: &DtText, start: usize, word: &str) -> bool {
    let letters: Vec<char> = word.chars().collect();
    let mut index: usize = 0;
    while index < letters.len() {
        if start + index >= text.chars.len()
            || text.chars[start + index].to_ascii_lowercase() != letters[index]
        {
            return false;
        };
        index = index + 1;
    }
    true
}

// What strtod reads at the start of text: `form` 0 a decimal number, 1 a hexadecimal one,
// 2 an infinity, 3 a NaN, -1 nothing.
#[derive(Clone, Copy)]
struct DtScan {
    form: i32,
    next: usize,
}

fn dt_strtod_scan(text: &DtText, start: usize) -> DtScan {
    let length = text.chars.len();
    let mut index = start;
    if index < length && (text.chars[index] == '+' || text.chars[index] == '-') {
        index = index + 1;
    };
    if dt_word_at(text, index, "infinity") {
        return DtScan {
            form: 2,
            next: index + 8,
        };
    };
    if dt_word_at(text, index, "inf") {
        return DtScan {
            form: 2,
            next: index + 3,
        };
    };
    if dt_word_at(text, index, "nan") {
        let mut next = index + 3;
        if next < length && text.chars[next] == '(' {
            let mut close = next + 1;
            while close < length && (dt_alnum(text.chars[close]) || text.chars[close] == '_') {
                close = close + 1;
            }
            if close < length && text.chars[close] == ')' {
                next = close + 1;
            };
        };
        return DtScan {
            form: 3,
            next: next,
        };
    };
    if index + 1 < length
        && text.chars[index] == '0'
        && (text.chars[index + 1] == 'x' || text.chars[index + 1] == 'X')
    {
        let mut cursor = index + 2;
        let mut digits = false;
        while cursor < length && dt_hex_digit(text.chars[cursor]) >= 0 {
            digits = true;
            cursor = cursor + 1;
        }
        if cursor < length && text.chars[cursor] == '.' {
            cursor = cursor + 1;
            while cursor < length && dt_hex_digit(text.chars[cursor]) >= 0 {
                digits = true;
                cursor = cursor + 1;
            }
        };
        if digits {
            if cursor < length && (text.chars[cursor] == 'p' || text.chars[cursor] == 'P') {
                let mut exponent = cursor + 1;
                if exponent < length && (text.chars[exponent] == '+' || text.chars[exponent] == '-') {
                    exponent = exponent + 1;
                };
                if exponent < length && dt_digit(text.chars[exponent]) {
                    while exponent < length && dt_digit(text.chars[exponent]) {
                        exponent = exponent + 1;
                    }
                    cursor = exponent;
                };
            };
            return DtScan {
                form: 1,
                next: cursor,
            };
        };
    };
    let mut cursor = index;
    let mut digits = false;
    while cursor < length && dt_digit(text.chars[cursor]) {
        digits = true;
        cursor = cursor + 1;
    }
    if cursor < length && text.chars[cursor] == '.' {
        let point = cursor;
        cursor = cursor + 1;
        while cursor < length && dt_digit(text.chars[cursor]) {
            digits = true;
            cursor = cursor + 1;
        }
        if digits == false {
            cursor = point;
        };
    };
    if digits == false {
        return DtScan {
            form: -1,
            next: start,
        };
    };
    if cursor < length && (text.chars[cursor] == 'e' || text.chars[cursor] == 'E') {
        let mut exponent = cursor + 1;
        if exponent < length && (text.chars[exponent] == '+' || text.chars[exponent] == '-') {
            exponent = exponent + 1;
        };
        if exponent < length && dt_digit(text.chars[exponent]) {
            while exponent < length && dt_digit(text.chars[exponent]) {
                exponent = exponent + 1;
            }
            cursor = exponent;
        };
    };
    DtScan {
        form: 0,
        next: cursor,
    }
}

// The value strtod gives for what it read; a hexadecimal mantissa of more digits than a double
// holds exactly is not computed (NaN).
fn dt_strtod_value(text: &DtText, start: usize, scan: DtScan) -> f64 {
    let negative = text.chars[start] == '-';
    let mut value = 0.0f64;
    if scan.form == 2 {
        value = 1.0f64 / 0.0f64;
    } else if scan.form == 3 {
        return 0.0f64 / 0.0f64;
    } else if scan.form == 0 {
        let mut decimal = String::new();
        let mut index = start;
        if text.chars[index] == '+' || text.chars[index] == '-' {
            index = index + 1;
        };
        while index < scan.next {
            decimal.push(text.chars[index]);
            index = index + 1;
        }
        value = decimal.as_str().parse::<f64>().unwrap_or(0.0f64);
    } else {
        let mut index = start;
        if text.chars[index] == '+' || text.chars[index] == '-' {
            index = index + 1;
        };
        index = index + 2;
        let mut significant: i32 = 0;
        let mut shift: i32 = 0;
        let mut point = false;
        while index < scan.next && (dt_hex_digit(text.chars[index]) >= 0 || text.chars[index] == '.') {
            if text.chars[index] == '.' {
                point = true;
            } else {
                let digit = dt_hex_digit(text.chars[index]);
                if significant > 0 || digit != 0 {
                    significant = significant + 1;
                };
                if significant > 13 {
                    return 0.0f64 / 0.0f64;
                };
                value = value * 16.0f64 + (digit as f64);
                if point {
                    shift = shift - 4;
                };
            };
            index = index + 1;
        }
        if index < scan.next {
            index = index + 1;
            let mut minus = false;
            if text.chars[index] == '+' || text.chars[index] == '-' {
                minus = text.chars[index] == '-';
                index = index + 1;
            };
            let mut exponent: i32 = 0;
            while index < scan.next {
                if exponent < 100000 {
                    exponent = exponent * 10 + dt_digit_value(text.chars[index]);
                };
                index = index + 1;
            }
            if minus {
                exponent = 0 - exponent;
            };
            shift = shift + exponent;
        };
        while shift > 0 && value < 1.0f64 / 0.0f64 {
            value = value * 2.0f64;
            shift = shift - 1;
        }
        while shift < 0 && value > 0.0f64 {
            value = value / 2.0f64;
            shift = shift + 1;
        }
    };
    if negative {
        return 0.0f64 - value;
    };
    value
}

// Whether the digits strtod read are all zero, as a zero it gives then is no underflow.
fn dt_strtod_zero(text: &DtText, start: usize, scan: DtScan) -> bool {
    let mut index = start;
    if text.chars[index] == '+' || text.chars[index] == '-' {
        index = index + 1;
    };
    if scan.form == 1 {
        index = index + 2;
    };
    while index < scan.next {
        let current = text.chars[index];
        if current == 'e' || current == 'E' || current == 'p' || current == 'P' {
            return true;
        };
        if current != '.' && current != '0' {
            return false;
        };
        index = index + 1;
    }
    true
}

// ParseISO8601Number: what strtod reads, truncated toward zero, its fraction recomputed from the
// same text by dt_iso_fraction.
#[derive(Clone, Copy)]
struct DtIsoNumber {
    error: i32,
    next: usize,
    whole: i64,
}

fn dt_read_iso_number(text: &DtText, start: usize) -> DtIsoNumber {
    if start >= text.chars.len()
        || (dt_digit(text.chars[start]) == false && text.chars[start] != '-' && text.chars[start] != '.')
    {
        return DtIsoNumber {
            error: DTERR_BAD_FORMAT,
            next: start,
            whole: 0i64,
        };
    };
    let scan = dt_strtod_scan(text, start);
    if scan.form < 0 {
        return DtIsoNumber {
            error: DTERR_BAD_FORMAT,
            next: start,
            whole: 0i64,
        };
    };
    let value = dt_strtod_value(text, start, scan);
    if scan.form == 1 && value != value {
        return DtIsoNumber {
            error: DT_UNIMPLEMENTED,
            next: start,
            whole: 0i64,
        };
    };
    let infinity = 1.0f64 / 0.0f64;
    let magnitude = value.abs();
    // strtod reports ERANGE where a finite number has no finite double, or a nonzero one rounds
    // to zero; below the normal doubles C libraries differ.
    if scan.form <= 1 {
        if magnitude == infinity || (magnitude == 0.0f64 && dt_strtod_zero(text, start, scan) == false) {
            return DtIsoNumber {
                error: DTERR_BAD_FORMAT,
                next: start,
                whole: 0i64,
            };
        };
        if magnitude > 0.0f64 && magnitude < 2.2250738585072014e-308f64 {
            return DtIsoNumber {
                error: DT_UNDECIDED,
                next: start,
                whole: 0i64,
            };
        };
    };
    if value != value || value < -1.0e15f64 || value > 1.0e15f64 {
        return DtIsoNumber {
            error: DTERR_FIELD_OVERFLOW,
            next: scan.next,
            whole: 0i64,
        };
    };
    let high = (value / 1000000.0f64) as i32;
    let rest = value - (high as f64) * 1000000.0f64;
    DtIsoNumber {
        error: 0,
        next: scan.next,
        whole: (high as i64) * 1000000i64 + ((rest as i32) as i64),
    }
}

fn dt_iso_fraction(text: &DtText, start: usize) -> f64 {
    let scan = dt_strtod_scan(text, start);
    let value = dt_strtod_value(text, start, scan);
    let high = (value / 1000000.0f64) as i32;
    let rest = value - (high as f64) * 1000000.0f64;
    let low = rest as i32;
    rest - (low as f64)
}

fn dt_iso_width(text: &DtText, start: usize) -> i32 {
    let mut index = start;
    if index < text.chars.len() && text.chars[index] == '-' {
        index = index + 1;
    };
    let mut width: i32 = 0;
    while index < text.chars.len() && dt_digit(text.chars[index]) {
        width = width + 1;
        index = index + 1;
    }
    width
}

fn dt_iso_char(text: &DtText, index: usize) -> char {
    if index < text.chars.len() {
        return text.chars[index];
    };
    '\0'
}

// DecodeISO8601Interval, over the input itself.
fn dt_decode_iso_interval(text: &DtText) -> DtItm {
    let mut itm = dt_make_itm(0, DTK_DELTA, 0, 0, 0, 0i64);
    let length = text.chars.len();
    if length < 2 || text.chars[0] != 'P' {
        return dt_itm_failed(itm, DTERR_BAD_FORMAT);
    };
    let mut position: usize = 1;
    let mut datepart = true;
    let mut havefield = false;
    while position < length {
        if text.chars[position] == 'T' {
            datepart = false;
            havefield = false;
            position = position + 1;
        } else {
            let fieldstart = position;
            let number = dt_read_iso_number(text, position);
            if number.error != 0 {
                return dt_itm_failed(itm, number.error);
            };
            let mut value = number.whole;
            let mut fraction = dt_iso_fraction(text, position);
            position = number.next;
            let unit = dt_iso_char(text, position);
            position = position + 1;
            let mut simple = false;
            if datepart {
                if unit == 'Y' {
                    itm = dt_adjust_years(itm, value, 1);
                    if itm.error == 0 {
                        itm = dt_adjust_fract_years(itm, fraction, 1);
                    };
                    simple = true;
                } else if unit == 'M' {
                    itm = dt_adjust_months(itm, value);
                    if itm.error == 0 {
                        itm = dt_adjust_fract_days(itm, fraction, 30);
                    };
                    simple = true;
                } else if unit == 'W' {
                    itm = dt_adjust_days(itm, value, 7);
                    if itm.error == 0 {
                        itm = dt_adjust_fract_days(itm, fraction, 7);
                    };
                    simple = true;
                } else if unit == 'D' {
                    itm = dt_adjust_days(itm, value, 1);
                    if itm.error == 0 {
                        itm = dt_adjust_fract_micros(itm, fraction, 86400000000.0f64);
                    };
                    simple = true;
                } else if (unit == 'T' || unit == '\0')
                    && dt_iso_width(text, fieldstart) == 8
                    && havefield == false
                {
                    itm = dt_adjust_years(itm, value / 10000i64, 1);
                    if itm.error == 0 {
                        itm = dt_adjust_months(itm, (value / 100i64) % 100i64);
                    };
                    if itm.error == 0 {
                        itm = dt_adjust_days(itm, value % 100i64, 1);
                    };
                    if itm.error == 0 {
                        itm = dt_adjust_fract_micros(itm, fraction, 86400000000.0f64);
                    };
                    if itm.error != 0 {
                        return itm;
                    };
                    if unit == '\0' {
                        return itm;
                    };
                    datepart = false;
                    havefield = false;
                } else if unit == 'T' || unit == '\0' || unit == '-' {
                    if havefield {
                        return dt_itm_failed(itm, DTERR_BAD_FORMAT);
                    };
                    itm = dt_adjust_years(itm, value, 1);
                    if itm.error == 0 {
                        itm = dt_adjust_fract_years(itm, fraction, 1);
                    };
                    if itm.error != 0 {
                        return itm;
                    };
                    if unit == '\0' {
                        return itm;
                    };
                    if unit == 'T' {
                        datepart = false;
                        havefield = false;
                    } else {
                        let months = dt_read_iso_number(text, position);
                        if months.error != 0 {
                            return dt_itm_failed(itm, months.error);
                        };
                        value = months.whole;
                        fraction = dt_iso_fraction(text, position);
                        position = months.next;
                        itm = dt_adjust_months(itm, value);
                        if itm.error == 0 {
                            itm = dt_adjust_fract_days(itm, fraction, 30);
                        };
                        if itm.error != 0 {
                            return itm;
                        };
                        if position >= length {
                            return itm;
                        };
                        if text.chars[position] == 'T' {
                            datepart = false;
                            havefield = false;
                        } else {
                            if text.chars[position] != '-' {
                                return dt_itm_failed(itm, DTERR_BAD_FORMAT);
                            };
                            position = position + 1;
                            let days = dt_read_iso_number(text, position);
                            if days.error != 0 {
                                return dt_itm_failed(itm, days.error);
                            };
                            value = days.whole;
                            fraction = dt_iso_fraction(text, position);
                            position = days.next;
                            itm = dt_adjust_days(itm, value, 1);
                            if itm.error == 0 {
                                itm = dt_adjust_fract_micros(itm, fraction, 86400000000.0f64);
                            };
                            if itm.error != 0 {
                                return itm;
                            };
                            if position >= length {
                                return itm;
                            };
                            if text.chars[position] != 'T' {
                                return dt_itm_failed(itm, DTERR_BAD_FORMAT);
                            };
                            datepart = false;
                            havefield = false;
                        };
                    };
                } else {
                    return dt_itm_failed(itm, DTERR_BAD_FORMAT);
                };
            } else if unit == 'H' {
                itm = dt_adjust_micros(itm, value, fraction, 3600000000i64, 3600000000.0f64);
                simple = true;
            } else if unit == 'M' {
                itm = dt_adjust_micros(itm, value, fraction, 60000000i64, 60000000.0f64);
                simple = true;
            } else if unit == 'S' {
                itm = dt_adjust_micros(itm, value, fraction, 1000000i64, 1000000.0f64);
                simple = true;
            } else if unit == '\0' && dt_iso_width(text, fieldstart) == 6 && havefield == false {
                itm = dt_adjust_micros(itm, value / 10000i64, 0.0f64, 3600000000i64, 3600000000.0f64);
                if itm.error == 0 {
                    itm = dt_adjust_micros(
                        itm,
                        (value / 100i64) % 100i64,
                        0.0f64,
                        60000000i64,
                        60000000.0f64,
                    );
                };
                if itm.error == 0 {
                    itm = dt_adjust_micros(itm, value % 100i64, 0.0f64, 1000000i64, 1000000.0f64);
                };
                if itm.error == 0 {
                    itm = dt_adjust_fract_micros(itm, fraction, 1.0f64);
                };
                return itm;
            } else if unit == '\0' || unit == ':' {
                if havefield {
                    return dt_itm_failed(itm, DTERR_BAD_FORMAT);
                };
                itm = dt_adjust_micros(itm, value, fraction, 3600000000i64, 3600000000.0f64);
                if itm.error != 0 || unit == '\0' {
                    return itm;
                };
                let minutes = dt_read_iso_number(text, position);
                if minutes.error != 0 {
                    return dt_itm_failed(itm, minutes.error);
                };
                fraction = dt_iso_fraction(text, position);
                position = minutes.next;
                itm = dt_adjust_micros(itm, minutes.whole, fraction, 60000000i64, 60000000.0f64);
                if itm.error != 0 || position >= length {
                    return itm;
                };
                if text.chars[position] != ':' {
                    return dt_itm_failed(itm, DTERR_BAD_FORMAT);
                };
                position = position + 1;
                let seconds = dt_read_iso_number(text, position);
                if seconds.error != 0 {
                    return dt_itm_failed(itm, seconds.error);
                };
                fraction = dt_iso_fraction(text, position);
                position = seconds.next;
                itm = dt_adjust_micros(itm, seconds.whole, fraction, 1000000i64, 1000000.0f64);
                if itm.error != 0 || position >= length {
                    return itm;
                };
                return dt_itm_failed(itm, DTERR_BAD_FORMAT);
            } else {
                return dt_itm_failed(itm, DTERR_BAD_FORMAT);
            };
            if itm.error != 0 {
                return itm;
            };
            if simple {
                havefield = true;
            };
        };
    }
    itm
}

fn dt_interval_outcome(itm: DtItm, raw: &str) -> IntervalValue {
    if itm.error == DT_UNDECIDED {
        return interval_unresolved(1);
    };
    if itm.error == DT_UNIMPLEMENTED {
        return interval_unresolved(2);
    };
    if itm.error != 0 {
        let mut error = itm.error;
        if error == DTERR_FIELD_OVERFLOW {
            error = DTERR_INTERVAL_OVERFLOW;
        };
        let failed = dt_error_outcome(error);
        return IntervalValue::Error(dt_outcome_sql_error(failed, "interval", raw));
    };
    if itm.dtype == DTK_LATE {
        return make_interval_value(2147483647, 2147483647, 9223372036854775807i64);
    };
    if itm.dtype == DTK_EARLY {
        return make_interval_value(-2147483647 - 1, -2147483647 - 1, -9223372036854775807i64 - 1i64);
    };
    let months = (itm.year as i64) * 12i64 + (itm.mon as i64);
    if dt_int_fits(months) == false {
        return IntervalValue::Error(make_sql_error_message(DT_STATE_FIELD_OVERFLOW, "interval out of range"));
    };
    make_interval_value(months as i32, itm.mday, itm.usec)
}

// interval_in without its typmod's rounding: the fields read, then ISO 8601 where they are not
// understood.
fn dt_interval_read(input: &str, span: i32, standard: bool) -> IntervalValue {
    let text = dt_parse(input, 256);
    let mut itm = dt_make_itm(text.error, DTK_DELTA, 0, 0, 0, 0i64);
    if text.error == 0 {
        itm = dt_decode_interval(&text, span, standard);
    };
    if itm.error == DTERR_BAD_FORMAT {
        let none: Vec<DtField> = Vec::new();
        let raw = DtText {
            chars: input.chars().collect(),
            fields: none,
            error: 0,
        };
        itm = dt_decode_iso_interval(&raw);
    };
    dt_interval_outcome(itm, input)
}

// The IntervalStyle code is 3 for sql_standard, 1, 2 or 4 for the others and 0 when not known.
pub fn interval_from_text_fields_context(
    input: TextValue,
    fields: Int4Value,
    style: i32,
) -> IntervalValue {
    let mut flavor = dt_input_flavor(input.clone());
    if let Int4Value::Unknown = fields {
        if flavor < 1 {
            flavor = 1;
        };
    };
    if let Int4Value::Unimplemented = fields {
        flavor = 2;
    };
    if let TextValue::Error(error) = input {
        return IntervalValue::Error(error);
    };
    if let Int4Value::Error(error) = fields {
        return IntervalValue::Error(error);
    };
    if flavor > 0 {
        return interval_unresolved(flavor);
    };
    if input == TextValue::Null || fields == Int4Value::Null {
        return IntervalValue::Null;
    };
    let mut span: i32 = DT_FULL_RANGE;
    if let Int4Value::Value(value) = fields {
        span = value;
    };
    if let TextValue::Value(text) = input {
        if style == 3 {
            return dt_interval_read(text.as_str(), span, true);
        };
        if style == 1 || style == 2 || style == 4 {
            return dt_interval_read(text.as_str(), span, false);
        };
        let ordinary = dt_interval_read(text.as_str(), span, false);
        let standard = dt_interval_read(text.as_str(), span, true);
        return interval_input_agreement(ordinary, standard);
    };
    interval_unresolved(2)
}

pub fn interval_from_text_fields(input: TextValue, fields: Int4Value) -> IntervalValue {
    interval_from_text_fields_context(input, fields, 0)
}

pub fn interval_from_text_context(input: TextValue, style: i32) -> IntervalValue {
    interval_from_text_fields_context(input, make_int4_value(DT_FULL_RANGE), style)
}

pub fn interval_from_text(input: TextValue) -> IntervalValue {
    interval_from_text_fields(input, make_int4_value(DT_FULL_RANGE))
}

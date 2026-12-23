// An interval in ISO 8601 text: a duration as interval input reads it whatever the IntervalStyle, and
// as interval output writes it under the iso_8601 style.

fn iso_hex_digit(value: char) -> i32 {
    let code = value.to_ascii_lowercase() as i32;
    if code >= 48 && code <= 57 {
        return code - 48;
    };
    if code >= 97 && code <= 102 {
        return code - 87;
    };
    -1
}

fn iso_word_at(text: &IsoText, start: usize, word: &str) -> bool {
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
struct IsoScan {
    form: i32,
    next: usize,
}

fn iso_strtod_scan(text: &IsoText, start: usize) -> IsoScan {
    let length = text.chars.len();
    let mut index = start;
    if index < length && (text.chars[index] == '+' || text.chars[index] == '-') {
        index = index + 1;
    };
    if iso_word_at(text, index, "infinity") {
        return IsoScan {
            form: 2,
            next: index + 8,
        };
    };
    if iso_word_at(text, index, "inf") {
        return IsoScan {
            form: 2,
            next: index + 3,
        };
    };
    if iso_word_at(text, index, "nan") {
        return IsoScan {
            form: 3,
            next: index + 3,
        };
    };
    if index + 1 < length
        && text.chars[index] == '0'
        && (text.chars[index + 1] == 'x' || text.chars[index + 1] == 'X')
    {
        let mut cursor = index + 2;
        let mut digits = false;
        while cursor < length && iso_hex_digit(text.chars[cursor]) >= 0 {
            digits = true;
            cursor = cursor + 1;
        }
        if cursor < length && text.chars[cursor] == '.' {
            cursor = cursor + 1;
            while cursor < length && iso_hex_digit(text.chars[cursor]) >= 0 {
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
                if iso_digit(text, exponent) >= 0 {
                    while iso_digit(text, exponent) >= 0 {
                        exponent = exponent + 1;
                    }
                    cursor = exponent;
                };
            };
            return IsoScan {
                form: 1,
                next: cursor,
            };
        };
    };
    let mut cursor = index;
    let mut digits = false;
    while iso_digit(text, cursor) >= 0 {
        digits = true;
        cursor = cursor + 1;
    }
    if cursor < length && text.chars[cursor] == '.' {
        let point = cursor;
        cursor = cursor + 1;
        while iso_digit(text, cursor) >= 0 {
            digits = true;
            cursor = cursor + 1;
        }
        if digits == false {
            cursor = point;
        };
    };
    if digits == false {
        return IsoScan {
            form: -1,
            next: start,
        };
    };
    if cursor < length && (text.chars[cursor] == 'e' || text.chars[cursor] == 'E') {
        let mut exponent = cursor + 1;
        if exponent < length && (text.chars[exponent] == '+' || text.chars[exponent] == '-') {
            exponent = exponent + 1;
        };
        if iso_digit(text, exponent) >= 0 {
            while iso_digit(text, exponent) >= 0 {
                exponent = exponent + 1;
            }
            cursor = exponent;
        };
    };
    IsoScan {
        form: 0,
        next: cursor,
    }
}

// The value strtod gives for what it read. A hexadecimal mantissa of more bits than a double holds is
// rounded to the nearest, and halfway to the even one.
fn iso_strtod_value(text: &IsoText, start: usize, scan: IsoScan) -> f64 {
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
        let mut mantissa: i64 = 0i64;
        let mut inexact = false;
        let mut shift: i32 = 0;
        let mut point = false;
        while index < scan.next && (iso_hex_digit(text.chars[index]) >= 0 || text.chars[index] == '.') {
            if text.chars[index] == '.' {
                point = true;
            } else {
                let digit = iso_hex_digit(text.chars[index]);
                if significant > 0 || digit != 0 {
                    significant = significant + 1;
                };
                if significant > 15 {
                    inexact = inexact || digit != 0;
                    shift = shift + 4;
                } else {
                    mantissa = mantissa * 16i64 + (digit as i64);
                };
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
                    exponent = exponent * 10 + iso_digit(text, index);
                };
                index = index + 1;
            }
            if minus {
                exponent = 0 - exponent;
            };
            shift = shift + exponent;
        };
        while mantissa >= 18014398509481984i64 {
            inexact = inexact || mantissa % 2i64 == 1i64;
            mantissa = mantissa / 2i64;
            shift = shift + 1;
        }
        if mantissa >= 9007199254740992i64 {
            let half = mantissa % 2i64 == 1i64;
            mantissa = mantissa / 2i64;
            shift = shift + 1;
            if half && (inexact || mantissa % 2i64 == 1i64) {
                mantissa = mantissa + 1i64;
            };
        };
        value = ((mantissa / 134217728i64) as i32) as f64 * 134217728.0f64
            + ((mantissa % 134217728i64) as i32) as f64;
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
fn iso_strtod_zero(text: &IsoText, start: usize, scan: IsoScan) -> bool {
    let mut index = start;
    if text.chars[index] == '+' || text.chars[index] == '-' {
        index = index + 1;
    };
    if scan.form == 1 {
        index = index + 2;
    };
    while index < scan.next {
        let current = text.chars[index];
        if (scan.form == 0 && (current == 'e' || current == 'E')) || current == 'p' || current == 'P' {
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
// same text by iso_interval_fraction.
#[derive(Clone, Copy)]
struct IsoIntervalNumber {
    error: i32,
    next: usize,
    whole: i64,
}

fn iso_read_interval_number(text: &IsoText, start: usize) -> IsoIntervalNumber {
    if start >= text.chars.len()
        || (iso_digit(text, start) < 0 && text.chars[start] != '-' && text.chars[start] != '.')
    {
        return IsoIntervalNumber {
            error: DTERR_BAD_FORMAT,
            next: start,
            whole: 0i64,
        };
    };
    let scan = iso_strtod_scan(text, start);
    if scan.form < 0 {
        return IsoIntervalNumber {
            error: DTERR_BAD_FORMAT,
            next: start,
            whole: 0i64,
        };
    };
    let value = iso_strtod_value(text, start, scan);
    let infinity = 1.0f64 / 0.0f64;
    let magnitude = value.abs();
    // strtod reports ERANGE where a finite number has no finite double, or a nonzero one rounds
    // to zero; below the normal doubles C libraries differ.
    if scan.form <= 1 {
        if magnitude == infinity || (magnitude == 0.0f64 && iso_strtod_zero(text, start, scan) == false) {
            return IsoIntervalNumber {
                error: DTERR_BAD_FORMAT,
                next: start,
                whole: 0i64,
            };
        };
        if magnitude > 0.0f64 && magnitude < 2.2250738585072014e-308f64 {
            return IsoIntervalNumber {
                error: DT_UNDECIDED,
                next: start,
                whole: 0i64,
            };
        };
    };
    if value != value || value < -1.0e15f64 || value > 1.0e15f64 {
        return IsoIntervalNumber {
            error: DTERR_FIELD_OVERFLOW,
            next: scan.next,
            whole: 0i64,
        };
    };
    let high = (value / 1000000.0f64) as i32;
    let rest = value - (high as f64) * 1000000.0f64;
    IsoIntervalNumber {
        error: 0,
        next: scan.next,
        whole: (high as i64) * 1000000i64 + ((rest as i32) as i64),
    }
}

fn iso_interval_fraction(text: &IsoText, start: usize) -> f64 {
    let scan = iso_strtod_scan(text, start);
    let value = iso_strtod_value(text, start, scan);
    let high = (value / 1000000.0f64) as i32;
    let rest = value - (high as f64) * 1000000.0f64;
    let low = rest as i32;
    rest - (low as f64)
}

fn iso_interval_width(text: &IsoText, start: usize) -> i32 {
    let mut index = start;
    if index < text.chars.len() && text.chars[index] == '-' {
        index = index + 1;
    };
    let mut width: i32 = 0;
    while iso_digit(text, index) >= 0 {
        width = width + 1;
        index = index + 1;
    }
    width
}

fn iso_char(text: &IsoText, index: usize) -> char {
    if index < text.chars.len() {
        return text.chars[index];
    };
    '\0'
}

// DecodeISO8601Interval: a duration beginning with P, each field with a sign and a fraction of its own.
fn iso_read_interval(text: &IsoText) -> DtItm {
    let mut itm = dt_itm_empty(0);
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
            let number = iso_read_interval_number(text, position);
            if number.error != 0 {
                return dt_itm_failed(itm, number.error);
            };
            let mut value = number.whole;
            let mut fraction = iso_interval_fraction(text, position);
            position = number.next;
            let unit = iso_char(text, position);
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
                    && iso_interval_width(text, fieldstart) == 8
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
                        let months = iso_read_interval_number(text, position);
                        if months.error != 0 {
                            return dt_itm_failed(itm, months.error);
                        };
                        value = months.whole;
                        fraction = iso_interval_fraction(text, position);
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
                            let days = iso_read_interval_number(text, position);
                            if days.error != 0 {
                                return dt_itm_failed(itm, days.error);
                            };
                            value = days.whole;
                            fraction = iso_interval_fraction(text, position);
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
            } else if unit == '\0' && iso_interval_width(text, fieldstart) == 6 && havefield == false {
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
                let minutes = iso_read_interval_number(text, position);
                if minutes.error != 0 {
                    return dt_itm_failed(itm, minutes.error);
                };
                fraction = iso_interval_fraction(text, position);
                position = minutes.next;
                itm = dt_adjust_micros(itm, minutes.whole, fraction, 60000000i64, 60000000.0f64);
                if itm.error != 0 || position >= length {
                    return itm;
                };
                if text.chars[position] != ':' {
                    return dt_itm_failed(itm, DTERR_BAD_FORMAT);
                };
                position = position + 1;
                let seconds = iso_read_interval_number(text, position);
                if seconds.error != 0 {
                    return dt_itm_failed(itm, seconds.error);
                };
                fraction = iso_interval_fraction(text, position);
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

// The interval of a duration beginning with P, read as the server reads it, or of the name of an
// infinity, and of no other text. A number below the normal doubles, which some C libraries read, is
// refused as glibc and musl have the server refuse it.
pub fn interval_from_iso_text(text: &str) -> IntervalValue {
    if text == "infinity" {
        return make_interval_value(2147483647, 2147483647, 9223372036854775807i64);
    };
    if text == "-infinity" {
        return make_interval_value(-2147483647 - 1, -2147483647 - 1, -9223372036854775807i64 - 1i64);
    };
    let given = iso_characters(text);
    let mut itm = iso_read_interval(&given);
    if itm.error == DT_UNDECIDED {
        itm = dt_itm_failed(itm, DTERR_BAD_FORMAT);
    };
    dt_itm_interval(itm, text)
}

// Seconds and a fraction in microseconds, neither negative: the fraction's digits up to the last that is
// not zero, and with `padded` two digits before the point.
fn interval_seconds_text(seconds: i64, fraction: i64, padded: bool) -> String {
    let mut output = String::new();
    if padded && seconds < 10i64 {
        output.push('0');
    };
    output.push_str(text_signed_number(seconds).as_str());
    if fraction != 0i64 {
        output.push('.');
        let mut remaining = fraction;
        let mut divisor = 100000i64;
        while remaining > 0i64 {
            output.push_str(text_signed_number(remaining / divisor).as_str());
            remaining = remaining % divisor;
            divisor = divisor / 10i64;
        }
    };
    output
}

fn iso_interval_field(output: String, value: i64, unit: char) -> String {
    let mut result = output;
    if value != 0i64 {
        result.push_str(text_signed_number(value).as_str());
        result.push(unit);
    };
    result
}

// The canonical text of an interval, which is the server's under the iso_8601 style: each field with
// its own sign, those of nothing left out, and a fraction without the zeros that end it.
pub fn interval_iso_text(value: IntervalPayload) -> String {
    let special = interval_special(value);
    if special < 0 {
        return "-infinity".to_owned();
    };
    if special > 0 {
        return "infinity".to_owned();
    };
    let fields = interval_fields(value);
    let mut output = "P".to_owned();
    output = iso_interval_field(output, fields.years as i64, 'Y');
    output = iso_interval_field(output, fields.months as i64, 'M');
    output = iso_interval_field(output, fields.days as i64, 'D');
    if value.time != 0i64 {
        output.push('T');
    };
    output = iso_interval_field(output, fields.hours, 'H');
    output = iso_interval_field(output, fields.minutes as i64, 'M');
    if fields.seconds != 0 || fields.microseconds != 0 {
        let mut second = fields.seconds;
        let mut fraction = fields.microseconds;
        if value.time < 0i64 {
            output.push('-');
            second = 0 - second;
            fraction = 0 - fraction;
        };
        output.push_str(interval_seconds_text(second as i64, fraction as i64, false).as_str());
        output.push('S');
    };
    if output.as_str() == "P" {
        return "PT0S".to_owned();
    };
    output
}

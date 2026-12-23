// A calendar day in ISO 8601 extended text, its year in astronomical numbering: YYYY-MM-DD, or a
// sign and six or more year digits for a year four digits do not hold.

// A day read from text: where it ends, why it is refused, and its count of days since 2000-01-01.
// One no date reaches has a count too, since a timestamp's clock or offset can lead back to a day
// that one does: the exact count where the server computes one, else the extreme on its side.
#[derive(Clone, Copy)]
struct IsoDate {
    refusal: i32,
    end: usize,
    days: i32,
}

fn iso_date_refused(refusal: i32, end: usize) -> IsoDate {
    IsoDate {
        refusal: refusal,
        end: end,
        days: 0,
    }
}

fn iso_date_fields(year: i32, month: i32, day: i32, end: usize) -> IsoDate {
    // The calendar repeats every 400 years, so a year in range tells whether the day exists.
    let near = date_from_fields(2000 + year % 400, month, day);
    if let DateValue::Error(_) = near {
        return iso_date_refused(ISO_REFUSED_FIELD, end);
    };
    let read = date_from_fields(year, month, day);
    if let DateValue::Value(days) = read {
        return IsoDate {
            refusal: ISO_ACCEPTED,
            end: end,
            days: days,
        };
    };
    let mut far: i32 = 2147483647;
    if year < 0 {
        far = -2147483647 - 1;
        if year == -4713 && month == 11 {
            far = (temporal_julian_from_calendar(year, month, day) - 2451545i64) as i32;
        };
    };
    IsoDate {
        refusal: ISO_REFUSED_RANGE,
        end: end,
        days: far,
    }
}

// The day written at a place of the text.
fn iso_read_date(text: &IsoText, start: usize) -> IsoDate {
    let negative = iso_is(text, start, '-');
    let signed = negative || iso_is(text, start, '+');
    let mut index = start;
    if signed {
        index = index + 1;
    };
    let first = index;
    let mut year: i32 = 0;
    let mut excessive = false;
    let mut digit = iso_digit(text, index);
    while digit >= 0 {
        // The server refuses a year past an int4 as a field, and one within it as a date.
        if year > 214748364 || (year == 214748364 && digit > 7) {
            excessive = true;
        } else {
            year = year * 10 + digit;
        };
        index = index + 1;
        digit = iso_digit(text, index);
    }
    let digits = index - first;
    if (signed && digits < 6) || (signed == false && digits != 4) {
        return iso_date_refused(ISO_REFUSED_SYNTAX, start);
    };
    // Year 0 has no sign.
    if negative && year == 0 {
        return iso_date_refused(ISO_REFUSED_SYNTAX, start);
    };
    let month = iso_read_number(text, index + 1, 2);
    let day = iso_read_number(text, index + 4, 2);
    if iso_is(text, index, '-') == false
        || month.end != index + 3
        || iso_is(text, index + 3, '-') == false
        || day.end != index + 6
    {
        return iso_date_refused(ISO_REFUSED_SYNTAX, start);
    };
    if excessive {
        return iso_date_refused(ISO_REFUSED_FIELD, day.end);
    };
    if negative {
        year = 0 - year;
    };
    iso_date_fields(year, month.value, day.value, day.end)
}

// The date of its canonical text, and of no other: ISO 8601 extended, or infinity or -infinity. The
// server reads the same text where the year has four digits and is not 0.
pub fn date_from_iso_text(text: &str) -> DateValue {
    if text == "infinity" {
        return DateValue::Value(2147483647);
    };
    if text == "-infinity" {
        return DateValue::Value(-2147483647 - 1);
    };
    let given = iso_characters(text);
    let read = iso_read_date(&given, 0);
    let mut refusal = read.refusal;
    if refusal != ISO_REFUSED_SYNTAX && read.end != given.chars.len() {
        refusal = ISO_REFUSED_SYNTAX;
    };
    if refusal != ISO_ACCEPTED {
        return DateValue::Error(iso_refusal(refusal, "date", "date", text));
    };
    DateValue::Value(read.days)
}

// The canonical text of a finite count of days since 2000-01-01.
pub fn date_iso_text(days: i32) -> String {
    let fields = date_fields(days);
    let mut output = String::new();
    let mut year = fields.year;
    let mut width: i32 = 1000;
    if year < 0 {
        output.push('-');
        year = 0 - year;
        width = 100000;
    } else if year > 9999 {
        output.push('+');
        width = 100000;
    };
    output.push_str(iso_padded(year, width).as_str());
    output.push('-');
    output.push_str(iso_padded(fields.month, 10).as_str());
    output.push('-');
    output.push_str(iso_padded(fields.day, 10).as_str());
    output
}

// The canonical text of a date.
pub fn date_canonical_text(days: i32) -> String {
    if days == 2147483647 {
        return "infinity".to_owned();
    };
    if days == -2147483647 - 1 {
        return "-infinity".to_owned();
    };
    date_iso_text(days)
}

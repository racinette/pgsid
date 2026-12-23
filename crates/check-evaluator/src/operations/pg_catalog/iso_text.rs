// The parts of ISO 8601 extended text the temporal types are read from and written as, whatever the
// session. A part is read whole before a field of it is refused, so text of another form is refused
// as such wherever it departs.

const ISO_INVALID_DATETIME_FORMAT: u32 = 3452551;
const ISO_DATETIME_FIELD_OVERFLOW: u32 = 3452552;
const ISO_INVALID_TIME_ZONE_DISPLACEMENT: u32 = 3452553;

const ISO_ACCEPTED: i32 = 0;
// Not the form.
const ISO_REFUSED_SYNTAX: i32 = 1;
// A field no value has.
const ISO_REFUSED_FIELD: i32 = 2;
// Fields no value holds together: a day the types do not reach.
const ISO_REFUSED_RANGE: i32 = 3;
// An offset the server does not take.
const ISO_REFUSED_OFFSET: i32 = 4;

struct IsoText {
    chars: Vec<char>,
}

// Up to nine digits' value, and where they end; `end` is `start` where another character is among
// them.
#[derive(Clone, Copy)]
struct IsoNumber {
    end: usize,
    value: i32,
}

fn iso_characters(text: &str) -> IsoText {
    IsoText {
        chars: text.chars().collect(),
    }
}

// Whether the character at a place is the one given.
fn iso_is(text: &IsoText, index: usize, expected: char) -> bool {
    index < text.chars.len() && text.chars[index] == expected
}

fn iso_digit(text: &IsoText, index: usize) -> i32 {
    if index >= text.chars.len() {
        return -1;
    };
    let code = text.chars[index] as i32 - 48;
    if code < 0 || code > 9 {
        return -1;
    };
    code
}

fn iso_read_number(text: &IsoText, start: usize, digits: usize) -> IsoNumber {
    let mut value: i32 = 0;
    let mut index: usize = 0;
    while index < digits {
        let digit = iso_digit(text, start + index);
        if digit < 0 {
            return IsoNumber {
                end: start,
                value: 0,
            };
        };
        value = value * 10 + digit;
        index = index + 1;
    }
    IsoNumber {
        end: start + digits,
        value: value,
    }
}

// The error of refused text, quoting it: `type_name` as input names the type in a syntax error, and
// `range_name` what it calls a value out of the type's range.
fn iso_refusal(refusal: i32, type_name: &str, range_name: &str, text: &str) -> SqlError {
    if refusal == ISO_REFUSED_FIELD {
        return sql_error_with_text(
            ISO_DATETIME_FIELD_OVERFLOW,
            "date/time field value out of range: \"",
            text,
            "\"",
        );
    };
    if refusal == ISO_REFUSED_RANGE {
        return sql_error_with_two_texts(
            ISO_DATETIME_FIELD_OVERFLOW,
            "",
            range_name,
            " out of range: \"",
            text,
            "\"",
        );
    };
    if refusal == ISO_REFUSED_OFFSET {
        return sql_error_with_text(
            ISO_INVALID_TIME_ZONE_DISPLACEMENT,
            "time zone displacement out of range: \"",
            text,
            "\"",
        );
    };
    sql_error_with_two_texts(
        ISO_INVALID_DATETIME_FORMAT,
        "invalid input syntax for type ",
        type_name,
        ": \"",
        text,
        "\"",
    )
}

// A field that is not negative, with zeros before it up to `width`, a power of ten its shortest text
// reaches: 100000 for six digits.
fn iso_padded(value: i32, width: i32) -> String {
    let mut output = String::new();
    let mut bound = width;
    while bound > value && bound > 1 {
        output.push('0');
        bound = bound / 10;
    }
    let written = text_number(value, 10);
    output.push_str(written.as_str());
    output
}

// What a lowered expression derives from the settings it is given. Each setting is passed as the
// functions that read it take it, and has a value that says it is not known: 0 for a choice, a
// negative number for a count, an empty text, or false where only one value is modelled.

// The numbers of a regular expression character profile's table, written in decimal with a comma
// between two of them.
pub fn setting_profile_facts(text: &str) -> Vec<usize> {
    let mut facts: Vec<usize> = Vec::new();
    let characters: Vec<char> = text.chars().collect();
    let mut index: usize = 0;
    let mut value: usize = 0;
    while index < characters.len() {
        let character = characters[index];
        if character == ',' {
            facts.push(value);
            value = 0;
        } else {
            let twice = value + value;
            let digit = (character as u32) - ('0' as u32);
            value = twice + twice + twice + twice + twice + digit as usize;
        };
        index += 1;
    }
    if characters.len() > 0 {
        facts.push(value);
    };
    facts
}

// Whether a character profile is given.
pub fn setting_profile_supplied(ranges: &str) -> bool {
    ranges != ""
}

// A character profile describes the C.UTF-8 ctype, code 2, and is read under no other.
pub fn setting_profile_applies(ctype: i32, ranges: &str) -> bool {
    ctype == 2 && ranges != ""
}

pub fn setting_ctype_c(ctype: i32) -> bool {
    ctype == 1
}

// Both the C ctype and C.UTF-8 change the case of ASCII letters alone among ASCII text.
pub fn setting_ctype_ascii(ctype: i32) -> bool {
    ctype == 1 || ctype == 2
}

// Whether a regular expression's classes and case folding are known: those of the C ctype, or
// those a character profile describes.
pub fn setting_regex_known(ctype: i32, ranges: &str) -> bool {
    ctype == 1 || (ctype == 2 && ranges != "")
}

pub fn setting_both(first: bool, second: bool) -> bool {
    first && second
}

// Whether every name of a date or time field is read whole: none is longer than this.
pub fn setting_fields_whole(limit: i32) -> bool {
    limit >= 63
}

// The byte orders a result is computed in: the server's own twice, or each of the two where it
// is not known.
pub fn setting_byte_order_first(order: i32) -> i32 {
    if order == 0 {
        return 1;
    };
    order
}

pub fn setting_byte_order_second(order: i32) -> i32 {
    if order == 0 {
        return 2;
    };
    order
}

// The output style of a DateStyle whose format is kept from the caller's where `format` is 0:
// 1 for ISO, 2 for SQL, 3 for Postgres, 4 for German. The order is 1 for MDY, 2 for DMY and 3
// for YMD.
pub fn setting_date_style(format: i32, caller: i32, order: i32) -> i32 {
    let mut kept = format;
    if kept == 0 {
        if caller == 1 {
            kept = 1;
        };
        if caller == 2 || caller == 3 {
            kept = 2;
        };
        if caller == 4 || caller == 5 {
            kept = 3;
        };
        if caller == 6 {
            kept = 4;
        };
    };
    if kept == 1 {
        return 1;
    };
    if kept == 4 {
        return 6;
    };
    if kept == 0 || order == 0 {
        return 0;
    };
    let mut style = kept * 2 - 2;
    if order == 2 {
        style = style + 1;
    };
    style
}

// A float's text under extra_float_digits, or the text every setting of it gives where it is not
// known.
pub fn setting_float4_output(input: Float4Value, extra: i32, known: bool) -> TextValue {
    if known {
        return float4_output_context(input, extra, known);
    };
    array_float4_output(input)
}

pub fn setting_float8_output(input: Float8Value, extra: i32, known: bool) -> TextValue {
    if known {
        return float8_output_context(input, extra, known);
    };
    array_float8_output(input)
}

// A domain's name is quoted in its messages where quote_all_identifiers is on.
pub fn setting_domain_start(
    input: BoolValue,
    not_null: bool,
    quote_all: i32,
    message: &str,
    quoted: &str,
) -> CheckOutcome {
    if quote_all == 1 {
        return domain_conversion_start(input, not_null, quoted);
    };
    domain_conversion_start(input, not_null, message)
}

pub fn setting_domain_check(
    input: CheckOutcome,
    result: CheckOutcome,
    quote_all: i32,
    message: &str,
    quoted: &str,
) -> CheckOutcome {
    if quote_all == 1 {
        return domain_conversion_check(input, result, quoted);
    };
    domain_conversion_check(input, result, message)
}

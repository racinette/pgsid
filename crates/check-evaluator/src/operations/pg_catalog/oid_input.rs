// An oid's text, given how the server's C library reads one: 0 where that is not known, and
// otherwise one more than the sum of 1 where it takes a 0b prefix, 2 where it takes a 0x prefix
// alone as zero, and 4 where its unsigned long is 32 bits wide.
pub fn oid_from_text(input: TextValue, identifier_input: i32) -> OidValue {
    oid_named_from_text(input, "oid", identifier_input)
}

// A 32-bit identifier's text, which every such type reads alike but for the type its errors name.
fn oid_named_from_text(input: TextValue, type_name: &str, identifier_input: i32) -> OidValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return OidValue::Error(error); };
    if input == TextValue::Null { return OidValue::Null; };
    if let TextValue::Value(text) = input {
        let data = oid_input_characters(text.as_str());
        let word = oid_input_number(&data, oid_input_skip(&data, 0), true, false, identifier_input);
        if word.outcome == 1 { return OidValue::Error(sql_error_invalid_input(type_name, text.as_str())); };
        if word.outcome == 2 { return OidValue::Error(identifier_number_range_error(text.as_str(), type_name)); };
        if word.outcome == 0 { return make_oid_value(word.low); };
        return oid_unresolved(resolution_context(unresolved_flavor));
    };
    oid_unresolved(unresolved_flavor)
}

struct OidInputText {
    chars: Vec<char>,
}

fn oid_input_characters(text: &str) -> OidInputText {
    let chars: Vec<char> = text.chars().collect();
    OidInputText { chars: chars }
}

// An unsigned integer read from text with base 0: the outcome 0 with the number as two 32-bit words
// and the place it ends at, 1 where there is none, 2 where it is out of range, and 3 where that
// turns on a C library which is not known.
#[derive(Clone, Copy)]
struct OidInputWord {
    outcome: i32,
    high: i64,
    low: i64,
    end: usize,
}

fn oid_input_refusal(outcome: i32) -> OidInputWord {
    OidInputWord { outcome: outcome, high: 0i64, low: 0i64, end: 0 }
}

// The number that starts at a place, which is the whole text where only space may follow it. A
// wide one is of 64 bits, and any other of 32.
fn oid_input_number(input: &OidInputText, start: usize, whole: bool, wide: bool, identifier_input: i32) -> OidInputWord {
    if identifier_input > 0 { return oid_input_read(input, start, whole, wide, identifier_input - 1); };
    let word = oid_input_read(input, start, whole, wide, 0);
    let mut library: i32 = 1;
    while library < 8 {
        let other = oid_input_read(input, start, whole, wide, library);
        if other.outcome != word.outcome || other.high != word.high || other.low != word.low || other.end != word.end {
            return oid_input_refusal(3);
        };
        library = library + 1;
    };
    word
}

fn oid_input_read(input: &OidInputText, start: usize, whole: bool, wide: bool, library: i32) -> OidInputWord {
    let binary_prefix = library % 2 == 1;
    let bare_hex_prefix = library % 4 >= 2;
    let narrow_long = library >= 4 && wide == false;
    let mut index = start;
    let mut negative = false;
    if index < input.chars.len() && (input.chars[index] == '+' || input.chars[index] == '-') {
        negative = input.chars[index] == '-'; index += 1;
    };
    // A prefix names the base only where a digit of that base follows it; otherwise the leading
    // zero is an octal number of its own and the prefix letter is what follows it, or, in a
    // library that takes one alone, the number is zero and ends after the letter.
    let mut radix = 10i64;
    let mut digits = false;
    if index < input.chars.len() && input.chars[index] == '0' {
        radix = 8i64;
        if index + 1 < input.chars.len() {
            let marker = input.chars[index + 1];
            let mut first = -1i64;
            if index + 2 < input.chars.len() { first = oid_input_digit(input.chars[index + 2]); };
            if marker == 'x' || marker == 'X' {
                if first >= 0i64 { radix = 16i64; index += 2; }
                else if bare_hex_prefix { digits = true; index += 2; };
            } else if (marker == 'b' || marker == 'B') && binary_prefix && first >= 0i64 && first < 2i64 {
                radix = 2i64; index += 2;
            };
        };
    };
    let mut low = 0i64;
    let mut high = 0i64;
    let mut overflow = false;
    while index < input.chars.len() {
        let digit = oid_input_digit(input.chars[index]);
        if digit < 0i64 || digit >= radix { break; };
        digits = true;
        if overflow == false {
            let combined = low * radix + digit;
            low = combined % 4294967296i64;
            high = high * radix + combined / 4294967296i64;
            if high > 4294967295i64 || (narrow_long && high > 0i64) { overflow = true; };
        };
        index += 1;
    };
    if digits == false { return oid_input_refusal(1); };
    if overflow { return oid_input_refusal(2); };
    if whole && oid_input_skip(input, index) != input.chars.len() { return oid_input_refusal(1); };
    // A minus sign negates modulo the long's width.
    if negative && (high != 0i64 || low != 0i64) {
        if low == 0i64 { high = 4294967296i64 - high; } else { high = 4294967295i64 - high; low = 4294967296i64 - low; };
        if narrow_long { high = 0i64; };
    };
    // A long wider than 32 bits keeps its low word where it is the word extended by zeros or by
    // its sign.
    if wide == false && high != 0i64 {
        if high != 4294967295i64 || low < 2147483648i64 { return oid_input_refusal(2); };
        high = 0i64;
    };
    OidInputWord { outcome: 0, high: high, low: low, end: index }
}

fn oid_input_skip(input: &OidInputText, start: usize) -> usize {
    let mut index = start;
    while index < input.chars.len() && oid_input_space(input.chars[index]) { index += 1; };
    index
}

fn oid_input_space(ch: char) -> bool { ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\x0b' || ch == '\x0c' }
fn oid_input_digit(ch: char) -> i64 {
    let value = ch as i32;
    if value >= 48 && value <= 57 { let digit = value - 48; return digit as i64; };
    if value >= 65 && value <= 70 { let digit = value - 55; return digit as i64; };
    if value >= 97 && value <= 102 { let digit = value - 87; return digit as i64; };
    -1i64
}

// The magnitude of an integer's decimal text, as a constructor taking a number is given it, in two
// 32-bit words: an optional minus sign and decimal digits, and nothing else.
#[derive(Clone, Copy)]
struct IdentifierNumber {
    high: i64,
    low: i64,
    integer: bool,
    negative: bool,
    overflow: bool,
}

fn read_identifier_number(text: &str) -> IdentifierNumber {
    let chars: Vec<char> = text.chars().collect();
    let mut index: usize = 0;
    let mut negative = false;
    if index < chars.len() && chars[index] == '-' { negative = true; index += 1; };
    let mut integer = index < chars.len();
    let mut high = 0i64;
    let mut low = 0i64;
    let mut overflow = false;
    while index < chars.len() {
        let digit = oid_input_digit(chars[index]);
        if digit < 0i64 || digit > 9i64 { integer = false; break; };
        if overflow == false {
            let combined = low * 10i64 + digit;
            low = combined % 4294967296i64;
            high = high * 10i64 + combined / 4294967296i64;
            if high > 4294967295i64 { overflow = true; };
        };
        index += 1;
    };
    if high == 0i64 && low == 0i64 { negative = false; };
    IdentifierNumber { high: high, low: low, integer: integer, negative: negative, overflow: overflow }
}

// Whether a number's text names a 32-bit identifier: 0 to 4294967295. A negative number is out of
// range, although the server's text input would wrap it.
fn identifier32_number_fits(number: IdentifierNumber) -> bool {
    number.overflow == false && number.negative == false && number.high == 0i64
}

fn identifier_number_range_error(text: &str, type_name: &str) -> SqlError {
    sql_error_with_two_texts(
        SQLSTATE_NUMERIC_VALUE_OUT_OF_RANGE,
        "value \"",
        text,
        "\" is out of range for type ",
        type_name,
        "",
    )
}

pub fn oid_from_integer_text(text: &str) -> OidValue {
    let number = read_identifier_number(text);
    if number.integer == false { return OidValue::Error(sql_error_invalid_input("oid", text)); };
    if identifier32_number_fits(number) == false { return OidValue::Error(identifier_number_range_error(text, "oid")); };
    make_oid_value(number.low)
}

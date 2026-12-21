pub fn oid_from_text(input: TextValue) -> OidValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return OidValue::Error(error); };
    if input == TextValue::Null { return OidValue::Null; };
    if let TextValue::Value(text) = input {
        let word = oid_input_read(text.as_str());
        if word.digits == false || (word.overflow == false && word.trailing) {
            return OidValue::Error(sql_error_invalid_input("oid", text.as_str()));
        };
        // The server's unsigned long is 64 bits wide: a magnitude past that is out of range, and
        // one within it keeps its low word where the long fits 32 bits, unsigned or sign-extended.
        if word.overflow || oid_input_word_fits(word) == false {
            return OidValue::Error(sql_error_with_text(
                SQLSTATE_NUMERIC_VALUE_OUT_OF_RANGE,
                "value \"",
                text.as_str(),
                "\" is out of range for type oid",
            ));
        };
        return make_oid_value(word.low);
    };
    oid_unresolved(unresolved_flavor)
}

// What the server's strtoul reads of an unsigned integer's text with base 0: the 64-bit result
// as two 32-bit words, after negating a signed magnitude modulo 2^64.
#[derive(Clone, Copy)]
struct OidInputWord {
    high: i64,
    low: i64,
    digits: bool,
    overflow: bool,
    trailing: bool,
}

fn oid_input_read(text: &str) -> OidInputWord {
    let chars: Vec<char> = text.chars().collect();
    let mut start: usize = 0;
    let mut end = chars.len();
    while start < end && oid_input_space(chars[start]) { start += 1; };
    while end > start && oid_input_space(chars[end - 1]) { end = end - 1; };
    let mut negative = false;
    if start < end && (chars[start] == '+' || chars[start] == '-') {
        negative = chars[start] == '-'; start += 1;
    };
    // A prefix names the base only where a digit of that base follows it; otherwise the leading
    // zero is an octal number of its own and the prefix letter is what follows it.
    let mut radix = 10i64;
    if start < end && chars[start] == '0' {
        radix = 8i64;
        if start + 2 < end {
            let marker = chars[start + 1];
            let first = oid_input_digit(chars[start + 2]);
            if (marker == 'x' || marker == 'X') && first >= 0i64 { radix = 16i64; start += 2; }
            else if (marker == 'b' || marker == 'B') && first >= 0i64 && first < 2i64 { radix = 2i64; start += 2; };
        };
    };
    let mut low = 0i64;
    let mut high = 0i64;
    let mut digits = false;
    let mut overflow = false;
    while start < end {
        let digit = oid_input_digit(chars[start]);
        if digit < 0i64 || digit >= radix { break; };
        digits = true;
        if overflow == false {
            let combined = low * radix + digit;
            low = combined % 4294967296i64;
            high = high * radix + combined / 4294967296i64;
            if high > 4294967295i64 { overflow = true; };
        };
        start += 1;
    };
    if negative && overflow == false && (high != 0i64 || low != 0i64) {
        if low == 0i64 { high = 4294967296i64 - high; } else { high = 4294967295i64 - high; low = 4294967296i64 - low; };
    };
    OidInputWord { high: high, low: low, digits: digits, overflow: overflow, trailing: start != end }
}

fn oid_input_word_fits(word: OidInputWord) -> bool {
    word.high == 0i64 || (word.high == 4294967295i64 && word.low >= 2147483648i64)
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

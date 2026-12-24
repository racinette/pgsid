
#[derive(Clone)]
struct TidInputText {
    chars: Vec<char>,
}

#[derive(Clone, Copy)]
struct TidInputWord {
    high: i64,
    low: i64,
    negative: bool,
    end: usize,
    digits: bool,
    overflow: bool,
}

fn tid_parse_word(input: &TidInputText, first: usize) -> TidInputWord {
    let mut index = first;
    while index < input.chars.len() && oid_input_space(input.chars[index]) { index += 1; };
    let mut negative = false;
    if index < input.chars.len() && (input.chars[index] == '+' || input.chars[index] == '-') { negative = input.chars[index] == '-'; index += 1; };
    let mut high = 0i64;
    let mut low = 0i64;
    let mut digits = false;
    let mut overflow = false;
    while index < input.chars.len() {
        let digit = oid_input_digit(input.chars[index]);
        if digit < 0i64 || digit > 9i64 { break; };
        digits = true;
        if overflow == false {
            let next = low * 10i64 + digit;
            low = next % 4294967296i64;
            high = high * 10i64 + next / 4294967296i64;
            if high > 4294967295i64 { overflow = true; };
        };
        index += 1;
    };
    if digits == false { index = first; };
    TidInputWord { high: high, low: low, negative: negative, end: index, digits: digits, overflow: overflow }
}

// A word as the server's C library reads it into an unsigned long: its two 32-bit words, or none
// where it is out of the long's range. A minus sign negates modulo the long's width.
fn tid_input_long(word: TidInputWord, narrow: bool) -> TidInputWord {
    let mut high = word.high;
    let mut low = word.low;
    let overflow = word.overflow || (narrow && word.high != 0i64);
    if overflow == false && word.negative && (high != 0i64 || low != 0i64) {
        if low == 0i64 { high = 4294967296i64 - high; } else { high = 4294967295i64 - high; low = 4294967296i64 - low; };
        if narrow { high = 0i64; };
    };
    TidInputWord { high: high, low: low, negative: false, end: word.end, digits: word.digits, overflow: overflow }
}

// The tid of the two words, or -1 where the server refuses them. A long wider than 32 bits is a
// block where it is one extended by zeros or by its sign.
fn tid_input_units(block_word: TidInputWord, offset_word: TidInputWord, narrow: bool) -> i64 {
    let block = tid_input_long(block_word, narrow);
    let offset = tid_input_long(offset_word, narrow);
    if block.overflow || offset.overflow { return -1i64; };
    if block.high != 0i64 && (block.high != 4294967295i64 || block.low < 2147483648i64) { return -1i64; };
    if offset.high != 0i64 || offset.low > 65535i64 { return -1i64; };
    block.low * 65536i64 + offset.low
}

// A tid's text, given how the server's C library reads one, as an oid's text is given it.
pub fn tid_from_text(input: TextValue, identifier_input: i32) -> TidValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return TidValue::Error(error); };
    if input == TextValue::Null { return TidValue::Null; };
    if let TextValue::Value(text) = input {
        let chars: Vec<char> = text.chars().collect();
        let data = TidInputText { chars: chars };
        let mut index: usize = 0;
        let mut count = 0;
        let mut first: usize = 0;
        let mut second: usize = 0;
        while index < data.chars.len() && count < 2 && data.chars[index] != ')' {
            if data.chars[index] == ',' || (data.chars[index] == '(' && count == 0) {
                if count == 0 { first = index + 1; } else { second = index + 1; };
                count = count + 1;
            };
            index += 1;
        };
        if count != 2 { return TidValue::Error(sql_error_invalid_input("tid", text.as_str())); };
        let block_word = tid_parse_word(&data, first);
        let offset_word = tid_parse_word(&data, second);
        if block_word.end >= data.chars.len() || data.chars[block_word.end] != ',' || offset_word.end >= data.chars.len() || data.chars[offset_word.end] != ')' { return TidValue::Error(sql_error_invalid_input("tid", text.as_str())); };
        // Some C libraries refuse a word without digits, and others read it as zero.
        if block_word.digits == false || offset_word.digits == false {
            return tid_unresolved(resolution_context(unresolved_flavor));
        };
        let units = tid_input_units(block_word, offset_word, identifier_input > 4);
        if identifier_input == 0 && tid_input_units(block_word, offset_word, true) != units {
            return tid_unresolved(resolution_context(unresolved_flavor));
        };
        if units < 0i64 { return TidValue::Error(sql_error_invalid_input("tid", text.as_str())); };
        return make_tid_value(units);
    };
    tid_unresolved(unresolved_flavor)
}

// The tid of a block and an offset, each as a number's decimal text. None wraps, as the block of a
// tid's text does.
pub fn tid_from_parts(block: &str, offset: &str) -> TidValue {
    let first = read_identifier_number(block);
    let second = read_identifier_number(offset);
    if first.integer == false || identifier32_number_fits(first) == false
        || second.integer == false || identifier32_number_fits(second) == false || second.low > 65535i64 {
        let mut text = "(".to_owned();
        text.push_str(block);
        text.push(',');
        text.push_str(offset);
        text.push(')');
        return TidValue::Error(sql_error_invalid_input("tid", text.as_str()));
    };
    make_tid_value(first.low * 65536i64 + second.low)
}

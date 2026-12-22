// A transaction identifier's text is read as an oid's is, in 64 bits whatever the long's width.
pub fn xid8_from_text(input: TextValue, identifier_input: i32) -> Xid8Value {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return Xid8Value::Error(error); };
    if input == TextValue::Null { return Xid8Value::Null; };
    if let TextValue::Value(text) = input {
        let data = oid_input_characters(text.as_str());
        let word = oid_input_number(&data, oid_input_skip(&data, 0), true, true, identifier_input);
        if word.outcome == 1 { return Xid8Value::Error(sql_error_invalid_input("xid8", text.as_str())); };
        if word.outcome == 2 { return Xid8Value::Error(identifier_number_range_error(text.as_str(), "xid8")); };
        if word.outcome == 0 { return make_xid8_bits(xid8_word_bits(word.high, word.low)); };
        return xid8_unresolved(resolution_context(unresolved_flavor));
    };
    xid8_unresolved(unresolved_flavor)
}

// The unsigned 64 bits of two 32-bit words, held as a signed integer.
fn xid8_word_bits(high: i64, low: i64) -> i64 {
    let mut signed = high;
    if signed >= 2147483648i64 { signed = signed - 4294967296i64; };
    signed * 4294967296i64 + low
}

// A full transaction identifier from a number's text: a number that is no integer is refused as
// its text would be, and one outside 0 to 18446744073709551615 as out of range, a negative one
// included, which the server's text input would wrap instead.
pub fn xid8_from_integer_text(text: &str) -> Xid8Value {
    let number = read_identifier_number(text);
    if number.integer == false { return Xid8Value::Error(sql_error_invalid_input("xid8", text)); };
    if number.overflow || number.negative { return Xid8Value::Error(identifier_number_range_error(text, "xid8")); };
    make_xid8_bits(xid8_word_bits(number.high, number.low))
}

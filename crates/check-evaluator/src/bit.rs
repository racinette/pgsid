// A bit string as PostgreSQL stores it: its bits packed into bytes, the first bit the high bit
// of the first byte, and how many bits there are. The bits of the last byte past the count are
// zero, so two bit strings are equal exactly when their payloads are.
#[derive(Clone, PartialEq, Eq)]
pub struct BitPayload {
    pub bytes: Vec<u8>,
    pub length: i32,
}

// Two to the power of an exponent from 0 through 8.
const BIT_POWERS: &[i32] = &[1, 2, 4, 8, 16, 32, 64, 128, 256];

pub(crate) fn bit_power(exponent: i32) -> i32 {
    BIT_POWERS[usize::try_from(exponent).unwrap_or(0)]
}

pub(crate) fn bit_payload_empty() -> BitPayload {
    BitPayload {
        bytes: bytea_empty(),
        length: 0,
    }
}

// The form PostgreSQL stores: a count the type holds, the bytes that many bits fill and no
// more, and zero in the bits of the last byte past the count.
pub fn bit_payload_valid(value: &BitPayload) -> bool {
    if value.length < 0 || value.length > 2147483640 {
        return false;
    }
    let spare = value.length % 8;
    let mut filled = value.length / 8;
    if spare != 0 {
        filled = filled + 1;
    }
    if value.bytes.len() != usize::try_from(filled).unwrap_or(0) {
        return false;
    }
    if spare != 0 {
        let last = value.bytes[value.bytes.len() - 1] as i32;
        if last % bit_power(8 - spare) != 0 {
            return false;
        }
    }
    true
}

// Whether the bit at a position counted from the left, from zero, is set. The position is
// inside the value.
pub(crate) fn bit_payload_bit(value: &BitPayload, position: i32) -> bool {
    let byte = value.bytes[usize::try_from(position / 8).unwrap_or(0)] as i32;
    byte / bit_power(7 - position % 8) % 2 == 1
}

// That many zero bits.
pub(crate) fn bit_payload_zeros(count: i32) -> BitPayload {
    let mut output = bytea_empty();
    let mut remaining = count;
    while remaining > 0 {
        output.push(0 as u8);
        remaining = remaining - 8;
    }
    BitPayload {
        bytes: output,
        length: count,
    }
}

// The count bits from a position counted from zero, all of them inside the value.
pub(crate) fn bit_payload_slice(value: &BitPayload, start: i32, count: i32) -> BitPayload {
    let mut output = bytea_empty();
    let shift = start % 8;
    let raise = bit_power(shift);
    let lower = bit_power(8 - shift);
    let mut source: usize = usize::try_from(start / 8).unwrap_or(0);
    let mut remaining = count;
    while remaining > 0 {
        let head = value.bytes[source] as i32;
        let mut byte = head * raise % 256;
        if shift > 0 && source + 1 < value.bytes.len() {
            let tail = value.bytes[source + 1] as i32;
            byte = byte + tail / lower;
        }
        if remaining < 8 {
            let unused = bit_power(8 - remaining);
            byte = byte / unused * unused;
        }
        output.push(byte as u8);
        source += 1;
        remaining = remaining - 8;
    }
    BitPayload {
        bytes: output,
        length: count,
    }
}

// The bits of one value followed by those of another. The caller has checked that the two
// lengths together are a length the type holds.
pub(crate) fn bit_payload_concat(left: &BitPayload, right: &BitPayload) -> BitPayload {
    let mut output = bytea_empty();
    let length = left.length + right.length;
    let spare = left.length % 8;
    let mut index: usize = 0;
    if spare == 0 {
        while index < left.bytes.len() {
            output.push(left.bytes[index]);
            index += 1;
        }
        index = 0;
        while index < right.bytes.len() {
            output.push(right.bytes[index]);
            index += 1;
        }
        return BitPayload {
            bytes: output,
            length: length,
        };
    }
    while index + 1 < left.bytes.len() {
        output.push(left.bytes[index]);
        index += 1;
    }
    let lower = bit_power(spare);
    let raise = bit_power(8 - spare);
    let mut carry = left.bytes[index] as i32;
    index = 0;
    while index < right.bytes.len() {
        let byte = right.bytes[index] as i32;
        output.push((carry + byte / lower) as u8);
        carry = byte * raise % 256;
        index += 1;
    }
    if output.len() < usize::try_from((length + 7) / 8).unwrap_or(0) {
        output.push(carry as u8);
    }
    BitPayload {
        bytes: output,
        length: length,
    }
}

// bit_out: one digit a bit, without a prefix.
pub(crate) fn bit_payload_text(value: &BitPayload) -> String {
    let mut output = String::new();
    let mut index: usize = 0;
    let mut remaining = value.length;
    while remaining > 0 {
        let byte = value.bytes[index] as i32;
        let mut place: i32 = 128;
        while place > 0 && remaining > 0 {
            if byte / place % 2 == 1 {
                output.push('1');
            } else {
                output.push('0');
            }
            place = place / 2;
            remaining = remaining - 1;
        }
        index += 1;
    }
    output
}

pub fn bit_from_literal(value: &str) -> BitValue {
    let chars: Vec<char> = value.chars().collect();
    let mut index: usize = 0;
    let mut hexadecimal = false;
    if chars.len() > 0 {
        if chars[0] == 'b' || chars[0] == 'B' {
            index = 1;
        }
        if chars[0] == 'x' || chars[0] == 'X' {
            index = 1;
            hexadecimal = true;
        }
    }
    // The server measures the text in bytes, and before it reads a digit.
    let mut size = text_build_octets(value);
    if index > 0 {
        size = size - 1i64;
    }
    if hexadecimal {
        size = size * 4i64;
    }
    if size > 2147483640i64 {
        return BitValue::Error(make_sql_error_message(
            SQL_ERROR_PROGRAM_LIMIT,
            "bit string length exceeds the maximum allowed (2147483640)",
        ));
    }
    let mut output = bytea_empty();
    let mut length: i32 = 0;
    let mut pending: i32 = 0;
    let mut held: i32 = 0;
    while index < chars.len() {
        let ch = chars[index];
        if hexadecimal {
            let digit = hex_digit(ch);
            if digit == 16 {
                let bad = sql_error_char_text(ch);
                return BitValue::Error(sql_error_with_text(
                    SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                    "\"",
                    bad.as_str(),
                    "\" is not a valid hexadecimal digit",
                ));
            }
            pending = pending * 16 + digit;
            held = held + 4;
            length = length + 4;
        } else {
            if ch != '0' && ch != '1' {
                let bad = sql_error_char_text(ch);
                return BitValue::Error(sql_error_with_text(
                    SQL_ERROR_INVALID_TEXT_REPRESENTATION,
                    "\"",
                    bad.as_str(),
                    "\" is not a valid binary digit",
                ));
            }
            pending = pending * 2;
            if ch == '1' {
                pending = pending + 1;
            }
            held = held + 1;
            length = length + 1;
        }
        if held == 8 {
            output.push(pending as u8);
            pending = 0;
            held = 0;
        }
        index += 1;
    }
    if held > 0 {
        output.push((pending * bit_power(8 - held)) as u8);
    }
    BitValue::Value(BitPayload {
        bytes: output,
        length: length,
    })
}

pub fn bit_from_text(input: TextValue) -> BitValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return BitValue::Error(error);
    }
    let mut condition_flavor_64_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_64_4 < 1 { condition_flavor_64_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_64_4 = 2; }; if (input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull {
        return bit_unresolved(condition_flavor_64_4);
    }
    if input == TextValue::Null {
        return BitValue::Null;
    }
    if let TextValue::Value(value) = input {
        return bit_from_literal(value.as_str());
    }
    bit_unresolved(unresolved_flavor)
}

pub fn bit_to_text(input: BitValue) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let BitValue::Unknown = input { unresolved_flavor = 1; };
    if let BitValue::Unimplemented = input { unresolved_flavor = 2; };
    if let BitValue::Error(error) = input {
        return TextValue::Error(error);
    }
    let mut condition_flavor_83_4: i32 = unresolved_flavor; if let BitValue::Unknown = input { if condition_flavor_83_4 < 1 { condition_flavor_83_4 = 1; }; }; if let BitValue::Unimplemented = input { condition_flavor_83_4 = 2; }; if input == BitValue::Unknown || input == BitValue::Unimplemented {
        return text_unresolved(condition_flavor_83_4);
    }
    if input == BitValue::Null {
        return TextValue::Null;
    }
    if let BitValue::Value(value) = input {
        return TextValue::Value(bit_payload_text(&value));
    }
    text_unresolved(unresolved_flavor)
}

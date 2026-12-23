const RECEIVE_STRING_DATA_LENGTH_MISMATCH: u32 = 3452622;
const RECEIVE_STRING_DATA_RIGHT_TRUNCATION: u32 = 3452545;
// VARBITMAXLEN: the most bits a bit string holds.
const RECEIVE_VARBIT_MAX_LENGTH: i64 = 2147483640i64;

// The bits past the count zeroed (VARBIT_PAD) in the last of the bytes that hold them, so that only
// the counted bits remain.
fn bit_payload_padded(bytes: Vec<u8>, count: i32) -> BitPayload {
    let mut bits = bytea_empty();
    let spare = count % 8;
    let mut index: usize = 0;
    while index < bytes.len() {
        let mut byte = bytes[index] as i32;
        if spare != 0 && index + 1 == bytes.len() {
            let unused = bit_power(8 - spare);
            byte = byte / unused * unused;
        };
        bits.push(byte as u8);
        index += 1;
    }
    BitPayload { bytes: bits, length: count }
}

// A bit string from its bytes and the count of its bits, refused as bit_recv refuses the two and,
// for more bits than the type holds, as bit_in refuses them.
pub fn bit_from_bytes(bytes: Vec<u8>, count: i64) -> BitValue {
    if count > RECEIVE_VARBIT_MAX_LENGTH {
        return BitValue::Error(make_sql_error_message(
            BIT_PROGRAM_LIMIT_EXCEEDED,
            "bit string length exceeds the maximum allowed (2147483640)",
        ));
    };
    if count < 0i64 {
        return BitValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid length in external bit string"));
    };
    let filled = ((count + 7i64) / 8i64) as i32;
    let size = usize::try_from(filled).unwrap_or(0);
    if bytes.len() < size {
        return BitValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
    };
    if bytes.len() > size {
        return BitValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
    };
    BitValue::Value(bit_payload_padded(bytes, count as i32))
}

// bit_recv and varbit_recv: the bit count, checked against VARBITMAXLEN and the type modifier,
// then the bytes holding that many bits, the first bit the high one.
fn bit_receive_context(input: ByteaValue, modifier: Int4Value, varying: bool, whole: bool) -> BitValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return BitValue::Error(error);
    };
    if input == ByteaValue::Null {
        return BitValue::Null;
    };
    let mut typmod: i32 = -1;
    if let Int4Value::Value(value) = modifier {
        typmod = value;
    };
    if let ByteaValue::Value(data) = input {
        let counted = receive_take(receive_buffer(data), 4);
        if counted.failed {
            return BitValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let length = receive_signed(&counted, 4);
        if length < 0i64 || length > RECEIVE_VARBIT_MAX_LENGTH {
            return BitValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid length in external bit string"));
        };
        let wide_typmod = typmod as i64;
        if varying == false && typmod > 0 && length != wide_typmod {
            return BitValue::Error(sql_error_with_two_i64(
                RECEIVE_STRING_DATA_LENGTH_MISMATCH,
                "bit string length ",
                length,
                " does not match type bit(",
                wide_typmod,
                ")",
            ));
        };
        if varying && typmod > 0 && length > wide_typmod {
            return BitValue::Error(sql_error_with_i64(
                RECEIVE_STRING_DATA_RIGHT_TRUNCATION,
                "bit string too long for type bit varying(",
                wide_typmod,
                ")",
            ));
        };
        let narrow_bytes = ((length + 7i64) / 8i64) as i32;
        let message = receive_take(counted, usize::try_from(narrow_bytes).unwrap_or(0));
        if message.failed {
            return BitValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return BitValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        let mut bits = bytea_empty();
        let mut index = message.cursor - usize::try_from(narrow_bytes).unwrap_or(0);
        while index < message.cursor {
            bits.push(message.bytes[index]);
            index += 1;
        }
        return BitValue::Value(bit_payload_padded(bits, length as i32));
    };
    bit_unresolved(flavor)
}

pub fn sql__pg_catalog__bit_recv__hulp(input: ByteaValue, _element: OidValue, modifier: Int4Value, whole: bool) -> BitValue {
    bit_receive_context(input, modifier, false, whole)
}

pub fn sql__pg_catalog__varbit_recv__ulp5(input: ByteaValue, _element: OidValue, modifier: Int4Value, whole: bool) -> BitValue {
    bit_receive_context(input, modifier, true, whole)
}

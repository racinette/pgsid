// The receive functions the server calls on a parameter sent in binary. Each reads its bytes
// through PostgreSQL's message primitives, which fail with a protocol violation when the bytes
// run out; and the server fails a parameter whose bytes the function left unread, as array and
// record receive fail an element, with the same SQLSTATE, so each function ends with that check
// where its caller is one of these (`whole`); range_recv makes no such check of a bound.

const RECEIVE_PROTOCOL_VIOLATION: u32 = 405649;
const RECEIVE_INVALID_BINARY_REPRESENTATION: u32 = 3484947;
const RECEIVE_DATETIME_VALUE_OUT_OF_RANGE: u32 = 3452552;
const RECEIVE_INVALID_TIME_ZONE_DISPLACEMENT: u32 = 3452553;
const RECEIVE_NAME_TOO_LONG: u32 = 6819626;
const RECEIVE_CHARACTER_NOT_IN_REPERTOIRE: u32 = 3452617;
const RECEIVE_INTERNAL_ERROR: u32 = 56966976;
const RECEIVE_STRING_DATA_LENGTH_MISMATCH: u32 = 3452622;
const RECEIVE_STRING_DATA_RIGHT_TRUNCATION: u32 = 3452545;

const RECEIVE_USECS_PER_DAY: i64 = 86400000000i64;
const RECEIVE_POSTGRES_EPOCH_JDATE: i64 = 2451545i64;
const RECEIVE_DATE_END_JULIAN: i32 = 2147483494;
const RECEIVE_MIN_TIMESTAMP: i64 = -211813488000000000i64;
const RECEIVE_END_TIMESTAMP: i64 = 9223371331200000000i64;
const RECEIVE_TZDISP_LIMIT: i32 = 57600;
const RECEIVE_NBASE: i32 = 10000;
// VARBITMAXLEN: the most bits a bit string holds.
const RECEIVE_VARBIT_MAX_LENGTH: i64 = 2147483640i64;
// MaxAllocSize: the largest request palloc grants.
const RECEIVE_MAX_ALLOC_SIZE: i64 = 1073741823i64;

// The bytes handed to a receive function and how many it has read. A read past the end marks
// the message failed rather than advancing.
#[derive(Clone)]
struct ReceiveMessage {
    bytes: Vec<usize>,
    cursor: usize,
    failed: bool,
}

fn receive_buffer(data: &str) -> ReceiveMessage {
    let chars: Vec<char> = data.chars().collect();
    let mut bytes: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    while index + 1 < chars.len() {
        let byte = hex_digit(chars[index]) * 16 + hex_digit(chars[index + 1]);
        bytes.push(usize::try_from(byte).unwrap_or(0));
        index = index + 2;
    }
    ReceiveMessage { bytes: bytes, cursor: 0, failed: false }
}

// pq_copymsgbytes: the next count bytes, or a failed message when fewer remain.
fn receive_take(message: ReceiveMessage, count: usize) -> ReceiveMessage {
    if message.failed || count > message.bytes.len() - message.cursor {
        return ReceiveMessage { bytes: message.bytes, cursor: message.cursor, failed: true };
    }
    ReceiveMessage { bytes: message.bytes, cursor: message.cursor + count, failed: false }
}

// The count bytes just taken, big-endian, as an unsigned integer.
fn receive_unsigned(message: &ReceiveMessage, count: usize) -> i64 {
    let mut result: i64 = 0i64;
    let mut index: usize = message.cursor - count;
    while index < message.cursor {
        let narrow_byte = message.bytes[index] as i32;
        let wide_byte = narrow_byte as i64;
        result = result * 256i64 + wide_byte;
        index += 1;
    }
    result
}

// The count bytes just taken as a two's complement integer of that width.
fn receive_signed(message: &ReceiveMessage, count: usize) -> i64 {
    let mut result: i64 = 0i64;
    let mut index: usize = message.cursor - count;
    while index < message.cursor {
        let mut byte = message.bytes[index] as i32;
        if index + count == message.cursor && byte >= 128 {
            byte = byte - 256;
        }
        let wide_byte = byte as i64;
        result = result * 256i64 + wide_byte;
        index += 1;
    }
    result
}

// Bytes the function left unread, which fail where its caller checks it read them all: a
// parameter, an array element and a record column; range_recv does not check a bound's.
fn receive_unread(message: &ReceiveMessage, whole: bool) -> bool {
    whole && message.cursor != message.bytes.len()
}

// What an unread or unknown parameter leaves the receive function's result.
fn receive_flavor(input: ByteaValue) -> i32 {
    if let ByteaValue::Unimplemented = input {
        return 2;
    };
    1
}

// pg_utf8_verifychar: the length of the valid character at index, or -1.
fn receive_utf8_character(message: &ReceiveMessage, index: usize) -> i32 {
    let lead = message.bytes[index] as i32;
    if lead < 128 {
        if lead == 0 {
            return -1;
        };
        return 1;
    };
    let mut length: i32 = 1;
    if lead / 32 == 6 {
        length = 2;
    } else if lead / 16 == 14 {
        length = 3;
    } else if lead / 8 == 30 {
        length = 4;
    };
    let available = (message.bytes.len() - index) as i32;
    if length > available {
        return -1;
    };
    // pg_utf8_islegal, from the last byte back to the lead.
    if length == 1 {
        return -1;
    };
    if length == 4 {
        let fourth = message.bytes[index + 3] as i32;
        if fourth < 128 || fourth > 191 {
            return -1;
        };
    };
    if length >= 3 {
        let third = message.bytes[index + 2] as i32;
        if third < 128 || third > 191 {
            return -1;
        };
    };
    let second = message.bytes[index + 1] as i32;
    if lead == 224 {
        if second < 160 || second > 191 {
            return -1;
        };
    } else if lead == 237 {
        if second < 128 || second > 159 {
            return -1;
        };
    } else if lead == 240 {
        if second < 144 || second > 191 {
            return -1;
        };
    } else if lead == 244 {
        if second < 128 || second > 143 {
            return -1;
        };
    } else if second < 128 || second > 191 {
        return -1;
    };
    if lead >= 128 && lead < 194 {
        return -1;
    };
    if lead > 244 {
        return -1;
    };
    length
}

// pq_getmsgtext over the rest of the message: the client's bytes converted to the server
// encoding. A UTF8 client and server only validate the bytes. Bytes beyond ASCII under any other
// pair convert by tables of the deployment's encodings, which are not known here.
fn text_receive_context(input: ByteaValue, client_utf8: bool, server_utf8: bool) -> TextValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if input == ByteaValue::Null {
        return TextValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_buffer(data.as_str());
        let mut output = String::new();
        let mut index: usize = message.cursor;
        while index < message.bytes.len() {
            let lead = message.bytes[index] as i32;
            if (client_utf8 == false || server_utf8 == false) && (lead == 0 || lead >= 128) {
                return text_unresolved(resolution_context(0));
            };
            let length = receive_utf8_character(&message, index);
            if length < 0 {
                let mut mblen: usize = 1;
                if lead >= 192 && lead < 224 {
                    mblen = 2;
                } else if lead >= 224 && lead < 240 {
                    mblen = 3;
                } else if lead >= 240 && lead < 248 {
                    mblen = 4;
                };
                let mut hex = "invalid byte sequence for encoding \"UTF8\": ".to_owned();
                let mut j: usize = 0;
                while j < mblen && index + j < message.bytes.len() {
                    if j > 0 {
                        hex.push(' ');
                    };
                    let b = message.bytes[index + j] as i32;
                    let hi = b / 16;
                    let lo = b % 16;
                    hex.push_str("0x");
                    let mut hi_ch = char::from_u32((48 + hi) as u32).unwrap_or('0');
                    if hi >= 10 {
                        hi_ch = char::from_u32((87 + hi) as u32).unwrap_or('a');
                    };
                    let mut lo_ch = char::from_u32((48 + lo) as u32).unwrap_or('0');
                    if lo >= 10 {
                        lo_ch = char::from_u32((87 + lo) as u32).unwrap_or('a');
                    };
                    hex.push(hi_ch);
                    hex.push(lo_ch);
                    j += 1;
                }
                return TextValue::Error(make_sql_error_owned(
                    RECEIVE_CHARACTER_NOT_IN_REPERTOIRE,
                    hex,
                ));
            };
            let mut code = lead;
            if length == 2 {
                code = lead % 32;
            } else if length == 3 {
                code = lead % 16;
            } else if length == 4 {
                code = lead % 8;
            };
            let mut position: usize = 1;
            let width = usize::try_from(length).unwrap_or(0);
            while position < width {
                code = code * 64 + (message.bytes[index + position] as i32) % 64;
                position += 1;
            }
            output.push(char::from_u32(code as u32).unwrap_or(' '));
            index = index + width;
        }
        return TextValue::Value(output);
    };
    text_unresolved(flavor)
}

// The bytes a received text took, which are its UTF8 encoding.
fn receive_utf8_length(value: &str) -> i32 {
    let characters: Vec<char> = value.chars().collect();
    let mut length: i32 = 0;
    let mut index: usize = 0;
    while index < characters.len() {
        let code = characters[index] as i32;
        if code < 128 {
            length = length + 1;
        } else if code < 2048 {
            length = length + 2;
        } else if code < 65536 {
            length = length + 3;
        } else {
            length = length + 4;
        };
        index += 1;
    }
    length
}

pub fn sql__pg_catalog__textrecv__df5v(input: ByteaValue, client_utf8: bool, server_utf8: bool) -> TextValue {
    text_receive_context(input, client_utf8, server_utf8)
}

// varchar_input and bpchar_input make the checks of the varchar and bpchar length coercions
// applied implicitly: only spaces may be clipped, and bpchar pads to its length.
pub fn sql__pg_catalog__varcharrecv__5twv(
    input: ByteaValue,
    _element: OidValue,
    modifier: Int4Value,
    client_utf8: bool,
    server_utf8: bool,
) -> TextValue {
    let received = text_receive_context(input, client_utf8, server_utf8);
    sql__pg_catalog__varchar__2rhn(received, modifier, BoolValue::Value(false))
}

pub fn sql__pg_catalog__bpcharrecv__omb9(
    input: ByteaValue,
    _element: OidValue,
    modifier: Int4Value,
    client_utf8: bool,
    server_utf8: bool,
) -> TextValue {
    let received = text_receive_context(input, client_utf8, server_utf8);
    sql__pg_catalog__bpchar__2uas(received, modifier, BoolValue::Value(false))
}

pub fn sql__pg_catalog__namerecv__em4s(
    input: ByteaValue,
    client_utf8: bool,
    server_utf8: bool,
    identifier_limit: i32,
) -> TextValue {
    let limit = identifier_limit;
    let text = text_receive_context(input, client_utf8, server_utf8);
    if let TextValue::Value(value) = text {
        // NAMEDATALEN is one more than the longest identifier the deployment allows. Without it,
        // a name is known to fit only within what every server keeps whole.
        let length = receive_utf8_length(value.as_str());
        if limit < 0 {
            if length > IDENTIFIER_BYTES_EVERY_SERVER_KEEPS {
                return text_unresolved(resolution_context(0));
            };
            return TextValue::Value(value);
        };
        if length >= limit + 1 {
            return TextValue::Error(make_sql_error_message(RECEIVE_NAME_TOO_LONG, "identifier too long"));
        };
        return TextValue::Value(value);
    };
    text
}

// enum_recv reads the label as text in the client's encoding and finds it among the enum's
// labels, which are given in their sort order; a label longer than any name fails as one no label
// matches, with the same error.
pub fn sql__pg_catalog__enum_recv__fen3(
    input: ByteaValue,
    labels: &str,
    count: i32,
    type_name: &str,
    client_utf8: bool,
    server_utf8: bool,
) -> EnumValue {
    let text = text_receive_context(input, client_utf8, server_utf8);
    scalar_enum_from_text(text, labels, count, type_name)
}

pub fn sql__pg_catalog__json_recv__acs2(input: ByteaValue, client_utf8: bool, server_utf8: bool) -> JsonValue {
    json_from_text(text_receive_context(input, client_utf8, server_utf8))
}

pub fn sql__pg_catalog__jsonb_recv__bkep(input: ByteaValue, client_utf8: bool, server_utf8: bool) -> JsonbValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return JsonbValue::Error(error);
    };
    if input == ByteaValue::Null {
        return JsonbValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 1);
        if message.failed {
            return JsonbValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let version = receive_unsigned(&message, 1);
        if version != 1i64 {
            return JsonbValue::Error(sql_error_with_i64(
                RECEIVE_INTERNAL_ERROR,
                "unsupported jsonb version number ",
                version,
                "",
            ));
        };
        let mut rest = String::new();
        let mut index: usize = message.cursor;
        while index < message.bytes.len() {
            rest = bytea_append_byte(rest, message.bytes[index] as i32);
            index += 1;
        }
        let text = text_receive_context(ByteaValue::Value(rest), client_utf8, server_utf8);
        return jsonb_from_text_context(text, server_utf8);
    };
    jsonb_unresolved(flavor)
}

pub fn sql__pg_catalog__boolrecv__kjbs(input: ByteaValue, whole: bool) -> BoolValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return BoolValue::Error(error);
    };
    if input == ByteaValue::Null {
        return BoolValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 1);
        if message.failed {
            return BoolValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message"));
        };
        if receive_unread(&message, whole) {
            return BoolValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return BoolValue::Value(receive_unsigned(&message, 1) != 0i64);
    };
    bool_unresolved(flavor)
}

pub fn sql__pg_catalog__charrecv__a7nt(input: ByteaValue, whole: bool) -> InternalCharValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return InternalCharValue::Error(error);
    };
    if input == ByteaValue::Null {
        return InternalCharValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 1);
        if message.failed {
            return InternalCharValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message"));
        };
        if receive_unread(&message, whole) {
            return InternalCharValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return InternalCharValue::Value(receive_unsigned(&message, 1) as i32);
    };
    internal_char_unresolved(flavor)
}

pub fn sql__pg_catalog__int2recv__exrz(input: ByteaValue, whole: bool) -> Int2Value {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return Int2Value::Error(error);
    };
    if input == ByteaValue::Null {
        return Int2Value::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 2);
        if message.failed {
            return Int2Value::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return Int2Value::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return Int2Value::Value(receive_signed(&message, 2) as i32);
    };
    int2_unresolved(flavor)
}

pub fn sql__pg_catalog__int4recv__hhzk(input: ByteaValue, whole: bool) -> Int4Value {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return Int4Value::Error(error);
    };
    if input == ByteaValue::Null {
        return Int4Value::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 4);
        if message.failed {
            return Int4Value::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return Int4Value::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return Int4Value::Value(receive_signed(&message, 4) as i32);
    };
    int4_unresolved(flavor)
}

pub fn sql__pg_catalog__int8recv__mgdy(input: ByteaValue, whole: bool) -> Int8Value {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return Int8Value::Error(error);
    };
    if input == ByteaValue::Null {
        return Int8Value::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 8);
        if message.failed {
            return Int8Value::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return Int8Value::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return Int8Value::Value(receive_signed(&message, 8));
    };
    int8_unresolved(flavor)
}

pub fn sql__pg_catalog__oidrecv__aga1(input: ByteaValue, whole: bool) -> OidValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return OidValue::Error(error);
    };
    if input == ByteaValue::Null {
        return OidValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 4);
        if message.failed {
            return OidValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return OidValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return OidValue::Value(receive_unsigned(&message, 4));
    };
    oid_unresolved(flavor)
}

// The IEEE bits as sent, payload and all.
pub fn sql__pg_catalog__float4recv__adho(input: ByteaValue, whole: bool) -> Float4Value {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return Float4Value::Error(error);
    };
    if input == ByteaValue::Null {
        return Float4Value::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 4);
        if message.failed {
            return Float4Value::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return Float4Value::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return Float4Value::Value(receive_signed(&message, 4) as i32);
    };
    float4_unresolved(flavor)
}

pub fn sql__pg_catalog__float8recv__2eo6(input: ByteaValue, whole: bool) -> Float8Value {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return Float8Value::Error(error);
    };
    if input == ByteaValue::Null {
        return Float8Value::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 8);
        if message.failed {
            return Float8Value::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return Float8Value::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return Float8Value::Value(receive_signed(&message, 8));
    };
    float8_unresolved(flavor)
}

pub fn sql__pg_catalog__bytearecv__qx1c(input: ByteaValue) -> ByteaValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return ByteaValue::Error(error);
    };
    if input == ByteaValue::Null {
        return ByteaValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_buffer(data.as_str());
        let mut output = String::new();
        let mut index: usize = 0;
        while index < message.bytes.len() {
            output = bytea_append_byte(output, message.bytes[index] as i32);
            index += 1;
        }
        return ByteaValue::Value(output);
    };
    bytea_unresolved(flavor)
}

pub fn sql__pg_catalog__uuid_recv__aac1(input: ByteaValue, whole: bool) -> UuidValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return UuidValue::Error(error);
    };
    if input == ByteaValue::Null {
        return UuidValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 16);
        if message.failed {
            return UuidValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return UuidValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        let bytes = message.bytes;
        return UuidValue::Value(Uuid {
            word0: (bytes[0] as i32) * 256 + (bytes[1] as i32),
            word1: (bytes[2] as i32) * 256 + (bytes[3] as i32),
            word2: (bytes[4] as i32) * 256 + (bytes[5] as i32),
            word3: (bytes[6] as i32) * 256 + (bytes[7] as i32),
            word4: (bytes[8] as i32) * 256 + (bytes[9] as i32),
            word5: (bytes[10] as i32) * 256 + (bytes[11] as i32),
            word6: (bytes[12] as i32) * 256 + (bytes[13] as i32),
            word7: (bytes[14] as i32) * 256 + (bytes[15] as i32),
        });
    };
    uuid_unresolved(flavor)
}

// Limited to the range date input accepts; the infinities pass.
pub fn sql__pg_catalog__date_recv__43qn(input: ByteaValue, whole: bool) -> DateValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return DateValue::Error(error);
    };
    if input == ByteaValue::Null {
        return DateValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 4);
        if message.failed {
            return DateValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let result = receive_signed(&message, 4) as i32;
        let finite = result != -2147483647 - 1 && result != 2147483647;
        let epoch = RECEIVE_POSTGRES_EPOCH_JDATE as i32;
        if finite && (result < 0 - epoch || result >= RECEIVE_DATE_END_JULIAN - epoch) {
            return DateValue::Error(make_sql_error_message(RECEIVE_DATETIME_VALUE_OUT_OF_RANGE, "date out of range"));
        };
        if receive_unread(&message, whole) {
            return DateValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return DateValue::Value(result);
    };
    date_unresolved(flavor)
}

// A modifier other than none changes the value, and a parameter is received without one.
pub fn sql__pg_catalog__time_recv__fzv4(input: ByteaValue, _element: OidValue, modifier: Int4Value, whole: bool) -> TimeValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return TimeValue::Error(error);
    };
    if input == ByteaValue::Null {
        return TimeValue::Null;
    };
    if modifier != Int4Value::Value(-1) {
        return TimeValue::Unimplemented;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 8);
        if message.failed {
            return TimeValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let result = receive_signed(&message, 8);
        if result < 0i64 || result > RECEIVE_USECS_PER_DAY {
            return TimeValue::Error(make_sql_error_message(RECEIVE_DATETIME_VALUE_OUT_OF_RANGE, "time out of range"));
        };
        if receive_unread(&message, whole) {
            return TimeValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return TimeValue::Value(result);
    };
    time_unresolved(flavor)
}

pub fn sql__pg_catalog__timetz_recv__mq0y(input: ByteaValue, _element: OidValue, modifier: Int4Value, whole: bool) -> TimetzValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return TimetzValue::Error(error);
    };
    if input == ByteaValue::Null {
        return TimetzValue::Null;
    };
    if modifier != Int4Value::Value(-1) {
        return TimetzValue::Unimplemented;
    };
    if let ByteaValue::Value(data) = input {
        let clock = receive_take(receive_buffer(data.as_str()), 8);
        if clock.failed {
            return TimetzValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let time = receive_signed(&clock, 8);
        if time < 0i64 || time > RECEIVE_USECS_PER_DAY {
            return TimetzValue::Error(make_sql_error_message(RECEIVE_DATETIME_VALUE_OUT_OF_RANGE, "time out of range"));
        };
        let message = receive_take(clock, 4);
        if message.failed {
            return TimetzValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let zone = receive_signed(&message, 4) as i32;
        if zone <= 0 - RECEIVE_TZDISP_LIMIT || zone >= RECEIVE_TZDISP_LIMIT {
            return TimetzValue::Error(make_sql_error_message(RECEIVE_INVALID_TIME_ZONE_DISPLACEMENT, "time zone displacement out of range"));
        };
        if receive_unread(&message, whole) {
            return TimetzValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return TimetzValue::Value(TimetzPayload { time: time, zone: zone });
    };
    timetz_unresolved(flavor)
}

// timestamp2tm fails for a Julian day outside an int; IS_VALID_TIMESTAMP bounds what remains.
// Neither depends on the zone timestamptz_recv converts to.
fn receive_timestamp_valid(timestamp: i64) -> bool {
    if timestamp == -9223372036854775807i64 - 1i64 || timestamp == 9223372036854775807i64 {
        return true;
    };
    let mut time = timestamp;
    let mut date = time / RECEIVE_USECS_PER_DAY;
    if date != 0i64 {
        time = time - date * RECEIVE_USECS_PER_DAY;
    };
    if time < 0i64 {
        date = date - 1i64;
    };
    date = date + RECEIVE_POSTGRES_EPOCH_JDATE;
    if date < 0i64 || date > 2147483647i64 {
        return false;
    };
    RECEIVE_MIN_TIMESTAMP <= timestamp && timestamp < RECEIVE_END_TIMESTAMP
}

pub fn sql__pg_catalog__timestamp_recv__5r64(input: ByteaValue, _element: OidValue, modifier: Int4Value, whole: bool) -> TimestampValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return TimestampValue::Error(error);
    };
    if input == ByteaValue::Null {
        return TimestampValue::Null;
    };
    if modifier != Int4Value::Value(-1) {
        return TimestampValue::Unimplemented;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 8);
        if message.failed {
            return TimestampValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let result = receive_signed(&message, 8);
        if receive_timestamp_valid(result) == false {
            return TimestampValue::Error(make_sql_error_message(RECEIVE_DATETIME_VALUE_OUT_OF_RANGE, "timestamp out of range"));
        };
        if receive_unread(&message, whole) {
            return TimestampValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return TimestampValue::Value(result);
    };
    timestamp_unresolved(flavor)
}

pub fn sql__pg_catalog__timestamptz_recv__ea7x(input: ByteaValue, _element: OidValue, modifier: Int4Value, whole: bool) -> TimestamptzValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return TimestamptzValue::Error(error);
    };
    if input == ByteaValue::Null {
        return TimestamptzValue::Null;
    };
    if modifier != Int4Value::Value(-1) {
        return TimestamptzValue::Unimplemented;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 8);
        if message.failed {
            return TimestamptzValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let result = receive_signed(&message, 8);
        if receive_timestamp_valid(result) == false {
            return TimestamptzValue::Error(make_sql_error_message(RECEIVE_DATETIME_VALUE_OUT_OF_RANGE, "timestamp out of range"));
        };
        if receive_unread(&message, whole) {
            return TimestamptzValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return TimestamptzValue::Value(result);
    };
    timestamptz_unresolved(flavor)
}

pub fn sql__pg_catalog__interval_recv__nkkk(input: ByteaValue, _element: OidValue, modifier: Int4Value, whole: bool) -> IntervalValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return IntervalValue::Error(error);
    };
    if input == ByteaValue::Null {
        return IntervalValue::Null;
    };
    if modifier != Int4Value::Value(-1) {
        return IntervalValue::Unimplemented;
    };
    if let ByteaValue::Value(data) = input {
        let clock = receive_take(receive_buffer(data.as_str()), 8);
        let days = receive_take(clock.clone(), 4);
        let message = receive_take(days.clone(), 4);
        if message.failed {
            return IntervalValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return IntervalValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return IntervalValue::Value(IntervalPayload {
            months: receive_signed(&message, 4) as i32,
            days: receive_signed(&days, 4) as i32,
            time: receive_signed(&clock, 8),
        });
    };
    interval_unresolved(flavor)
}

pub fn sql__pg_catalog__numeric_recv__hyf6(input: ByteaValue, _element: OidValue, modifier: Int4Value, whole: bool) -> NumericValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return NumericValue::Error(error);
    };
    if input == ByteaValue::Null {
        return NumericValue::Null;
    };
    if modifier != Int4Value::Value(-1) {
        return NumericValue::Unimplemented;
    };
    if let ByteaValue::Value(data) = input {
        let length = receive_take(receive_buffer(data.as_str()), 2);
        let weight = receive_take(length.clone(), 2);
        let sign = receive_take(weight.clone(), 2);
        if sign.failed {
            return NumericValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let wire_sign = receive_unsigned(&sign, 2) as i32;
        // NUMERIC_POS, NUMERIC_NEG, NUMERIC_NAN, NUMERIC_PINF and NUMERIC_NINF.
        if wire_sign != 0 && wire_sign != 16384 && wire_sign != 49152 && wire_sign != 53248 && wire_sign != 61440 {
            return NumericValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid sign in external \"numeric\" value"));
        };
        let scale = receive_take(sign, 2);
        if scale.failed {
            return NumericValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let dscale = receive_unsigned(&scale, 2) as i32;
        if dscale % 16384 != dscale {
            return NumericValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid scale in external \"numeric\" value"));
        };
        let narrow_count = receive_unsigned(&length, 2) as i32;
        let count = usize::try_from(narrow_count).unwrap_or(0);
        let mut digits: Vec<usize> = Vec::new();
        let mut message = scale;
        let mut index: usize = 0;
        while index < count {
            message = receive_take(message, 2);
            if message.failed {
                return NumericValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
            };
            let digit = receive_signed(&message, 2) as i32;
            if digit < 0 || digit >= RECEIVE_NBASE {
                return NumericValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid digit in external \"numeric\" value"));
            };
            digits.push(usize::try_from(digit).unwrap_or(0));
            index += 1;
        }
        let mut result = NumericValue::Value(numeric_var_special(NUMERIC_SIGN_NAN));
        if wire_sign == 53248 {
            result = NumericValue::Value(numeric_var_special(NUMERIC_SIGN_PINF));
        } else if wire_sign == 61440 {
            result = NumericValue::Value(numeric_var_special(NUMERIC_SIGN_NINF));
        } else if wire_sign != 49152 {
            let mut var_sign: i32 = 1;
            if wire_sign == 16384 {
                var_sign = -1;
            };
            let value = NumericVar {
                sign: var_sign,
                weight: receive_signed(&weight, 2) as i32,
                dscale: dscale,
                digits: digits,
            };
            result = numeric_var_result(numeric_var_trunc(value, dscale));
        };
        if let NumericValue::Error(_) = result {
            return result;
        };
        if receive_unread(&message, whole) {
            return NumericValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return result;
    };
    numeric_unresolved(flavor)
}

// pq_getmsgfloat8 for each coordinate, in order: the bits as sent, payload and all.
fn receive_coordinates(message: ReceiveMessage, count: usize) -> ReceiveMessage {
    let mut taken = message;
    let mut index: usize = 0;
    while index < count {
        taken = receive_take(taken, 8);
        index += 1;
    }
    taken
}

// The coordinate at an index among those just taken.
fn receive_coordinate(message: &ReceiveMessage, count: usize, index: usize) -> i64 {
    let mut result: i64 = 0i64;
    let mut position: usize = message.cursor;
    let mut back = index;
    while back < count {
        position = position - 8;
        back += 1;
    }
    let end = position + 8;
    while position < end {
        let mut byte = message.bytes[position] as i32;
        if position + 8 == end && byte >= 128 {
            byte = byte - 256;
        };
        let wide_byte = byte as i64;
        result = result * 256i64 + wide_byte;
        position += 1;
    }
    result
}

fn receive_float8_less(left: i64, right: i64) -> bool {
    float8_compare(make_float8_bits(left), make_float8_bits(right)) == Int4Value::Value(-1)
}

pub fn sql__pg_catalog__point_recv__22ts(input: ByteaValue, whole: bool) -> PointValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return PointValue::Error(error);
    };
    if input == ByteaValue::Null {
        return PointValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_coordinates(receive_buffer(data.as_str()), 2);
        if message.failed {
            return PointValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return PointValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return make_point_bits(receive_coordinate(&message, 2, 0), receive_coordinate(&message, 2, 1));
    };
    point_unresolved(flavor)
}

// FPzero: within EPSILON of zero, which no NaN is.
pub fn sql__pg_catalog__line_recv__jo5d(input: ByteaValue, whole: bool) -> LineValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return LineValue::Error(error);
    };
    if input == ByteaValue::Null {
        return LineValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_coordinates(receive_buffer(data.as_str()), 3);
        if message.failed {
            return LineValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let a = receive_coordinate(&message, 3, 0);
        let b = receive_coordinate(&message, 3, 1);
        let c = receive_coordinate(&message, 3, 2);
        if float8_number(a).abs() <= 0.000001f64 && float8_number(b).abs() <= 0.000001f64 {
            return LineValue::Error(make_sql_error_message(
                RECEIVE_INVALID_BINARY_REPRESENTATION,
                "invalid line specification: A and B cannot both be zero",
            ));
        };
        if receive_unread(&message, whole) {
            return LineValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return make_stored_line_bits(a, b, c);
    };
    line_unresolved(flavor)
}

pub fn sql__pg_catalog__lseg_recv__bd0p(input: ByteaValue, whole: bool) -> LsegValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return LsegValue::Error(error);
    };
    if input == ByteaValue::Null {
        return LsegValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_coordinates(receive_buffer(data.as_str()), 4);
        if message.failed {
            return LsegValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return LsegValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return make_lseg_bits(
            receive_coordinate(&message, 4, 0),
            receive_coordinate(&message, 4, 1),
            receive_coordinate(&message, 4, 2),
            receive_coordinate(&message, 4, 3),
        );
    };
    lseg_unresolved(flavor)
}

// The high corner is sent first; corners out of order are swapped by float8_lt.
pub fn sql__pg_catalog__box_recv__mvhd(input: ByteaValue, whole: bool) -> BoxValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return BoxValue::Error(error);
    };
    if input == ByteaValue::Null {
        return BoxValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_coordinates(receive_buffer(data.as_str()), 4);
        if message.failed {
            return BoxValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return BoxValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        let mut high_x = receive_coordinate(&message, 4, 0);
        let mut high_y = receive_coordinate(&message, 4, 1);
        let mut low_x = receive_coordinate(&message, 4, 2);
        let mut low_y = receive_coordinate(&message, 4, 3);
        if receive_float8_less(high_x, low_x) {
            let x = high_x;
            high_x = low_x;
            low_x = x;
        };
        if receive_float8_less(high_y, low_y) {
            let y = high_y;
            high_y = low_y;
            low_y = y;
        };
        return make_box_bits(high_x, high_y, low_x, low_y);
    };
    box_unresolved(flavor)
}

// The points of a path or polygon after its count: the count is checked, then the allocation of
// its size (MaxAllocSize), then each point is read.
fn receive_points(
    message: ReceiveMessage,
    count: i64,
    header: i64,
    type_name: &str,
    whole: bool,
) -> GeometryReceivedPoints {
    let mut points: Vec<PointPayload> = Vec::new();
    if count <= 0i64 || count >= (2147483647i64 - header) / 16i64 {
        let mut text = "invalid number of points in external \"".to_owned();
        text.push_str(type_name);
        text.push_str("\" value");
        return GeometryReceivedPoints {
            points,
            error: OptionalSqlError::Error(make_sql_error_owned(RECEIVE_INVALID_BINARY_REPRESENTATION, text)),
        };
    };
    let size = header + 16i64 * count;
    if size > RECEIVE_MAX_ALLOC_SIZE {
        return GeometryReceivedPoints {
            points,
            error: OptionalSqlError::Error(sql_error_palloc(RECEIVE_INTERNAL_ERROR, size)),
        };
    };
    let mut taken = message;
    let mut read: i64 = 0i64;
    while read < count {
        taken = receive_coordinates(taken, 2);
        if taken.failed {
            return GeometryReceivedPoints {
                points,
                error: OptionalSqlError::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message")),
            };
        };
        points.push(PointPayload {
            x: receive_coordinate(&taken, 2, 0),
            y: receive_coordinate(&taken, 2, 1),
            wire_known: true,
        });
        read = read + 1i64;
    }
    if receive_unread(&taken, whole) {
        return GeometryReceivedPoints {
            points,
            error: OptionalSqlError::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format")),
        };
    };
    GeometryReceivedPoints { points, error: OptionalSqlError::None }
}

struct GeometryReceivedPoints {
    points: Vec<PointPayload>,
    error: OptionalSqlError,
}

// offsetof(PATH, p) is 16: the varlena header, the count, the closed flag and padding.
pub fn sql__pg_catalog__path_recv__a948(input: ByteaValue, whole: bool) -> PathValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return PathValue::Error(error);
    };
    if input == ByteaValue::Null {
        return PathValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let closed = receive_take(receive_buffer(data.as_str()), 1);
        if closed.failed {
            return PathValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message"));
        };
        let is_closed = receive_unsigned(&closed, 1) != 0i64;
        let counted = receive_take(closed, 4);
        if counted.failed {
            return PathValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let count = receive_signed(&counted, 4);
        let received = receive_points(counted, count, 16i64, "path", whole);
        let failure = received.error;
        if let OptionalSqlError::Error(error) = failure {
            return PathValue::Error(error);
        };
        return make_path_value(PathPayload { closed: is_closed, points: received.points });
    };
    path_unresolved(flavor)
}

// offsetof(POLYGON, p) is 40: the varlena header, the count and the bounding box, which
// make_bound_box computes from the points.
pub fn sql__pg_catalog__poly_recv__fiyb(input: ByteaValue, whole: bool) -> PolygonValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return PolygonValue::Error(error);
    };
    if input == ByteaValue::Null {
        return PolygonValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let counted = receive_take(receive_buffer(data.as_str()), 4);
        if counted.failed {
            return PolygonValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let count = receive_signed(&counted, 4);
        let received = receive_points(counted, count, 40i64, "polygon", whole);
        let failure = received.error;
        if let OptionalSqlError::Error(error) = failure {
            return PolygonValue::Error(error);
        };
        return make_polygon_points(PolygonPayload { points: received.points, bounds: BoxValue::Unknown });
    };
    polygon_unresolved(flavor)
}

// A negative radius fails; NaN is accepted.
pub fn sql__pg_catalog__circle_recv__scps(input: ByteaValue, whole: bool) -> CircleValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return CircleValue::Error(error);
    };
    if input == ByteaValue::Null {
        return CircleValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_coordinates(receive_buffer(data.as_str()), 3);
        if message.failed {
            return CircleValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let radius = receive_coordinate(&message, 3, 2);
        if float8_number(radius) < 0.0f64 {
            return CircleValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid radius in external \"circle\" value"));
        };
        if receive_unread(&message, whole) {
            return CircleValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return make_circle_bits(receive_coordinate(&message, 3, 0), receive_coordinate(&message, 3, 1), radius);
    };
    circle_unresolved(flavor)
}

pub fn sql__pg_catalog__cash_recv__fxiz(input: ByteaValue, whole: bool) -> MoneyValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return MoneyValue::Error(error);
    };
    if input == ByteaValue::Null {
        return MoneyValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 8);
        if message.failed {
            return MoneyValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return MoneyValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return MoneyValue::Value(receive_signed(&message, 8));
    };
    money_unresolved(flavor)
}

// The 64 bits as sent, an unsigned position kept in a signed carrier.
pub fn sql__pg_catalog__pg_lsn_recv__680y(input: ByteaValue, whole: bool) -> PgLsnValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return PgLsnValue::Error(error);
    };
    if input == ByteaValue::Null {
        return PgLsnValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 8);
        if message.failed {
            return PgLsnValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return PgLsnValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return PgLsnValue::Value(receive_signed(&message, 8));
    };
    pg_lsn_unresolved(flavor)
}

// bit_recv and varbit_recv: the bit count, checked against VARBITMAXLEN and the type modifier,
// then the bytes holding that many bits, the first bit the high one; the bits past the count are
// zeroed (VARBIT_PAD), so only the counted bits remain.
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
        let counted = receive_take(receive_buffer(data.as_str()), 4);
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
        let mut bits = String::new();
        let start = message.cursor - usize::try_from(narrow_bytes).unwrap_or(0);
        let mut written: i64 = 0i64;
        let mut index = start;
        while index < message.cursor {
            let byte = message.bytes[index] as i32;
            let mut place: i32 = 128;
            while place > 0 && written < length {
                if byte / place % 2 == 1 {
                    bits.push('1');
                } else {
                    bits.push('0');
                };
                written = written + 1i64;
                place = place / 2;
            }
            index += 1;
        }
        return BitValue::Value(bits);
    };
    bit_unresolved(flavor)
}

pub fn sql__pg_catalog__bit_recv__hulp(input: ByteaValue, _element: OidValue, modifier: Int4Value, whole: bool) -> BitValue {
    bit_receive_context(input, modifier, false, whole)
}

pub fn sql__pg_catalog__varbit_recv__ulp5(input: ByteaValue, _element: OidValue, modifier: Int4Value, whole: bool) -> BitValue {
    bit_receive_context(input, modifier, true, whole)
}

// A fixed number of bytes as an unsigned integer, which xidrecv, cidrecv and tidrecv read with
// pq_getmsgint (a block number of four bytes, then an offset of two, for a tid).
fn receive_fixed_unsigned(input: ByteaValue, count: usize, whole: bool) -> Int8Value {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return Int8Value::Error(error);
    };
    if input == ByteaValue::Null {
        return Int8Value::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), count);
        if message.failed {
            return Int8Value::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        if receive_unread(&message, whole) {
            return Int8Value::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return Int8Value::Value(receive_unsigned(&message, count));
    };
    int8_unresolved(flavor)
}

pub fn sql__pg_catalog__xidrecv__xgod(input: ByteaValue, whole: bool) -> XidValue {
    let received = receive_fixed_unsigned(input, 4, whole);
    let mut flavor: i32 = 0;
    if let Int8Value::Unknown = received { flavor = 1; };
    if let Int8Value::Unimplemented = received { flavor = 2; };
    if let Int8Value::Error(error) = received {
        return XidValue::Error(error);
    };
    if received == Int8Value::Null {
        return XidValue::Null;
    };
    if let Int8Value::Value(value) = received {
        return XidValue::Value(value);
    };
    xid_unresolved(flavor)
}

pub fn sql__pg_catalog__cidrecv__zhgq(input: ByteaValue, whole: bool) -> CidValue {
    let received = receive_fixed_unsigned(input, 4, whole);
    let mut flavor: i32 = 0;
    if let Int8Value::Unknown = received { flavor = 1; };
    if let Int8Value::Unimplemented = received { flavor = 2; };
    if let Int8Value::Error(error) = received {
        return CidValue::Error(error);
    };
    if received == Int8Value::Null {
        return CidValue::Null;
    };
    if let Int8Value::Value(value) = received {
        return CidValue::Value(value);
    };
    cid_unresolved(flavor)
}

pub fn sql__pg_catalog__tidrecv__m0mn(input: ByteaValue, whole: bool) -> TidValue {
    let received = receive_fixed_unsigned(input, 6, whole);
    let mut flavor: i32 = 0;
    if let Int8Value::Unknown = received { flavor = 1; };
    if let Int8Value::Unimplemented = received { flavor = 2; };
    if let Int8Value::Error(error) = received {
        return TidValue::Error(error);
    };
    if received == Int8Value::Null {
        return TidValue::Null;
    };
    if let Int8Value::Value(value) = received {
        return TidValue::Value(value);
    };
    tid_unresolved(flavor)
}

// The 64 bits as sent, an unsigned identifier kept in a signed carrier.
pub fn sql__pg_catalog__xid8recv__n63x(input: ByteaValue, whole: bool) -> Xid8Value {
    let received = sql__pg_catalog__int8recv__mgdy(input, whole);
    let mut flavor: i32 = 0;
    if let Int8Value::Unknown = received { flavor = 1; };
    if let Int8Value::Unimplemented = received { flavor = 2; };
    if let Int8Value::Error(error) = received {
        return Xid8Value::Error(error);
    };
    if received == Int8Value::Null {
        return Xid8Value::Null;
    };
    if let Int8Value::Value(value) = received {
        return Xid8Value::Value(value);
    };
    xid8_unresolved(flavor)
}

// Each OID alias's receive function is oidrecv.
pub fn sql__pg_catalog__regprocrecv__0o42(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}
pub fn sql__pg_catalog__regprocedurerecv__ldt2(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}
pub fn sql__pg_catalog__regoperrecv__jpw4(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}
pub fn sql__pg_catalog__regoperatorrecv__b9ei(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}
pub fn sql__pg_catalog__regclassrecv__4miv(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}
pub fn sql__pg_catalog__regtyperecv__renr(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}
pub fn sql__pg_catalog__regconfigrecv__x8vi(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}
pub fn sql__pg_catalog__regdictionaryrecv__3ww5(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}
pub fn sql__pg_catalog__regnamespacerecv__s4bk(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}
pub fn sql__pg_catalog__regrolerecv__tzdp(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}
pub fn sql__pg_catalog__regcollationrecv__hzdx(input: ByteaValue, whole: bool) -> OidValue {
    sql__pg_catalog__oidrecv__aga1(input, whole)
}

// macaddr_recv reads six bytes; macaddr8_recv reads eight, or six from a six-byte message, with
// FF:FE between the third and fourth, each with pq_getmsgbyte.
fn mac_receive_context(input: ByteaValue, wide: bool, whole: bool) -> MacaddrValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return MacaddrValue::Error(error);
    };
    if input == ByteaValue::Null {
        return MacaddrValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_buffer(data.as_str());
        let mut count: usize = 6;
        let mut padded = false;
        if wide {
            count = 8;
            padded = message.bytes.len() == 6;
            if padded {
                count = 6;
            };
        };
        let taken = receive_take(message, count);
        if taken.failed {
            return MacaddrValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message"));
        };
        if receive_unread(&taken, whole) {
            return MacaddrValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        let bytes = taken.bytes;
        let mut octets: Vec<usize> = Vec::new();
        let mut index: usize = 0;
        while index < count {
            if padded && index == 3 {
                octets.push(255);
                octets.push(254);
            };
            octets.push(bytes[index]);
            index += 1;
        }
        while octets.len() < 8 {
            octets.push(0);
        }
        return MacaddrValue::Value(MacAddress {
            word0: (octets[0] as i32) * 256 + (octets[1] as i32),
            word1: (octets[2] as i32) * 256 + (octets[3] as i32),
            word2: (octets[4] as i32) * 256 + (octets[5] as i32),
            word3: (octets[6] as i32) * 256 + (octets[7] as i32),
        });
    };
    macaddr_unresolved(flavor)
}

pub fn sql__pg_catalog__macaddr_recv__28ms(input: ByteaValue, whole: bool) -> MacaddrValue {
    mac_receive_context(input, false, whole)
}

pub fn sql__pg_catalog__macaddr8_recv__kzl1(input: ByteaValue, whole: bool) -> Macaddr8Value {
    let received = mac_receive_context(input, true, whole);
    let mut flavor: i32 = 0;
    if let MacaddrValue::Unknown = received { flavor = 1; };
    if let MacaddrValue::Unimplemented = received { flavor = 2; };
    if let MacaddrValue::Error(error) = received {
        return Macaddr8Value::Error(error);
    };
    if received == MacaddrValue::Null {
        return Macaddr8Value::Null;
    };
    if let MacaddrValue::Value(address) = received {
        return Macaddr8Value::Value(address);
    };
    macaddr8_unresolved(flavor)
}

// network_recv: the family, the mask bits, the ignored cidr flag and the address length, each one
// byte, then the address; a cidr's bits past the mask must be zero (addressOK).
fn network_receive_context(input: ByteaValue, cidr: bool, whole: bool) -> NetworkValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return NetworkValue::Error(error);
    };
    if input == ByteaValue::Null {
        return NetworkValue::Null;
    };
    let mut kind = "inet".to_owned();
    if cidr {
        kind = "cidr".to_owned();
    };
    if let ByteaValue::Value(data) = input {
        let family_byte = receive_take(receive_buffer(data.as_str()), 1);
        if family_byte.failed {
            return NetworkValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message"));
        };
        let family = receive_unsigned(&family_byte, 1);
        // PGSQL_AF_INET and PGSQL_AF_INET6.
        if family != 2i64 && family != 3i64 {
            return NetworkValue::Error(sql_error_with_text(
                RECEIVE_INVALID_BINARY_REPRESENTATION,
                "invalid address family in external \"",
                kind.as_str(),
                "\" value",
            ));
        };
        let mut size: i64 = 4i64;
        if family == 3i64 {
            size = 16i64;
        };
        let bits_byte = receive_take(family_byte, 1);
        if bits_byte.failed {
            return NetworkValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message"));
        };
        let bits = receive_unsigned(&bits_byte, 1);
        if bits > size * 8i64 {
            return NetworkValue::Error(sql_error_with_text(
                RECEIVE_INVALID_BINARY_REPRESENTATION,
                "invalid bits in external \"",
                kind.as_str(),
                "\" value",
            ));
        };
        let flag_byte = receive_take(bits_byte, 1);
        if flag_byte.failed {
            return NetworkValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message"));
        };
        let length_byte = receive_take(flag_byte, 1);
        if length_byte.failed {
            return NetworkValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message"));
        };
        if receive_unsigned(&length_byte, 1) != size {
            return NetworkValue::Error(sql_error_with_text(
                RECEIVE_INVALID_BINARY_REPRESENTATION,
                "invalid length in external \"",
                kind.as_str(),
                "\" value",
            ));
        };
        let narrow_size = size as i32;
        let message = receive_take(length_byte, usize::try_from(narrow_size).unwrap_or(0));
        if message.failed {
            return NetworkValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message"));
        };
        let start = message.cursor - usize::try_from(narrow_size).unwrap_or(0);
        let mut octets: Vec<usize> = Vec::new();
        let mut index = start;
        while index < message.cursor {
            octets.push(message.bytes[index]);
            index += 1;
        }
        while octets.len() < 16 {
            octets.push(0);
        }
        let mut version: usize = 4;
        if family == 3i64 {
            version = 6;
        };
        let address = NetworkAddress {
            family: version,
            prefix: bits as i32,
            word0: (octets[0] as i32) * 256 + (octets[1] as i32),
            word1: (octets[2] as i32) * 256 + (octets[3] as i32),
            word2: (octets[4] as i32) * 256 + (octets[5] as i32),
            word3: (octets[6] as i32) * 256 + (octets[7] as i32),
            word4: (octets[8] as i32) * 256 + (octets[9] as i32),
            word5: (octets[10] as i32) * 256 + (octets[11] as i32),
            word6: (octets[12] as i32) * 256 + (octets[13] as i32),
            word7: (octets[14] as i32) * 256 + (octets[15] as i32),
        };
        if cidr && network_cidr_host_bits_zero(address) == false {
            return NetworkValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid external \"cidr\" value"));
        };
        if receive_unread(&message, whole) {
            return NetworkValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return NetworkValue::Value(address);
    };
    network_unresolved(flavor)
}

pub fn sql__pg_catalog__inet_recv__3iwd(input: ByteaValue, whole: bool) -> NetworkValue {
    network_receive_context(input, false, whole)
}

pub fn sql__pg_catalog__cidr_recv__j4pq(input: ByteaValue, whole: bool) -> NetworkValue {
    network_receive_context(input, true, whole)
}

// pg_snapshot_recv: the in-progress count, xmin and xmax, then the in-progress identifiers in
// order between them, a repeat dropped; any of these out of place is "invalid external pg_snapshot
// data". PG_SNAPSHOT_MAX_NXIP is what MaxAllocSize leaves past the header, in eight-byte entries.
fn snapshot_receive_context(input: ByteaValue, whole: bool) -> SnapshotValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return SnapshotValue::Error(error);
    };
    if input == ByteaValue::Null {
        return SnapshotValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let counted = receive_take(receive_buffer(data.as_str()), 4);
        if counted.failed {
            return SnapshotValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let count = receive_signed(&counted, 4);
        if count < 0i64 || count > (RECEIVE_MAX_ALLOC_SIZE - 24i64) / 8i64 {
            return SnapshotValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid external pg_snapshot data"));
        };
        let lower = receive_take(counted, 8);
        let upper = receive_take(lower.clone(), 8);
        if upper.failed {
            return SnapshotValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let xmin = receive_signed(&lower, 8);
        let xmax = receive_signed(&upper, 8);
        if xmin == 0i64 || xmax == 0i64 || snapshot_xid_order(xmax, xmin) < 0 {
            return SnapshotValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid external pg_snapshot data"));
        };
        let mut xip: Vec<SnapshotXid> = Vec::new();
        let mut last: i64 = 0i64;
        let mut message = upper;
        let mut read: i64 = 0i64;
        while read < count {
            message = receive_take(message, 8);
            if message.failed {
                return SnapshotValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
            };
            let current = receive_signed(&message, 8);
            if snapshot_xid_order(current, last) < 0
                || snapshot_xid_order(current, xmin) < 0
                || snapshot_xid_order(xmax, current) < 0
            {
                return SnapshotValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid external pg_snapshot data"));
            };
            if current != last {
                xip.push(SnapshotXid { bits: current });
                last = current;
            };
            read = read + 1i64;
        }
        if receive_unread(&message, whole) {
            return SnapshotValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return SnapshotValue::Value(SnapshotPayload { xmin, xmax, xip });
    };
    snapshot_unresolved(flavor)
}

pub fn sql__pg_catalog__pg_snapshot_recv__6omf(input: ByteaValue, whole: bool) -> SnapshotValue {
    snapshot_receive_context(input, whole)
}

pub fn sql__pg_catalog__txid_snapshot_recv__8vzg(input: ByteaValue, whole: bool) -> SnapshotValue {
    snapshot_receive_context(input, whole)
}

const RECEIVE_INVALID_PARAMETER_VALUE: u32 = 3452619;
const RECEIVE_INVALID_XML_DOCUMENT: u32 = 3452566;
const RECEIVE_INVALID_XML_CONTENT: u32 = 3452567;

// jsonpath_recv: a version byte, which must be JSONPATH_VERSION, then the path's text in the
// client's encoding.
pub fn sql__pg_catalog__jsonpath_recv__kcwy(
    input: ByteaValue,
    c_collation: bool,
    client_utf8: bool,
    server_utf8: bool,
) -> JsonpathValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return JsonpathValue::Error(error);
    };
    if input == ByteaValue::Null {
        return JsonpathValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 1);
        if message.failed {
            return JsonpathValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let version = receive_unsigned(&message, 1);
        if version != 1i64 {
            return JsonpathValue::Error(sql_error_with_i64(
                RECEIVE_INTERNAL_ERROR,
                "unsupported jsonpath version number: ",
                version,
                "",
            ));
        };
        let mut rest = String::new();
        let mut index: usize = message.cursor;
        while index < message.bytes.len() {
            rest = bytea_append_byte(rest, message.bytes[index] as i32);
            index += 1;
        }
        let text = text_receive_context(ByteaValue::Value(rest), client_utf8, server_utf8);
        return jsonpath_from_text(text, c_collation, server_utf8);
    };
    jsonpath_unresolved(flavor)
}

fn xml_receive_space(source: &ReceiveMessage, index: usize) -> bool {
    index < source.bytes.len() && (source.bytes[index] == 32 || source.bytes[index] == 9 || source.bytes[index] == 10 || source.bytes[index] == 13)
}

fn xml_receive_at(source: &ReceiveMessage, index: usize, word: &str) -> bool {
    let characters: Vec<char> = word.chars().collect();
    let mut offset: usize = 0;
    while offset < characters.len() {
        if index + offset >= source.bytes.len() || (source.bytes[index + offset] as i32) != (characters[offset] as i32) {
            return false;
        };
        offset += 1;
    }
    true
}

fn xml_receive_skip_space(source: &ReceiveMessage, start: usize) -> usize {
    let mut index = start;
    while xml_receive_space(source, index) {
        index += 1;
    }
    index
}

// The end of a quoted value starting at `start`, or the length for none: xmlStrchr finds the
// closing quote before the string's NUL.
fn xml_receive_quoted_end(source: &ReceiveMessage, start: usize) -> usize {
    if start >= source.bytes.len() || (source.bytes[start] != 34 && source.bytes[start] != 39) {
        return source.bytes.len();
    };
    let mut index = start + 1;
    while index < source.bytes.len() && source.bytes[index] != source.bytes[start] {
        index += 1;
    }
    index
}

// The encoding parse_xml_decl finds in an XML declaration, or NULL where it finds none: "<?xml", XML space, version="...", XML space, encoding="...". The bytes
// end at the first NUL, which ends the server's C string.
fn xml_receive_declared_encoding(source: &ReceiveMessage) -> ByteaValue {
    let mut position: usize = 5;
    if xml_receive_at(source, 0, "<?xml") == false || xml_receive_space(source, position) == false {
        return ByteaValue::Null;
    };
    position = xml_receive_skip_space(source, position);
    if xml_receive_at(source, position, "version") == false {
        return ByteaValue::Null;
    };
    position = xml_receive_skip_space(source, position + 7);
    if position >= source.bytes.len() || source.bytes[position] != 61 {
        return ByteaValue::Null;
    };
    position = xml_receive_skip_space(source, position + 1);
    let version_end = xml_receive_quoted_end(source, position);
    if version_end >= source.bytes.len() {
        return ByteaValue::Null;
    };
    let saved = version_end + 1;
    position = xml_receive_skip_space(source, saved);
    if xml_receive_at(source, position, "encoding") == false || xml_receive_space(source, saved) == false {
        return ByteaValue::Null;
    };
    position = xml_receive_skip_space(source, position + 8);
    if position >= source.bytes.len() || source.bytes[position] != 61 {
        return ByteaValue::Null;
    };
    position = xml_receive_skip_space(source, position + 1);
    let end = xml_receive_quoted_end(source, position);
    if end >= source.bytes.len() {
        return ByteaValue::Null;
    };
    let mut name = String::new();
    let mut index = position + 1;
    while index < end {
        name = bytea_append_byte(name, source.bytes[index] as i32);
        index += 1;
    }
    ByteaValue::Value(name)
}

// xml_recv: the bytes are read raw; the encoding the XML declaration names, or UTF-8 without one,
// decides how they are read; the text up to its first NUL is checked as XML under the session's
// XML option, then the whole is converted to the server's encoding. Converting from an encoding
// other than UTF-8 goes through the database's conversion functions, which are not known here.
pub fn sql__pg_catalog__xml_recv__zw7t(input: ByteaValue, xml_option: i32, server_utf8: bool) -> XmlValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return XmlValue::Error(error);
    };
    if input == ByteaValue::Null {
        return XmlValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_buffer(data.as_str());
        let mut terminated: Vec<usize> = Vec::new();
        let mut index: usize = 0;
        while index < message.bytes.len() && message.bytes[index] != 0 {
            terminated.push(message.bytes[index]);
            index += 1;
        }
        let source = ReceiveMessage { bytes: terminated, cursor: 0, failed: false };
        let declared = xml_receive_declared_encoding(&source);
        // UTF-8 where the declaration names no encoding.
        let mut encoding: i32 = 6;
        let named = text_receive_context(declared, true, true);
        if let TextValue::Value(name) = named {
            encoding = ascii_encoding_name(name.as_str());
            if encoding == -1 {
                return XmlValue::Error(sql_error_with_text(
                    RECEIVE_INVALID_PARAMETER_VALUE,
                    "invalid encoding name \"",
                    name.as_str(),
                    "\"",
                ));
            };
        };
        if encoding != 6 {
            return xml_unresolved(resolution_context(0));
        };
        if server_utf8 == false {
            return xml_unresolved(resolution_context(0));
        };
        let mut prefix = String::new();
        index = 0;
        while index < source.bytes.len() {
            prefix = bytea_append_byte(prefix, source.bytes[index] as i32);
            index += 1;
        }
        let parsed_text = text_receive_context(ByteaValue::Value(prefix), true, true);
        if let TextValue::Error(_) = parsed_text {
            // libxml refuses bytes that are not UTF-8 as it parses.
            if xml_option == 1 {
                return XmlValue::Error(make_sql_error_message(RECEIVE_INVALID_XML_DOCUMENT, "invalid XML document"));
            };
            if xml_option == 2 {
                return XmlValue::Error(make_sql_error_message(RECEIVE_INVALID_XML_CONTENT, "invalid XML content"));
            };
            return xml_unresolved(resolution_context(0));
        };
        let parsed = xml_from_text_context(parsed_text, xml_option, true);
        if let XmlValue::Value(_) = parsed {
            let mut whole = String::new();
            let mut position: usize = 0;
            while position < message.bytes.len() {
                whole = bytea_append_byte(whole, message.bytes[position] as i32);
                position += 1;
            }
            let converted = text_receive_context(ByteaValue::Value(whole), true, true);
            if let TextValue::Value(text) = converted {
                return make_xml_value(text.as_str());
            };
            if let TextValue::Error(error) = converted {
                return XmlValue::Error(error);
            };
            return xml_unresolved(1);
        };
        return parsed;
    };
    xml_unresolved(flavor)
}

// pq_getmsgstring: the bytes up to the next NUL, which must lie within the message, converted
// from the client's encoding; the message read past the NUL.
struct ReceivedString {
    message: ReceiveMessage,
    text: TextValue,
}

fn receive_string(message: ReceiveMessage, client_utf8: bool, server_utf8: bool) -> ReceivedString {
    let mut end = message.cursor;
    while end < message.bytes.len() && message.bytes[end] != 0 {
        end += 1;
    }
    if message.failed || end >= message.bytes.len() {
        return ReceivedString {
            message: ReceiveMessage { bytes: message.bytes, cursor: message.cursor, failed: true },
            text: TextValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "invalid string in message")),
        };
    };
    let mut hex = String::new();
    let mut index = message.cursor;
    while index < end {
        hex = bytea_append_byte(hex, message.bytes[index] as i32);
        index += 1;
    }
    let text = text_receive_context(ByteaValue::Value(hex), client_utf8, server_utf8);
    ReceivedString { message: ReceiveMessage { bytes: message.bytes, cursor: end + 1, failed: false }, text: text }
}

// MAXSTRLEN and MAXSTRPOS: the longest lexeme or operand, and the most bytes of them a value holds.
const RECEIVE_TS_MAX_STRING: i32 = 2047;
const RECEIVE_TS_MAX_POSITION: i32 = 1048575;

// tsvectorrecv: the entry count, then each lexeme as a string with its positions, each position's
// weight in its top two bits; lexemes out of order are sorted as qsort_arg sorts them, keeping any
// repeated, and the stored size counts the header, one word per entry and the data.
pub fn sql__pg_catalog__tsvectorrecv__c6pt(
    input: ByteaValue,
    client_utf8: bool,
    server_utf8: bool,
    whole: bool,
) -> TsvectorValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return TsvectorValue::Error(error);
    };
    if input == ByteaValue::Null {
        return TsvectorValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let counted = receive_take(receive_buffer(data.as_str()), 4);
        if counted.failed {
            return TsvectorValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let count = receive_signed(&counted, 4);
        if count < 0i64 || count > (RECEIVE_TS_MAX_POSITION as i64) {
            return TsvectorValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "invalid size of tsvector"));
        };
        let mut message = counted;
        let mut lexemes: Vec<TsvectorLexeme> = Vec::new();
        let mut length: i32 = 0;
        let mut sort = false;
        let mut read: i64 = 0i64;
        while read < count {
            let received = receive_string(message, client_utf8, server_utf8);
            let text = received.text;
            if let TextValue::Error(error) = text {
                return TsvectorValue::Error(error);
            };
            let mut lexeme = String::new();
            let mut known = false;
            if let TextValue::Value(value) = text {
                lexeme = value;
                known = true;
            };
            if known == false {
                return tsvector_unresolved(1);
            };
            message = receive_take(received.message, 2);
            if message.failed {
                return TsvectorValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
            };
            let count_positions = receive_unsigned(&message, 2) as i32;
            let width = receive_utf8_length(lexeme.as_str());
            if width == 0 {
                return TsvectorValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "invalid tsvector: empty lexeme"));
            };
            if width > RECEIVE_TS_MAX_STRING {
                return TsvectorValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "invalid tsvector: lexeme too long"));
            };
            if length > RECEIVE_TS_MAX_POSITION {
                return TsvectorValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "invalid tsvector: maximum total lexeme length exceeded"));
            };
            if count_positions > 256 {
                return TsvectorValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "unexpected number of tsvector positions"));
            };
            length = length + width;
            if lexemes.len() > 0 && tsvector_lexeme_order(lexeme.as_str(), lexemes[lexemes.len() - 1].text.as_str()) <= 0 {
                sort = true;
            };
            let mut positions: Vec<TsvectorPosition> = Vec::new();
            if count_positions > 0 {
                if length % 2 != 0 {
                    length = length + 1;
                };
                let mut index: i32 = 0;
                while index < count_positions {
                    message = receive_take(message, 2);
                    if message.failed {
                        return TsvectorValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
                    };
                    let word = receive_unsigned(&message, 2) as i32;
                    let position = word % 16384;
                    if positions.len() > 0 && position <= positions[positions.len() - 1].position {
                        return TsvectorValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "position information is misordered"));
                    };
                    positions.push(TsvectorPosition { position: position, weight: word / 16384 });
                    index = index + 1;
                }
                length = length + 2 + count_positions * 2;
            };
            lexemes.push(TsvectorLexeme { text: lexeme, positions: positions });
            read = read + 1i64;
        }
        if length > RECEIVE_TS_MAX_POSITION {
            return TsvectorValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "invalid tsvector: maximum total lexeme length exceeded"));
        };
        if receive_unread(&message, whole) {
            return TsvectorValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        let narrow_count = count as i32;
        let stored = 8 + narrow_count * 4 + length;
        if sort {
            let positions: Vec<TsvectorPosition> = Vec::new();
            let source = TsvectorSortSource { lexemes: lexemes, positions: positions, by_position: false };
            let order = tsvector_sort(&source);
            let mut sorted: Vec<TsvectorLexeme> = Vec::new();
            let mut index: usize = 0;
            while index < order.indexes.len() {
                sorted.push(source.lexemes[order.indexes[index].value].clone());
                index += 1;
            }
            return TsvectorValue::Value(TsvectorPayload { lexemes: sorted, native_bytes: stored });
        };
        return TsvectorValue::Value(TsvectorPayload { lexemes: lexemes, native_bytes: stored });
    };
    tsvector_unresolved(flavor)
}

// A tsquery item as tsqueryrecv reads it, in the order sent: an operand, or an operator with the
// offset of its left operand, which findoprnd fills in.
#[derive(Clone)]
struct ReceivedQueryItem {
    operand: bool,
    text: String,
    weight: i32,
    prefix: bool,
    operator: i32,
    distance: i32,
    left: usize,
}

// tsqueryrecv: the item count, which palloc must be able to hold, then each item, then findoprnd's
// check that the items, in prefix order with an operator's right operand first, make one tree.
// The tree is kept with each node after its operands, the left one first.
pub fn sql__pg_catalog__tsqueryrecv__ryrp(
    input: ByteaValue,
    client_utf8: bool,
    server_utf8: bool,
    whole: bool,
) -> TsqueryValue {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return TsqueryValue::Error(error);
    };
    if input == ByteaValue::Null {
        return TsqueryValue::Null;
    };
    if let ByteaValue::Value(data) = input {
        let counted = receive_take(receive_buffer(data.as_str()), 4);
        if counted.failed {
            return TsqueryValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        // MaxAllocSize over sizeof(QueryItem), twelve bytes.
        let count = receive_unsigned(&counted, 4);
        if count > RECEIVE_MAX_ALLOC_SIZE / 12i64 {
            return TsqueryValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "invalid size of tsquery"));
        };
        let header = 8i64 + 12i64 * count;
        if header > RECEIVE_MAX_ALLOC_SIZE {
            return TsqueryValue::Error(sql_error_palloc(RECEIVE_INTERNAL_ERROR, header));
        };
        let mut message = counted;
        let mut items: Vec<ReceivedQueryItem> = Vec::new();
        let mut length: i64 = 0i64;
        let mut read: i64 = 0i64;
        while read < count {
            message = receive_take(message, 1);
            if message.failed {
                return TsqueryValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
            };
            let kind = receive_signed(&message, 1);
            if kind == 1i64 {
                let weighted = receive_take(message, 1);
                let prefixed = receive_take(weighted.clone(), 1);
                if prefixed.failed {
                    return TsqueryValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
                };
                let weight = receive_unsigned(&weighted, 1) as i32;
                let prefix = receive_unsigned(&prefixed, 1) != 0i64;
                let received = receive_string(prefixed, client_utf8, server_utf8);
                let text = received.text;
                if let TextValue::Error(error) = text {
                    return TsqueryValue::Error(error);
                };
                let mut operand = String::new();
                let mut known = false;
                if let TextValue::Value(value) = text {
                    operand = value;
                    known = true;
                };
                if known == false {
                    return tsquery_unresolved(1);
                };
                message = received.message;
                let width = receive_utf8_length(operand.as_str());
                if weight > 15 {
                    return TsqueryValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "invalid tsquery: invalid weight bitmap"));
                };
                if width > RECEIVE_TS_MAX_STRING {
                    return TsqueryValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "invalid tsquery: operand too long"));
                };
                if length > (RECEIVE_TS_MAX_POSITION as i64) {
                    return TsqueryValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "invalid tsquery: total operand length exceeded"));
                };
                length = length + (width as i64) + 1i64;
                items.push(ReceivedQueryItem { operand: true, text: operand, weight: weight, prefix: prefix, operator: 0, distance: 0, left: 0 });
            } else if kind == 2i64 {
                message = receive_take(message, 1);
                if message.failed {
                    return TsqueryValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
                };
                let operator = receive_signed(&message, 1);
                if operator != 1i64 && operator != 2i64 && operator != 3i64 && operator != 4i64 {
                    return TsqueryValue::Error(sql_error_with_i64(
                        RECEIVE_INTERNAL_ERROR,
                        "invalid tsquery: unrecognized operator type ",
                        operator,
                        "",
                    ));
                };
                if read == count - 1i64 {
                    return TsqueryValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "invalid pointer to right operand"));
                };
                let mut distance: i32 = 0;
                if operator == 4i64 {
                    message = receive_take(message, 2);
                    if message.failed {
                        return TsqueryValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
                    };
                    distance = receive_signed(&message, 2) as i32;
                };
                items.push(ReceivedQueryItem { operand: false, text: String::new(), weight: 0, prefix: false, operator: operator as i32, distance: distance, left: 0 });
            } else {
                return TsqueryValue::Error(sql_error_with_i64(
                    RECEIVE_INTERNAL_ERROR,
                    "unrecognized tsquery node type: ",
                    kind,
                    "",
                ));
            };
            read = read + 1i64;
        }
        if header + length > RECEIVE_MAX_ALLOC_SIZE {
            return TsqueryValue::Error(sql_error_palloc(RECEIVE_INTERNAL_ERROR, header + length));
        };
        // findoprnd, without recursion: the operators on the path to the next item each wait for
        // operands; a binary operator's left operand starts where its right one ends.
        let mut waiting: Vec<usize> = Vec::new();
        let mut needed: Vec<usize> = Vec::new();
        let mut depth: usize = 0;
        let mut position: usize = 0;
        let mut pending: usize = 1;
        while pending > 0 {
            if position >= items.len() {
                return TsqueryValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "malformed tsquery: operand not found"));
            };
            pending = pending - 1;
            let item = items[position].clone();
            if item.operand == false {
                let mut arity: usize = 2;
                if item.operator == 1 {
                    arity = 1;
                };
                if depth < waiting.len() {
                    waiting[depth] = position;
                    needed[depth] = arity;
                } else {
                    waiting.push(position);
                    needed.push(arity);
                };
                depth += 1;
                pending = pending + arity;
            };
            position += 1;
            // An operand completes the operators waiting on it, innermost first, until a binary
            // operator whose right operand it completes, which learns where its left one starts.
            let mut completing = item.operand;
            while completing && depth > 0 {
                let top = depth - 1;
                if needed[top] == 2 {
                    needed[top] = 1;
                    let at = waiting[top];
                    let waiting_item = items[at].clone();
                    items[at] = ReceivedQueryItem {
                        operand: waiting_item.operand,
                        text: waiting_item.text,
                        weight: waiting_item.weight,
                        prefix: waiting_item.prefix,
                        operator: waiting_item.operator,
                        distance: waiting_item.distance,
                        left: position - at,
                    };
                    completing = false;
                } else {
                    depth = top;
                };
            }
        }
        if position != items.len() {
            return TsqueryValue::Error(make_sql_error_message(RECEIVE_INTERNAL_ERROR, "malformed tsquery: extra nodes"));
        };
        if receive_unread(&message, whole) {
            return TsqueryValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        let stored = (header + length) as i32;
        let nodes: Vec<TsqueryNode> = Vec::new();
        if items.len() == 0 {
            return TsqueryValue::Value(TsqueryPayload { nodes: nodes, root: 0, native_bytes: stored });
        };
        let query = ReceivedQuery { items: items };
        return TsqueryValue::Value(receive_query_tree(&query, stored));
    };
    tsquery_unresolved(flavor)
}

struct ReceivedQuery {
    items: Vec<ReceivedQueryItem>,
}

// The items as nodes, each after its operands, the left one first: a walk from the root that
// visits an operator's left operand, then its right one, then the operator.
fn receive_query_tree(query: &ReceivedQuery, stored: i32) -> TsqueryPayload {
    let mut nodes: Vec<TsqueryNode> = Vec::new();
    let mut placed: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    while index < query.items.len() {
        placed.push(0);
        index += 1;
    }
    // Each frame is an item and how many of its operands are done.
    let mut frames: Vec<usize> = Vec::new();
    let mut stages: Vec<usize> = Vec::new();
    frames.push(0);
    stages.push(0);
    let mut depth: usize = 1;
    while depth > 0 {
        let top = depth - 1;
        let at = frames[top];
        let item = query.items[at].clone();
        let stage = stages[top];
        let mut child: usize = 0;
        let mut descend = false;
        if item.operand {
            placed[at] = nodes.len();
            nodes.push(TsqueryNode { kind: 0, text: item.text, weight: item.weight, prefix: item.prefix, distance: 0, left: 0, right: 0 });
            depth = top;
        } else if item.operator == 1 {
            if stage == 0 {
                stages[top] = 1;
                child = at + 1;
                descend = true;
            } else {
                placed[at] = nodes.len();
                nodes.push(TsqueryNode { kind: 1, text: String::new(), weight: 0, prefix: false, distance: 0, left: placed[at + 1], right: 0 });
                depth = top;
            };
        } else if stage == 0 {
            stages[top] = 1;
            child = at + item.left;
            descend = true;
        } else if stage == 1 {
            stages[top] = 2;
            child = at + 1;
            descend = true;
        } else {
            placed[at] = nodes.len();
            nodes.push(TsqueryNode {
                kind: item.operator,
                text: String::new(),
                weight: 0,
                prefix: false,
                distance: item.distance,
                left: placed[at + item.left],
                right: placed[at + 1],
            });
            depth = top;
        };
        if descend {
            if depth < frames.len() {
                frames[depth] = child;
                stages[depth] = 0;
            } else {
                frames.push(child);
                stages.push(0);
            };
            depth += 1;
        };
    }
    let root = nodes.len() - 1;
    TsqueryPayload { nodes: nodes, root: root, native_bytes: stored }
}

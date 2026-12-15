// The receive functions the server calls on a parameter sent in binary. Each reads its bytes
// through PostgreSQL's message primitives, which fail with a protocol violation when the bytes
// run out; and the server fails a parameter whose bytes the function left unread, as array and
// record receive fail an element, with the same SQLSTATE, so each function ends with that check.

const RECEIVE_PROTOCOL_VIOLATION: u32 = 405649;
const RECEIVE_INVALID_BINARY_REPRESENTATION: u32 = 3484947;
const RECEIVE_DATETIME_VALUE_OUT_OF_RANGE: u32 = 3452552;
const RECEIVE_INVALID_TIME_ZONE_DISPLACEMENT: u32 = 3452553;
const RECEIVE_NAME_TOO_LONG: u32 = 6819626;
const RECEIVE_CHARACTER_NOT_IN_REPERTOIRE: u32 = 3452617;
const RECEIVE_INTERNAL_ERROR: u32 = 56966976;

const RECEIVE_USECS_PER_DAY: i64 = 86400000000i64;
const RECEIVE_POSTGRES_EPOCH_JDATE: i64 = 2451545i64;
const RECEIVE_DATE_END_JULIAN: i32 = 2147483494;
const RECEIVE_MIN_TIMESTAMP: i64 = -211813488000000000i64;
const RECEIVE_END_TIMESTAMP: i64 = 9223371331200000000i64;
const RECEIVE_TZDISP_LIMIT: i32 = 57600;
const RECEIVE_NBASE: i32 = 10000;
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

fn receive_unread(message: &ReceiveMessage) -> bool {
    message.cursor != message.bytes.len()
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

pub fn sql__pg_catalog__boolrecv__kjbs(input: ByteaValue) -> BoolValue {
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
        if receive_unread(&message) {
            return BoolValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return BoolValue::Value(receive_unsigned(&message, 1) != 0i64);
    };
    bool_unresolved(flavor)
}

pub fn sql__pg_catalog__charrecv__a7nt(input: ByteaValue) -> InternalCharValue {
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
        if receive_unread(&message) {
            return InternalCharValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return InternalCharValue::Value(receive_unsigned(&message, 1) as i32);
    };
    internal_char_unresolved(flavor)
}

pub fn sql__pg_catalog__int2recv__exrz(input: ByteaValue) -> Int2Value {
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
        if receive_unread(&message) {
            return Int2Value::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return Int2Value::Value(receive_signed(&message, 2) as i32);
    };
    int2_unresolved(flavor)
}

pub fn sql__pg_catalog__int4recv__hhzk(input: ByteaValue) -> Int4Value {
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
        if receive_unread(&message) {
            return Int4Value::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return Int4Value::Value(receive_signed(&message, 4) as i32);
    };
    int4_unresolved(flavor)
}

pub fn sql__pg_catalog__int8recv__mgdy(input: ByteaValue) -> Int8Value {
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
        if receive_unread(&message) {
            return Int8Value::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return Int8Value::Value(receive_signed(&message, 8));
    };
    int8_unresolved(flavor)
}

pub fn sql__pg_catalog__oidrecv__aga1(input: ByteaValue) -> OidValue {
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
        if receive_unread(&message) {
            return OidValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return OidValue::Value(receive_unsigned(&message, 4));
    };
    oid_unresolved(flavor)
}

// The IEEE bits as sent, payload and all.
pub fn sql__pg_catalog__float4recv__adho(input: ByteaValue) -> Float4Value {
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
        if receive_unread(&message) {
            return Float4Value::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return Float4Value::Value(receive_signed(&message, 4) as i32);
    };
    float4_unresolved(flavor)
}

pub fn sql__pg_catalog__float8recv__2eo6(input: ByteaValue) -> Float8Value {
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
        if receive_unread(&message) {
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

pub fn sql__pg_catalog__uuid_recv__aac1(input: ByteaValue) -> UuidValue {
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
        if receive_unread(&message) {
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
pub fn sql__pg_catalog__date_recv__43qn(input: ByteaValue) -> DateValue {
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
        if receive_unread(&message) {
            return DateValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return DateValue::Value(result);
    };
    date_unresolved(flavor)
}

// A modifier other than none changes the value, and a parameter is received without one.
pub fn sql__pg_catalog__time_recv__fzv4(input: ByteaValue, _element: OidValue, modifier: Int4Value) -> TimeValue {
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
        if receive_unread(&message) {
            return TimeValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return TimeValue::Value(result);
    };
    time_unresolved(flavor)
}

pub fn sql__pg_catalog__timetz_recv__mq0y(input: ByteaValue, _element: OidValue, modifier: Int4Value) -> TimetzValue {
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
        if receive_unread(&message) {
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

pub fn sql__pg_catalog__timestamp_recv__5r64(input: ByteaValue, _element: OidValue, modifier: Int4Value) -> TimestampValue {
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
        if receive_unread(&message) {
            return TimestampValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return TimestampValue::Value(result);
    };
    timestamp_unresolved(flavor)
}

pub fn sql__pg_catalog__timestamptz_recv__ea7x(input: ByteaValue, _element: OidValue, modifier: Int4Value) -> TimestamptzValue {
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
        if receive_unread(&message) {
            return TimestamptzValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return TimestamptzValue::Value(result);
    };
    timestamptz_unresolved(flavor)
}

pub fn sql__pg_catalog__interval_recv__nkkk(input: ByteaValue, _element: OidValue, modifier: Int4Value) -> IntervalValue {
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
        if receive_unread(&message) {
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

pub fn sql__pg_catalog__numeric_recv__hyf6(input: ByteaValue, _element: OidValue, modifier: Int4Value) -> NumericValue {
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
        if receive_unread(&message) {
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

pub fn sql__pg_catalog__point_recv__22ts(input: ByteaValue) -> PointValue {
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
        if receive_unread(&message) {
            return PointValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return make_point_bits(receive_coordinate(&message, 2, 0), receive_coordinate(&message, 2, 1));
    };
    point_unresolved(flavor)
}

// FPzero: within EPSILON of zero, which no NaN is.
pub fn sql__pg_catalog__line_recv__jo5d(input: ByteaValue) -> LineValue {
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
        if receive_unread(&message) {
            return LineValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return make_stored_line_bits(a, b, c);
    };
    line_unresolved(flavor)
}

pub fn sql__pg_catalog__lseg_recv__bd0p(input: ByteaValue) -> LsegValue {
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
        if receive_unread(&message) {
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
pub fn sql__pg_catalog__box_recv__mvhd(input: ByteaValue) -> BoxValue {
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
        if receive_unread(&message) {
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
    if receive_unread(&taken) {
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
pub fn sql__pg_catalog__path_recv__a948(input: ByteaValue) -> PathValue {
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
        let received = receive_points(counted, count, 16i64, "path");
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
pub fn sql__pg_catalog__poly_recv__fiyb(input: ByteaValue) -> PolygonValue {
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
        let received = receive_points(counted, count, 40i64, "polygon");
        let failure = received.error;
        if let OptionalSqlError::Error(error) = failure {
            return PolygonValue::Error(error);
        };
        return make_polygon_points(PolygonPayload { points: received.points, bounds: BoxValue::Unknown });
    };
    polygon_unresolved(flavor)
}

// A negative radius fails; NaN is accepted.
pub fn sql__pg_catalog__circle_recv__scps(input: ByteaValue) -> CircleValue {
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
        if receive_unread(&message) {
            return CircleValue::Error(make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid message format"));
        };
        return make_circle_bits(receive_coordinate(&message, 3, 0), receive_coordinate(&message, 3, 1), radius);
    };
    circle_unresolved(flavor)
}

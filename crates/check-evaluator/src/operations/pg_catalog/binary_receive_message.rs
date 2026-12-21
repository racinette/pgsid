// PostgreSQL's message primitives, through which each receive function reads the bytes of a
// parameter sent in binary: a read past the end fails with a protocol violation, and the server
// fails a parameter whose bytes the function left unread with the second SQLSTATE.

const RECEIVE_PROTOCOL_VIOLATION: u32 = 405649;
const RECEIVE_INVALID_BINARY_REPRESENTATION: u32 = 3484947;

// The bytes handed to a receive function and how many it has read. A read past the end marks
// the message failed rather than advancing.
#[derive(Clone)]
struct ReceiveMessage {
    bytes: Vec<u8>,
    cursor: usize,
    failed: bool,
}

fn receive_buffer(data: Vec<u8>) -> ReceiveMessage {
    ReceiveMessage { bytes: data, cursor: 0, failed: false }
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

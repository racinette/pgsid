pub fn text_number(value: i32, base: i32) -> String {
    let digits: Vec<char> = "0123456789abcdef".chars().collect();
    let mut reversed: Vec<char> = Vec::new();
    let mut remaining = value;
    if remaining == 0 {
        reversed.push('0');
    }
    while remaining > 0 {
        let mut digit = remaining % base;
        let mut index: usize = 0;
        while digit > 0 {
            index += 1;
            digit = digit - 1;
        }
        reversed.push(digits[index]);
        remaining = remaining / base;
    }
    let mut output = String::new();
    let mut position = reversed.len();
    while position > 0 {
        position = position - 1;
        output.push(reversed[position]);
    }
    output
}

// The piece written `count` times. It is built by doubling, so that a long run takes a few
// appends of whole strings: one character at a time, a run as long as a type modifier allows
// holds far more than its own length while it is built.
pub fn text_repeated(piece: &str, count: i32) -> String {
    let mut output = String::new();
    let mut doubled = String::new();
    doubled.push_str(piece);
    let mut remaining = count;
    while remaining > 0 {
        if remaining % 2 == 1 {
            output.push_str(doubled.as_str());
        }
        remaining = remaining / 2;
        if remaining > 0 {
            let copy = doubled.as_str().to_owned();
            doubled.push_str(copy.as_str());
        }
    }
    output
}

// No bytes, for a local to append to.
pub fn bytea_empty() -> Vec<u8> {
    let output: Vec<u8> = Vec::new();
    output
}

pub fn bytea_append_byte(value: Vec<u8>, byte: i32) -> Vec<u8> {
    let mut output = value;
    output.push(byte as u8);
    output
}

// Bytes followed by others.
pub(crate) fn bytea_append_bytes(value: Vec<u8>, bytes: &[u8]) -> Vec<u8> {
    let mut output = value;
    let mut index: usize = 0;
    while index < bytes.len() {
        output.push(bytes[index]);
        index += 1;
    }
    output
}

// Bytes as lowercase hexadecimal digits, two a byte.
pub fn bytea_hex_text(value: &[u8]) -> String {
    let digits: Vec<char> = "0123456789abcdef".chars().collect();
    let mut output = String::new();
    let mut index: usize = 0;
    while index < value.len() {
        let byte = value[index] as usize;
        let mut high: usize = 0;
        let mut low = byte;
        while low >= 16 {
            low = low - 16;
            high += 1;
        }
        output.push(digits[high]);
        output.push(digits[low]);
        index += 1;
    }
    output
}

pub fn hex_digit(ch: char) -> i32 {
    if ch == '0' {
        return 0;
    }
    if ch == '1' {
        return 1;
    }
    if ch == '2' {
        return 2;
    }
    if ch == '3' {
        return 3;
    }
    if ch == '4' {
        return 4;
    }
    if ch == '5' {
        return 5;
    }
    if ch == '6' {
        return 6;
    }
    if ch == '7' {
        return 7;
    }
    if ch == '8' {
        return 8;
    }
    if ch == '9' {
        return 9;
    }

    let lower = ch.to_ascii_lowercase();
    if lower == 'a' {
        return 10;
    }
    if lower == 'b' {
        return 11;
    }
    if lower == 'c' {
        return 12;
    }
    if lower == 'd' {
        return 13;
    }
    if lower == 'e' {
        return 14;
    }
    if lower == 'f' {
        return 15;
    }
    16
}

pub fn text_signed_number(value: i64) -> String {
    let digits: Vec<char> = "0123456789".chars().collect();
    let mut reversed: Vec<char> = Vec::new();
    let mut remaining = value;
    if remaining > 0i64 {
        remaining = 0i64 - remaining;
    }
    if remaining == 0i64 {
        reversed.push('0');
    }
    while remaining < 0i64 {
        let mut digit = 0i64 - (remaining % 10i64);
        let mut index: usize = 0;
        while digit > 0i64 {
            index += 1;
            digit = digit - 1i64;
        }
        reversed.push(digits[index]);
        remaining = remaining / 10i64;
    }
    let mut output = String::new();
    if value < 0i64 {
        output.push('-');
    }
    let mut position = reversed.len();
    while position > 0 {
        position = position - 1;
        output.push(reversed[position]);
    }
    output
}

// The size of a text in UTF8 bytes.
pub(crate) fn text_build_octets(value: &str) -> i64 {
    let characters: Vec<char> = value.chars().collect();
    let mut size: i64 = 0i64;
    let mut index: usize = 0;
    while index < characters.len() {
        let code = characters[index] as i32;
        let mut width: i64 = 1i64;
        if code >= 128 {
            width = 2i64;
        }
        if code >= 2048 {
            width = 3i64;
        }
        if code >= 65536 {
            width = 4i64;
        }
        size = size + width;
        index += 1;
    }
    size
}

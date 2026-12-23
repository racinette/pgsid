struct MacText {
    chars: Vec<char>,
}

#[derive(Clone, Copy)]
struct MacByte {
    value: i32,
}

#[derive(Clone, Copy)]
struct MacParsed {
    valid: bool,
    state: u32,
    address: MacAddress,
}

#[derive(Clone, Copy)]
struct MacScanned {
    valid: bool,
    value: i32,
    end: usize,
}

fn mac_invalid() -> MacParsed {
    MacParsed {
        valid: false,
        state: SQL_ERROR_INVALID_TEXT_REPRESENTATION,
        address: MacAddress {
            word0: 0,
            word1: 0,
            word2: 0,
            word3: 0,
        },
    }
}

fn mac_space(ch: char) -> bool {
    ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\u{000b}' || ch == '\u{000c}'
}

// One %x of sscanf. A 0x that no digit follows reads as zero where `bare_prefix` says so, which is
// what glibc does, and as no number otherwise, which is what musl does.
fn mac_scan_hex(text: &MacText, start: usize, width: usize, bare_prefix: bool) -> MacScanned {
    let mut index = start;
    while index < text.chars.len() && mac_space(text.chars[index]) {
        index += 1;
    }
    let begin = index;
    let mut negative = false;
    if index < text.chars.len() && (text.chars[index] == '+' || text.chars[index] == '-') {
        negative = text.chars[index] == '-';
        index += 1;
    }
    let mut digits = false;
    if index + 1 < text.chars.len()
        && (width == 0 || index + 1 - begin < width)
        && text.chars[index] == '0'
        && text.chars[index + 1].to_ascii_lowercase() == 'x'
    {
        index += 2;
        digits = bare_prefix;
    }
    let mut value: i64 = 0i64;
    let mut significant: usize = 0;
    let mut overflow = false;
    while index < text.chars.len() && (width == 0 || index - begin < width) {
        let digit = hex_digit(text.chars[index]);
        if digit == 16 {
            break;
        }
        digits = true;
        if significant > 0 || digit != 0 {
            significant += 1;
        }
        if significant > 16 {
            overflow = true;
        }
        let wide_digit = digit as i64;
        value = (value * 16i64 + wide_digit) % 4294967296i64;
        index += 1;
    }
    if overflow {
        value = 4294967295i64;
    } else if negative && value != 0i64 {
        value = 4294967296i64 - value;
    }
    MacScanned {
        valid: digits,
        value: value as i32,
        end: index,
    }
}

fn macaddr_format(text: &MacText, format: usize, bare_prefix: bool) -> MacParsed {
    let mut index: usize = 0;
    let mut byte_index: usize = 0;
    let mut bytes: Vec<MacByte> = Vec::new();
    let mut out_of_range = false;
    let mut width: usize = 2;
    if format < 2 {
        width = 0;
    }
    while byte_index < 6 {
        let scanned = mac_scan_hex(text, index, width, bare_prefix);
        if scanned.valid == false {
            return mac_invalid();
        }
        if scanned.value < 0 || scanned.value > 255 {
            out_of_range = true;
        }
        bytes.push(MacByte {
            value: scanned.value,
        });
        index = scanned.end;
        byte_index += 1;
        let mut separator = '\0';
        if byte_index < 6 {
            if format == 0 {
                separator = ':';
            } else if format == 1 {
                separator = '-';
            } else if format == 2 && byte_index == 3 {
                separator = ':';
            } else if format == 3 && byte_index == 3 {
                separator = '-';
            } else if format == 4 && (byte_index == 2 || byte_index == 4) {
                separator = '.';
            } else if format == 5 && (byte_index == 2 || byte_index == 4) {
                separator = '-';
            };
        }
        if separator != '\0' {
            if index >= text.chars.len() || text.chars[index] != separator {
                return mac_invalid();
            }
            index += 1;
        };
    }
    while index < text.chars.len() && mac_space(text.chars[index]) {
        index += 1;
    }
    if index != text.chars.len() {
        return mac_invalid();
    }
    if out_of_range {
        return MacParsed {
            valid: false,
            state: SQL_ERROR_NUMERIC_OUT_OF_RANGE,
            address: MacAddress {
                word0: 0,
                word1: 0,
                word2: 0,
                word3: 0,
            },
        };
    }
    MacParsed {
        valid: true,
        state: 0,
        address: MacAddress {
            word0: bytes[0].value * 256 + bytes[1].value,
            word1: bytes[2].value * 256 + bytes[3].value,
            word2: bytes[4].value * 256 + bytes[5].value,
            word3: 0,
        },
    }
}

fn macaddr_parse(value: &str, bare_prefix: bool) -> MacaddrValue {
    let chars: Vec<char> = value.chars().collect();
    let text = MacText { chars };
    let mut format: usize = 0;
    while format < 7 {
        let parsed = macaddr_format(&text, format, bare_prefix);
        if parsed.valid {
            return MacaddrValue::Value(parsed.address);
        }
        if parsed.state == SQL_ERROR_NUMERIC_OUT_OF_RANGE {
            return MacaddrValue::Error(sql_error_with_text(
                SQL_ERROR_NUMERIC_OUT_OF_RANGE,
                "invalid octet value in \"macaddr\" value: \"",
                value,
                "\"",
            ));
        }
        format += 1;
    }
    MacaddrValue::Error(sql_error_invalid_input("macaddr", value))
}

fn macaddr8_parse(text: &MacText) -> MacParsed {
    let mut index: usize = 0;
    let mut separator = '\0';
    let mut bytes: Vec<MacByte> = Vec::new();
    while index < text.chars.len() && mac_space(text.chars[index]) {
        index += 1;
    }
    while index + 1 < text.chars.len() {
        if bytes.len() == 8 {
            return mac_invalid();
        }
        let high = hex_digit(text.chars[index]);
        let low = hex_digit(text.chars[index + 1]);
        if high == 16 || low == 16 {
            return mac_invalid();
        }
        bytes.push(MacByte {
            value: high * 16 + low,
        });
        index += 2;
        if index < text.chars.len()
            && (text.chars[index] == ':' || text.chars[index] == '-' || text.chars[index] == '.')
        {
            if separator != '\0' && separator != text.chars[index] {
                return mac_invalid();
            }
            separator = text.chars[index];
            index += 1;
        }
        if (bytes.len() == 6 || bytes.len() == 8)
            && index < text.chars.len()
            && mac_space(text.chars[index])
        {
            while index < text.chars.len() && mac_space(text.chars[index]) {
                index += 1;
            }
            if index != text.chars.len() {
                return mac_invalid();
            }
        };
    }
    if index < text.chars.len() {
        let final_code = text.chars[index] as u32;
        if final_code > 127 || final_code == 0 {
            return mac_invalid();
        }
    }
    if bytes.len() == 6 {
        let inserted_high: i32 = 254;
        return MacParsed {
            valid: true,
            state: 0,
            address: MacAddress {
                word0: bytes[0].value * 256 + bytes[1].value,
                word1: bytes[2].value * 256 + 255,
                word2: inserted_high * 256 + bytes[3].value,
                word3: bytes[4].value * 256 + bytes[5].value,
            },
        };
    }
    if bytes.len() != 8 {
        return mac_invalid();
    }
    MacParsed {
        valid: true,
        state: 0,
        address: MacAddress {
            word0: bytes[0].value * 256 + bytes[1].value,
            word1: bytes[2].value * 256 + bytes[3].value,
            word2: bytes[4].value * 256 + bytes[5].value,
            word3: bytes[6].value * 256 + bytes[7].value,
        },
    }
}

pub fn mac_address_compare(left: MacAddress, right: MacAddress) -> i32 {
    if left.word0 < right.word0 {
        return -1;
    }
    if left.word0 > right.word0 {
        return 1;
    }
    if left.word1 < right.word1 {
        return -1;
    }
    if left.word1 > right.word1 {
        return 1;
    }
    if left.word2 < right.word2 {
        return -1;
    }
    if left.word2 > right.word2 {
        return 1;
    }
    if left.word3 < right.word3 {
        return -1;
    }
    if left.word3 > right.word3 {
        return 1;
    }
    0
}

pub fn macaddr_from_text(input: TextValue) -> MacaddrValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return MacaddrValue::Error(error);
    }
    let mut condition_flavor_288_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_288_4 < 1 { condition_flavor_288_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_288_4 = 2; }; if (input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull {
        return macaddr_unresolved(condition_flavor_288_4);
    }
    if input == TextValue::Null {
        return MacaddrValue::Null;
    }
    if let TextValue::Value(value) = input {
        // The server reads each octet with its C library's sscanf, and those libraries differ on a
        // 0x without digits: only the server can say what it makes of a text that turns on that.
        let read = macaddr_parse(value.as_str(), true);
        if read == macaddr_parse(value.as_str(), false) {
            return read;
        }
        return MacaddrValue::Unknown;
    }
    macaddr_unresolved(unresolved_flavor)
}

pub fn macaddr8_from_text(input: TextValue) -> Macaddr8Value {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return Macaddr8Value::Error(error);
    }
    let mut condition_flavor_316_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_316_4 < 1 { condition_flavor_316_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_316_4 = 2; }; if (input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull {
        return macaddr8_unresolved(condition_flavor_316_4);
    }
    if input == TextValue::Null {
        return Macaddr8Value::Null;
    }
    if let TextValue::Value(value) = input {
        let chars: Vec<char> = value.chars().collect();
        let text = MacText { chars };
        let parsed = macaddr8_parse(&text);
        if parsed.valid == false {
            return Macaddr8Value::Error(sql_error_invalid_input("macaddr8", value.as_str()));
        }
        return Macaddr8Value::Value(parsed.address);
    }
    macaddr8_unresolved(unresolved_flavor)
}

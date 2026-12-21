const BYTEA_ESCAPE_ERROR: u32 = 3452621;

#[derive(Clone, Copy, PartialEq, Eq)]
struct ByteaLikeFrame {
    text: usize,
    pattern: usize,
    searching: bool,
    first: i32,
}

fn bytea_like_match(text: &[u8], bytes: &[u8]) -> Int4Value {
    let mut frames: Vec<ByteaLikeFrame> = Vec::new();
    frames.push(ByteaLikeFrame {
        text: 0, pattern: 0, searching: false, first: 0,
    });
    let mut depth: usize = 1;
    while depth > 0 {
        let current = depth - 1;
        let frame = frames[current];
        let mut t = frame.text;
        let mut p = frame.pattern;
        let mut searching = frame.searching;
        let mut first = frame.first;
        let mut failed = false;
        if searching {
            while t < text.len() && (text[t] as i32) != first {
                t = t + 1;
            }
            if t >= text.len() {
                return Int4Value::Value(-1);
            }
            frames[current] = ByteaLikeFrame {
                text: t + 1, pattern: p, searching: true,
                first: first,
            };
            let child = ByteaLikeFrame {
                text: t, pattern: p, searching: false, first: 0,
            };
            if depth < frames.len() {
                frames[depth] = child;
            } else {
                frames.push(child);
            }
            depth += 1;
        } else {
            if t < text.len() && p < bytes.len() {
                if (bytes[p] as i32) == 37 {
                    p = p + 1;
                    let mut wildcards = true;
                    while p < bytes.len() && wildcards {
                        if (bytes[p] as i32) == 37 {
                            p = p + 1;
                        } else if (bytes[p] as i32) == 95 {
                            if t >= text.len() {
                                return Int4Value::Value(-1);
                            }
                            t = t + 1;
                            p = p + 1;
                        } else {
                            wildcards = false;
                        };
                    }
                    if p >= bytes.len() {
                        return Int4Value::Value(1);
                    }
                    let mut literal = p;
                    if (bytes[p] as i32) == 92 {
                        literal = literal + 1;
                        if literal >= bytes.len() {
                            return Int4Value::Error(make_sql_error_message(
                                BYTEA_ESCAPE_ERROR,
                                "LIKE pattern must not end with escape character",
                            ));
                        }
                    }
                    first = bytes[literal] as i32;
                    searching = true;
                } else if (bytes[p] as i32) == 95 {
                    t = t + 1;
                    p = p + 1;
                } else {
                    if (bytes[p] as i32) == 92 {
                        p = p + 1;
                        if p >= bytes.len() {
                            return Int4Value::Error(make_sql_error_message(
                                BYTEA_ESCAPE_ERROR,
                                "LIKE pattern must not end with escape character",
                            ));
                        }
                    }
                    if (text[t] as i32) != (bytes[p] as i32) {
                        failed = true;
                    } else {
                        t = t + 1;
                        p = p + 1;
                    };
                };
            } else if t < text.len() {
                failed = true;
            } else {
                while p < bytes.len() && (bytes[p] as i32) == 37 {
                    p = p + 1;
                }
                if p >= bytes.len() {
                    return Int4Value::Value(1);
                }
                return Int4Value::Value(-1);
            }
            if failed {
                depth = depth - 1;
            } else {
                frames[current] = ByteaLikeFrame {
                    text: t, pattern: p, searching: searching,
                    first: first,
                };
            };
        };
    }
    Int4Value::Value(0)
}

fn bytea_like(input: ByteaValue, pattern: ByteaValue, negate: bool) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = input { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = pattern { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = pattern { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = pattern { unresolved_flavor = 2; };
    if let ByteaValue::Error(error) = input { return BoolValue::Error(error); }
    if let ByteaValue::Error(error) = pattern { return BoolValue::Error(error); }
    let mut condition_flavor_129_4: i32 = unresolved_flavor; if let ByteaValue::Unknown = input { if condition_flavor_129_4 < 1 { condition_flavor_129_4 = 1; }; }; if let ByteaValue::Unimplemented = input { condition_flavor_129_4 = 2; }; if let ByteaValue::Unknown = pattern { if condition_flavor_129_4 < 1 { condition_flavor_129_4 = 1; }; }; if let ByteaValue::Unimplemented = pattern { condition_flavor_129_4 = 2; }; if (input == ByteaValue::Unknown || input == ByteaValue::Unimplemented) || (pattern == ByteaValue::Unknown || pattern == ByteaValue::Unimplemented) { return bool_unresolved(condition_flavor_129_4); }
    if input == ByteaValue::Null || pattern == ByteaValue::Null { return BoolValue::Null; }
    if let ByteaValue::Value(value) = input {
        if let ByteaValue::Value(pat) = pattern {
            let result = bytea_like_match(&value, &pat);
            if let Int4Value::Error(error) = result { return BoolValue::Error(error); }
            if let Int4Value::Value(matched) = result {
                let value = matched == 1;
                return BoolValue::Value(value != negate);
            }
        }
    }
    bool_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__bytealike__jhpm(input: ByteaValue, pattern: ByteaValue) -> BoolValue {
    bytea_like(input, pattern, false)
}
pub fn sql__pg_catalog__like__9b5r(input: ByteaValue, pattern: ByteaValue) -> BoolValue {
    bytea_like(input, pattern, false)
}
pub fn sql__pg_catalog__byteanlike__qodo(input: ByteaValue, pattern: ByteaValue) -> BoolValue {
    bytea_like(input, pattern, true)
}
pub fn sql__pg_catalog__notlike__cy7a(input: ByteaValue, pattern: ByteaValue) -> BoolValue {
    bytea_like(input, pattern, true)
}

pub fn sql__pg_catalog__like_escape__hk4j(input: ByteaValue, escape: ByteaValue) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let ByteaValue::Unknown = input { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unknown = escape { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = escape { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ByteaValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = escape { unresolved_flavor = 2; };
    if let ByteaValue::Error(error) = input { return ByteaValue::Error(error); }
    if let ByteaValue::Error(error) = escape { return ByteaValue::Error(error); }
    let mut condition_flavor_165_4: i32 = unresolved_flavor; if let ByteaValue::Unknown = input { if condition_flavor_165_4 < 1 { condition_flavor_165_4 = 1; }; }; if let ByteaValue::Unimplemented = input { condition_flavor_165_4 = 2; }; if let ByteaValue::Unknown = escape { if condition_flavor_165_4 < 1 { condition_flavor_165_4 = 1; }; }; if let ByteaValue::Unimplemented = escape { condition_flavor_165_4 = 2; }; if (input == ByteaValue::Unknown || input == ByteaValue::Unimplemented) || (escape == ByteaValue::Unknown || escape == ByteaValue::Unimplemented) { return bytea_unresolved(condition_flavor_165_4); }
    if input == ByteaValue::Null || escape == ByteaValue::Null { return ByteaValue::Null; }
    if let ByteaValue::Value(value) = input {
        if let ByteaValue::Value(esc) = escape {
            let length = bytea_payload_length(&value);
            let allocated = bytea_concat_length(length, length);
            if let Int4Value::Error(error) = allocated { return ByteaValue::Error(error); }
            let bytes = value;
            let escape_bytes = esc;
            if escape_bytes.len() > 1 {
                return ByteaValue::Error(make_sql_error_message(
                    BYTEA_ESCAPE_ERROR,
                    "invalid escape string",
                ));
            }
            if escape_bytes.len() == 1 && (escape_bytes[0] as i32) == 92 {
                return ByteaValue::Value(bytes);
            }
            let mut output = bytea_empty();
            let mut index: usize = 0;
            let mut after_escape = false;
            while index < bytes.len() {
                let byte = bytes[index] as i32;
                let mut is_escape = false;
                if escape_bytes.len() == 1 {
                    is_escape = byte == (escape_bytes[0] as i32) && after_escape == false;
                }
                if is_escape {
                    output.push(92 as u8);
                    after_escape = true;
                } else {
                    if byte == 92 && after_escape == false {
                        output.push(92 as u8);
                    }
                    output.push(byte as u8);
                    after_escape = false;
                }
                index += 1;
            }
            return ByteaValue::Value(output);
        }
    }
    bytea_unresolved(unresolved_flavor)
}

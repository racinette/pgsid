// A server encoding by its place among those implemented: 0 is one that is not known.
pub const TEXT_ENCODING_UNKNOWN: i32 = 0;
pub const TEXT_ENCODING_UTF8: i32 = 1;
pub const TEXT_ENCODING_SQL_ASCII: i32 = 2;
pub const TEXT_ENCODING_LATIN1: i32 = 3;

const TEXT_CHARACTER_NOT_IN_REPERTOIRE: u32 = 3452617;
const TEXT_UNTRANSLATABLE_CHARACTER: u32 = 3484949;

// What the server makes of text a client sends in UTF8 as it converts it to its own encoding,
// before any input function reads it.
#[derive(Clone, PartialEq, Eq)]
pub enum TextConversion {
    Converted,
    // The server's encoding, which is not known, decides.
    Unknown,
    Refused(SqlError),
}

// pg_utf8_verifychar: the length of the valid character at index, or -1.
pub(crate) fn utf8_character_length(bytes: &[u8], index: usize) -> i32 {
    let lead = bytes[index] as i32;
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
    let available = (bytes.len() - index) as i32;
    if length > available {
        return -1;
    };
    // pg_utf8_islegal, from the last byte back to the lead.
    if length == 1 {
        return -1;
    };
    if length == 4 {
        let fourth = bytes[index + 3] as i32;
        if fourth < 128 || fourth > 191 {
            return -1;
        };
    };
    if length >= 3 {
        let third = bytes[index + 2] as i32;
        if third < 128 || third > 191 {
            return -1;
        };
    };
    let second = bytes[index + 1] as i32;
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

// The bytes from index on that a character of the lead byte's length takes, as the server's
// messages print them.
fn byte_sequence_text(bytes: &[u8], index: usize) -> String {
    let lead = bytes[index] as i32;
    let mut length: usize = 1;
    if lead >= 192 && lead < 224 {
        length = 2;
    } else if lead >= 224 && lead < 240 {
        length = 3;
    } else if lead >= 240 && lead < 248 {
        length = 4;
    };
    let digits: Vec<char> = "0123456789abcdef".chars().collect();
    let mut output = String::new();
    let mut offset: usize = 0;
    while offset < length && index + offset < bytes.len() {
        if offset > 0 {
            output.push(' ');
        };
        let byte = bytes[index + offset] as i32;
        output.push_str("0x");
        output.push(digits[usize::try_from(byte / 16).unwrap_or(0)]);
        output.push(digits[usize::try_from(byte % 16).unwrap_or(0)]);
        offset += 1;
    }
    output
}

// report_invalid_encoding: the refusal of the bytes at index, which are no character of UTF8, or
// a NUL.
pub(crate) fn invalid_byte_sequence(bytes: &[u8], index: usize) -> SqlError {
    let mut message = "invalid byte sequence for encoding \"UTF8\": ".to_owned();
    let sequence = byte_sequence_text(bytes, index);
    message.push_str(sequence.as_str());
    make_sql_error_owned(TEXT_CHARACTER_NOT_IN_REPERTOIRE, message)
}

// report_untranslatable_char: the refusal of the character at index, which LATIN1 has no byte for.
fn untranslatable_character(bytes: &[u8], index: usize) -> SqlError {
    let mut message = "character with byte sequence ".to_owned();
    let sequence = byte_sequence_text(bytes, index);
    message.push_str(sequence.as_str());
    message.push_str(" in encoding \"UTF8\" has no equivalent in encoding \"LATIN1\"");
    make_sql_error_owned(TEXT_UNTRANSLATABLE_CHARACTER, message)
}

// pg_any_to_server: the bytes are read in order, and the first the server refuses is the one its
// error names. UTF8 and SQL_ASCII keep every character; LATIN1 has a byte for those up to U+00FF.
pub fn convert_client_text(bytes: Vec<u8>, encoding: i32) -> TextConversion {
    let mut index: usize = 0;
    while index < bytes.len() {
        let lead = bytes[index] as i32;
        if lead > 0 && lead < 128 {
            index += 1;
        } else {
            let length = utf8_character_length(&bytes, index);
            if length < 0 {
                return TextConversion::Refused(invalid_byte_sequence(&bytes, index));
            };
            if encoding == TEXT_ENCODING_UNKNOWN {
                return TextConversion::Unknown;
            };
            // C2 and C3 lead the characters U+0080 to U+00FF.
            if encoding == TEXT_ENCODING_LATIN1 && lead > 195 {
                return TextConversion::Refused(untranslatable_character(&bytes, index));
            };
            index = index + usize::try_from(length).unwrap_or(1);
        };
    }
    TextConversion::Converted
}

// The most bytes of an identifier that every server keeps whole. The server clips an identifier
// longer than its byte limit to that limit, and two relation names in one namespace of the
// initial catalog share a prefix one byte shorter than this: under a limit no longer than that
// prefix they would collide in the catalog's unique index on relation name and namespace, and the
// server could not finish initializing. So every server's limit is at least this long.
pub const IDENTIFIER_BYTES_EVERY_SERVER_KEEPS: i32 = 26;

// namein: the text, cut to the bytes of the server's identifier limit at the end of a character.
// A character's bytes are those it has in the server's encoding; of one not known, only ASCII has
// a known length. A negative limit is one not known: text every server keeps is then kept, and
// any other unresolved.
pub(crate) fn name_kept(text: String, limit: i32, encoding: i32, flavor: i32) -> TextValue {
    let chars: Vec<char> = text.chars().collect();
    let mut maximum = limit;
    if limit < 0 { maximum = IDENTIFIER_BYTES_EVERY_SERVER_KEEPS; };
    let mut output = String::new();
    let mut bytes: i32 = 0;
    let mut whole = true;
    let mut index: usize = 0;
    while index < chars.len() {
        let code = chars[index] as i32;
        let mut width: i32 = 1;
        if code >= 128 {
            if encoding == TEXT_ENCODING_UNKNOWN { return text_unresolved(resolution_context(flavor)); };
            if encoding != TEXT_ENCODING_LATIN1 {
                if code >= 65536 { width = 4; }
                else if code >= 2048 { width = 3; }
                else { width = 2; };
            };
        };
        if whole {
            if bytes > maximum - width {
                if limit < 0 { return text_unresolved(resolution_context(flavor)); };
                // SQL_ASCII takes each byte for a character, so the server keeps the first bytes
                // of this one, which no text here holds.
                if encoding == TEXT_ENCODING_SQL_ASCII && bytes < maximum { return text_unresolved(2); };
                whole = false;
            } else {
                output.push(chars[index]);
                bytes = bytes + width;
            };
        };
        index += 1;
    }
    TextValue::Value(output)
}

pub fn name_from_encoded_text(input: TextValue, limit: i32, encoding: i32) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Value(value) = input { return name_kept(value, limit, encoding, unresolved_flavor); };
    input
}

const XML_SEND_UNREADABLE: u32 = 3452619;

fn xml_send_refused(name: &str, reason: &str) -> ByteaValue {
    ByteaValue::Error(sql_error_with_text(XML_SEND_UNREADABLE, "its declaration names the encoding \"", name, reason))
}

fn xml_send_utf8(text: &str) -> Vec<u8> {
    let characters: Vec<char> = text.chars().collect();
    let mut utf8 = bytea_empty();
    let mut index: usize = 0;
    while index < characters.len() {
        utf8 = bytea_utf8_character(utf8, characters[index]);
        index += 1;
    }
    utf8
}

fn xml_send_encoding(declared: ByteaValue) -> String {
    let named = text_receive_context(declared, true, true);
    if let TextValue::Value(name) = named { return name; };
    "UTF8".to_owned()
}

// The binary form of an xml value of the text given, of which a server of the encoding given, a
// TEXT_ENCODING_ constant, stores the same text, or an error whose message says why there is none.
//
// xml_recv reads the bytes in the encoding the text's declaration names, UTF-8 where it names none,
// and converts them to the server's. The bytes are therefore the text's in the encoding declared. A
// server of SQL_ASCII converts nothing and would store them as they are.
pub fn xml_to_binary(input: TextValue, encoding: i32) -> ByteaValue {
    if let TextValue::Value(text) = input {
        let characters: Vec<char> = text.chars().collect();
        let mut widest: i32 = 0;
        let mut index: usize = 0;
        while index < characters.len() {
            let code = characters[index] as i32;
            if code > widest { widest = code; };
            index += 1;
        }
        let source = receive_buffer(xml_send_utf8(text.as_str()));
        let name = xml_send_encoding(xml_receive_declared_encoding(&source));
        let declared = ascii_encoding_name(name.as_str());
        if declared < 0 {
            return xml_send_refused(name.as_str(), "\", which the server does not know");
        };
        // MULE_INTERNAL has no conversion to UTF-8, which the server parses XML in.
        if declared == 7 {
            return xml_send_refused(name.as_str(), "\", which the server does not convert to UTF-8");
        };
        if widest < 128 || declared == 6 { return ByteaValue::Value(xml_send_utf8(text.as_str())); };
        if declared != 8 {
            return xml_send_refused(name.as_str(), "\", which text beyond ASCII is not written in here");
        };
        if widest > 255 {
            return xml_send_refused(name.as_str(), "\", which lacks a character of its text");
        };
        if encoding == TEXT_ENCODING_UNKNOWN {
            return xml_send_refused(name.as_str(), "\", and the server's own encoding, which decides whether it converts from that one, is not known");
        };
        if encoding == TEXT_ENCODING_SQL_ASCII {
            return xml_send_refused(name.as_str(), "\", which a server of the encoding SQL_ASCII does not convert from");
        };
        let mut latin1 = bytea_empty();
        index = 0;
        while index < characters.len() {
            let code = characters[index] as i32;
            latin1.push(code as u8);
            index += 1;
        }
        return ByteaValue::Value(latin1);
    };
    bytea_unresolved(1)
}

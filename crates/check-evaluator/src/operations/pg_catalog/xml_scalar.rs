const SQLSTATE_INVALID_XML_DOCUMENT: u32 = 3452566;
const SQLSTATE_INVALID_XML_CONTENT: u32 = 3452567;
const SQLSTATE_INVALID_XML_COMMENT: u32 = 3452572;
const SQLSTATE_NOT_XML_DOCUMENT: u32 = 3452565;

pub fn xml_from_storage_text(input: TextValue) -> XmlValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return XmlValue::Error(error); };
    if let TextValue::Null = input { return XmlValue::Null; };
    if let TextValue::Value(value) = input { return make_xml_value(value.as_str()); };
    xml_unresolved(unresolved_flavor)
}

// Whether a text is well formed, Unknown where the server's XML library decides.
fn xml_well_formed_answer(input: &str, document: bool) -> BoolValue {
    let valid = xml_well_formed(input, document);
    if valid && xml_library_decides(input, document) {
        return BoolValue::Unknown;
    }
    BoolValue::Value(valid)
}

fn xml_text_encoding_available(input: &str, utf8: bool) -> bool {
    if utf8 { return true; };
    let characters: Vec<char> = input.chars().collect();
    let mut index: usize = 0;
    while index < characters.len() {
        if characters[index] as i32 > 127 { return false; };
        index += 1;
    }
    true
}

pub fn xml_from_text_context(input: TextValue, mode: i32, utf8: bool) -> XmlValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return XmlValue::Error(error); };
    if let TextValue::Null = input { return XmlValue::Null; };
    if let TextValue::Value(value) = input {
        if xml_text_encoding_available(value.as_str(),utf8) == false { return xml_unresolved(resolution_context(unresolved_flavor)); };
        if mode == 0 {
            if xml_well_formed_answer(value.as_str(),true) == BoolValue::Value(true) && xml_well_formed(value.as_str(),false) {
                return make_xml_value(value.as_str());
            };
            // Text well-formed in only one mode waits on the session's XML option.
            return xml_unresolved(resolution_context(unresolved_flavor));
        };
        if mode != 1 && mode != 2 { return xml_unresolved(unresolved_flavor); };
        let text = TextValue::Value(value);
        let document = mode == 1;
        return xml_from_text_utf8(text,document);
    };
    xml_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__xml__8nn5(input: TextValue, mode: i32, utf8: bool) -> XmlValue {
    xml_from_text_context(input,mode,utf8)
}

pub fn xml_is_document_context(input: XmlValue, utf8: bool) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let XmlValue::Unknown = input { unresolved_flavor = 1; };
    if let XmlValue::NonNull(_) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let XmlValue::Unimplemented = input { unresolved_flavor = 2; };
    if utf8 { return xml_is_document_utf8(input); };
    let stored = input.clone();
    if let XmlValue::Value(value) = stored {
        if xml_text_encoding_available(value.as_str(),utf8) == false { return bool_unresolved(resolution_context(unresolved_flavor)); };
    };
    let rendered = input.clone();
    if let XmlValue::RenderedText(value) = rendered {
        if xml_text_encoding_available(value.as_str(),utf8) == false { return bool_unresolved(resolution_context(unresolved_flavor)); };
    };
    xml_is_document_utf8(input)
}

pub fn xml_serialize_context(input: XmlValue, mode: i32, indent: bool, utf8: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let XmlValue::Unknown = input { unresolved_flavor = 1; };
    if let XmlValue::NonNull(_) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let XmlValue::Unimplemented = input { unresolved_flavor = 2; };
    if let XmlValue::Error(error) = input { return TextValue::Error(error); };
    if let XmlValue::Null = input { return TextValue::Null; };
    if indent { return xml_indent_utf8(input,mode == 1,utf8); };
    if mode == 1 {
        let document = xml_is_document_context(input.clone(),utf8);
        let mut valid = false;
        if let BoolValue::Value(value) = document {
            if value == false { return TextValue::Error(make_sql_error_message(SQLSTATE_NOT_XML_DOCUMENT, "not an XML document")); };
            valid = true;
        };
        if valid == false { let mut local_flavor_83_28: i32 = unresolved_flavor; if let BoolValue::Unknown = document { if local_flavor_83_28 < 1 { local_flavor_83_28 = 1; }; }; if let BoolValue::Unimplemented = document { local_flavor_83_28 = 2; }; return text_unresolved(local_flavor_83_28); };
    };
    xml_to_text(input)
}

pub fn sql__pg_catalog__xml_send__uur7(input: XmlValue, client_utf8: bool) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let XmlValue::Unknown = input { unresolved_flavor = 1; };
    if let XmlValue::NonNull(_) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let XmlValue::Unimplemented = input { unresolved_flavor = 2; };
    if let XmlValue::Error(error) = input { return ByteaValue::Error(error); };
    if let XmlValue::Null = input { return ByteaValue::Null; };
    if client_utf8 == false { return bytea_unresolved(resolution_context(unresolved_flavor)); };
    xml_to_bytea_utf8(input)
}

pub fn xml_from_text_utf8(input: TextValue, document: bool) -> XmlValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return XmlValue::Error(error); };
    if let TextValue::Null = input { return XmlValue::Null; };
    if let TextValue::Value(value) = input {
        if xml_well_formed(value.as_str(), document) == false {
            if document { return XmlValue::Error(make_sql_error_message(SQLSTATE_INVALID_XML_DOCUMENT, "invalid XML document")); };
            let source = XmlSource { characters: value.as_str().chars().collect() };
            if xml_parse_declaration(&source, 0, false).valid == false {
                return XmlValue::Error(make_sql_error_message(SQLSTATE_INVALID_XML_CONTENT, "invalid XML content: invalid XML declaration"));
            };
            return XmlValue::Error(make_sql_error_message(SQLSTATE_INVALID_XML_CONTENT, "invalid XML content"));
        };
        if xml_library_decides(value.as_str(), document) { return xml_unresolved(resolution_context(unresolved_flavor)); };
        return make_xml_value(value.as_str());
    };
    xml_unresolved(unresolved_flavor)
}

pub fn xml_to_text(input: XmlValue) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let XmlValue::Unknown = input { unresolved_flavor = 1; };
    if let XmlValue::NonNull(_) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let XmlValue::Unimplemented = input { unresolved_flavor = 2; };
    if let XmlValue::NonNull(knowledge) = input {
        let checked = make_xml_knowledge(knowledge.document,knowledge.content);
        if let XmlValue::NonNull(_) = checked { return TextValue::NonNull; };
        return text_unresolved(unresolved_flavor);
    };
    if let XmlValue::RenderedText(_) = input { return TextValue::NonNull; };
    if let XmlValue::Error(error) = input { return TextValue::Error(error); };
    if let XmlValue::Null = input { return TextValue::Null; };
    if let XmlValue::Value(value) = input { return TextValue::Value(value); };
    text_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__text__03xf(input: XmlValue) -> TextValue {
    xml_to_text(input)
}

pub fn xml_to_output_text(input: XmlValue) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let XmlValue::Unknown = input { unresolved_flavor = 1; };
    if let XmlValue::NonNull(_) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let XmlValue::Unimplemented = input { unresolved_flavor = 2; };
    if let XmlValue::NonNull(knowledge) = input { return xml_to_text(make_xml_knowledge(knowledge.document,knowledge.content)); };
    if let XmlValue::Error(error) = input { return TextValue::Error(error); };
    if let XmlValue::Null = input { return TextValue::Null; };
    if let XmlValue::RenderedText(value) = input { return TextValue::Value(value); };
    if let XmlValue::Value(value) = input {
        let source = XmlSource { characters: value.as_str().chars().collect() };
        let declaration = xml_parse_declaration(&source, 0, false);
        if declaration.valid == false { return TextValue::Value(value); };
        let mut next = declaration.next;
        let mut version = "1.0".to_owned();
        let mut standalone: i32 = -1;
        if next > 0 {
            let begin = xml_skip_space(&source, 5);
            let parsed = xml_declaration_value(&source, begin, "version");
            version = xml_source_range(&source, parsed.value);
            let mut position = xml_skip_space(&source, parsed.next);
            if xml_at(&source, position, "encoding") {
                let encoding = xml_declaration_value(&source, position, "encoding");
                position = xml_skip_space(&source, encoding.next);
            };
            if xml_at(&source, position, "standalone") {
                standalone = 0;
                if declaration.standalone { standalone = 1; };
            };
        };
        let mut output = String::new();
        if version.as_str() != "1.0" || standalone >= 0 {
            output.push_str("<?xml version=\"");
            output.push_str(version.as_str());
            output.push('"');
            if standalone == 1 { output.push_str(" standalone=\"yes\""); };
            if standalone == 0 { output.push_str(" standalone=\"no\""); };
            output.push_str("?>");
        } else if next < source.characters.len() && source.characters[next] == '\n' {
            next += 1;
        };
        while next < source.characters.len() {
            output.push(source.characters[next]);
            next += 1;
        }
        return TextValue::Value(output);
    };
    text_unresolved(unresolved_flavor)
}

pub fn xml_to_bytea_utf8(input: XmlValue) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let XmlValue::Unknown = input { unresolved_flavor = 1; };
    if let XmlValue::NonNull(_) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let XmlValue::Unimplemented = input { unresolved_flavor = 2; };
    let output = xml_to_output_text(input);
    if let TextValue::Error(error) = output { return ByteaValue::Error(error); };
    if let TextValue::Null = output { return ByteaValue::Null; };
    if let TextValue::Value(value) = output {
        let characters: Vec<char> = value.as_str().chars().collect();
        let mut bytes = bytea_empty();
        let mut index: usize = 0;
        while index < characters.len() {
            bytes = bytea_utf8_character(bytes, characters[index]);
            index += 1;
        }
        return ByteaValue::Value(bytes);
    };
    bytea_unresolved(unresolved_flavor)
}

pub fn xml_is_document_utf8(input: XmlValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let XmlValue::Unknown = input { unresolved_flavor = 1; };
    if let XmlValue::NonNull(_) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let XmlValue::Unimplemented = input { unresolved_flavor = 2; };
    if let XmlValue::NonNull(knowledge) = input {
        let checked = make_xml_knowledge(knowledge.document,knowledge.content);
        if let XmlValue::NonNull(actual) = checked { return actual.document; };
        return bool_unresolved(unresolved_flavor);
    };
    if let XmlValue::Error(error) = input { return BoolValue::Error(error); };
    if let XmlValue::Null = input { return BoolValue::Null; };
    if let XmlValue::Value(value) = input {
        return xml_well_formed_answer(value.as_str(), true);
    };
    if let XmlValue::RenderedText(value) = input {
        if xml_well_formed(value.as_str(), true) == false {
            return BoolValue::Value(false);
        };
        return bool_unresolved(unresolved_flavor);
    };
    bool_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__xmltext__a36t(input: TextValue) -> XmlValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return XmlValue::Error(error); };
    if let TextValue::Null = input { return XmlValue::Null; };
    if let TextValue::Value(value) = input {
        let characters: Vec<char> = value.as_str().chars().collect();
        let mut output = String::new();
        let mut index: usize = 0;
        while index < characters.len() {
            let character = characters[index];
            if character == '&' { output.push_str("&amp;"); }
            else if character == '<' { output.push_str("&lt;"); }
            else if character == '>' { output.push_str("&gt;"); }
            else if character == '"' { output.push_str("&quot;"); }
            else if character == '\r' { output.push_str("&#13;"); }
            else { output.push(character); };
            index += 1;
        }
        return make_xml_value(output.as_str());
    };
    xml_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__xmlcomment__8j57(input: TextValue) -> XmlValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return XmlValue::Error(error); };
    if let TextValue::Null = input { return XmlValue::Null; };
    if let TextValue::Value(value) = input {
        let characters: Vec<char> = value.as_str().chars().collect();
        let mut index: usize = 0;
        while index < characters.len() {
            if characters[index] == '-' && (index + 1 == characters.len() || characters[index + 1] == '-') {
                return XmlValue::Error(make_sql_error_message(SQLSTATE_INVALID_XML_COMMENT, "invalid XML comment"));
            };
            index += 1;
        }
        let mut output = "<!--".to_owned();
        output.push_str(value.as_str());
        output.push_str("-->");
        return make_xml_value(output.as_str());
    };
    xml_unresolved(unresolved_flavor)
}

const SQLSTATE_XML_VALIDATION_UNSUPPORTED: u32 = 466560;

pub fn sql__pg_catalog__xmlvalidate__bvje(input: XmlValue, schema: TextValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let XmlValue::Unknown = input { unresolved_flavor = 1; };
    if let XmlValue::NonNull(_) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = schema { unresolved_flavor = 1; };
    if let TextValue::NonNull = schema { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let XmlValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = schema { unresolved_flavor = 2; };
    if let XmlValue::Error(error) = input { return BoolValue::Error(error); };
    if let TextValue::Error(error) = schema { return BoolValue::Error(error); };
    let input_null = xml_is_null(input);
    let schema_null = text_is_null(schema);
    let mut condition_flavor_288_4: i32 = unresolved_flavor; if let BoolValue::Unknown = input_null { if condition_flavor_288_4 < 1 { condition_flavor_288_4 = 1; }; }; if let BoolValue::Unimplemented = input_null { condition_flavor_288_4 = 2; }; if let BoolValue::Unknown = schema_null { if condition_flavor_288_4 < 1 { condition_flavor_288_4 = 1; }; }; if let BoolValue::Unimplemented = schema_null { condition_flavor_288_4 = 2; }; if (input_null == BoolValue::Unknown || input_null == BoolValue::Unimplemented) || (schema_null == BoolValue::Unknown || schema_null == BoolValue::Unimplemented) { return bool_unresolved(condition_flavor_288_4); };
    if input_null == BoolValue::Value(true) || schema_null == BoolValue::Value(true) { return BoolValue::Null; };
    BoolValue::Error(make_sql_error_message(SQLSTATE_XML_VALIDATION_UNSUPPORTED, "xmlvalidate is not implemented"))
}


pub fn sql__pg_catalog__xml_is_well_formed__wikq(input: TextValue, mode: i32) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return BoolValue::Error(error); };
    if let TextValue::Null = input { return BoolValue::Null; };
    if mode == 1 { return xml_well_formed_value(input,true); };
    if mode == 2 { return xml_well_formed_value(input,false); };
    if mode != 0 { return bool_unresolved(unresolved_flavor); };
    if let TextValue::Value(value) = input {
        let document = xml_well_formed_answer(value.as_str(),true);
        let content = xml_well_formed_answer(value.as_str(),false);
        if document == content { return document; };
        // Text well-formed in only one mode waits on the session's XML option.
        return bool_unresolved(resolution_context(unresolved_flavor));
    };
    bool_unresolved(unresolved_flavor)
}

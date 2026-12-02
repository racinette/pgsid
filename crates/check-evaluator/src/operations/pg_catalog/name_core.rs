// The most bytes of an identifier that every server keeps whole. The server clips an identifier
// longer than its byte limit to that limit, and two relation names in one namespace of the
// initial catalog share a prefix one byte shorter than this: under a limit no longer than that
// prefix they would collide in the catalog's unique index on relation name and namespace, and the
// server could not finish initializing. So every server's limit is at least this long.
const IDENTIFIER_BYTES_EVERY_SERVER_KEEPS: i32 = 26;

// Text the server keeps whole as an identifier whatever limit it has, or unresolved where its
// length in the server's encoding may exceed what every server keeps. Without the server's
// encoding known to be UTF8, only ASCII has a known length.
fn name_kept_by_every_server(text: String, utf8: bool, flavor: i32) -> TextValue {
    let chars: Vec<char> = text.chars().collect();
    let mut bytes: i32 = 0;
    let mut index: usize = 0;
    while index < chars.len() {
        let code = chars[index] as i32;
        let mut width: i32 = 1;
        if code >= 128 {
            if utf8 == false { return text_unresolved(resolution_context(flavor)); };
            if code >= 65536 { width = 4; }
            else if code >= 2048 { width = 3; }
            else { width = 2; };
        };
        bytes = bytes + width;
        index += 1;
    }
    if bytes > IDENTIFIER_BYTES_EVERY_SERVER_KEEPS { return text_unresolved(resolution_context(flavor)); };
    TextValue::Value(text)
}

pub fn name_from_text_with_limit(input: TextValue, limit: Int4Value) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let Int4Value::Unknown = limit { unresolved_flavor = 1; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = limit { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return TextValue::Error(error); };
    if let Int4Value::Error(error) = limit { return TextValue::Error(error); };
    if input == TextValue::Null { return TextValue::Null; };
    if let TextValue::Value(text) = input {
        let chars: Vec<char> = text.chars().collect();
        if chars.len() == 0 { return TextValue::Value(text); };
        if let Int4Value::Unknown = limit { return name_kept_by_every_server(text, false, unresolved_flavor); };
        if let Int4Value::Value(maximum) = limit {
            // A negative limit means the server's identifier byte limit was not declared.
            if maximum < 0 { return name_kept_by_every_server(text, false, unresolved_flavor); };
            let mut output = String::new();
            let mut bytes: i32 = 0;
            let mut index: usize = 0;
            while index < chars.len() {
                let code = chars[index] as i32;
                let mut width: i32 = 1;
                if code >= 65536 { width = 4; }
                else if code >= 2048 { width = 3; }
                else if code >= 128 { width = 2; };
                if bytes > maximum - width { return TextValue::Value(output); };
                output.push(chars[index]);
                bytes = bytes + width;
                index += 1;
            };
            return TextValue::Value(output);
        };
    };
    text_unresolved(unresolved_flavor)
}
pub fn name_from_text(input: TextValue) -> TextValue { name_from_text_with_limit(input, Int4Value::Unknown) }
fn name_relation(left: TextValue, right: TextValue, mode: i32) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = left { unresolved_flavor = 1; };
    if let TextValue::NonNull = left { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = right { unresolved_flavor = 1; };
    if let TextValue::NonNull = right { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = left { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = right { unresolved_flavor = 2; };
    let order = text_binary_compare(left, right, false, true);
    if let Int4Value::Error(error) = order { return BoolValue::Error(error); };
    if order == Int4Value::Null { return BoolValue::Null; };
    if let Int4Value::Value(value) = order {
        if mode == 0 { return make_bool_value(value == 0); };
        if mode == 1 { return make_bool_value(value != 0); };
        if mode == 2 { return make_bool_value(value < 0); };
        if mode == 3 { return make_bool_value(value <= 0); };
        if mode == 4 { return make_bool_value(value > 0); };
        return make_bool_value(value >= 0);
    };
    let mut local_flavor_52_4: i32 = unresolved_flavor; if let Int4Value::Unknown = order { if local_flavor_52_4 < 1 { local_flavor_52_4 = 1; }; }; if let Int4Value::Unimplemented = order { local_flavor_52_4 = 2; }; bool_unresolved(local_flavor_52_4)
}
pub fn sql__pg_catalog__bpchar__8cer(input: TextValue) -> TextValue { input }
pub fn sql__pg_catalog__hashname__vua3(input: TextValue, byte_order: i32, utf8: bool) -> Int4Value {
    text_hash_value(input, false, byte_order, utf8)
}
pub fn sql__pg_catalog__hashnameextended__p8gv(
    input: TextValue,
    seed: Int8Value,
    byte_order: i32,
    utf8: bool,
) -> Int8Value {
    text_hash_extended(input, seed, false, byte_order, utf8)
}
pub fn sql__pg_catalog__name__iqr4(input: TextValue) -> TextValue { name_from_text(input) }
pub fn sql__pg_catalog__name__4szz(input: TextValue) -> TextValue { name_from_text(sql__pg_catalog__text__vc4r(input)) }
pub fn sql__pg_catalog__name__i5b4(input: TextValue) -> TextValue { name_from_text(input) }
pub fn sql__pg_catalog__nameeq__50k8(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 0) }
pub fn sql__pg_catalog__nameeqtext__dmg4(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 0) }
pub fn sql__pg_catalog__namege__6kwe(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 5) }
pub fn sql__pg_catalog__namegetext__fuvb(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 5) }
pub fn sql__pg_catalog__namegt__gk5q(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 4) }
pub fn sql__pg_catalog__namegttext__bgcx(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 4) }
pub fn sql__pg_catalog__namele__hmxv(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 3) }
pub fn sql__pg_catalog__nameletext__yryz(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 3) }
pub fn sql__pg_catalog__namelt__8o7k(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 2) }
pub fn sql__pg_catalog__namelttext__nifk(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 2) }
pub fn sql__pg_catalog__namene__w7jp(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 1) }
pub fn sql__pg_catalog__namenetext__csba(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 1) }
pub fn sql__pg_catalog__text__coz1(input: TextValue) -> TextValue { input }
pub fn sql__pg_catalog__texteqname__sl3r(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 0) }
pub fn sql__pg_catalog__textgename__cevq(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 5) }
pub fn sql__pg_catalog__textgtname__mv7w(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 4) }
pub fn sql__pg_catalog__textlename__lsnn(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 3) }
pub fn sql__pg_catalog__textltname__k4hb(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 2) }
pub fn sql__pg_catalog__textnename__gszv(left: TextValue, right: TextValue) -> BoolValue { name_relation(left, right, 1) }
pub fn sql__pg_catalog__varchar__er5y(input: TextValue) -> TextValue { input }
pub fn sql__pg_catalog__namesend__y7mk(input: TextValue) -> ByteaValue {
    text_wire_without_context(input)
}

pub fn name_from_text_context(input: TextValue, limit: i32, utf8: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Value(value) = input {
        if utf8 == false {
            let characters: Vec<char> = value.chars().collect();
            let mut position: usize = 0;
            while position < characters.len() {
                if characters[position] as i32 >= 128 { return text_unresolved(resolution_context(unresolved_flavor)); };
                position += 1;
            }
        };
        // A negative limit means the server's identifier byte limit was not declared.
        if limit < 0 { return name_kept_by_every_server(value, utf8, unresolved_flavor); };
        return name_from_text_with_limit(TextValue::Value(value),make_int4_value(limit));
    };
    input
}

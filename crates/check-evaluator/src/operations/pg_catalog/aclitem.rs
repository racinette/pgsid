const ACLITEM_INVALID_PARAMETER: u32 = 3452619;

const ACLITEM_INVALID_TEXT: u32 = 3484946;
const ACLITEM_NAME_TOO_LONG: u32 = 6819626;

#[derive(Clone)]
struct AclitemIdentifier {
    value: String,
    next: usize,
    state: i32,
}

fn aclitem_read_identifier(input: &str, start: usize, limit: i32, encoding: i32) -> AclitemIdentifier {
    let characters: Vec<char> = input.chars().collect();
    let mut position = start;
    let mut output = String::new();
    let mut bytes: i32 = 0;
    let mut quoted = false;
    while position < characters.len() && numeric_space(characters[position]) { position += 1; }
    let mut reading = true;
    while position < characters.len() && reading {
        let mut character = characters[position];
        let code = character as i32;
        if quoted == false && character != '"' && character != '_' && code < 128
            && (code < 48 || code > 57) && (code < 65 || code > 90) && (code < 97 || code > 122) {
            reading = false;
        } else {
            let mut emit = true;
            if character == '"' {
                if quoted == false { quoted = true; emit = false; }
                else if position + 1 < characters.len() && characters[position + 1] == '"' {
                    position += 1;
                } else { quoted = false; emit = false; };
            };
            if emit {
                character = characters[position];
                let point = character as i32;
                let mut width: i32 = 1;
                if point >= 128 {
                    if encoding == TEXT_ENCODING_UNKNOWN { return AclitemIdentifier {value: output,next: position,state: -1}; };
                    // SQL_ASCII keeps the bytes a client sends in UTF8.
                    if encoding == TEXT_ENCODING_LATIN1 { width = 1; }
                    else if point >= 65536 { width = 4; }
                    else if point >= 2048 { width = 3; }
                    else { width = 2; };
                };
                // Without the server's limit, a name is known to fit only within what every server
                // keeps whole.
                if limit < 0 {
                    if bytes > IDENTIFIER_BYTES_EVERY_SERVER_KEEPS - width { return AclitemIdentifier {value: output,next: position,state: -1}; };
                } else if bytes > limit - width { return AclitemIdentifier {value: output,next: position,state: -2}; };
                bytes = bytes + width;
                output.push(character);
            };
            position += 1;
        };
    }
    while position < characters.len() && numeric_space(characters[position]) { position += 1; }
    AclitemIdentifier {value: output,next: position,state: 1}
}

fn aclitem_mode_bit(character: char) -> i64 {
    if character == 'a' { return 1i64; };
    if character == 'r' { return 2i64; };
    if character == 'w' { return 4i64; };
    if character == 'd' { return 8i64; };
    if character == 'D' { return 16i64; };
    if character == 'x' { return 32i64; };
    if character == 't' { return 64i64; };
    if character == 'X' { return 128i64; };
    if character == 'U' { return 256i64; };
    if character == 'C' { return 512i64; };
    if character == 'T' { return 1024i64; };
    if character == 'c' { return 2048i64; };
    if character == 's' { return 4096i64; };
    if character == 'A' { return 8192i64; };
    if character == 'm' { return 16384i64; };
    0i64
}

fn aclitem_mode_character(character: char) -> bool {
    character == 'a' || character == 'r' || character == 'w' || character == 'd'
        || character == 'D' || character == 'x' || character == 't' || character == 'X'
        || character == 'U' || character == 'C' || character == 'T' || character == 'c'
        || character == 's' || character == 'A' || character == 'm' || character == '*'
}

pub fn aclitem_from_text_context(input: TextValue, limit: i32, utf8: bool) -> AclitemValue {
    let mut encoding = TEXT_ENCODING_UNKNOWN;
    if utf8 { encoding = TEXT_ENCODING_UTF8; };
    aclitem_from_text_encoding(input, limit, encoding)
}

// An access privilege item's text, given the bytes an identifier may take, -1 where the server's
// limit is not known, and the server's encoding, in which it counts them.
pub fn aclitem_from_text_encoding(input: TextValue, limit: i32, encoding: i32) -> AclitemValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return AclitemValue::Error(error); };
    if let TextValue::Null = input { return AclitemValue::Null; };
    if let TextValue::Value(text) = input {
        let characters: Vec<char> = text.chars().collect();
        let mut identifier = aclitem_read_identifier(text.as_str(),0,limit,encoding);
        // An undeclared encoding, or an undeclared identifier length limit a name may exceed,
        // leaves the role name unread.
        if identifier.state == -1 { return aclitem_unresolved(resolution_context(unresolved_flavor)); };
        if identifier.state == -2 { return AclitemValue::Error(make_sql_error_message(ACLITEM_NAME_TOO_LONG, "identifier too long")); };
        let mut position = identifier.next;
        if position >= characters.len() || characters[position] != '=' {
            if identifier.value.as_str() != "group" && identifier.value.as_str() != "user" {
                return AclitemValue::Error(sql_error_with_text(
                    ACLITEM_INVALID_TEXT,
                    "unrecognized key word: \"",
                    identifier.value.as_str(),
                    "\"",
                ));
            };
            identifier = aclitem_read_identifier(text.as_str(),position,limit,encoding);
            if identifier.state == -1 { return aclitem_unresolved(resolution_context(unresolved_flavor)); };
            if identifier.state == -2 { return AclitemValue::Error(make_sql_error_message(ACLITEM_NAME_TOO_LONG, "identifier too long")); };
            if identifier.value.as_str() == "" { return AclitemValue::Error(make_sql_error_message(ACLITEM_INVALID_TEXT, "missing name")); };
            position = identifier.next;
        };
        if position >= characters.len() || characters[position] != '=' {
            return AclitemValue::Error(make_sql_error_message(ACLITEM_INVALID_TEXT, "missing \"=\" sign"));
        };
        position += 1;
        let mut scanning = true;
        // A star grants the option for the privilege read just before it.
        let mut read: i64 = 0i64;
        let mut privileges: i64 = 0i64;
        let mut grant_options: i64 = 0i64;
        while position < characters.len() && scanning {
            let character = characters[position];
            let code = character as i32;
            if (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || character == '*' {
                if aclitem_mode_character(character) == false { return AclitemValue::Error(make_sql_error_message(ACLITEM_INVALID_TEXT, "invalid mode character: must be one of \"arwdDxtXUCTcsAm\"")); };
                if character == '*' {
                    grant_options = integer_bits_combine(grant_options, read, 1);
                } else {
                    read = aclitem_mode_bit(character);
                };
                privileges = integer_bits_combine(privileges, read, 1);
                position += 1;
            } else {
                if code >= 128 && encoding == TEXT_ENCODING_UNKNOWN { return aclitem_unresolved(resolution_context(unresolved_flavor)); };
                scanning = false;
            };
        }
        // A named grantee or grantor resolves through the deployment's roles.
        if identifier.value.as_str() != "" { return aclitem_unresolved(resolution_context(unresolved_flavor)); };
        if position < characters.len() && characters[position] == '/' {
            let grantor = aclitem_read_identifier(text.as_str(),position + 1,limit,encoding);
            if grantor.state == -1 { return aclitem_unresolved(resolution_context(unresolved_flavor)); };
            if grantor.state == -2 { return AclitemValue::Error(make_sql_error_message(ACLITEM_NAME_TOO_LONG, "identifier too long")); };
            if grantor.value.as_str() == "" { return AclitemValue::Error(make_sql_error_message(ACLITEM_INVALID_TEXT, "a name must follow the \"/\" sign")); };
            return aclitem_unresolved(resolution_context(unresolved_flavor));
        };
        while position < characters.len() && numeric_space(characters[position]) { position += 1; }
        if position < characters.len() { return AclitemValue::Error(make_sql_error_message(ACLITEM_INVALID_TEXT, "extra garbage at the end of the ACL specification")); };
        // Without a grantor the server records the bootstrap superuser, whose OID is fixed; an
        // empty grantee is PUBLIC.
        return make_aclitem_value(0i64, 10i64, privileges, grant_options);
    };
    aclitem_unresolved(unresolved_flavor)
}

pub fn aclitem_from_text(input: TextValue) -> AclitemValue {
    aclitem_from_text_context(input,-1,false)
}

pub fn aclitem_to_text(input: AclitemValue) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let AclitemValue::Unknown = input { unresolved_flavor = 1; };
    if let AclitemValue::Unimplemented = input { unresolved_flavor = 2; };
    if let AclitemValue::Error(error) = input { return TextValue::Error(error); };
    if input == AclitemValue::Null { return TextValue::Null; };
    if let AclitemValue::Value(_) = input { return TextValue::NonNull; };
    if let AclitemValue::Catalog(_) = input { return TextValue::NonNull; };
    text_unresolved(unresolved_flavor)
}

fn aclitem_privilege(name: &str) -> i64 {
    if name == "INSERT" { return 1i64; };
    if name == "SELECT" { return 2i64; };
    if name == "UPDATE" { return 4i64; };
    if name == "DELETE" { return 8i64; };
    if name == "TRUNCATE" { return 16i64; };
    if name == "REFERENCES" { return 32i64; };
    if name == "TRIGGER" { return 64i64; };
    if name == "EXECUTE" { return 128i64; };
    if name == "USAGE" { return 256i64; };
    if name == "CREATE" { return 512i64; };
    if name == "TEMP" || name == "TEMPORARY" { return 1024i64; };
    if name == "CONNECT" { return 2048i64; };
    if name == "SET" { return 4096i64; };
    if name == "ALTER SYSTEM" { return 8192i64; };
    if name == "MAINTAIN" { return 16384i64; };
    -1i64
}

fn aclitem_privileges(input: TextValue) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return Int8Value::Error(error); };
    if let TextValue::Null = input { return Int8Value::Null; };
    if let TextValue::Value(value) = input {
        let raw_chars: Vec<char> = value.chars().collect();
        let uppercase = text_case_value(TextValue::Value(value), 1);
        if let TextValue::Value(text) = uppercase {
            let chars: Vec<char> = text.chars().collect();
            let mut position: usize = 0;
            let mut rights: i64 = 0i64;
            let mut remaining = true;
            while remaining {
                let mut end = position;
                while end < chars.len() && chars[end] != ',' { end += 1; }
                let mut limit = end;
                while position < limit && numeric_space(chars[position]) { position += 1; }
                while limit > position && numeric_space(chars[limit - 1]) { limit = limit - 1; }
                let mut name = String::new();
                let mut original = String::new();
                while position < limit {
                    name.push(chars[position]);
                    if position < raw_chars.len() {
                        original.push(raw_chars[position]);
                    };
                    position += 1;
                }
                let bit = aclitem_privilege(name.as_str());
                if bit < 0i64 {
                    return Int8Value::Error(sql_error_with_text(
                        ACLITEM_INVALID_PARAMETER,
                        "unrecognized privilege type: \"",
                        original.as_str(),
                        "\"",
                    ));
                };
                rights = integer_bits_combine(rights, bit, 1);
                remaining = end < chars.len();
                position = end + 1;
            }
            return Int8Value::Value(rights);
        };
    };
    int8_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__makeaclitem__ab9i(grantee: OidValue, grantor: OidValue, privileges: TextValue, grantable: BoolValue) -> AclitemValue {
    let mut unresolved_flavor: i32 = 0;
    if let OidValue::Unknown = grantee { unresolved_flavor = 1; };
    if let OidValue::Unknown = grantor { unresolved_flavor = 1; };
    if let TextValue::Unknown = privileges { unresolved_flavor = 1; };
    if let TextValue::NonNull = privileges { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let BoolValue::Unknown = grantable { unresolved_flavor = 1; };
    if let OidValue::Unimplemented = grantee { unresolved_flavor = 2; };
    if let OidValue::Unimplemented = grantor { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = privileges { unresolved_flavor = 2; };
    if let BoolValue::Unimplemented = grantable { unresolved_flavor = 2; };
    if let OidValue::Error(error) = grantee { return AclitemValue::Error(error); };
    if let OidValue::Error(error) = grantor { return AclitemValue::Error(error); };
    if let TextValue::Error(error) = privileges { return AclitemValue::Error(error); };
    if let BoolValue::Error(error) = grantable { return AclitemValue::Error(error); };
    let mut condition_flavor_197_4: i32 = unresolved_flavor; if let OidValue::Unknown = grantee { if condition_flavor_197_4 < 1 { condition_flavor_197_4 = 1; }; }; if let OidValue::Unimplemented = grantee { condition_flavor_197_4 = 2; }; if let OidValue::Unknown = grantor { if condition_flavor_197_4 < 1 { condition_flavor_197_4 = 1; }; }; if let OidValue::Unimplemented = grantor { condition_flavor_197_4 = 2; }; if let TextValue::Unknown = privileges { if condition_flavor_197_4 < 1 { condition_flavor_197_4 = 1; }; }; if let TextValue::Unimplemented = privileges { condition_flavor_197_4 = 2; }; if let BoolValue::Unknown = grantable { if condition_flavor_197_4 < 1 { condition_flavor_197_4 = 1; }; }; if let BoolValue::Unimplemented = grantable { condition_flavor_197_4 = 2; }; if (grantee == OidValue::Unknown || grantee == OidValue::Unimplemented) || (grantor == OidValue::Unknown || grantor == OidValue::Unimplemented) || (privileges == TextValue::Unknown || privileges == TextValue::Unimplemented) || (grantable == BoolValue::Unknown || grantable == BoolValue::Unimplemented) { return aclitem_unresolved(condition_flavor_197_4); };
    if grantee == OidValue::Null || grantor == OidValue::Null || privileges == TextValue::Null || grantable == BoolValue::Null { return AclitemValue::Null; };
    let parsed = aclitem_privileges(privileges);
    if let Int8Value::Error(error) = parsed { return AclitemValue::Error(error); };
    if let OidValue::Value(a) = grantee {
        if let OidValue::Value(b) = grantor {
            if let BoolValue::Value(option) = grantable {
                if let Int8Value::Value(bits) = parsed {
                    let mut options: i64 = 0i64;
                    if option { options = bits; };
                    return make_aclitem_value(a, b, bits, options);
                };
            };
        };
    };
    let mut local_flavor_212_4: i32 = unresolved_flavor; if let Int8Value::Unknown = parsed { if local_flavor_212_4 < 1 { local_flavor_212_4 = 1; }; }; if let Int8Value::Unimplemented = parsed { local_flavor_212_4 = 2; }; aclitem_unresolved(local_flavor_212_4)
}

fn aclitem_catalog_facts(input: AclitemValue) -> AclitemCatalogPayload {
    if let AclitemValue::Value(value) = input {
        return AclitemCatalogPayload { privileges: value.privileges, grant_options: value.grant_options,
            public_grantee: value.grantee == 0i64, invalid_grantor: value.grantor == 0i64 };
    };
    if let AclitemValue::Catalog(value) = input { return value; };
    AclitemCatalogPayload { privileges: 0i64, grant_options: 0i64, public_grantee: false, invalid_grantor: false }
}

fn aclitem_role_match(left: AclitemValue, right: AclitemValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let AclitemValue::Unknown = left { unresolved_flavor = 1; };
    if let AclitemValue::Unknown = right { unresolved_flavor = 1; };
    if let AclitemValue::Unimplemented = left { unresolved_flavor = 2; };
    if let AclitemValue::Unimplemented = right { unresolved_flavor = 2; };
    let a = aclitem_catalog_facts(left.clone());
    let b = aclitem_catalog_facts(right.clone());
    if a.public_grantee != b.public_grantee || a.invalid_grantor != b.invalid_grantor { return make_bool_value(false); };
    if let AclitemValue::Value(l) = left {
        if let AclitemValue::Value(r) = right { return make_bool_value(l.grantee == r.grantee && l.grantor == r.grantor); };
    };
    // Roles the capture holds only as catalog facts are compared through the deployment's catalog.
    bool_unresolved(resolution_context(unresolved_flavor))
}

fn aclitem_covers(left: AclitemValue, right: AclitemValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let AclitemValue::Unknown = left { unresolved_flavor = 1; };
    if let AclitemValue::Unknown = right { unresolved_flavor = 1; };
    if let AclitemValue::Unimplemented = left { unresolved_flavor = 2; };
    if let AclitemValue::Unimplemented = right { unresolved_flavor = 2; };
    let mut condition_flavor_245_4: i32 = unresolved_flavor; if let AclitemValue::Unknown = left { if condition_flavor_245_4 < 1 { condition_flavor_245_4 = 1; }; }; if let AclitemValue::Unimplemented = left { condition_flavor_245_4 = 2; }; if let AclitemValue::Unknown = right { if condition_flavor_245_4 < 1 { condition_flavor_245_4 = 1; }; }; if let AclitemValue::Unimplemented = right { condition_flavor_245_4 = 2; }; if (left == AclitemValue::Unknown || left == AclitemValue::Unimplemented) || (right == AclitemValue::Unknown || right == AclitemValue::Unimplemented) { return bool_unresolved(condition_flavor_245_4); };
    let a = aclitem_catalog_facts(left.clone());
    let b = aclitem_catalog_facts(right.clone());
    if integer_bits_combine(a.privileges,b.privileges,0) != b.privileges
        || integer_bits_combine(a.grant_options,b.grant_options,0) != b.grant_options { return make_bool_value(false); };
    aclitem_role_match(left,right)
}

pub fn sql__pg_catalog__aclitemeq__cphl(left: AclitemValue, right: AclitemValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let AclitemValue::Unknown = left { unresolved_flavor = 1; };
    if let AclitemValue::Unknown = right { unresolved_flavor = 1; };
    if let AclitemValue::Unimplemented = left { unresolved_flavor = 2; };
    if let AclitemValue::Unimplemented = right { unresolved_flavor = 2; };
    if let AclitemValue::Error(error) = left { return BoolValue::Error(error); };
    if let AclitemValue::Error(error) = right { return BoolValue::Error(error); };
    let mut condition_flavor_261_4: i32 = unresolved_flavor; if let AclitemValue::Unknown = left { if condition_flavor_261_4 < 1 { condition_flavor_261_4 = 1; }; }; if let AclitemValue::Unimplemented = left { condition_flavor_261_4 = 2; }; if let AclitemValue::Unknown = right { if condition_flavor_261_4 < 1 { condition_flavor_261_4 = 1; }; }; if let AclitemValue::Unimplemented = right { condition_flavor_261_4 = 2; }; if (left == AclitemValue::Unknown || left == AclitemValue::Unimplemented) || (right == AclitemValue::Unknown || right == AclitemValue::Unimplemented) { return bool_unresolved(condition_flavor_261_4); };
    if left == AclitemValue::Null || right == AclitemValue::Null { return BoolValue::Null; };
    let a = aclitem_catalog_facts(left.clone());
    let b = aclitem_catalog_facts(right.clone());
    if a.privileges != b.privileges || a.grant_options != b.grant_options { return make_bool_value(false); };
    aclitem_role_match(left,right)
}

fn aclitem_hash_sum(input: AclitemValue) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let AclitemValue::Unknown = input { unresolved_flavor = 1; };
    if let AclitemValue::Unimplemented = input { unresolved_flavor = 2; };
    if let AclitemValue::Error(error) = input { return Int8Value::Error(error); };
    if input == AclitemValue::Null { return Int8Value::Null; };
    if let AclitemValue::Value(value) = input {
        return Int8Value::Value((value.privileges + value.grantee + value.grantor) % 4294967296i64);
    };
    // A role-named item hashes the role OIDs the deployment's catalog assigns.
    int8_unresolved(resolution_context(unresolved_flavor))
}

pub fn sql__pg_catalog__hash_aclitem__4zd0(input: AclitemValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let AclitemValue::Unknown = input { unresolved_flavor = 1; };
    if let AclitemValue::Unimplemented = input { unresolved_flavor = 2; };
    let sum = aclitem_hash_sum(input);
    if let Int8Value::Error(error) = sum { return Int4Value::Error(error); };
    if sum == Int8Value::Null { return Int4Value::Null; };
    if let Int8Value::Value(value) = sum { return Int4Value::Value(value as i32); };
    let mut local_flavor_289_4: i32 = unresolved_flavor; if let Int8Value::Unknown = sum { if local_flavor_289_4 < 1 { local_flavor_289_4 = 1; }; }; if let Int8Value::Unimplemented = sum { local_flavor_289_4 = 2; }; int4_unresolved(local_flavor_289_4)
}

pub fn sql__pg_catalog__hash_aclitem_extended__c0ek(input: AclitemValue, seed: Int8Value) -> Int8Value {
    let mut unresolved_flavor: i32 = 0;
    if let AclitemValue::Unknown = input { unresolved_flavor = 1; };
    if let Int8Value::Unknown = seed { unresolved_flavor = 1; };
    if let AclitemValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int8Value::Unimplemented = seed { unresolved_flavor = 2; };
    if let AclitemValue::Error(error) = input { return Int8Value::Error(error); };
    if let Int8Value::Error(error) = seed { return Int8Value::Error(error); };
    let mut condition_flavor_300_4: i32 = unresolved_flavor; if let AclitemValue::Unknown = input { if condition_flavor_300_4 < 1 { condition_flavor_300_4 = 1; }; }; if let AclitemValue::Unimplemented = input { condition_flavor_300_4 = 2; }; if let Int8Value::Unknown = seed { if condition_flavor_300_4 < 1 { condition_flavor_300_4 = 1; }; }; if let Int8Value::Unimplemented = seed { condition_flavor_300_4 = 2; }; if (input == AclitemValue::Unknown || input == AclitemValue::Unimplemented) || (seed == Int8Value::Unknown || seed == Int8Value::Unimplemented) { return int8_unresolved(condition_flavor_300_4); };
    if input == AclitemValue::Null || seed == Int8Value::Null { return Int8Value::Null; };
    let sum = aclitem_hash_sum(input);
    if seed == Int8Value::Value(0i64) { return sum; };
    if let Int8Value::Value(value) = sum {
        return sql__pg_catalog__hashoidextended__v555(make_oid_value(value), seed);
    };
    sum
}

const ACLITEM_NULL_VALUE_NOT_ALLOWED: u32 = 3452548;
const ACLITEM_FEATURE_NOT_SUPPORTED: u32 = 466560;

pub fn sql__pg_catalog__aclcontains__90xb(input: ArrayValue, item: AclitemValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let AclitemValue::Unknown = item { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let AclitemValue::Unimplemented = item { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input { return BoolValue::Error(error); };
    if let AclitemValue::Error(error) = item { return BoolValue::Error(error); };
    let mut condition_flavor_321_4: i32 = unresolved_flavor; if let ArrayValue::Unknown = input { if condition_flavor_321_4 < 1 { condition_flavor_321_4 = 1; }; }; if let ArrayValue::Unknown = input { return bool_unresolved(condition_flavor_321_4); }; let mut condition_flavor_321_87: i32 = unresolved_flavor; if let ArrayValue::Unimplemented = input { condition_flavor_321_87 = 2; }; if let ArrayValue::Unimplemented = input { return bool_unresolved(condition_flavor_321_87); };
    let mut condition_flavor_322_4: i32 = unresolved_flavor; if let AclitemValue::Unknown = item { if condition_flavor_322_4 < 1 { condition_flavor_322_4 = 1; }; }; if let AclitemValue::Unimplemented = item { condition_flavor_322_4 = 2; }; if item == AclitemValue::Unknown || item == AclitemValue::Unimplemented { return bool_unresolved(condition_flavor_322_4); };
    if let ArrayValue::Null = input { return BoolValue::Null; };
    if item == AclitemValue::Null { return BoolValue::Null; };
    if let ArrayValue::Value(array) = input {
        if array.element_kind != 46 {
            return BoolValue::Error(make_sql_error_message(ACLITEM_INVALID_PARAMETER, "ACL array contains wrong data type"));
        };
        if array.dimensions.len() != 1 {
            return BoolValue::Error(make_sql_error_message(ACLITEM_INVALID_PARAMETER, "ACL arrays must be one-dimensional"));
        };
        if array.null_bitmap == BoolValue::Value(true) {
            return BoolValue::Error(make_sql_error_message(ACLITEM_NULL_VALUE_NOT_ALLOWED, "ACL arrays must not contain null values"));
        };
        let mut bitmap_flavor: i32 = unresolved_flavor;
        if array.null_bitmap == BoolValue::Unknown && bitmap_flavor < 1 { bitmap_flavor = 1; };
        if array.null_bitmap == BoolValue::Unimplemented { bitmap_flavor = 2; };
        if array.null_bitmap != BoolValue::Value(false) { return bool_unresolved(bitmap_flavor); };
        let mut position: usize = 0;
        let mut unknown = false;
        while position < array.elements.len() {
            let entry = array_element_to_aclitem(array.elements[position].clone());
            let matched = aclitem_covers(entry,item.clone());
            if matched == BoolValue::Value(true) { return make_bool_value(true); };
            if matched != BoolValue::Value(false) { unknown = true; };
            if matched == BoolValue::Unknown && unresolved_flavor < 1 { unresolved_flavor = 1; };
            if matched == BoolValue::Unimplemented { unresolved_flavor = 2; };
            position += 1;
        }
        if unknown { return bool_unresolved(unresolved_flavor); };
        return make_bool_value(false);
    };
    bool_unresolved(unresolved_flavor)
}

fn aclitem_obsolete_update(input: ArrayValue, item: AclitemValue, message: &'static str) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let AclitemValue::Unknown = item { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let AclitemValue::Unimplemented = item { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input { return ArrayValue::Error(error); };
    if let AclitemValue::Error(error) = item { return ArrayValue::Error(error); };
    let mut condition_flavor_356_4: i32 = unresolved_flavor; if let ArrayValue::Unknown = input { if condition_flavor_356_4 < 1 { condition_flavor_356_4 = 1; }; }; if let ArrayValue::Unknown = input { return array_unresolved(condition_flavor_356_4); }; let mut condition_flavor_356_88: i32 = unresolved_flavor; if let ArrayValue::Unimplemented = input { condition_flavor_356_88 = 2; }; if let ArrayValue::Unimplemented = input { return array_unresolved(condition_flavor_356_88); };
    let mut condition_flavor_357_4: i32 = unresolved_flavor; if let AclitemValue::Unknown = item { if condition_flavor_357_4 < 1 { condition_flavor_357_4 = 1; }; }; if let AclitemValue::Unimplemented = item { condition_flavor_357_4 = 2; }; if item == AclitemValue::Unknown || item == AclitemValue::Unimplemented { return array_unresolved(condition_flavor_357_4); };
    if let ArrayValue::Null = input { return ArrayValue::Null; };
    if item == AclitemValue::Null { return ArrayValue::Null; };
    ArrayValue::Error(make_sql_error_message(ACLITEM_FEATURE_NOT_SUPPORTED, message))
}

pub fn sql__pg_catalog__aclinsert__6jtk(input: ArrayValue, item: AclitemValue) -> ArrayValue {
    aclitem_obsolete_update(input,item,"aclinsert is no longer supported")
}
pub fn sql__pg_catalog__aclremove__yg4b(input: ArrayValue, item: AclitemValue) -> ArrayValue {
    aclitem_obsolete_update(input,item,"aclremove is no longer supported")
}

const ACLITEM_INTERNAL_ERROR: u32 = 56966976;

pub fn sql__pg_catalog__acldefault__yt1r(object_type: InternalCharValue, owner: OidValue) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let InternalCharValue::Unknown = object_type { unresolved_flavor = 1; };
    if let OidValue::Unknown = owner { unresolved_flavor = 1; };
    if let InternalCharValue::Unimplemented = object_type { unresolved_flavor = 2; };
    if let OidValue::Unimplemented = owner { unresolved_flavor = 2; };
    if let InternalCharValue::Error(error) = object_type { return ArrayValue::Error(error); };
    if let OidValue::Error(error) = owner { return ArrayValue::Error(error); };
    let mut condition_flavor_380_4: i32 = unresolved_flavor; if let InternalCharValue::Unknown = object_type { if condition_flavor_380_4 < 1 { condition_flavor_380_4 = 1; }; }; if let InternalCharValue::Unimplemented = object_type { condition_flavor_380_4 = 2; }; if let OidValue::Unknown = owner { if condition_flavor_380_4 < 1 { condition_flavor_380_4 = 1; }; }; if let OidValue::Unimplemented = owner { condition_flavor_380_4 = 2; }; if (object_type == InternalCharValue::Unknown || object_type == InternalCharValue::Unimplemented) || (owner == OidValue::Unknown || owner == OidValue::Unimplemented) { return array_unresolved(condition_flavor_380_4); };
    if object_type == InternalCharValue::Null || owner == OidValue::Null { return ArrayValue::Null; };
    if let InternalCharValue::Value(code) = object_type {
        if let OidValue::Value(owner_id) = owner {
            let mut world_rights: i64 = 0i64;
            let mut owner_rights: i64 = -1i64;
            if code == 99 { owner_rights = 0i64; };
            if code == 114 { owner_rights = 16511i64; };
            if code == 115 { owner_rights = 262i64; };
            if code == 100 { world_rights = 3072i64; owner_rights = 3584i64; };
            if code == 102 { world_rights = 128i64; owner_rights = 128i64; };
            if code == 108 || code == 84 { world_rights = 256i64; owner_rights = 256i64; };
            if code == 76 { owner_rights = 6i64; };
            if code == 110 { owner_rights = 768i64; };
            if code == 112 { owner_rights = 12288i64; };
            if code == 116 { owner_rights = 512i64; };
            if code == 70 || code == 83 { owner_rights = 256i64; };
            if owner_rights < 0i64 {
                let ch = char::from_u32(code as u32).unwrap_or('?');
                let abbr = sql_error_char_text(ch);
                return ArrayValue::Error(sql_error_with_text(
                    ACLITEM_INTERNAL_ERROR,
                    "unrecognized object type abbreviation: ",
                    abbr.as_str(),
                    "",
                ));
            };
            let mut elements: Vec<ArrayElement> = Vec::new();
            if world_rights != 0i64 {
                elements.push(array_element_from_aclitem(make_aclitem_value(0i64,owner_id,world_rights,0i64)));
            };
            if owner_rights != 0i64 {
                elements.push(array_element_from_aclitem(make_aclitem_value(owner_id,owner_id,owner_rights,0i64)));
            };
            let count = elements.len() as i32;
            let mut dimensions: Vec<ArrayDimension> = Vec::new();
            dimensions.push(ArrayDimension { lower: 1, length: count });
            return make_array_value(ArrayPayload {
                element_type: "pg_catalog.aclitem".to_owned(), element_kind: 46,
                dimensions: dimensions, elements: elements, null_bitmap: BoolValue::Value(false),
            });
        };
    };
    array_unresolved(unresolved_flavor)
}

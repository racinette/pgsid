const TSVECTOR_INVALID_PARAMETER: u32 = 3452619;

pub fn sql__pg_catalog__length__grcw(input: TsvectorValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let TsvectorValue::Unknown = input { unresolved_flavor = 1; };
    if let TsvectorValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TsvectorValue::Error(error) = input { return Int4Value::Error(error); };
    if let TsvectorValue::Null = input { return Int4Value::Null; };
    if let TsvectorValue::Value(value) = input { return make_int4_value(value.lexemes.len() as i32); };
    int4_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__strip__3rdv(input: TsvectorValue) -> TsvectorValue {
    if let TsvectorValue::Value(value) = input {
        let mut lexemes: Vec<TsvectorLexeme> = Vec::new();
        let mut i: usize = 0;
        while i < value.lexemes.len() {
            let positions: Vec<TsvectorPosition> = Vec::new();
            lexemes.push(TsvectorLexeme {text:value.lexemes[i].text.clone(),positions:positions});
            i += 1;
        }
        let output = TsvectorPayload {lexemes:lexemes,native_bytes:-1};
        let bytes = tsvector_canonical_bytes(&output);
        return TsvectorValue::Value(TsvectorPayload {lexemes:output.lexemes,native_bytes:bytes});
    };
    input
}

pub fn sql__pg_catalog__setweight__hza4(input: TsvectorValue, weight: InternalCharValue) -> TsvectorValue {
    let mut unresolved_flavor: i32 = 0;
    if let TsvectorValue::Unknown = input { unresolved_flavor = 1; };
    if let InternalCharValue::Unknown = weight { unresolved_flavor = 1; };
    if let TsvectorValue::Unimplemented = input { unresolved_flavor = 2; };
    if let InternalCharValue::Unimplemented = weight { unresolved_flavor = 2; };
    if let TsvectorValue::Error(error) = input { return TsvectorValue::Error(error); };
    if let InternalCharValue::Error(error) = weight { return TsvectorValue::Error(error); };
    let mut condition_flavor_37_4: i32 = unresolved_flavor; if let TsvectorValue::Unknown = input { if condition_flavor_37_4 < 1 { condition_flavor_37_4 = 1; }; }; if let TsvectorValue::Unknown = input { return tsvector_unresolved(condition_flavor_37_4); }; let mut condition_flavor_37_94: i32 = unresolved_flavor; if let TsvectorValue::Unimplemented = input { condition_flavor_37_94 = 2; }; if let TsvectorValue::Unimplemented = input { return tsvector_unresolved(condition_flavor_37_94); };
    let mut condition_flavor_38_4: i32 = unresolved_flavor; if let InternalCharValue::Unknown = weight { if condition_flavor_38_4 < 1 { condition_flavor_38_4 = 1; }; }; if let InternalCharValue::Unimplemented = weight { condition_flavor_38_4 = 2; }; if weight == InternalCharValue::Unknown || weight == InternalCharValue::Unimplemented { return tsvector_unresolved(condition_flavor_38_4); };
    if let TsvectorValue::Null = input { return TsvectorValue::Null; };
    if weight == InternalCharValue::Null { return TsvectorValue::Null; };
    if let InternalCharValue::Value(code) = weight {
        let mut selected: i32 = -1;
        if code == 65 || code == 97 { selected = 3; };
        if code == 66 || code == 98 { selected = 2; };
        if code == 67 || code == 99 { selected = 1; };
        if code == 68 || code == 100 { selected = 0; };
        if selected < 0 { return TsvectorValue::Error(make_sql_error(TSVECTOR_INVALID_PARAMETER)); };
        if let TsvectorValue::Value(value) = input {
            let mut lexemes: Vec<TsvectorLexeme> = Vec::new();
            let mut i: usize = 0;
            while i < value.lexemes.len() {
                let mut positions: Vec<TsvectorPosition> = Vec::new();
                let mut p: usize = 0;
                while p < value.lexemes[i].positions.len() {
                    positions.push(TsvectorPosition {position:value.lexemes[i].positions[p].position,weight:selected});
                    p += 1;
                }
                lexemes.push(TsvectorLexeme {text:value.lexemes[i].text.clone(),positions:positions});
                i += 1;
            }
            return TsvectorValue::Value(TsvectorPayload {lexemes:lexemes,native_bytes:value.native_bytes});
        };
    };
    tsvector_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__tsvector_to_array__rv21(input: TsvectorValue) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let TsvectorValue::Unknown = input { unresolved_flavor = 1; };
    if let TsvectorValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TsvectorValue::Error(error) = input { return ArrayValue::Error(error); };
    if let TsvectorValue::Null = input { return ArrayValue::Null; };
    if let TsvectorValue::Value(value) = input {
        let mut builder = make_array_arguments("pg_catalog.text",8);
        if value.lexemes.len() > 0 { builder = append_array_dimension(builder,1,value.lexemes.len() as i32); };
        let mut i: usize = 0;
        while i < value.lexemes.len() {
            builder = append_array_argument(builder,ArrayElement::Text(value.lexemes[i].text.clone()));
            i += 1;
        }
        return finish_array_arguments(builder);
    };
    array_unresolved(unresolved_flavor)
}

// `exact`: the server's own result rather than its sign; `musl`: whether memcmp's magnitude in it
// is musl's.
fn tsvector_compare(left: TsvectorValue, right: TsvectorValue, exact: bool, musl: bool) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let TsvectorValue::Unknown = left { unresolved_flavor = 1; };
    if let TsvectorValue::Unknown = right { unresolved_flavor = 1; };
    if let TsvectorValue::Unimplemented = left { unresolved_flavor = 2; };
    if let TsvectorValue::Unimplemented = right { unresolved_flavor = 2; };
    if let TsvectorValue::Error(error) = left { return Int4Value::Error(error); };
    if let TsvectorValue::Error(error) = right { return Int4Value::Error(error); };
    let mut condition_flavor_94_4: i32 = unresolved_flavor; if let TsvectorValue::Unknown = left { if condition_flavor_94_4 < 1 { condition_flavor_94_4 = 1; }; }; if let TsvectorValue::Unknown = left { return int4_unresolved(condition_flavor_94_4); }; let mut condition_flavor_94_89: i32 = unresolved_flavor; if let TsvectorValue::Unimplemented = left { condition_flavor_94_89 = 2; }; if let TsvectorValue::Unimplemented = left { return int4_unresolved(condition_flavor_94_89); };
    let mut condition_flavor_95_4: i32 = unresolved_flavor; if let TsvectorValue::Unknown = right { if condition_flavor_95_4 < 1 { condition_flavor_95_4 = 1; }; }; if let TsvectorValue::Unknown = right { return int4_unresolved(condition_flavor_95_4); }; let mut condition_flavor_95_90: i32 = unresolved_flavor; if let TsvectorValue::Unimplemented = right { condition_flavor_95_90 = 2; }; if let TsvectorValue::Unimplemented = right { return int4_unresolved(condition_flavor_95_90); };
    if let TsvectorValue::Null = left { return Int4Value::Null; };
    if let TsvectorValue::Null = right { return Int4Value::Null; };
    if let TsvectorValue::Value(a) = left {
        if let TsvectorValue::Value(b) = right {
            // The server orders first by stored size. A value without one came from a caller or from
            // storage the catalog capture did not describe, and binary input can lay a value out
            // differently from its canonical form, so only that size decides.
            if a.native_bytes < 0 || b.native_bytes < 0 { return int4_unresolved(resolution_context(unresolved_flavor)); };
            if a.native_bytes < b.native_bytes { return make_int4_value(-1); };
            if a.native_bytes > b.native_bytes { return make_int4_value(1); };
            if a.lexemes.len() < b.lexemes.len() { return make_int4_value(-1); };
            if a.lexemes.len() > b.lexemes.len() { return make_int4_value(1); };
            let mut i: usize = 0;
            while i < a.lexemes.len() {
                let ac = a.lexemes[i].positions.len();
                let bc = b.lexemes[i].positions.len();
                if ac > 0 && bc == 0 { return make_int4_value(-1); };
                if ac == 0 && bc > 0 { return make_int4_value(1); };
                let order = tsvector_lexeme_order(a.lexemes[i].text.as_str(),b.lexemes[i].text.as_str());
                if order != 0 {
                    let a_prefix = text_has_prefix(a.lexemes[i].text.as_str(),b.lexemes[i].text.as_str());
                    let b_prefix = text_has_prefix(b.lexemes[i].text.as_str(),a.lexemes[i].text.as_str());
                    // Without a prefix relation the exact result is the server memcmp magnitude.
                    if exact && a_prefix == false && b_prefix == false {
                        if musl {
                            let first = ByteaValue::Value(text_binary_hex(a.lexemes[i].text.as_str(), false));
                            let second = ByteaValue::Value(text_binary_hex(b.lexemes[i].text.as_str(), false));
                            return bytea_compare(first, second, true);
                        };
                        return int4_unresolved(resolution_context(unresolved_flavor));
                    };
                    return make_int4_value(order);
                };
                if ac > bc { return make_int4_value(-1); };
                if ac < bc { return make_int4_value(1); };
                let mut p: usize = 0;
                while p < ac {
                    let ap = a.lexemes[i].positions[p];
                    let bp = b.lexemes[i].positions[p];
                    if ap.position > bp.position { return make_int4_value(-1); };
                    if ap.position < bp.position { return make_int4_value(1); };
                    if ap.weight > bp.weight { return make_int4_value(-1); };
                    if ap.weight < bp.weight { return make_int4_value(1); };
                    p += 1;
                }
                i += 1;
            }
            return make_int4_value(0);
        };
    };
    int4_unresolved(unresolved_flavor)
}

pub fn tsvector_order(left: TsvectorValue, right: TsvectorValue) -> Int4Value {
    tsvector_compare(left,right,false,true)
}

pub fn sql__pg_catalog__tsvector_cmp__xinv(left: TsvectorValue, right: TsvectorValue, memcmp_musl: bool, sign_only: bool) -> Int4Value {
    tsvector_compare(left,right,true,memcmp_musl || sign_only)
}
fn tsvector_relation(left: TsvectorValue, right: TsvectorValue, mode: i32) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let TsvectorValue::Unknown = left { unresolved_flavor = 1; };
    if let TsvectorValue::Unknown = right { unresolved_flavor = 1; };
    if let TsvectorValue::Unimplemented = left { unresolved_flavor = 2; };
    if let TsvectorValue::Unimplemented = right { unresolved_flavor = 2; };
    let order = tsvector_compare(left,right,false,true);
    if let Int4Value::Error(error) = order { return BoolValue::Error(error); };
    if let Int4Value::Null = order { return BoolValue::Null; };
    if let Int4Value::Value(value) = order {
        if mode == 0 { return make_bool_value(value == 0); };
        if mode == 1 { return make_bool_value(value != 0); };
        if mode == 2 { return make_bool_value(value < 0); };
        if mode == 3 { return make_bool_value(value <= 0); };
        if mode == 4 { return make_bool_value(value > 0); };
        return make_bool_value(value >= 0);
    };
    let mut local_flavor_162_4: i32 = unresolved_flavor; if let Int4Value::Unknown = order { if local_flavor_162_4 < 1 { local_flavor_162_4 = 1; }; }; if let Int4Value::Unimplemented = order { local_flavor_162_4 = 2; }; bool_unresolved(local_flavor_162_4)
}
pub fn sql__pg_catalog__tsvector_eq__aqk8(a: TsvectorValue,b: TsvectorValue)->BoolValue {tsvector_relation(a,b,0)}
pub fn sql__pg_catalog__tsvector_ne__v0j3(a: TsvectorValue,b: TsvectorValue)->BoolValue {tsvector_relation(a,b,1)}
pub fn sql__pg_catalog__tsvector_lt__6duo(a: TsvectorValue,b: TsvectorValue)->BoolValue {tsvector_relation(a,b,2)}
pub fn sql__pg_catalog__tsvector_le__7xey(a: TsvectorValue,b: TsvectorValue)->BoolValue {tsvector_relation(a,b,3)}
pub fn sql__pg_catalog__tsvector_gt__dorq(a: TsvectorValue,b: TsvectorValue)->BoolValue {tsvector_relation(a,b,4)}
pub fn sql__pg_catalog__tsvector_ge__sjck(a: TsvectorValue,b: TsvectorValue)->BoolValue {tsvector_relation(a,b,5)}

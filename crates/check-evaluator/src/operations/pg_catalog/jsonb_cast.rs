const JSONB_SCALAR_CAST_ERROR: u32 = 3452619;

// cannotCastJsonbValue's message for a jsonb value of this kind cast to the target type: 0 numeric,
// 1 boolean, 2 smallint, 3 integer, 4 bigint, 5 real, 6 double precision.
fn jsonb_scalar_cast_failure(kind: i32, target: i32) -> SqlError {
    if target == 1 {
        if kind == 3 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb numeric to type boolean");
        };
        if kind == 4 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb string to type boolean");
        };
        if kind == 5 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb array to type boolean");
        };
        return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb object to type boolean");
    };
    if target == 2 {
        if kind == 1 || kind == 2 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb boolean to type smallint");
        };
        if kind == 4 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb string to type smallint");
        };
        if kind == 5 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb array to type smallint");
        };
        return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb object to type smallint");
    };
    if target == 3 {
        if kind == 1 || kind == 2 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb boolean to type integer");
        };
        if kind == 4 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb string to type integer");
        };
        if kind == 5 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb array to type integer");
        };
        return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb object to type integer");
    };
    if target == 4 {
        if kind == 1 || kind == 2 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb boolean to type bigint");
        };
        if kind == 4 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb string to type bigint");
        };
        if kind == 5 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb array to type bigint");
        };
        return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb object to type bigint");
    };
    if target == 5 {
        if kind == 1 || kind == 2 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb boolean to type real");
        };
        if kind == 4 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb string to type real");
        };
        if kind == 5 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb array to type real");
        };
        return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb object to type real");
    };
    if target == 6 {
        if kind == 1 || kind == 2 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb boolean to type double precision");
        };
        if kind == 4 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb string to type double precision");
        };
        if kind == 5 {
            return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb array to type double precision");
        };
        return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb object to type double precision");
    };
    if kind == 1 || kind == 2 {
        return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb boolean to type numeric");
    };
    if kind == 4 {
        return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb string to type numeric");
    };
    if kind == 5 {
        return make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb array to type numeric");
    };
    make_sql_error_message(JSONB_SCALAR_CAST_ERROR, "cannot cast jsonb object to type numeric")
}

pub fn sql__pg_catalog__numeric__unkz(input: JsonbValue) -> NumericValue {
    jsonb_number_cast(input, 0)
}

fn jsonb_number_cast(input: JsonbValue, target: i32) -> NumericValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbValue::Error(error) = input {
        return NumericValue::Error(error);
    };
    if let JsonbValue::Null = input {
        return NumericValue::Null;
    };
    if let JsonbValue::NonNull(facts) = input {
        if facts.kind == 5 || facts.kind == 6 {
            return NumericValue::Error(jsonb_scalar_cast_failure(facts.kind, target));
        };
        return numeric_unresolved(unresolved_flavor);
    };
    if let JsonbValue::Value(value) = input {
        let root = value.nodes[value.root];
        if root.kind == 0 {
            return NumericValue::Null;
        };
        if root.kind == 3 {
            return jsonb_relation_number(&value, root);
        };
        return NumericValue::Error(jsonb_scalar_cast_failure(root.kind, target));
    };
    numeric_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__bool__k8bw(input: JsonbValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbValue::Error(error) = input {
        return BoolValue::Error(error);
    };
    if let JsonbValue::Null = input {
        return BoolValue::Null;
    };
    if let JsonbValue::NonNull(facts) = input {
        if facts.kind == 5 || facts.kind == 6 {
            return BoolValue::Error(jsonb_scalar_cast_failure(facts.kind, 1));
        };
        return bool_unresolved(unresolved_flavor);
    };
    if let JsonbValue::Value(value) = input {
        let root = value.nodes[value.root];
        if root.kind == 0 {
            return BoolValue::Null;
        };
        if root.kind == 1 || root.kind == 2 {
            return BoolValue::Value(root.kind == 2);
        };
        return BoolValue::Error(jsonb_scalar_cast_failure(root.kind, 1));
    };
    bool_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__int2__0vdl(input: JsonbValue) -> Int2Value {
    sql__pg_catalog__int2__zpjn(jsonb_number_cast(input, 2))
}

pub fn sql__pg_catalog__int4__cjcd(input: JsonbValue) -> Int4Value {
    sql__pg_catalog__int4__z4rh(jsonb_number_cast(input, 3))
}

pub fn sql__pg_catalog__int8__8pbn(input: JsonbValue) -> Int8Value {
    sql__pg_catalog__int8__xy54(jsonb_number_cast(input, 4))
}

pub fn sql__pg_catalog__float4__jqx8(input: JsonbValue) -> Float4Value {
    sql__pg_catalog__float4__90ur(jsonb_number_cast(input, 5))
}

pub fn sql__pg_catalog__float8__ncq4(input: JsonbValue) -> Float8Value {
    sql__pg_catalog__float8__bkfn(jsonb_number_cast(input, 6))
}

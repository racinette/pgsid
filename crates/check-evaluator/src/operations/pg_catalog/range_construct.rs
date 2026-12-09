const RANGE_CONSTRUCTOR_DATA_ERROR: u32 = 3452544;
const RANGE_CONSTRUCTOR_FLAGS_ERROR: u32 = 6819553;
const RANGE_CONSTRUCTOR_INTEGER_OVERFLOW: u32 = 3452547;
const RANGE_CONSTRUCTOR_DATE_OVERFLOW: u32 = 3452552;
const RANGE_ARRAY_COMPARISON_UNDEFINED: u32 = 6822435;

fn range_profiled_compare(
    lower: ArrayElement,
    upper: ArrayElement,
    profile: &RangeBoundContext,
    index: usize,
    other: &RangeBoundContext,
    other_index: usize,
) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = lower { unresolved_flavor = 1; };
    if let ArrayElement::Unknown = upper { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = lower { unresolved_flavor = 2; };
    if let ArrayElement::Unimplemented = upper { unresolved_flavor = 2; };
    let pair = array_comparison_pair(lower.clone(), upper.clone(), false);
    if array_pair_requires_scalar(pair.clone()) == false {
        return pair;
    };
    if index >= profile.nodes.len() || other_index >= other.nodes.len() {
        let mut local_flavor_25_8: i32 = unresolved_flavor; if let Int4Value::Unknown = pair { if local_flavor_25_8 < 1 { local_flavor_25_8 = 1; }; }; if let Int4Value::Unimplemented = pair { local_flavor_25_8 = 2; }; return int4_unresolved(local_flavor_25_8);
    };
    let node = profile.nodes[index].clone();
    let peer = other.nodes[other_index].clone();
    if node.kind != peer.kind
        || node.comparison != peer.comparison
        || node.missing_comparison != peer.missing_comparison
    {
        let mut local_flavor_33_8: i32 = unresolved_flavor; if let Int4Value::Unknown = pair { if local_flavor_33_8 < 1 { local_flavor_33_8 = 1; }; }; if let Int4Value::Unimplemented = pair { local_flavor_33_8 = 2; }; return int4_unresolved(local_flavor_33_8);
    };
    if node.missing_comparison {
        let formatted = sql_error_format_type(node.type_name.as_str());
        return Int4Value::Error(sql_error_with_text(
            RANGE_ARRAY_COMPARISON_UNDEFINED,
            "could not identify a comparison function for type ",
            formatted.as_str(),
            "",
        ));
    };
    if node.kind == 44 {
        if node.comparison != 44 || node.type_name != peer.type_name {
            let mut local_flavor_40_12: i32 = unresolved_flavor; if let Int4Value::Unknown = pair { if local_flavor_40_12 < 1 { local_flavor_40_12 = 1; }; }; if let Int4Value::Unimplemented = pair { local_flavor_40_12 = 2; }; return int4_unresolved(local_flavor_40_12);
        };
        let left = array_element_to_composite(lower);
        let right = array_element_to_composite(upper);
        let frame = prepare_record_comparison(
            left,
            right,
            node.type_name.as_str(),
            peer.type_name.as_str(),
            node.fields.len() as i32,
            peer.fields.len() as i32,
        );
        let mut result = array_comparison_initial(&frame);
        let mut position = make_int4_value(0);
        let mut field: usize = 0;
        while array_comparison_continues(&frame, position.clone(), result.clone()) {
            let a = array_comparison_element_at(&frame, position.clone(), false);
            let b = array_comparison_element_at(&frame, position.clone(), true);
            let entry = node.fields[field].clone();
            let other_entry = peer.fields[field].clone();
            let mut available: i32 = 0;
            if entry.comparison_available && other_entry.comparison_available {
                available = 1;
            };
            let left_formatted = sql_error_format_type(entry.type_name.as_str());
            let right_formatted = sql_error_format_type(other_entry.type_name.as_str());
            result = record_comparison_pair(
                a.clone(),
                b.clone(),
                entry.type_name == other_entry.type_name,
                available,
                false,
                left_formatted.as_str(),
                right_formatted.as_str(),
                (field as i32) + 1,
            );
            if array_pair_requires_scalar(result.clone()) {
                result = array_order_step(range_profiled_compare(
                    a,
                    b,
                    profile,
                    entry.child,
                    other,
                    other_entry.child,
                ));
            };
            field += 1;
            position = array_text_next_index(position);
        }
        return finish_record_comparison(&frame, result);
    };
    if node.kind == 42 || node.kind == 43 {
        if node.type_name != peer.type_name
            || node.element_type != peer.element_type
            || node.canonical != peer.canonical
            || node.comparison != node.kind
        {
            let mut local_flavor_92_12: i32 = unresolved_flavor; if let Int4Value::Unknown = pair { if local_flavor_92_12 < 1 { local_flavor_92_12 = 1; }; }; if let Int4Value::Unimplemented = pair { local_flavor_92_12 = 2; }; return int4_unresolved(local_flavor_92_12);
        };
        if node.kind == 42 {
            return range_order(
                array_element_to_range(lower),
                array_element_to_range(upper),
            );
        };
        return multirange_order(
            array_element_to_multirange(lower),
            array_element_to_multirange(upper),
        );
    };
    if node.kind != 41 {
        if node.kind == 6
            && (node.enum_labels != peer.enum_labels || node.enum_count != peer.enum_count)
        {
            let mut local_flavor_109_12: i32 = unresolved_flavor; if let Int4Value::Unknown = pair { if local_flavor_109_12 < 1 { local_flavor_109_12 = 1; }; }; if let Int4Value::Unimplemented = pair { local_flavor_109_12 = 2; }; return int4_unresolved(local_flavor_109_12);
        };
        return range_builtin_compare(lower, upper, node.comparison);
    };
    if (node.comparison != 41 && node.comparison != RANGE_COMPARISON_OID_VECTOR)
        || node.child >= profile.nodes.len()
        || peer.child >= other.nodes.len()
        || node.element_type != peer.element_type
    {
        let mut local_flavor_118_8: i32 = unresolved_flavor; if let Int4Value::Unknown = pair { if local_flavor_118_8 < 1 { local_flavor_118_8 = 1; }; }; if let Int4Value::Unimplemented = pair { local_flavor_118_8 = 2; }; return int4_unresolved(local_flavor_118_8);
    };
    if node.comparison == RANGE_COMPARISON_OID_VECTOR {
        if node.type_name.as_str() != "pg_catalog.oidvector"
            || peer.type_name.as_str() != "pg_catalog.oidvector"
        {
            let mut local_flavor_124_12: i32 = unresolved_flavor; if let Int4Value::Unknown = pair { if local_flavor_124_12 < 1 { local_flavor_124_12 = 1; }; }; if let Int4Value::Unimplemented = pair { local_flavor_124_12 = 2; }; return int4_unresolved(local_flavor_124_12);
        };
        return sql__pg_catalog__btoidvectorcmp__6oyf(
            array_element_to_array(lower), array_element_to_array(upper));
    };
    if profile.nodes[node.child].missing_comparison != other.nodes[peer.child].missing_comparison {
        let mut local_flavor_130_8: i32 = unresolved_flavor; if let Int4Value::Unknown = pair { if local_flavor_130_8 < 1 { local_flavor_130_8 = 1; }; }; if let Int4Value::Unimplemented = pair { local_flavor_130_8 = 2; }; return int4_unresolved(local_flavor_130_8);
    };
    let left = array_element_to_array(lower);
    let right = array_element_to_array(upper);
    let plan = prepare_array_comparison(
        left,
        right,
        false,
        profile.nodes[node.child].missing_comparison == false,
    );
    let mut result = array_comparison_initial(&plan);
    let mut position = make_int4_value(0);
    while array_comparison_continues(&plan, position.clone(), result.clone()) {
        let a = array_comparison_element_at(&plan, position.clone(), false);
        let b = array_comparison_element_at(&plan, position.clone(), true);
        result = array_order_step(range_profiled_compare(
            a, b, profile, node.child, other, peer.child,
        ));
        position = array_text_next_index(position);
    }
    finish_array_comparison(&plan, result)
}

fn range_typed_compare(lower: ArrayElement, upper: ArrayElement, comparison: i32, profile: &RangeBoundContext, other: &RangeBoundContext) -> Int4Value {
    if let ArrayElement::Null = lower { return make_int4_value(-1); };
    if let ArrayElement::Null = upper { return make_int4_value(-1); };
    if (comparison >= 41 && comparison <= 44) || comparison == RANGE_COMPARISON_OID_VECTOR {
        return range_profiled_compare(lower, upper, profile, 0, other, 0);
    };
    if range_comparison_unavailable(comparison) {
        if let ArrayElement::Error(error) = lower { return Int4Value::Error(error); };
        if let ArrayElement::Error(error) = upper { return Int4Value::Error(error); };
        let mut context_flavor: i32 = 1;
        if let ArrayElement::Unimplemented = lower { context_flavor = 2; };
        if let ArrayElement::Unimplemented = upper { context_flavor = 2; };
        return int4_unresolved(context_flavor);
    };
    range_builtin_compare(lower, upper, comparison)
}

// The subtype's comparison, read for its sign: a comparator returning memcmp's result computes
// musl's magnitude, which an exact comparison replaces with the declared one.
fn range_builtin_compare(lower: ArrayElement, upper: ArrayElement, kind: i32) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = lower { unresolved_flavor = 1; };
    if let ArrayElement::Unknown = upper { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = lower { unresolved_flavor = 2; };
    if let ArrayElement::Unimplemented = upper { unresolved_flavor = 2; };
    if let ArrayElement::Null = lower {
        return make_int4_value(-1);
    };
    if let ArrayElement::Null = upper {
        return make_int4_value(-1);
    };
    if kind == 6 {
        let left = array_element_to_enum(lower);
        let right = array_element_to_enum(upper);
        return sql__pg_catalog__enum_cmp__hjt6(left, right);
    };
    if kind == 7 {
        let left = array_element_to_date(lower);
        let right = array_element_to_date(upper);
        return sql__pg_catalog__date_cmp__u18z(left, right);
    };
    if kind == 2 {
        let left = array_element_to_int4(lower);
        let right = array_element_to_int4(upper);
        return sql__pg_catalog__btint4cmp__e3r7(left, right);
    };
    if kind == 3 {
        let left = array_element_to_int8(lower);
        let right = array_element_to_int8(upper);
        return sql__pg_catalog__btint8cmp__tevi(left, right);
    };
    if kind == 10 {
        let left = array_element_to_numeric(lower);
        let right = array_element_to_numeric(upper);
        return sql__pg_catalog__numeric_cmp__6h4s(left, right);
    };
    if kind == 4 {
        let left = array_element_to_timestamp(lower);
        let right = array_element_to_timestamp(upper);
        return sql__pg_catalog__timestamp_cmp__lpkm(left, right);
    };
    if kind == 5 {
        let left = array_element_to_timestamptz(lower);
        let right = array_element_to_timestamptz(upper);
        return sql__pg_catalog__timestamptz_cmp__ca0r(left, right);
    };
    if kind == 108 {
        let left = array_element_to_text(lower);
        let right = array_element_to_text(upper);
        return sql__pg_catalog__bpcharcmp__b8vl(left, right, false, true);
    };
    if kind == 208 {
        let left = array_element_to_text(lower);
        let right = array_element_to_text(upper);
        return sql__pg_catalog__btnamecmp__9x5j(left, right, false, true);
    };
    if kind == 8 {
        let left = array_element_to_text(lower);
        let right = array_element_to_text(upper);
        return sql__pg_catalog__bttextcmp__puxw(left, right, false, true);
    };
    if kind == 1 {
        let left = array_element_to_int2(lower);
        let right = array_element_to_int2(upper);
        return sql__pg_catalog__btint2cmp__2zqn(left, right);
    };
    if kind == 9 {
        let left = array_element_to_bool(lower);
        let right = array_element_to_bool(upper);
        return sql__pg_catalog__btboolcmp__i7aj(left, right);
    };
    if kind == 12 {
        let left = array_element_to_jsonb(lower);
        let right = array_element_to_jsonb(upper);
        return sql__pg_catalog__jsonb_cmp__n2cx(left, right, false, true);
    };
    if kind == 13 || kind == 113 {
        let left = array_element_to_network(lower);
        let right = array_element_to_network(upper);
        return sql__pg_catalog__network_cmp__7dun(left, right, false, true);
    };
    if kind == 14 {
        let left = array_element_to_bit(lower);
        let right = array_element_to_bit(upper);
        return sql__pg_catalog__bitcmp__2r1v(left, right, false, true);
    };
    if kind == 15 {
        let left = array_element_to_bytea(lower);
        let right = array_element_to_bytea(upper);
        return sql__pg_catalog__byteacmp__2x4q(left, right, false, true);
    };
    if kind == 16 {
        let left = array_element_to_macaddr(lower);
        let right = array_element_to_macaddr(upper);
        return sql__pg_catalog__macaddr_cmp__jv7y(left, right);
    };
    if kind == 17 {
        let left = array_element_to_macaddr8(lower);
        let right = array_element_to_macaddr8(upper);
        return sql__pg_catalog__macaddr8_cmp__id7f(left, right);
    };
    if kind == 18 {
        let left = array_element_to_uuid(lower);
        let right = array_element_to_uuid(upper);
        return uuid_compare(left, right);
    };
    if kind == 19 {
        let left = array_element_to_float4(lower);
        let right = array_element_to_float4(upper);
        return sql__pg_catalog__btfloat4cmp__yfof(left, right);
    };
    if kind == 20 {
        let left = array_element_to_float8(lower);
        let right = array_element_to_float8(upper);
        return sql__pg_catalog__btfloat8cmp__adn1(left, right);
    };
    if kind == 21 {
        let left = array_element_to_time(lower);
        let right = array_element_to_time(upper);
        return sql__pg_catalog__time_cmp__rxkq(left, right);
    };
    if kind == 22 {
        let left = array_element_to_timetz(lower);
        let right = array_element_to_timetz(upper);
        return sql__pg_catalog__timetz_cmp__wy50(left, right);
    };
    if kind == 23 {
        let left = array_element_to_interval(lower);
        let right = array_element_to_interval(upper);
        return sql__pg_catalog__interval_cmp__swxt(left, right);
    };
    if kind == 31 {
        let left = array_element_to_money(lower);
        let right = array_element_to_money(upper);
        return sql__pg_catalog__cash_cmp__uvwe(left, right);
    };
    if kind == 32 {
        let left = array_element_to_internal_char(lower);
        let right = array_element_to_internal_char(upper);
        return sql__pg_catalog__btcharcmp__gfia(left, right);
    };
    if kind == 33 || (kind >= 331 && kind <= 336) {
        let left = array_element_to_oid(lower);
        let right = array_element_to_oid(upper);
        return sql__pg_catalog__btoidcmp__48b8(left, right);
    };
    if kind == 37 {
        let left = array_element_to_xid8(lower);
        let right = array_element_to_xid8(upper);
        return sql__pg_catalog__xid8cmp__d6ry(left, right);
    };
    if kind == 38 {
        let left = array_element_to_pg_lsn(lower);
        let right = array_element_to_pg_lsn(upper);
        return sql__pg_catalog__pg_lsn_cmp__46uk(left, right);
    };
    if kind == 39 {
        let left = array_element_to_tid(lower);
        let right = array_element_to_tid(upper);
        return sql__pg_catalog__bttidcmp__ak5t(left, right);
    };
    if kind == 48 || kind == 148 {
        return tsquery_order(array_element_to_tsquery(lower),array_element_to_tsquery(upper),kind == 148);
    };
    if kind == 47 {
        return tsvector_order(array_element_to_tsvector(lower), array_element_to_tsvector(upper));
    };
    // An unavailable comparison is the deployment's operator class or collation.
    if range_comparison_unavailable(kind) {
        return int4_unresolved(resolution_context(unresolved_flavor));
    };
    int4_unresolved(unresolved_flavor)
}

fn range_profile_serialize(
    type_name: &str,
    element_type: &str,
    kind: i32,
    lower: ArrayElement,
    upper: ArrayElement,
    lower_inclusive: bool,
    upper_inclusive: bool,
    support: RangeSupport,
    enum_labels: &str,
    enum_count: i32,
    bound_profile: RangeBoundContext,
) -> RangeValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = lower { unresolved_flavor = 1; };
    if let ArrayElement::Unknown = upper { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = lower { unresolved_flavor = 2; };
    if let ArrayElement::Unimplemented = upper { unresolved_flavor = 2; };
    let comparison = range_typed_compare(lower.clone(), upper.clone(), support.comparison, &bound_profile, &bound_profile);
    if let Int4Value::Error(error) = comparison {
        return RangeValue::Error(error);
    };
    if let Int4Value::Value(order) = comparison {
        if order > 0 {
            return RangeValue::Error(make_sql_error_message(RANGE_CONSTRUCTOR_DATA_ERROR, "range lower bound must be less than or equal to range upper bound"));
        };
        if order == 0 && (lower_inclusive == false || upper_inclusive == false) {
            return range_from_typed_bounds(
                type_name,
                element_type,
                kind,
                true,
                false,
                false,
                ArrayElement::Null,
                ArrayElement::Null,
                support,
                enum_labels,
                enum_count,
                bound_profile,
            );
        };
        let mut lo_inc = lower_inclusive;
        let mut hi_inc = upper_inclusive;
        if let ArrayElement::Null = lower {
            lo_inc = false;
        };
        if let ArrayElement::Null = upper {
            hi_inc = false;
        };
        return range_from_typed_bounds(
            type_name,
            element_type,
            kind,
            false,
            lo_inc,
            hi_inc,
            lower,
            upper,
            support,
            enum_labels,
            enum_count,
            bound_profile,
        );
    };
    let mut local_flavor_406_4: i32 = unresolved_flavor; if let Int4Value::Unknown = comparison { if local_flavor_406_4 < 1 { local_flavor_406_4 = 1; }; }; if let Int4Value::Unimplemented = comparison { local_flavor_406_4 = 2; }; range_unresolved(local_flavor_406_4)
}

fn range_builtin_canonical(input: RangeValue) -> RangeValue {
    let mut unresolved_flavor: i32 = 0;
    if let RangeValue::Unknown = input { unresolved_flavor = 1; };
    if let RangeValue::Unimplemented = input { unresolved_flavor = 2; };
    if let RangeValue::Value(value) = input {
        if value.empty {
            return RangeValue::Value(value);
        };
        // An uncaptured canonical function is defined by the deployment's catalog.
        if value.support.canonical == 0 {
            return range_unresolved(resolution_context(unresolved_flavor));
        };
        if value.support.canonical == 1 {
            return RangeValue::Value(value);
        };
        let mut lower = value.bounds[0].clone();
        let mut upper = value.bounds[1].clone();
        let mut lo_inc = value.lower_inclusive;
        let mut hi_inc = value.upper_inclusive;
        if value.support.canonical == 2 {
            if let ArrayElement::Int4(bound) = lower {
                if lo_inc == false {
                    if bound == 2147483647 {
                        return RangeValue::Error(make_sql_error_message(
                            RANGE_CONSTRUCTOR_INTEGER_OVERFLOW,
                            "integer out of range",
                        ));
                    };
                    lower = ArrayElement::Int4(bound + 1);
                    lo_inc = true;
                };
            };
            if let ArrayElement::Int4(bound) = upper {
                if hi_inc {
                    if bound == 2147483647 {
                        return RangeValue::Error(make_sql_error_message(
                            RANGE_CONSTRUCTOR_INTEGER_OVERFLOW,
                            "integer out of range",
                        ));
                    };
                    upper = ArrayElement::Int4(bound + 1);
                    hi_inc = false;
                };
            };
        };
        if value.support.canonical == 3 {
            if let ArrayElement::Int8(bound) = lower {
                if lo_inc == false {
                    if bound == 9223372036854775807i64 {
                        return RangeValue::Error(make_sql_error_message(
                            RANGE_CONSTRUCTOR_INTEGER_OVERFLOW,
                            "bigint out of range",
                        ));
                    };
                    lower = ArrayElement::Int8(bound + 1i64);
                    lo_inc = true;
                };
            };
            if let ArrayElement::Int8(bound) = upper {
                if hi_inc {
                    if bound == 9223372036854775807i64 {
                        return RangeValue::Error(make_sql_error_message(
                            RANGE_CONSTRUCTOR_INTEGER_OVERFLOW,
                            "bigint out of range",
                        ));
                    };
                    upper = ArrayElement::Int8(bound + 1i64);
                    hi_inc = false;
                };
            };
        };
        if value.support.canonical == 7 {
            if let ArrayElement::Date(bound) = lower {
                if bound != -2147483647 - 1 && bound != 2147483647 && lo_inc == false {
                    if bound >= 2145031948 {
                        return RangeValue::Error(make_sql_error_message(RANGE_CONSTRUCTOR_DATE_OVERFLOW, "date out of range"));
                    };
                    lower = ArrayElement::Date(bound + 1);
                    lo_inc = true;
                };
            };
            if let ArrayElement::Date(bound) = upper {
                if bound != -2147483647 - 1 && bound != 2147483647 && hi_inc {
                    if bound >= 2145031948 {
                        return RangeValue::Error(make_sql_error_message(RANGE_CONSTRUCTOR_DATE_OVERFLOW, "date out of range"));
                    };
                    upper = ArrayElement::Date(bound + 1);
                    hi_inc = false;
                };
            };
        };
        return range_profile_serialize(
            value.type_name.as_str(),
            value.element_type.as_str(),
            value.element_kind,
            lower,
            upper,
            lo_inc,
            hi_inc,
            value.support,
            value.enum_labels.as_str(),
            value.enum_count,
            value.bound_profile.clone(),
        );
    };
    input
}

fn range_builtin_construct(
    type_name: &str,
    element_type: &str,
    kind: i32,
    lower: ArrayElement,
    upper: ArrayElement,
    flags: TextValue,
) -> RangeValue {
    let support = range_builtin_support(type_name, element_type, kind);
    range_construct_with_support(type_name, element_type, kind, lower, upper, flags, support)
}

pub fn range_construct_with_support(
    type_name: &str,
    element_type: &str,
    kind: i32,
    lower: ArrayElement,
    upper: ArrayElement,
    flags: TextValue,
    support: RangeSupport,
) -> RangeValue {
    range_construct_defined(type_name, element_type, kind, lower, upper, flags, support, "", -1)
}

pub fn range_construct_defined(
    type_name: &str,
    element_type: &str,
    kind: i32,
    lower: ArrayElement,
    upper: ArrayElement,
    flags: TextValue,
    support: RangeSupport,
    enum_labels: &str,
    enum_count: i32,
) -> RangeValue {
    let profile = empty_range_bound_context();
    range_construct_typed(type_name, element_type, kind, lower, upper, flags, support, enum_labels, enum_count, profile)
}

pub fn range_construct_typed(
    type_name: &str,
    element_type: &str,
    kind: i32,
    lower: ArrayElement,
    upper: ArrayElement,
    flags: TextValue,
    support: RangeSupport,
    enum_labels: &str,
    enum_count: i32,
    bound_profile: RangeBoundContext,
) -> RangeValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = lower { unresolved_flavor = 1; };
    if let ArrayElement::Unknown = upper { unresolved_flavor = 1; };
    if let TextValue::Unknown = flags { unresolved_flavor = 1; };
    if let TextValue::NonNull = flags { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ArrayElement::Unimplemented = lower { unresolved_flavor = 2; };
    if let ArrayElement::Unimplemented = upper { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = flags { unresolved_flavor = 2; };
    if let ArrayElement::Error(error) = lower {
        return RangeValue::Error(error);
    };
    if let ArrayElement::Error(error) = upper {
        return RangeValue::Error(error);
    };
    if let TextValue::Error(error) = flags {
        return RangeValue::Error(error);
    };
    if range_support_valid(support, kind) == false {
        return range_unresolved(unresolved_flavor);
    };
    if let TextValue::Null = flags {
        return RangeValue::Error(make_sql_error_message(RANGE_CONSTRUCTOR_DATA_ERROR, "range constructor flags argument must not be null"));
    };
    if let TextValue::Value(text) = flags {
        let valid = text.as_str() == "[]"
            || text.as_str() == "[)"
            || text.as_str() == "(]"
            || text.as_str() == "()";
        if valid == false {
            return RangeValue::Error(make_sql_error_message(RANGE_CONSTRUCTOR_FLAGS_ERROR, "invalid range bound flags"));
        };
        let mut condition_flavor_585_8: i32 = unresolved_flavor; if let ArrayElement::Unknown = lower { if condition_flavor_585_8 < 1 { condition_flavor_585_8 = 1; }; }; if let ArrayElement::Unknown = lower {
            return range_unresolved(condition_flavor_585_8);
        }; let mut condition_flavor_587_11: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = lower { condition_flavor_587_11 = 2; }; if let ArrayElement::Unimplemented = lower {
            return range_unresolved(condition_flavor_587_11);
        };
        let mut condition_flavor_590_8: i32 = unresolved_flavor; if let ArrayElement::Unknown = upper { if condition_flavor_590_8 < 1 { condition_flavor_590_8 = 1; }; }; if let ArrayElement::Unknown = upper {
            return range_unresolved(condition_flavor_590_8);
        }; let mut condition_flavor_592_11: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = upper { condition_flavor_592_11 = 2; }; if let ArrayElement::Unimplemented = upper {
            return range_unresolved(condition_flavor_592_11);
        };
        if kind == 6 && (range_enum_definition_valid(enum_labels, enum_count) == false
            || range_enum_bound_valid(lower.clone(), enum_count) == false
            || range_enum_bound_valid(upper.clone(), enum_count) == false) {
            return range_unresolved(unresolved_flavor);
        };
        if range_bound_profile_valid(&bound_profile) == false { return range_unresolved(unresolved_flavor); };
        let mut lower = lower;
        let mut upper = upper;
        if kind >= 41 && kind <= 44 {
            lower = range_prepare_profiled_bound(lower, &bound_profile);
            if let ArrayElement::Error(error) = lower { return RangeValue::Error(error); };
            let mut condition_flavor_606_12: i32 = unresolved_flavor; if let ArrayElement::Unknown = lower { if condition_flavor_606_12 < 1 { condition_flavor_606_12 = 1; }; }; if let ArrayElement::Unknown = lower { return range_unresolved(condition_flavor_606_12); }; let mut condition_flavor_606_98: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = lower { condition_flavor_606_98 = 2; }; if let ArrayElement::Unimplemented = lower { return range_unresolved(condition_flavor_606_98); };
            upper = range_prepare_profiled_bound(upper, &bound_profile);
            if let ArrayElement::Error(error) = upper { return RangeValue::Error(error); };
            let mut condition_flavor_609_12: i32 = unresolved_flavor; if let ArrayElement::Unknown = upper { if condition_flavor_609_12 < 1 { condition_flavor_609_12 = 1; }; }; if let ArrayElement::Unknown = upper { return range_unresolved(condition_flavor_609_12); }; let mut condition_flavor_609_98: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = upper { condition_flavor_609_98 = 2; }; if let ArrayElement::Unimplemented = upper { return range_unresolved(condition_flavor_609_98); };
        };
        let lo_inc = text.as_str() == "[]" || text.as_str() == "[)";
        let hi_inc = text.as_str() == "[]" || text.as_str() == "(]";
        let initial = range_profile_serialize(
            type_name,
            element_type,
            kind,
            lower,
            upper,
            lo_inc,
            hi_inc,
            support,
            enum_labels,
            enum_count,
            bound_profile,
        );
        return range_builtin_canonical(initial);
    };
    range_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__daterange__xa2w(lower: DateValue, upper: DateValue) -> RangeValue {
    let lo = array_element_from_date(lower);
    let hi = array_element_from_date(upper);
    range_builtin_construct(
        "pg_catalog.daterange",
        "pg_catalog.date",
        7,
        lo,
        hi,
        make_text_value("[)"),
    )
}

pub fn sql__pg_catalog__daterange__z15e(
    lower: DateValue,
    upper: DateValue,
    flags: TextValue,
) -> RangeValue {
    let lo = array_element_from_date(lower);
    let hi = array_element_from_date(upper);
    range_builtin_construct("pg_catalog.daterange", "pg_catalog.date", 7, lo, hi, flags)
}

pub fn sql__pg_catalog__daterange_canonical__wxsu(input: RangeValue) -> RangeValue {
    let checked = range_require_type(input, "pg_catalog.daterange", "pg_catalog.date", 7);
    range_builtin_canonical(checked)
}

pub fn sql__pg_catalog__int4range__h2la(lower: Int4Value, upper: Int4Value) -> RangeValue {
    let lo = array_element_from_int4(lower);
    let hi = array_element_from_int4(upper);
    range_builtin_construct(
        "pg_catalog.int4range",
        "pg_catalog.int4",
        2,
        lo,
        hi,
        make_text_value("[)"),
    )
}

pub fn sql__pg_catalog__int4range__dl1b(
    lower: Int4Value,
    upper: Int4Value,
    flags: TextValue,
) -> RangeValue {
    let lo = array_element_from_int4(lower);
    let hi = array_element_from_int4(upper);
    range_builtin_construct("pg_catalog.int4range", "pg_catalog.int4", 2, lo, hi, flags)
}

pub fn sql__pg_catalog__int4range_canonical__rxi1(input: RangeValue) -> RangeValue {
    let checked = range_require_type(input, "pg_catalog.int4range", "pg_catalog.int4", 2);
    range_builtin_canonical(checked)
}

pub fn sql__pg_catalog__int8range__p6bp(lower: Int8Value, upper: Int8Value) -> RangeValue {
    let lo = array_element_from_int8(lower);
    let hi = array_element_from_int8(upper);
    range_builtin_construct(
        "pg_catalog.int8range",
        "pg_catalog.int8",
        3,
        lo,
        hi,
        make_text_value("[)"),
    )
}

pub fn sql__pg_catalog__int8range__k46i(
    lower: Int8Value,
    upper: Int8Value,
    flags: TextValue,
) -> RangeValue {
    let lo = array_element_from_int8(lower);
    let hi = array_element_from_int8(upper);
    range_builtin_construct("pg_catalog.int8range", "pg_catalog.int8", 3, lo, hi, flags)
}

pub fn sql__pg_catalog__int8range_canonical__wenu(input: RangeValue) -> RangeValue {
    let checked = range_require_type(input, "pg_catalog.int8range", "pg_catalog.int8", 3);
    range_builtin_canonical(checked)
}

pub fn sql__pg_catalog__numrange__eag6(lower: NumericValue, upper: NumericValue) -> RangeValue {
    let lo = array_element_from_numeric(lower);
    let hi = array_element_from_numeric(upper);
    range_builtin_construct(
        "pg_catalog.numrange",
        "pg_catalog.\"numeric\"",
        10,
        lo,
        hi,
        make_text_value("[)"),
    )
}

pub fn sql__pg_catalog__numrange__8ziy(
    lower: NumericValue,
    upper: NumericValue,
    flags: TextValue,
) -> RangeValue {
    let lo = array_element_from_numeric(lower);
    let hi = array_element_from_numeric(upper);
    range_builtin_construct(
        "pg_catalog.numrange",
        "pg_catalog.\"numeric\"",
        10,
        lo,
        hi,
        flags,
    )
}

pub fn sql__pg_catalog__tsrange__u3gz(lower: TimestampValue, upper: TimestampValue) -> RangeValue {
    let lo = array_element_from_timestamp(lower);
    let hi = array_element_from_timestamp(upper);
    range_builtin_construct(
        "pg_catalog.tsrange",
        "pg_catalog.\"timestamp\"",
        4,
        lo,
        hi,
        make_text_value("[)"),
    )
}

pub fn sql__pg_catalog__tsrange__rglb(
    lower: TimestampValue,
    upper: TimestampValue,
    flags: TextValue,
) -> RangeValue {
    let lo = array_element_from_timestamp(lower);
    let hi = array_element_from_timestamp(upper);
    range_builtin_construct(
        "pg_catalog.tsrange",
        "pg_catalog.\"timestamp\"",
        4,
        lo,
        hi,
        flags,
    )
}

pub fn sql__pg_catalog__tstzrange__2y9m(
    lower: TimestamptzValue,
    upper: TimestamptzValue,
) -> RangeValue {
    let lo = array_element_from_timestamptz(lower);
    let hi = array_element_from_timestamptz(upper);
    range_builtin_construct(
        "pg_catalog.tstzrange",
        "pg_catalog.timestamptz",
        5,
        lo,
        hi,
        make_text_value("[)"),
    )
}

pub fn sql__pg_catalog__tstzrange__zuff(
    lower: TimestamptzValue,
    upper: TimestamptzValue,
    flags: TextValue,
) -> RangeValue {
    let lo = array_element_from_timestamptz(lower);
    let hi = array_element_from_timestamptz(upper);
    range_builtin_construct(
        "pg_catalog.tstzrange",
        "pg_catalog.timestamptz",
        5,
        lo,
        hi,
        flags,
    )
}

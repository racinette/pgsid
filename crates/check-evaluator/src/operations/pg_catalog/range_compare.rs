fn range_same_family(left: &RangePayload, right: &RangePayload) -> bool {
    left.type_name.as_str() == right.type_name.as_str()
        && left.element_type.as_str() == right.element_type.as_str()
        && left.element_kind == right.element_kind
        && range_support_equal(left.support, right.support)
}

fn range_endpoint_compare_mode(
    left: &RangePayload,
    left_upper: bool,
    right: &RangePayload,
    right_upper: bool,
    exact: bool,
    musl: bool,
) -> Int4Value {
    let unresolved_flavor: i32 = 0;
    let mut li: usize = 0;
    let mut ri: usize = 0;
    let mut left_inc = left.lower_inclusive;
    let mut right_inc = right.lower_inclusive;
    if left_upper {
        li = 1;
        left_inc = left.upper_inclusive;
    };
    if right_upper {
        ri = 1;
        right_inc = right.upper_inclusive;
    };
    let a = left.bounds[li].clone();
    let b = right.bounds[ri].clone();
    let mut left_unbounded = false;
    let mut right_unbounded = false;
    if let ArrayElement::Null = a {
        left_unbounded = true;
    };
    if let ArrayElement::Null = b {
        right_unbounded = true;
    };
    if left_unbounded && right_unbounded && left_upper == right_upper {
        return make_int4_value(0);
    };
    if left_unbounded {
        if left_upper {
            return make_int4_value(1);
        };
        return make_int4_value(-1);
    };
    if right_unbounded {
        if right_upper {
            return make_int4_value(-1);
        };
        return make_int4_value(1);
    };
    if left.element_kind == 6 && (left.enum_count != right.enum_count || left.enum_labels != right.enum_labels) {
        return int4_unresolved(unresolved_flavor);
    };
    let left_profile = left.bound_profile.clone();
    let right_profile = right.bound_profile.clone();
    let comparison = range_typed_compare_mode(a, b, left.support.comparison, &left_profile, &right_profile,exact,musl);
    if let Int4Value::Value(order) = comparison {
        if order != 0 {
            return comparison;
        };
        if left_inc == false && right_inc == false && left_upper == right_upper {
            return comparison;
        };
        if left_inc == false {
            if left_upper {
                return make_int4_value(-1);
            };
            return make_int4_value(1);
        };
        if right_inc == false {
            if right_upper {
                return make_int4_value(1);
            };
            return make_int4_value(-1);
        };
    };
    comparison
}

fn range_endpoint_compare(left: &RangePayload, left_upper: bool, right: &RangePayload, right_upper: bool) -> Int4Value {
    range_endpoint_compare_mode(left,left_upper,right,right_upper,false,true)
}

// `exact`: the subtype comparator's own result rather than its sign, which for one returning memcmp's
// result is musl's magnitude where `musl` declares it.
fn range_typed_compare_mode(lower: ArrayElement, upper: ArrayElement, kind: i32, left_profile: &RangeBoundContext, right_profile: &RangeBoundContext, exact: bool, musl: bool) -> Int4Value {
    let portable = range_typed_compare(lower.clone(),upper.clone(),kind,left_profile,right_profile);
    if exact {
        if let Int4Value::Value(order) = portable {
            if order != 0 {
                if kind == 48 || kind == 148 { return tsquery_compare(array_element_to_tsquery(lower),array_element_to_tsquery(upper),kind == 148,true); };
                if kind == 47 { return sql__pg_catalog__tsvector_cmp__xinv(array_element_to_tsvector(lower),array_element_to_tsvector(upper),musl,false); };
                if kind == 42 { return sql__pg_catalog__range_cmp__8jgl(array_element_to_range(lower),array_element_to_range(upper),musl,false); };
                if kind == 43 { return sql__pg_catalog__multirange_cmp__mafd(array_element_to_multirange(lower),array_element_to_multirange(upper),musl,false); };
                if kind == 8 { return sql__pg_catalog__bttextcmp__puxw(array_element_to_text(lower),array_element_to_text(upper),musl,false); };
                if kind == 108 { return sql__pg_catalog__bpcharcmp__b8vl(array_element_to_text(lower),array_element_to_text(upper),musl,false); };
                if kind == 208 { return sql__pg_catalog__btnamecmp__9x5j(array_element_to_text(lower),array_element_to_text(upper),musl,false); };
                if kind == 12 { return sql__pg_catalog__jsonb_cmp__n2cx(array_element_to_jsonb(lower),array_element_to_jsonb(upper),musl,false); };
                if kind == 13 || kind == 113 { return sql__pg_catalog__network_cmp__7dun(array_element_to_network(lower),array_element_to_network(upper),musl,false); };
                if kind == 14 { return sql__pg_catalog__bitcmp__2r1v(array_element_to_bit(lower),array_element_to_bit(upper),musl,false); };
                if kind == 15 { return sql__pg_catalog__byteacmp__2x4q(array_element_to_bytea(lower),array_element_to_bytea(upper),musl,false); };
                if kind == 18 { return sql__pg_catalog__uuid_cmp__6t9k(array_element_to_uuid(lower),array_element_to_uuid(upper),false); };
            };
        };
    };
    portable
}

fn range_payload_compare_mode(left: &RangePayload, right: &RangePayload, exact: bool, musl: bool) -> Int4Value {
    if left.empty && right.empty {
        return make_int4_value(0);
    };
    if left.empty {
        return make_int4_value(-1);
    };
    if right.empty {
        return make_int4_value(1);
    };
    let lower = range_endpoint_compare_mode(left, false, right, false,exact,musl);
    if let Int4Value::Value(order) = lower {
        if order == 0 {
            return range_endpoint_compare_mode(left, true, right, true,exact,musl);
        };
    };
    lower
}

fn range_compare_mode(left: RangeValue, right: RangeValue, exact: bool, musl: bool) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let RangeValue::Unknown = left { unresolved_flavor = 1; };
    if let RangeValue::Unknown = right { unresolved_flavor = 1; };
    if let RangeValue::Unimplemented = left { unresolved_flavor = 2; };
    if let RangeValue::Unimplemented = right { unresolved_flavor = 2; };
    if let RangeValue::Error(error) = left {
        return Int4Value::Error(error);
    };
    if let RangeValue::Error(error) = right {
        return Int4Value::Error(error);
    };
    if let RangeValue::Null = left {
        return Int4Value::Null;
    };
    if let RangeValue::Null = right {
        return Int4Value::Null;
    };
    if let RangeValue::Value(a) = left {
        if let RangeValue::Value(b) = right {
            if range_same_family(&a, &b) {
                return range_payload_compare_mode(&a, &b,exact,musl);
            };
        };
    };
    int4_unresolved(unresolved_flavor)
}

pub fn range_order(left: RangeValue, right: RangeValue) -> Int4Value {
    range_compare_mode(left,right,false,true)
}

pub fn sql__pg_catalog__range_cmp__8jgl(left: RangeValue, right: RangeValue, memcmp_musl: bool, sign_only: bool) -> Int4Value {
    range_compare_mode(left,right,sign_only == false,memcmp_musl)
}

fn range_order_boolean(input: Int4Value, strategy: i32) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Error(error) = input {
        return BoolValue::Error(error);
    };
    if let Int4Value::Null = input {
        return BoolValue::Null;
    };
    if let Int4Value::Value(order) = input {
        if strategy == 1 {
            return BoolValue::Value(order < 0);
        };
        if strategy == 2 {
            return BoolValue::Value(order <= 0);
        };
        if strategy == 3 {
            return BoolValue::Value(order == 0);
        };
        if strategy == 4 {
            return BoolValue::Value(order >= 0);
        };
        if strategy == 5 {
            return BoolValue::Value(order > 0);
        };
        return BoolValue::Value(order != 0);
    };
    bool_unresolved(unresolved_flavor)
}

fn range_bounds_adjacent(left: &RangePayload, right: &RangePayload) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    let a = left.bounds[1].clone();
    let b = right.bounds[0].clone();
    if let ArrayElement::Null = a {
        return BoolValue::Value(false);
    };
    if let ArrayElement::Null = b {
        return BoolValue::Value(false);
    };
    if left.element_kind == 6 && (left.enum_count != right.enum_count || left.enum_labels != right.enum_labels) {
        return bool_unresolved(unresolved_flavor);
    };
    let left_profile = left.bound_profile.clone();
    let right_profile = right.bound_profile.clone();
    let comparison = range_typed_compare(a.clone(), b.clone(), left.support.comparison, &left_profile, &right_profile);
    if let Int4Value::Error(error) = comparison {
        return BoolValue::Error(error);
    };
    if let Int4Value::Value(order) = comparison {
        if order == 0 {
            return BoolValue::Value(left.upper_inclusive != right.lower_inclusive);
        };
        // An uncaptured canonical function is defined by the deployment's catalog.
        if order < 0 && left.support.canonical == 0 {
            return bool_unresolved(resolution_context(unresolved_flavor));
        };
        if order < 0
            && (left.support.canonical == 2
                || left.support.canonical == 3
                || left.support.canonical == 7)
        {
            let mut flags = String::new();
            if left.upper_inclusive {
                flags.push('(');
            } else {
                flags.push('[');
            };
            if right.lower_inclusive {
                flags.push(')');
            } else {
                flags.push(']');
            };
            let gap = range_construct_typed(
                left.type_name.as_str(),
                left.element_type.as_str(),
                left.element_kind,
                a,
                b,
                TextValue::Value(flags),
                left.support,
                left.enum_labels.as_str(),
                left.enum_count,
                left.bound_profile.clone(),
            );
            return range_empty_state(gap);
        };
        return BoolValue::Value(false);
    };
    let mut local_flavor_245_4: i32 = unresolved_flavor; if let Int4Value::Unknown = comparison { if local_flavor_245_4 < 1 { local_flavor_245_4 = 1; }; }; if let Int4Value::Unimplemented = comparison { local_flavor_245_4 = 2; }; bool_unresolved(local_flavor_245_4)
}

fn range_payload_relation(left: &RangePayload, right: &RangePayload, strategy: i32) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    if strategy == 6 {
        return range_payload_relation(right, left, 5);
    };
    if strategy == 5 && right.empty {
        return BoolValue::Value(true);
    };
    if left.empty || right.empty {
        return BoolValue::Value(false);
    };
    if strategy == 1 {
        let order = range_endpoint_compare(left, true, right, false);
        return range_order_boolean(order, 1);
    };
    if strategy == 2 {
        let order = range_endpoint_compare(left, false, right, true);
        return range_order_boolean(order, 5);
    };
    if strategy == 3 {
        let order = range_endpoint_compare(left, true, right, true);
        return range_order_boolean(order, 2);
    };
    if strategy == 4 {
        let order = range_endpoint_compare(left, false, right, false);
        return range_order_boolean(order, 4);
    };
    if strategy == 5 {
        let lo = range_endpoint_compare(left, false, right, false);
        if let Int4Value::Value(order) = lo {
            if order > 0 {
                return BoolValue::Value(false);
            };
            let hi = range_endpoint_compare(left, true, right, true);
            return range_order_boolean(hi, 4);
        };
        return range_order_boolean(lo, 2);
    };
    if strategy == 7 {
        let first = range_bounds_adjacent(left, right);
        if let BoolValue::Value(adjacent) = first {
            if adjacent {
                return first;
            };
            return range_bounds_adjacent(right, left);
        };
        return first;
    };
    let lo = range_endpoint_compare(left, false, right, false);
    if let Int4Value::Error(error) = lo {
        return BoolValue::Error(error);
    };
    if let Int4Value::Value(order) = lo {
        if order >= 0 {
            let end = range_endpoint_compare(left, false, right, true);
            if let Int4Value::Error(error) = end {
                return BoolValue::Error(error);
            };
            let mut end_flavor: i32 = unresolved_flavor;
            if let Int4Value::Unknown = end { if end_flavor < 1 { end_flavor = 1; }; };
            if let Int4Value::Unimplemented = end { end_flavor = 2; };
            let mut known = false;
            if let Int4Value::Value(limit) = end {
                known = true;
                if limit <= 0 {
                    return BoolValue::Value(true);
                };
            };
            if known == false {
                return bool_unresolved(end_flavor);
            };
        };
        let reverse = range_endpoint_compare(right, false, left, false);
        if let Int4Value::Value(back) = reverse {
            if back < 0 {
                return BoolValue::Value(false);
            };
            let end = range_endpoint_compare(right, false, left, true);
            return range_order_boolean(end, 2);
        };
        return range_order_boolean(reverse, 4);
    };
    let mut local_flavor_330_4: i32 = unresolved_flavor; if let Int4Value::Unknown = lo { if local_flavor_330_4 < 1 { local_flavor_330_4 = 1; }; }; if let Int4Value::Unimplemented = lo { local_flavor_330_4 = 2; }; bool_unresolved(local_flavor_330_4)
}

fn range_relation(left: RangeValue, right: RangeValue, strategy: i32) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let RangeValue::Unknown = left { unresolved_flavor = 1; };
    if let RangeValue::Unknown = right { unresolved_flavor = 1; };
    if let RangeValue::Unimplemented = left { unresolved_flavor = 2; };
    if let RangeValue::Unimplemented = right { unresolved_flavor = 2; };
    if let RangeValue::Error(error) = left {
        return BoolValue::Error(error);
    };
    if let RangeValue::Error(error) = right {
        return BoolValue::Error(error);
    };
    if let RangeValue::Null = left {
        return BoolValue::Null;
    };
    if let RangeValue::Null = right {
        return BoolValue::Null;
    };
    if let RangeValue::Value(a) = left {
        if let RangeValue::Value(b) = right {
            if range_same_family(&a, &b) {
                return range_payload_relation(&a, &b, strategy);
            };
        };
    };
    bool_unresolved(unresolved_flavor)
}

fn range_contains_element(
    input: RangeValue,
    element: ArrayElement,
    element_first: bool,
) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let RangeValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unknown = element { unresolved_flavor = 1; };
    if let RangeValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayElement::Unimplemented = element { unresolved_flavor = 2; };
    if element_first {
        if let ArrayElement::Error(error) = element {
            return BoolValue::Error(error);
        };
    };
    if let RangeValue::Error(error) = input {
        return BoolValue::Error(error);
    };
    if let ArrayElement::Error(error) = element {
        return BoolValue::Error(error);
    };
    if let RangeValue::Null = input {
        return BoolValue::Null;
    };
    if let ArrayElement::Null = element {
        return BoolValue::Null;
    };
    let mut condition_flavor_385_4: i32 = unresolved_flavor; if let ArrayElement::Unknown = element { if condition_flavor_385_4 < 1 { condition_flavor_385_4 = 1; }; }; if let ArrayElement::Unknown = element {
        return bool_unresolved(condition_flavor_385_4);
    }; let mut condition_flavor_387_7: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = element { condition_flavor_387_7 = 2; }; if let ArrayElement::Unimplemented = element {
        return bool_unresolved(condition_flavor_387_7);
    };
    if let RangeValue::Value(span) = input {
        if span.empty {
            return BoolValue::Value(false);
        };
        let kind = array_element_family(element.clone());
        if kind != 0 && kind != span.element_kind {
            return bool_unresolved(unresolved_flavor);
        };
        if span.element_kind == 6 && range_enum_bound_valid(element.clone(), span.enum_count) == false {
            return bool_unresolved(unresolved_flavor);
        };
        let mut element = element;
        let bound_profile = span.bound_profile.clone();
        if span.element_kind == 41 {
            element = range_prepare_profiled_bound(element, &bound_profile);
            if let ArrayElement::Error(error) = element { return BoolValue::Error(error); };
            let mut condition_flavor_406_12: i32 = unresolved_flavor; if let ArrayElement::Unknown = element { if condition_flavor_406_12 < 1 { condition_flavor_406_12 = 1; }; }; if let ArrayElement::Unknown = element { return bool_unresolved(condition_flavor_406_12); }; let mut condition_flavor_406_99: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = element { condition_flavor_406_99 = 2; }; if let ArrayElement::Unimplemented = element { return bool_unresolved(condition_flavor_406_99); };
        };
        let lower = span.bounds[0].clone();
        let upper = span.bounds[1].clone();
        let mut has_lower = true;
        let mut has_upper = true;
        if let ArrayElement::Null = lower {
            has_lower = false;
        };
        if let ArrayElement::Null = upper {
            has_upper = false;
        };
        if has_lower {
            let comparison = range_typed_compare(lower, element.clone(), span.support.comparison, &bound_profile, &bound_profile);
            if let Int4Value::Error(error) = comparison {
                return BoolValue::Error(error);
            };
            let mut comparison_flavor: i32 = unresolved_flavor;
            if let Int4Value::Unknown = comparison { if comparison_flavor < 1 { comparison_flavor = 1; }; };
            if let Int4Value::Unimplemented = comparison { comparison_flavor = 2; };
            let mut known = false;
            if let Int4Value::Value(order) = comparison {
                known = true;
                if order > 0 || (order == 0 && span.lower_inclusive == false) {
                    return BoolValue::Value(false);
                };
            };
            if known == false {
                return bool_unresolved(comparison_flavor);
            };
        };
        if has_upper {
            let comparison = range_typed_compare(upper, element, span.support.comparison, &bound_profile, &bound_profile);
            if let Int4Value::Error(error) = comparison {
                return BoolValue::Error(error);
            };
            let mut comparison_flavor: i32 = unresolved_flavor;
            if let Int4Value::Unknown = comparison { if comparison_flavor < 1 { comparison_flavor = 1; }; };
            if let Int4Value::Unimplemented = comparison { comparison_flavor = 2; };
            let mut known = false;
            if let Int4Value::Value(order) = comparison {
                known = true;
                if order < 0 || (order == 0 && span.upper_inclusive == false) {
                    return BoolValue::Value(false);
                };
            };
            if known == false {
                return bool_unresolved(comparison_flavor);
            };
        };
        return BoolValue::Value(true);
    };
    bool_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__range_lt__t1sv(left: RangeValue, right: RangeValue) -> BoolValue {
    let comparison = range_order(left, right);
    range_order_boolean(comparison, 1)
}

pub fn sql__pg_catalog__range_le__ur15(left: RangeValue, right: RangeValue) -> BoolValue {
    let comparison = range_order(left, right);
    range_order_boolean(comparison, 2)
}

pub fn sql__pg_catalog__range_eq__loxq(left: RangeValue, right: RangeValue) -> BoolValue {
    let comparison = range_order(left, right);
    range_order_boolean(comparison, 3)
}

pub fn sql__pg_catalog__range_ge__i2f0(left: RangeValue, right: RangeValue) -> BoolValue {
    let comparison = range_order(left, right);
    range_order_boolean(comparison, 4)
}

pub fn sql__pg_catalog__range_gt__943z(left: RangeValue, right: RangeValue) -> BoolValue {
    let comparison = range_order(left, right);
    range_order_boolean(comparison, 5)
}

pub fn sql__pg_catalog__range_ne__mzkw(left: RangeValue, right: RangeValue) -> BoolValue {
    let comparison = range_order(left, right);
    range_order_boolean(comparison, 6)
}

pub fn sql__pg_catalog__range_before__z0g8(left: RangeValue, right: RangeValue) -> BoolValue {
    range_relation(left, right, 1)
}

pub fn sql__pg_catalog__range_after__5pak(left: RangeValue, right: RangeValue) -> BoolValue {
    range_relation(left, right, 2)
}

pub fn sql__pg_catalog__range_overleft__8k1o(left: RangeValue, right: RangeValue) -> BoolValue {
    range_relation(left, right, 3)
}

pub fn sql__pg_catalog__range_overright__rl1q(left: RangeValue, right: RangeValue) -> BoolValue {
    range_relation(left, right, 4)
}

pub fn sql__pg_catalog__range_contains__ut37(left: RangeValue, right: RangeValue) -> BoolValue {
    range_relation(left, right, 5)
}

pub fn sql__pg_catalog__range_contained_by__ok2x(left: RangeValue, right: RangeValue) -> BoolValue {
    range_relation(left, right, 6)
}

pub fn sql__pg_catalog__range_adjacent__03u0(left: RangeValue, right: RangeValue) -> BoolValue {
    range_relation(left, right, 7)
}

pub fn sql__pg_catalog__range_overlaps__38jd(left: RangeValue, right: RangeValue) -> BoolValue {
    range_relation(left, right, 8)
}

pub fn sql__pg_catalog__range_contains_elem__wtfe(
    input: RangeValue,
    element: ArrayElement,
) -> BoolValue {
    range_contains_element(input, element, false)
}

pub fn sql__pg_catalog__elem_contained_by_range__wkbk(
    element: ArrayElement,
    input: RangeValue,
) -> BoolValue {
    range_contains_element(input, element, true)
}

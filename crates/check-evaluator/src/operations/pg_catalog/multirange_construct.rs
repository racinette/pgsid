const MULTIRANGE_NULL_MEMBER: u32 = 3452548;
const MULTIRANGE_ARRAY_DIMENSIONS: u32 = 3405888;

fn multirange_construct_order(input: &MultirangePayload, left: usize, right: usize) -> Int4Value {
    let a = input.ranges[left].clone();
    let b = input.ranges[right].clone();
    range_order(a, b)
}

fn multirange_order_known(input: Int4Value) -> bool {
    if let Int4Value::Value(_) = input {
        return true;
    };
    false
}

fn multirange_order_number(input: Int4Value) -> i32 {
    if let Int4Value::Value(value) = input {
        return value;
    };
    0
}

fn multirange_order_failure(input: Int4Value) -> MultirangeValue {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Error(error) = input {
        return MultirangeValue::Error(error);
    };
    multirange_unresolved(unresolved_flavor)
}

struct MultirangeRanked {
    ends: RangeEndsList,
    // The first comparison that gave no order.
    failure: Int4Value,
}

// The rank of each range among those given, of which equal ones share one, by a merge sort of runs that
// double in length.
fn multirange_construct_ranks(input: &MultirangePayload) -> MultirangeRanked {
    let mut ranges: Vec<RangeEnds> = Vec::new();
    let mut sorted: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    let mut ascending = true;
    while index < input.ranges.len() {
        sorted.push(index);
        ranges.push(RangeEnds { lower: 0, upper: 0 });
        if index > 0 && ascending {
            let compared = multirange_construct_order(input, index - 1, index);
            if multirange_order_known(compared.clone()) == false {
                return MultirangeRanked { ends: RangeEndsList { ranges }, failure: compared };
            };
            ascending = multirange_order_number(compared) <= 0;
        };
        index += 1;
    }
    let mut run: usize = 1;
    while ascending == false && run < sorted.len() {
        let mut merged: Vec<usize> = Vec::new();
        let mut start: usize = 0;
        while start < sorted.len() {
            let mut middle = start + run;
            if middle > sorted.len() {
                middle = sorted.len();
            };
            let mut end = middle + run;
            if end > sorted.len() {
                end = sorted.len();
            };
            let mut left = start;
            let mut right = middle;
            while left < middle || right < end {
                let mut second = left >= middle;
                if left < middle && right < end {
                    let compared = multirange_construct_order(input, sorted[left], sorted[right]);
                    if multirange_order_known(compared.clone()) == false {
                        return MultirangeRanked { ends: RangeEndsList { ranges }, failure: compared };
                    };
                    second = multirange_order_number(compared) > 0;
                };
                if second {
                    merged.push(sorted[right]);
                    right += 1;
                } else {
                    merged.push(sorted[left]);
                    left += 1;
                };
            }
            start = end;
        }
        index = 0;
        while index < merged.len() {
            sorted[index] = merged[index];
            index += 1;
        }
        run = run + run;
    }
    let mut rank: i32 = 0;
    index = 1;
    while index < sorted.len() {
        let compared = multirange_construct_order(input, sorted[index - 1], sorted[index]);
        if multirange_order_known(compared.clone()) == false {
            return MultirangeRanked { ends: RangeEndsList { ranges }, failure: compared };
        };
        if multirange_order_number(compared) != 0 {
            rank = rank + 1;
        };
        let place = sorted[index];
        ranges[place] = RangeEnds { lower: rank, upper: rank };
        index += 1;
    }
    MultirangeRanked { ends: RangeEndsList { ranges }, failure: make_int4_value(0) }
}

fn multirange_construct_normalize(input: MultirangePayload) -> MultirangeValue {
    let unresolved_flavor: i32 = 0;
    let ranked = multirange_construct_ranks(&input);
    if multirange_order_known(ranked.failure.clone()) == false {
        return multirange_order_failure(ranked.failure);
    };
    let ends = ranked.ends;
    let order = multirange_rank_sorted(&ends);
    let mut ranges: Vec<RangeValue> = Vec::new();
    let mut index: usize = 0;
    while index < order.len() {
        let current = input.ranges[order[index]].clone();
        if let RangeValue::Value(payload) = current {
            if payload.empty == false {
                let mut emit_member = ranges.len() == 0;
                if ranges.len() > 0 {
                    let last = ranges[ranges.len() - 1].clone();
                    if let RangeValue::Value(previous) = last {
                        let adjacent = range_payload_relation(&previous, &payload, 7);
                        if let BoolValue::Error(error) = adjacent {
                            return MultirangeValue::Error(error);
                        };
                        let mut condition_flavor_310_24: i32 = unresolved_flavor; if let BoolValue::Unknown = adjacent { if condition_flavor_310_24 < 1 { condition_flavor_310_24 = 1; }; }; if let BoolValue::Unimplemented = adjacent { condition_flavor_310_24 = 2; }; if adjacent == BoolValue::Unknown || adjacent == BoolValue::Unimplemented {
                            return multirange_unresolved(condition_flavor_310_24);
                        };
                        if adjacent == BoolValue::Value(false) {
                            let before = range_payload_relation(&previous, &payload, 1);
                            if let BoolValue::Error(error) = before {
                                return MultirangeValue::Error(error);
                            };
                            let mut condition_flavor_318_28: i32 = unresolved_flavor; if let BoolValue::Unknown = before { if condition_flavor_318_28 < 1 { condition_flavor_318_28 = 1; }; }; if let BoolValue::Unimplemented = before { condition_flavor_318_28 = 2; }; if before == BoolValue::Unknown || before == BoolValue::Unimplemented {
                                return multirange_unresolved(condition_flavor_318_28);
                            };
                            emit_member = before == BoolValue::Value(true);
                        };
                        if emit_member == false {
                            let merged = range_payload_set(&previous, &payload, 2);
                            if let RangeValue::Error(error) = merged {
                                return MultirangeValue::Error(error);
                            };
                            let mut condition_flavor_328_28: i32 = unresolved_flavor; if let RangeValue::Unknown = merged { if condition_flavor_328_28 < 1 { condition_flavor_328_28 = 1; }; }; if let RangeValue::Unknown = merged {
                                return multirange_unresolved(condition_flavor_328_28);
                            }; let mut condition_flavor_330_31: i32 = unresolved_flavor; if let RangeValue::Unimplemented = merged { condition_flavor_330_31 = 2; }; if let RangeValue::Unimplemented = merged {
                                return multirange_unresolved(condition_flavor_330_31);
                            };
                            let position = ranges.len() - 1;
                            ranges[position] = merged;
                        };
                    };
                };
                if emit_member {
                    ranges.push(RangeValue::Value(payload));
                };
            };
        };
        index += 1;
    }
    make_coerced_multirange_value(MultirangePayload {
        type_name: input.type_name,
        range_type: input.range_type,
        element_type: input.element_type,
        element_kind: input.element_kind,
        support: input.support,
        ranges: ranges,
    })
}

fn multirange_construct_empty(
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
) -> MultirangeValue {
    multirange_construct_empty_with_support(
        type_name,
        range_type,
        element_type,
        element_kind,
        range_builtin_support(range_type, element_type, element_kind),
    )
}

pub fn multirange_construct_empty_with_support(
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    support: RangeSupport,
) -> MultirangeValue {
    let ranges: Vec<RangeValue> = Vec::new();
    make_coerced_multirange_value(MultirangePayload {
        type_name: type_name.to_owned(),
        range_type: range_type.to_owned(),
        element_type: element_type.to_owned(),
        element_kind: element_kind,
        support,
        ranges: ranges,
    })
}

fn multirange_construct_single(
    input: RangeValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
) -> MultirangeValue {
    let mut unresolved_flavor: i32 = 0;
    if let RangeValue::Unknown = input { unresolved_flavor = 1; };
    if let RangeValue::Unimplemented = input { unresolved_flavor = 2; };
    let mut typed = range_require_type(input, range_type, element_type, element_kind);
    if let RangeValue::Value(payload) = typed {
        typed = make_coerced_range_value(payload);
    };
    if let RangeValue::Error(error) = typed {
        return MultirangeValue::Error(error);
    };
    if let RangeValue::Null = typed {
        return MultirangeValue::Null;
    };
    if let RangeValue::Value(payload) = typed {
        let support = payload.support;
        let mut ranges: Vec<RangeValue> = Vec::new();
        if payload.empty == false {
            ranges.push(RangeValue::Value(payload));
        };
        return make_coerced_multirange_value(MultirangePayload {
            type_name: type_name.to_owned(),
            range_type: range_type.to_owned(),
            element_type: element_type.to_owned(),
            element_kind: element_kind,
            support,
            ranges: ranges,
        });
    };
    multirange_unresolved(unresolved_flavor)
}

fn multirange_construct_array(
    input: ArrayValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
) -> MultirangeValue {
    multirange_construct_array_with_support(
        input,
        type_name,
        range_type,
        element_type,
        element_kind,
        range_builtin_support(range_type, element_type, element_kind),
    )
}

pub fn multirange_construct_single_with_support(
    input: RangeValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    support: RangeSupport,
) -> MultirangeValue {
    let typed = range_require_support(input, support);
    multirange_construct_single(typed, type_name, range_type, element_type, element_kind)
}

pub fn multirange_construct_array_with_support(
    input: ArrayValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    support: RangeSupport,
) -> MultirangeValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return MultirangeValue::Error(error);
    };
    if let ArrayValue::Null = input {
        return MultirangeValue::Null;
    };
    if let ArrayValue::Value(payload) = input {
        if payload.element_type.as_str() != range_type || payload.element_kind != 42 {
            return multirange_unresolved(unresolved_flavor);
        };
        if payload.dimensions.len() > 1 {
            return MultirangeValue::Error(make_sql_error_message(MULTIRANGE_ARRAY_DIMENSIONS, "multiranges cannot be constructed from multidimensional arrays"));
        };
        let mut ranges: Vec<RangeValue> = Vec::new();
        let mut index: usize = 0;
        let mut unknown = false;
        while index < payload.elements.len() {
            let cell = payload.elements[index].clone();
            let family = array_element_family(cell.clone());
            if family != 0 && family != 42 {
                return multirange_unresolved(unresolved_flavor);
            };
            if let ArrayElement::Error(error) = cell {
                return MultirangeValue::Error(error);
            };
            if let ArrayElement::Null = cell {
                return MultirangeValue::Error(make_sql_error_message(MULTIRANGE_NULL_MEMBER, "multirange values cannot contain null members"));
            };
            if let ArrayElement::Unknown = cell {
                unknown = true;
            }; if let ArrayElement::Unimplemented = cell {
                unknown = true;
            };
            if let ArrayElement::Range(span) = cell {
                let mut typed = range_require_type(
                    RangeValue::Value(span),
                    range_type,
                    element_type,
                    element_kind,
                );
                typed = range_require_support(typed, support);
                if let RangeValue::Value(span) = typed {
                    typed = make_coerced_range_value(span);
                };
                if let RangeValue::Error(error) = typed {
                    return MultirangeValue::Error(error);
                };
                let mut condition_flavor_513_16: i32 = unresolved_flavor; if let RangeValue::Unknown = typed { if condition_flavor_513_16 < 1 { condition_flavor_513_16 = 1; }; }; if let RangeValue::Unknown = typed {
                    return multirange_unresolved(condition_flavor_513_16);
                }; let mut condition_flavor_515_19: i32 = unresolved_flavor; if let RangeValue::Unimplemented = typed { condition_flavor_515_19 = 2; }; if let RangeValue::Unimplemented = typed {
                    return multirange_unresolved(condition_flavor_515_19);
                };
                ranges.push(typed);
            };
            index += 1;
        }
        if unknown {
            return multirange_unresolved(unresolved_flavor);
        };
        return multirange_construct_normalize(MultirangePayload {
            type_name: type_name.to_owned(),
            range_type: range_type.to_owned(),
            element_type: element_type.to_owned(),
            element_kind: element_kind,
            support,
            ranges: ranges,
        });
    };
    multirange_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__datemultirange__qjle() -> MultirangeValue {
    multirange_construct_empty(
        "pg_catalog.datemultirange",
        "pg_catalog.daterange",
        "pg_catalog.date",
        7,
    )
}

pub fn sql__pg_catalog__datemultirange__jpar(input: ArrayValue) -> MultirangeValue {
    multirange_construct_array(
        input,
        "pg_catalog.datemultirange",
        "pg_catalog.daterange",
        "pg_catalog.date",
        7,
    )
}

pub fn sql__pg_catalog__datemultirange__mwip(input: RangeValue) -> MultirangeValue {
    multirange_construct_single(
        input,
        "pg_catalog.datemultirange",
        "pg_catalog.daterange",
        "pg_catalog.date",
        7,
    )
}

pub fn sql__pg_catalog__int4multirange__qvfa() -> MultirangeValue {
    multirange_construct_empty(
        "pg_catalog.int4multirange",
        "pg_catalog.int4range",
        "pg_catalog.int4",
        2,
    )
}

pub fn sql__pg_catalog__int4multirange__809e(input: ArrayValue) -> MultirangeValue {
    multirange_construct_array(
        input,
        "pg_catalog.int4multirange",
        "pg_catalog.int4range",
        "pg_catalog.int4",
        2,
    )
}

pub fn sql__pg_catalog__int4multirange__weie(input: RangeValue) -> MultirangeValue {
    multirange_construct_single(
        input,
        "pg_catalog.int4multirange",
        "pg_catalog.int4range",
        "pg_catalog.int4",
        2,
    )
}

pub fn sql__pg_catalog__int8multirange__djko() -> MultirangeValue {
    multirange_construct_empty(
        "pg_catalog.int8multirange",
        "pg_catalog.int8range",
        "pg_catalog.int8",
        3,
    )
}

pub fn sql__pg_catalog__int8multirange__x1sx(input: ArrayValue) -> MultirangeValue {
    multirange_construct_array(
        input,
        "pg_catalog.int8multirange",
        "pg_catalog.int8range",
        "pg_catalog.int8",
        3,
    )
}

pub fn sql__pg_catalog__int8multirange__jzn4(input: RangeValue) -> MultirangeValue {
    multirange_construct_single(
        input,
        "pg_catalog.int8multirange",
        "pg_catalog.int8range",
        "pg_catalog.int8",
        3,
    )
}

pub fn sql__pg_catalog__nummultirange__qnke() -> MultirangeValue {
    multirange_construct_empty(
        "pg_catalog.nummultirange",
        "pg_catalog.numrange",
        "pg_catalog.\"numeric\"",
        10,
    )
}

pub fn sql__pg_catalog__nummultirange__voqt(input: ArrayValue) -> MultirangeValue {
    multirange_construct_array(
        input,
        "pg_catalog.nummultirange",
        "pg_catalog.numrange",
        "pg_catalog.\"numeric\"",
        10,
    )
}

pub fn sql__pg_catalog__nummultirange__88ec(input: RangeValue) -> MultirangeValue {
    multirange_construct_single(
        input,
        "pg_catalog.nummultirange",
        "pg_catalog.numrange",
        "pg_catalog.\"numeric\"",
        10,
    )
}

pub fn sql__pg_catalog__tsmultirange__bmb3() -> MultirangeValue {
    multirange_construct_empty(
        "pg_catalog.tsmultirange",
        "pg_catalog.tsrange",
        "pg_catalog.\"timestamp\"",
        4,
    )
}

pub fn sql__pg_catalog__tsmultirange__pp1p(input: ArrayValue) -> MultirangeValue {
    multirange_construct_array(
        input,
        "pg_catalog.tsmultirange",
        "pg_catalog.tsrange",
        "pg_catalog.\"timestamp\"",
        4,
    )
}

pub fn sql__pg_catalog__tsmultirange__kuha(input: RangeValue) -> MultirangeValue {
    multirange_construct_single(
        input,
        "pg_catalog.tsmultirange",
        "pg_catalog.tsrange",
        "pg_catalog.\"timestamp\"",
        4,
    )
}

pub fn sql__pg_catalog__tstzmultirange__3xsg() -> MultirangeValue {
    multirange_construct_empty(
        "pg_catalog.tstzmultirange",
        "pg_catalog.tstzrange",
        "pg_catalog.timestamptz",
        5,
    )
}

pub fn sql__pg_catalog__tstzmultirange__hkj9(input: ArrayValue) -> MultirangeValue {
    multirange_construct_array(
        input,
        "pg_catalog.tstzmultirange",
        "pg_catalog.tstzrange",
        "pg_catalog.timestamptz",
        5,
    )
}

pub fn sql__pg_catalog__tstzmultirange__z001(input: RangeValue) -> MultirangeValue {
    multirange_construct_single(
        input,
        "pg_catalog.tstzmultirange",
        "pg_catalog.tstzrange",
        "pg_catalog.timestamptz",
        5,
    )
}

// A bound's text as the subtype's input function reads it: range_in calls it with the session's date
// order (0 when it is not known), zone ("" when it is not known) and abbreviation table (the Default
// one when `abbreviations`). A `constant` is the catalog's print of a value PostgreSQL already read,
// whose words are not looked up as abbreviations again. Other subtypes read no setting of these.
fn range_zone_bound_element(
    input: TextValue,
    element_type: &str,
    kind: i32,
    support: RangeSupport,
    date_order: i32,
    zone: &str,
    abbreviations: bool,
    failure_only: bool,
    constant: bool,
) -> ArrayElement {
    if kind == 7 {
        if constant {
            return array_element_from_date(date_from_constant_text_zone(input, date_order, zone));
        };
        return array_element_from_date(date_from_text_zone(
            input,
            date_order,
            zone,
            abbreviations,
            failure_only,
        ));
    };
    if kind == 4 {
        if constant {
            return array_element_from_timestamp(timestamp_from_constant_text_zone(
                input, date_order, zone,
            ));
        };
        return array_element_from_timestamp(timestamp_from_text_zone(
            input,
            date_order,
            zone,
            abbreviations,
            failure_only,
        ));
    };
    if kind == 5 {
        if constant {
            return array_element_from_timestamptz(timestamptz_from_constant_text_zone(
                input, date_order, zone,
            ));
        };
        return array_element_from_timestamptz(timestamptz_from_text_context(
            input,
            zone,
            date_order,
            abbreviations,
            -1,
            true,
            failure_only,
        ));
    };
    if kind == 21 {
        if constant {
            return array_element_from_time(time_from_constant_text_zone(input, zone));
        };
        return array_element_from_time(time_from_text_zone(
            input,
            date_order,
            zone,
            abbreviations,
            failure_only,
        ));
    };
    if kind == 22 {
        if constant {
            return array_element_from_timetz(timetz_from_constant_text_zone(input, zone));
        };
        return array_element_from_timetz(timetz_from_text_context(
            input,
            zone,
            date_order,
            abbreviations,
            failure_only,
        ));
    };
    range_text_bound_element(input, element_type, kind, support, "", -1)
}

fn range_zone_from_text(
    input: TextValue,
    type_name: &str,
    element_type: &str,
    kind: i32,
    support: RangeSupport,
    date_order: i32,
    zone: &str,
    abbreviations: bool,
    failure_only: bool,
    constant: bool,
) -> RangeValue {
    let plan = prepare_range_text(input);
    let mut lower = ArrayElement::Null;
    let mut upper = ArrayElement::Null;
    if range_text_needs_bounds(plan.clone()) {
        let lower_text = range_text_bound(plan.clone(), false);
        lower = range_zone_bound_element(
            lower_text,
            element_type,
            kind,
            support,
            date_order,
            zone,
            abbreviations,
            failure_only,
            constant,
        );
        let upper_text = range_text_bound(plan.clone(), true);
        upper = range_zone_bound_element(
            upper_text,
            element_type,
            kind,
            support,
            date_order,
            zone,
            abbreviations,
            failure_only,
            constant,
        );
    };
    range_from_text_bounds(
        plan,
        type_name,
        element_type,
        kind,
        support,
        lower,
        upper,
        "",
        -1,
    )
}

fn multirange_zone_from_text(
    input: TextValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    support: RangeSupport,
    date_order: i32,
    zone: &str,
    abbreviations: bool,
    failure_only: bool,
    constant: bool,
) -> MultirangeValue {
    let mut cursor = prepare_multirange_text(input);
    while multirange_text_has_member(&cursor) {
        let text = multirange_text_member(&cursor);
        let member = range_zone_from_text(
            text,
            range_type,
            element_type,
            element_kind,
            support,
            date_order,
            zone,
            abbreviations,
            failure_only,
            constant,
        );
        cursor = append_multirange_text(cursor, member);
    }
    finish_multirange_text(
        cursor,
        type_name,
        range_type,
        element_type,
        element_kind,
        support,
    )
}

// Range input in the session's settings. Where the caller sees only whether the input fails,
// `failure_only` lets readings of a bound that fail with different SQLSTATEs agree.
pub fn range_from_text_zone_with_support(
    input: TextValue,
    type_name: &str,
    element_type: &str,
    kind: i32,
    support: RangeSupport,
    date_order: i32,
    zone: &str,
    abbreviations: bool,
    failure_only: bool,
) -> RangeValue {
    range_zone_from_text(
        input,
        type_name,
        element_type,
        kind,
        support,
        date_order,
        zone,
        abbreviations,
        failure_only,
        false,
    )
}

pub fn range_from_text_zone(
    input: TextValue,
    type_name: &str,
    element_type: &str,
    kind: i32,
    date_order: i32,
    zone: &str,
    abbreviations: bool,
    failure_only: bool,
) -> RangeValue {
    let support = range_builtin_support(type_name, element_type, kind);
    range_from_text_zone_with_support(
        input,
        type_name,
        element_type,
        kind,
        support,
        date_order,
        zone,
        abbreviations,
        failure_only,
    )
}

// The catalog's print of a range constant.
pub fn range_from_constant_text_zone(
    input: TextValue,
    type_name: &str,
    element_type: &str,
    kind: i32,
    date_order: i32,
    zone: &str,
) -> RangeValue {
    let support = range_builtin_support(type_name, element_type, kind);
    range_zone_from_text(
        input,
        type_name,
        element_type,
        kind,
        support,
        date_order,
        zone,
        false,
        false,
        true,
    )
}

// Multirange input: multirange_in reads each range with range_in.
pub fn multirange_from_text_zone_with_support(
    input: TextValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    support: RangeSupport,
    date_order: i32,
    zone: &str,
    abbreviations: bool,
    failure_only: bool,
) -> MultirangeValue {
    multirange_zone_from_text(
        input,
        type_name,
        range_type,
        element_type,
        element_kind,
        support,
        date_order,
        zone,
        abbreviations,
        failure_only,
        false,
    )
}

pub fn multirange_from_text_zone(
    input: TextValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    date_order: i32,
    zone: &str,
    abbreviations: bool,
    failure_only: bool,
) -> MultirangeValue {
    let support = range_builtin_support(range_type, element_type, element_kind);
    multirange_from_text_zone_with_support(
        input,
        type_name,
        range_type,
        element_type,
        element_kind,
        support,
        date_order,
        zone,
        abbreviations,
        failure_only,
    )
}

// The catalog's print of a multirange constant.
pub fn multirange_from_constant_text_zone(
    input: TextValue,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    date_order: i32,
    zone: &str,
) -> MultirangeValue {
    let support = range_builtin_support(range_type, element_type, element_kind);
    multirange_zone_from_text(
        input,
        type_name,
        range_type,
        element_type,
        element_kind,
        support,
        date_order,
        zone,
        false,
        false,
        true,
    )
}

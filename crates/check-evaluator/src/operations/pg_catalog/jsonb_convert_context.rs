pub fn jsonb_input_from_tsquery(input: TsqueryValue) -> JsonbInput {
    jsonb_input_from_text(tsquery_to_text(input))
}

pub fn jsonb_input_from_oid_alias(input: OidValue) -> JsonbInput {
    let text = oid_alias_to_text(input, true);
    jsonb_input_from_text(text)
}

pub fn jsonb_input_from_operator_alias(input: OidValue) -> JsonbInput {
    let text = oid_alias_to_text(input, false);
    jsonb_input_from_text(text)
}

pub fn jsonb_input_from_bytea(input: ByteaValue) -> JsonbInput {
    jsonb_input_from_bytea_context(input, 0)
}

pub fn jsonb_input_from_bytea_context(input: ByteaValue, format: i32) -> JsonbInput {
    jsonb_input_from_text(bytea_output_context(input, format, false))
}

pub fn jsonb_input_from_tsvector(input: TsvectorValue) -> JsonbInput {
    jsonb_input_from_text(tsvector_to_text(input))
}

pub fn jsonb_input_from_aclitem(input: AclitemValue) -> JsonbInput {
    jsonb_input_from_text(aclitem_to_text(input))
}

pub fn jsonb_input_from_money_context(input: MoneyValue, c_locale: bool) -> JsonbInput {
    jsonb_input_from_text(money_to_text_context(input,c_locale))
}

pub fn jsonb_input_from_money(input: MoneyValue) -> JsonbInput {
    let mut unresolved_flavor: i32 = 0;
    if let MoneyValue::Unknown = input { unresolved_flavor = 1; };
    if let MoneyValue::Unimplemented = input { unresolved_flavor = 2; };
    if let MoneyValue::Error(error) = input {
        return JsonbInput::Error(error);
    };
    if let MoneyValue::Null = input {
        return JsonbInput::Null;
    };
    jsonb_input_unresolved(unresolved_flavor)
}

pub fn jsonb_input_from_interval(input: IntervalValue) -> JsonbInput {
    jsonb_input_from_interval_context(input,0)
}

pub fn jsonb_input_from_interval_context(input: IntervalValue, style: i32) -> JsonbInput {
    jsonb_input_from_text(interval_output_context(input,style))
}

fn jsonb_float_output_input(input: TextValue) -> JsonbInput {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return JsonbInput::Error(error); };
    if let TextValue::Null = input { return JsonbInput::Null; };
    if let TextValue::Value(text) = input { return JsonbInput::Number(text); };
    jsonb_input_unresolved(unresolved_flavor)
}

fn jsonb_float_invariant(bits: i64, single: bool) -> JsonbInput {
    let unresolved_flavor: i32 = 0;
    let mut extra: i32 = -15;
    let mut previous = String::new();
    while extra <= 3 {
        let mut rendered = TextValue::Unknown;
        if single { rendered = float4_output_context(make_float4_bits(bits as i32), extra, true); }
        else { rendered = float8_output_context(make_float8_bits(bits), extra, true); };
        let normalized = jsonb_text_context(jsonb_from_text(rendered), true);
        let mut ready = false;
        if let TextValue::Value(text) = normalized {
            ready = true;
            // Renderings that differ by precision wait on the session's extra_float_digits.
            if extra > -15 && previous != text { return jsonb_input_unresolved(resolution_context(unresolved_flavor)); };
            previous = text;
        };
        if ready == false { return jsonb_input_unresolved(unresolved_flavor); };
        extra = extra + 1;
    }
    JsonbInput::Number(previous)
}

pub fn jsonb_input_from_float4_context(input: Float4Value, extra: i32, known: bool, textual: bool) -> JsonbInput {
    let rendered = float4_output_context(input.clone(), extra, known);
    if known == false && textual == false {
        if rendered == TextValue::Unknown || rendered == TextValue::Unimplemented {
            if let Float4Value::Value(bits) = input { return jsonb_float_invariant(bits as i64, true); };
        };
    };
    jsonb_float_output_input(rendered)
}

pub fn jsonb_input_from_float8_context(input: Float8Value, extra: i32, known: bool, textual: bool) -> JsonbInput {
    let rendered = float8_output_context(input.clone(), extra, known);
    if known == false && textual == false {
        if rendered == TextValue::Unknown || rendered == TextValue::Unimplemented {
            if let Float8Value::Value(bits) = input { return jsonb_float_invariant(bits, false); };
        };
    };
    jsonb_float_output_input(rendered)
}

pub fn jsonb_input_from_point_context(input: PointValue, extra: i32, known: bool) -> JsonbInput {
    let text = geometry_point_output_context(input, extra, known);
    jsonb_input_from_text(text)
}

pub fn jsonb_input_from_line_context(input: LineValue, extra: i32, known: bool) -> JsonbInput {
    let text = geometry_line_output_context(input, extra, known);
    jsonb_input_from_text(text)
}

pub fn jsonb_input_from_lseg_context(input: LsegValue, extra: i32, known: bool) -> JsonbInput {
    let text = geometry_lseg_output_context(input, extra, known);
    jsonb_input_from_text(text)
}

pub fn jsonb_input_from_box_context(input: BoxValue, extra: i32, known: bool) -> JsonbInput {
    let text = geometry_box_output_context(input, extra, known);
    jsonb_input_from_text(text)
}

pub fn jsonb_input_from_circle_context(input: CircleValue, extra: i32, known: bool) -> JsonbInput {
    let text = geometry_circle_output_context(input, extra, known);
    jsonb_input_from_text(text)
}

pub fn jsonb_input_from_path_context(input: PathValue, extra: i32, known: bool) -> JsonbInput {
    let text = geometry_path_output_context(input, extra, known);
    jsonb_input_from_text(text)
}

pub fn jsonb_input_from_polygon_context(input: PolygonValue, extra: i32, known: bool) -> JsonbInput {
    let text = geometry_polygon_output_context(input, extra, known);
    jsonb_input_from_text(text)
}

pub fn jsonb_input_from_point(input: PointValue) -> JsonbInput {
    jsonb_input_from_point_context(input, 0, false)
}

pub fn jsonb_input_from_line(input: LineValue) -> JsonbInput {
    jsonb_input_from_line_context(input, 0, false)
}

pub fn jsonb_input_from_lseg(input: LsegValue) -> JsonbInput {
    jsonb_input_from_lseg_context(input, 0, false)
}

pub fn jsonb_input_from_box(input: BoxValue) -> JsonbInput {
    jsonb_input_from_box_context(input, 0, false)
}

pub fn jsonb_input_from_circle(input: CircleValue) -> JsonbInput {
    jsonb_input_from_circle_context(input, 0, false)
}

pub fn jsonb_input_from_path(input: PathValue) -> JsonbInput {
    jsonb_input_from_path_context(input, 0, false)
}

pub fn jsonb_input_from_polygon(input: PolygonValue) -> JsonbInput {
    jsonb_input_from_polygon_context(input, 0, false)
}

pub fn jsonb_input_from_enum(input: EnumValue) -> JsonbInput {
    let mut unresolved_flavor: i32 = 0;
    if let EnumValue::Unknown = input { unresolved_flavor = 1; };
    if let EnumValue::Unimplemented = input { unresolved_flavor = 2; };
    if let EnumValue::Error(error) = input {
        return JsonbInput::Error(error);
    };
    if input == EnumValue::Null {
        return JsonbInput::Null;
    };
    // Label conversions are emitted directly, so a value here converts through a catalog cast or
    // an uncaptured definition.
    jsonb_input_unresolved(resolution_context(unresolved_flavor))
}

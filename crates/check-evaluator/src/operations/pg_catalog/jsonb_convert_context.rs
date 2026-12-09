pub fn jsonb_input_from_tsquery(input: TsqueryValue) -> JsonbInput {
    jsonb_input_from_text(tsquery_to_text(input))
}

#[derive(Clone, Copy)]
struct JsonbGeometryCoordinate {
    bits: i64,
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

fn jsonb_geometry_number(bits: i64, extra: i32, known: bool) -> TextValue {
    float8_output_context(make_float8_bits(bits), extra, known)
}

fn jsonb_geometry_values(
    values: Vec<JsonbGeometryCoordinate>,
    opening: &str,
    ending: &str,
    extra: i32,
    known: bool,
) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let mut output = opening.to_owned();
    let mut index: usize = 0;
    while index < values.len() {
        let rendered = jsonb_geometry_number(values[index].bits, extra, known);
        let mut rendered_flavor: i32 = unresolved_flavor;
        if (rendered == TextValue::Unknown || rendered == TextValue::NonNull) && rendered_flavor < 1 { rendered_flavor = 1; };
        if rendered == TextValue::Unimplemented { rendered_flavor = 2; };
        let mut ready = false;
        if let TextValue::Value(text) = rendered {
            ready = true;
            if index > 0 {
                output.push(',');
            };
            output.push_str(text.as_str());
        };
        if ready == false {
            return text_unresolved(rendered_flavor);
        };
        index += 1;
    }
    output.push_str(ending);
    TextValue::Value(output)
}

fn jsonb_geometry_pair(x: i64, y: i64, extra: i32, known: bool) -> TextValue {
    let mut values: Vec<JsonbGeometryCoordinate> = Vec::new();
    values.push(JsonbGeometryCoordinate { bits: x });
    values.push(JsonbGeometryCoordinate { bits: y });
    jsonb_geometry_values(values, "(", ")", extra, known)
}

fn jsonb_geometry_points(points: Vec<PointPayload>, opening: &str, ending: &str, extra: i32, known: bool) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let mut output = opening.to_owned();
    let mut index: usize = 0;
    while index < points.len() {
        let point = points[index];
        let rendered = jsonb_geometry_pair(point.x, point.y, extra, known);
        let mut rendered_flavor: i32 = unresolved_flavor;
        if (rendered == TextValue::Unknown || rendered == TextValue::NonNull) && rendered_flavor < 1 { rendered_flavor = 1; };
        if rendered == TextValue::Unimplemented { rendered_flavor = 2; };
        let mut ready = false;
        if let TextValue::Value(text) = rendered {
            ready = true;
            if index > 0 {
                output.push(',');
            };
            output.push_str(text.as_str());
        };
        if ready == false {
            return text_unresolved(rendered_flavor);
        };
        index += 1;
    }
    output.push_str(ending);
    TextValue::Value(output)
}

pub fn geometry_point_output_context(input: PointValue, extra: i32, known: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let PointValue::Unknown = input { unresolved_flavor = 1; };
    if let PointValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PointValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if input == PointValue::Null {
        return TextValue::Null;
    };
    if let PointValue::Value(value) = input {
        let text = jsonb_geometry_pair(value.x, value.y, extra, known);
        return text;
    };
    text_unresolved(unresolved_flavor)
}

pub fn geometry_line_output_context(input: LineValue, extra: i32, known: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let LineValue::Unknown = input { unresolved_flavor = 1; };
    if let LineValue::Unimplemented = input { unresolved_flavor = 2; };
    if let LineValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if input == LineValue::Null {
        return TextValue::Null;
    };
    if let LineValue::Value(value) = input {
        let mut values: Vec<JsonbGeometryCoordinate> = Vec::new();
        values.push(JsonbGeometryCoordinate { bits: value.a });
        values.push(JsonbGeometryCoordinate { bits: value.b });
        values.push(JsonbGeometryCoordinate { bits: value.c });
        let text = jsonb_geometry_values(values, "{", "}", extra, known);
        return text;
    };
    text_unresolved(unresolved_flavor)
}

pub fn geometry_lseg_output_context(input: LsegValue, extra: i32, known: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let LsegValue::Unknown = input { unresolved_flavor = 1; };
    if let LsegValue::Unimplemented = input { unresolved_flavor = 2; };
    if let LsegValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if input == LsegValue::Null {
        return TextValue::Null;
    };
    if let LsegValue::Value(value) = input {
        let mut points: Vec<PointPayload> = Vec::new();
        points.push(PointPayload {
            x: value.x1,
            y: value.y1,
            wire_known: value.wire_known,
        });
        points.push(PointPayload {
            x: value.x2,
            y: value.y2,
            wire_known: value.wire_known,
        });
        let text = jsonb_geometry_points(points, "[", "]", extra, known);
        return text;
    };
    text_unresolved(unresolved_flavor)
}

pub fn geometry_box_output_context(input: BoxValue, extra: i32, known: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let BoxValue::Unknown = input { unresolved_flavor = 1; };
    if let BoxValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let BoxValue::Unimplemented = input { unresolved_flavor = 2; };
    if let BoxValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if input == BoxValue::Null {
        return TextValue::Null;
    };
    if let BoxValue::Value(value) = input {
        let mut points: Vec<PointPayload> = Vec::new();
        points.push(PointPayload {
            x: value.high_x,
            y: value.high_y,
            wire_known: value.wire_known,
        });
        points.push(PointPayload {
            x: value.low_x,
            y: value.low_y,
            wire_known: value.wire_known,
        });
        let text = jsonb_geometry_points(points, "", "", extra, known);
        return text;
    };
    text_unresolved(unresolved_flavor)
}

pub fn geometry_circle_output_context(input: CircleValue, extra: i32, known: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let CircleValue::Unknown = input { unresolved_flavor = 1; };
    if let CircleValue::Unimplemented = input { unresolved_flavor = 2; };
    if let CircleValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if input == CircleValue::Null {
        return TextValue::Null;
    };
    if let CircleValue::Value(value) = input {
        let center = jsonb_geometry_pair(value.x, value.y, extra, known);
        let radius = jsonb_geometry_number(value.radius, extra, known);
        let mut rendered_flavor: i32 = unresolved_flavor;
        if (center == TextValue::Unknown || center == TextValue::NonNull) && rendered_flavor < 1 { rendered_flavor = 1; };
        if (radius == TextValue::Unknown || radius == TextValue::NonNull) && rendered_flavor < 1 { rendered_flavor = 1; };
        if center == TextValue::Unimplemented || radius == TextValue::Unimplemented { rendered_flavor = 2; };
        if let TextValue::Value(point) = center {
            if let TextValue::Value(number) = radius {
                let mut output = "<".to_owned();
                output.push_str(point.as_str());
                output.push(',');
                output.push_str(number.as_str());
                output.push('>');
                return TextValue::Value(output);
            };
        };
        return text_unresolved(rendered_flavor);
    };
    text_unresolved(unresolved_flavor)
}

pub fn geometry_path_output_context(input: PathValue, extra: i32, known: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let PathValue::Unknown = input { unresolved_flavor = 1; };
    if let PathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PathValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if let PathValue::Null = input {
        return TextValue::Null;
    };
    if let PathValue::Value(value) = input {
        if value.closed {
            let text = jsonb_geometry_points(value.points, "(", ")", extra, known);
            return text;
        };
        let text = jsonb_geometry_points(value.points, "[", "]", extra, known);
        return text;
    };
    text_unresolved(unresolved_flavor)
}

pub fn geometry_polygon_output_context(input: PolygonValue, extra: i32, known: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let PolygonValue::Unknown = input { unresolved_flavor = 1; };
    if let PolygonValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PolygonValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if let PolygonValue::Null = input {
        return TextValue::Null;
    };
    if let PolygonValue::Value(value) = input {
        let text = jsonb_geometry_points(value.points, "(", ")", extra, known);
        return text;
    };
    text_unresolved(unresolved_flavor)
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

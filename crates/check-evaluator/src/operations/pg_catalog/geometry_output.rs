#[derive(Clone, Copy)]
struct GeometryCoordinate {
    bits: i64,
}

fn geometry_output_number(bits: i64, extra: i32, known: bool) -> TextValue {
    float8_output_context(make_float8_bits(bits), extra, known)
}

fn geometry_output_values(
    values: Vec<GeometryCoordinate>,
    opening: &str,
    ending: &str,
    extra: i32,
    known: bool,
) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let mut output = opening.to_owned();
    let mut index: usize = 0;
    while index < values.len() {
        let rendered = geometry_output_number(values[index].bits, extra, known);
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

fn geometry_output_pair(x: i64, y: i64, extra: i32, known: bool) -> TextValue {
    let mut values: Vec<GeometryCoordinate> = Vec::new();
    values.push(GeometryCoordinate { bits: x });
    values.push(GeometryCoordinate { bits: y });
    geometry_output_values(values, "(", ")", extra, known)
}

fn geometry_output_points(points: Vec<PointPayload>, opening: &str, ending: &str, extra: i32, known: bool) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let mut output = opening.to_owned();
    let mut index: usize = 0;
    while index < points.len() {
        let point = points[index];
        let rendered = geometry_output_pair(point.x, point.y, extra, known);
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
        let text = geometry_output_pair(value.x, value.y, extra, known);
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
        let mut values: Vec<GeometryCoordinate> = Vec::new();
        values.push(GeometryCoordinate { bits: value.a });
        values.push(GeometryCoordinate { bits: value.b });
        values.push(GeometryCoordinate { bits: value.c });
        let text = geometry_output_values(values, "{", "}", extra, known);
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
        let text = geometry_output_points(points, "[", "]", extra, known);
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
        let text = geometry_output_points(points, "", "", extra, known);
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
        let center = geometry_output_pair(value.x, value.y, extra, known);
        let radius = geometry_output_number(value.radius, extra, known);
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
            let text = geometry_output_points(value.points, "(", ")", extra, known);
            return text;
        };
        let text = geometry_output_points(value.points, "[", "]", extra, known);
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
        let text = geometry_output_points(value.points, "(", ")", extra, known);
        return text;
    };
    text_unresolved(unresolved_flavor)
}

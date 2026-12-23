// The value a constructor makes from its parts: the payload itself, or the error the type's input
// raises for the text of those parts. A stored value the input refuses keeps its payload and comes
// from no function here.

pub fn line_from_parts(payload: LinePayload) -> LineValue {
    let first = float8_number(payload.a);
    let second = float8_number(payload.b);
    if first.abs() <= 0.000001f64 && second.abs() <= 0.000001f64 {
        return LineValue::Error(make_sql_error_message(
            FLOAT_INPUT_INVALID,
            "invalid line specification: A and B cannot both be zero",
        ));
    };
    LineValue::Value(payload)
}

pub fn circle_from_parts(payload: CirclePayload) -> CircleValue {
    let unresolved_flavor: i32 = 0;
    if float8_number(payload.radius) < 0.0f64 {
        let printed = geometry_circle_output_context(CircleValue::Value(payload), 1, true);
        if let TextValue::Value(text) = printed {
            return CircleValue::Error(sql_error_invalid_input("circle", text.as_str()));
        };
        return circle_unresolved(unresolved_flavor);
    };
    CircleValue::Value(payload)
}

pub fn path_from_parts(payload: PathPayload) -> PathValue {
    if payload.points.len() == 0 {
        if payload.closed {
            return PathValue::Error(sql_error_invalid_input("path", "()"));
        };
        return PathValue::Error(sql_error_invalid_input("path", "[]"));
    };
    PathValue::Value(payload)
}

pub fn polygon_from_parts(payload: PolygonPayload) -> PolygonValue {
    if payload.points.len() == 0 {
        return PolygonValue::Error(sql_error_invalid_input("polygon", "()"));
    };
    make_polygon_points(payload)
}

// The value a type's binary receive reads from the parts of one, whose rules are its input's and
// whose errors are its own.

// offsetof(PATH, p): the varlena header, the count, the closed flag and padding.
const PATH_HEADER: i64 = 16i64;
// offsetof(POLYGON, p): the varlena header, the count and the bounding box.
const POLYGON_HEADER: i64 = 40i64;

// FPzero: within EPSILON of zero, which no NaN is.
pub fn line_received(payload: LinePayload) -> LineValue {
    let first = float8_number(payload.a);
    let second = float8_number(payload.b);
    if first.abs() <= 0.000001f64 && second.abs() <= 0.000001f64 {
        return LineValue::Error(make_sql_error_message(
            RECEIVE_INVALID_BINARY_REPRESENTATION,
            "invalid line specification: A and B cannot both be zero",
        ));
    };
    LineValue::Value(payload)
}

// A negative radius fails; NaN is accepted.
pub fn circle_received(payload: CirclePayload) -> CircleValue {
    if float8_number(payload.radius) < 0.0f64 {
        return CircleValue::Error(make_sql_error_message(
            RECEIVE_INVALID_BINARY_REPRESENTATION,
            "invalid radius in external \"circle\" value",
        ));
    };
    CircleValue::Value(payload)
}

// The count of a path's or polygon's points is checked, then the allocation of its size
// (MaxAllocSize), whose header holds `header` bytes.
fn received_points_refusal(count: i64, header: i64, type_name: &str) -> OptionalSqlError {
    if count <= 0i64 || count >= (2147483647i64 - header) / 16i64 {
        let mut text = "invalid number of points in external \"".to_owned();
        text.push_str(type_name);
        text.push_str("\" value");
        return OptionalSqlError::Error(make_sql_error_owned(RECEIVE_INVALID_BINARY_REPRESENTATION, text));
    };
    let size = header + 16i64 * count;
    if size > RECEIVE_MAX_ALLOC_SIZE {
        return OptionalSqlError::Error(sql_error_palloc(RECEIVE_INTERNAL_ERROR, size));
    };
    OptionalSqlError::None
}

pub fn path_received(payload: PathPayload) -> PathValue {
    let count = payload.points.len() as i32;
    let refused = received_points_refusal(count as i64, PATH_HEADER, "path");
    if let OptionalSqlError::Error(error) = refused {
        return PathValue::Error(error);
    };
    PathValue::Value(payload)
}

pub fn polygon_received(payload: PolygonPayload) -> PolygonValue {
    let count = payload.points.len() as i32;
    let refused = received_points_refusal(count as i64, POLYGON_HEADER, "polygon");
    if let OptionalSqlError::Error(error) = refused {
        return PolygonValue::Error(error);
    };
    make_polygon_points(payload)
}

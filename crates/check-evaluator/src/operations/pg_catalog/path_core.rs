fn path_cardinality_relation(left: PathValue, right: PathValue, mode: i32) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let PathValue::Unknown = left { unresolved_flavor = 1; };
    if let PathValue::Unknown = right { unresolved_flavor = 1; };
    if let PathValue::Unimplemented = left { unresolved_flavor = 2; };
    if let PathValue::Unimplemented = right { unresolved_flavor = 2; };
    if let PathValue::Error(error) = left {
        return BoolValue::Error(error);
    };
    if let PathValue::Error(error) = right {
        return BoolValue::Error(error);
    };
    let mut condition_flavor_13_4: i32 = unresolved_flavor; if let PathValue::Unknown = left { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let PathValue::Unknown = left {
        return bool_unresolved(condition_flavor_13_4);
    }; let mut condition_flavor_15_7: i32 = unresolved_flavor; if let PathValue::Unimplemented = left { condition_flavor_15_7 = 2; }; if let PathValue::Unimplemented = left {
        return bool_unresolved(condition_flavor_15_7);
    };
    let mut condition_flavor_18_4: i32 = unresolved_flavor; if let PathValue::Unknown = right { if condition_flavor_18_4 < 1 { condition_flavor_18_4 = 1; }; }; if let PathValue::Unknown = right {
        return bool_unresolved(condition_flavor_18_4);
    }; let mut condition_flavor_20_7: i32 = unresolved_flavor; if let PathValue::Unimplemented = right { condition_flavor_20_7 = 2; }; if let PathValue::Unimplemented = right {
        return bool_unresolved(condition_flavor_20_7);
    };
    if let PathValue::Null = left {
        return BoolValue::Null;
    };
    if let PathValue::Null = right {
        return BoolValue::Null;
    };
    if let PathValue::Value(a) = left {
        if let PathValue::Value(b) = right {
            let x = a.points.len();
            let y = b.points.len();
            if mode == 0 {
                return make_bool_value(x == y);
            };
            if mode == 1 {
                return make_bool_value(x < y);
            };
            if mode == 2 {
                return make_bool_value(x > y);
            };
            if mode == 3 {
                return make_bool_value(x <= y);
            };
            return make_bool_value(x >= y);
        };
    };
    bool_unresolved(unresolved_flavor)
}
pub fn sql__pg_catalog__path_n_eq__5m92(left: PathValue, right: PathValue) -> BoolValue {
    path_cardinality_relation(left, right, 0)
}
pub fn sql__pg_catalog__path_n_lt__7sim(left: PathValue, right: PathValue) -> BoolValue {
    path_cardinality_relation(left, right, 1)
}
pub fn sql__pg_catalog__path_n_gt__rggu(left: PathValue, right: PathValue) -> BoolValue {
    path_cardinality_relation(left, right, 2)
}
pub fn sql__pg_catalog__path_n_le__60qb(left: PathValue, right: PathValue) -> BoolValue {
    path_cardinality_relation(left, right, 3)
}
pub fn sql__pg_catalog__path_n_ge__tah4(left: PathValue, right: PathValue) -> BoolValue {
    path_cardinality_relation(left, right, 4)
}
pub fn sql__pg_catalog__isclosed__j43z(input: PathValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let PathValue::Unknown = input { unresolved_flavor = 1; };
    if let PathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PathValue::Error(error) = input {
        return BoolValue::Error(error);
    };
    if let PathValue::Null = input {
        return BoolValue::Null;
    };
    if let PathValue::Value(path) = input {
        return make_bool_value(path.closed);
    };
    bool_unresolved(unresolved_flavor)
}
pub fn sql__pg_catalog__isopen__kqm6(input: PathValue) -> BoolValue {
    sql__pg_catalog__boolne__zlce(
        sql__pg_catalog__isclosed__j43z(input),
        make_bool_value(true),
    )
}
pub fn sql__pg_catalog__npoints__0pt7(input: PathValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let PathValue::Unknown = input { unresolved_flavor = 1; };
    if let PathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PathValue::Error(error) = input {
        return Int4Value::Error(error);
    };
    if let PathValue::Null = input {
        return Int4Value::Null;
    };
    if let PathValue::Value(path) = input {
        return make_int4_value(path.points.len() as i32);
    };
    int4_unresolved(unresolved_flavor)
}
pub fn sql__pg_catalog__path_npoints__pyxd(input: PathValue) -> Int4Value {
    sql__pg_catalog__npoints__0pt7(input)
}
fn path_set_closed(input: PathValue, closed: bool) -> PathValue {
    if let PathValue::Value(path) = input {
        return PathValue::Value(PathPayload {
            closed: closed,
            points: path.points,
        });
    };
    input
}
pub fn sql__pg_catalog__popen__wy9h(input: PathValue) -> PathValue {
    path_set_closed(input, false)
}
pub fn sql__pg_catalog__pclose__17wh(input: PathValue) -> PathValue {
    path_set_closed(input, true)
}
pub fn sql__pg_catalog__path_send__tszn(input: PathValue) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let PathValue::Unknown = input { unresolved_flavor = 1; };
    if let PathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PathValue::Error(error) = input {
        return ByteaValue::Error(error);
    };
    if let PathValue::Null = input {
        return ByteaValue::Null;
    };
    if let PathValue::Value(path) = input {
        let maximum = usize::try_from((BYTEA_MAX_LENGTH - 5) / 16).unwrap_or(0);
        if path.points.len() > maximum {
            return ByteaValue::Error(sql_error_palloc(
                BYTEA_ALLOCATION_ERROR,
                9i64 + ((path.points.len() as i32) as i64) * 16i64,
            ));
        };
        let mut output = bytea_empty();
        if path.closed {
            output.push(1 as u8);
        } else {
            output.push(0 as u8);
        };
        let count = binary_send_bits(make_int8_value(path.points.len() as i32 as i64), 4);
        if let ByteaValue::Value(bytes) = count {
            output = bytea_append_bytes(output, &bytes);
        };
        let mut index: usize = 0;
        while index < path.points.len() {
            let point = PointValue::Value(path.points[index]);
            let encoded = sql__pg_catalog__point_send__kuoa(point);
            if let ByteaValue::Error(error) = encoded {
                return ByteaValue::Error(error);
            };
            if let ByteaValue::Unspecified(_) = encoded {
                let length: i32 = 5 + (path.points.len() as i32) * 16;
                return ByteaValue::Unspecified(length);
            };
            let mut condition_flavor_155_12: i32 = unresolved_flavor; if let ByteaValue::Unknown = encoded { if condition_flavor_155_12 < 1 { condition_flavor_155_12 = 1; }; }; if let ByteaValue::Unimplemented = encoded { condition_flavor_155_12 = 2; }; if (encoded == ByteaValue::Unknown || encoded == ByteaValue::Unimplemented) || encoded == ByteaValue::Null {
                return bytea_unresolved(condition_flavor_155_12);
            };
            if let ByteaValue::Value(bytes) = encoded {
                output = bytea_append_bytes(output, &bytes);
            };
            index += 1;
        }
        return ByteaValue::Value(output);
    };
    bytea_unresolved(unresolved_flavor)
}
pub fn sql__pg_catalog__path_length__fjk7(input: PathValue) -> Float8Value {
    let mut unresolved_flavor: i32 = 0;
    if let PathValue::Unknown = input { unresolved_flavor = 1; };
    if let PathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PathValue::Error(error) = input {
        return Float8Value::Error(error);
    };
    if let PathValue::Null = input {
        return Float8Value::Null;
    };
    if let PathValue::Value(path) = input {
        let mut result = make_float8_value(0.0f64);
        let mut index: usize = 0;
        if path.closed == false {
            index = 1;
        };
        while index < path.points.len() {
            let mut previous = path.points.len() - 1;
            if index > 0 {
                previous = index - 1;
            };
            let distance = sql__pg_catalog__point_distance__2haq(
                PointValue::Value(path.points[previous]),
                PointValue::Value(path.points[index]),
            );
            result = sql__pg_catalog__float8pl__g3ou(result, distance);
            if let Float8Value::Error(error) = result {
                return Float8Value::Error(error);
            };
            index += 1;
        }
        return box_computed_scalar(result);
    };
    float8_unresolved(unresolved_flavor)
}
pub fn sql__pg_catalog__length__jatg(input: PathValue) -> Float8Value {
    sql__pg_catalog__path_length__fjk7(input)
}
pub fn sql__pg_catalog__area__ph6t(input: PathValue) -> Float8Value {
    let mut unresolved_flavor: i32 = 0;
    if let PathValue::Unknown = input { unresolved_flavor = 1; };
    if let PathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PathValue::Error(error) = input {
        return Float8Value::Error(error);
    };
    if let PathValue::Null = input {
        return Float8Value::Null;
    };
    if let PathValue::Value(path) = input {
        if path.closed == false {
            return Float8Value::Null;
        };
        let mut result = make_float8_value(0.0f64);
        let mut index: usize = 0;
        while index < path.points.len() {
            let mut next = index + 1;
            if next == path.points.len() {
                next = 0;
            };
            let first = sql__pg_catalog__float8mul__d3nd(
                line_origin_coordinate(path.points[index], false),
                line_origin_coordinate(path.points[next], true),
            );
            result = sql__pg_catalog__float8pl__g3ou(result, first);
            if let Float8Value::Error(error) = result {
                return Float8Value::Error(error);
            };
            let second = sql__pg_catalog__float8mul__d3nd(
                line_origin_coordinate(path.points[index], true),
                line_origin_coordinate(path.points[next], false),
            );
            result = sql__pg_catalog__float8mi__r1nu(result, second);
            if let Float8Value::Error(error) = result {
                return Float8Value::Error(error);
            };
            index += 1;
        }
        let absolute = sql__pg_catalog__float8abs__fq86(result);
        return box_computed_scalar(sql__pg_catalog__float8div__kumj(
            absolute,
            make_float8_value(2.0f64),
        ));
    };
    float8_unresolved(unresolved_flavor)
}

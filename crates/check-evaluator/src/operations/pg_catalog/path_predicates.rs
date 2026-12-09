fn path_bounds(path: &PathPayload) -> BoxValue {
    let unresolved_flavor: i32 = 0;
    if path.points.len() == 0 {
        return box_unresolved(unresolved_flavor);
    };
    let first = path.points[0];
    let mut high_x = first.x;
    let mut high_y = first.y;
    let mut low_x = first.x;
    let mut low_y = first.y;
    let mut index: usize = 1;
    while index < path.points.len() {
        let point = path.points[index];
        if sql__pg_catalog__float8gt__m76q(make_float8_bits(point.x), make_float8_bits(high_x))
            == BoolValue::Value(true)
        {
            high_x = point.x;
        };
        if sql__pg_catalog__float8gt__m76q(make_float8_bits(point.y), make_float8_bits(high_y))
            == BoolValue::Value(true)
        {
            high_y = point.y;
        };
        if sql__pg_catalog__float8lt__vp07(make_float8_bits(point.x), make_float8_bits(low_x))
            == BoolValue::Value(true)
        {
            low_x = point.x;
        };
        if sql__pg_catalog__float8lt__vp07(make_float8_bits(point.y), make_float8_bits(low_y))
            == BoolValue::Value(true)
        {
            low_y = point.y;
        };
        index += 1;
    }
    BoxValue::Value(BoxPayload {
        high_x,
        high_y,
        low_x,
        low_y,
        wire_known: false,
    })
}
pub fn sql__pg_catalog__path_inter__6pqp(left: PathValue, right: PathValue) -> BoolValue {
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
    let mut condition_flavor_56_4: i32 = unresolved_flavor; if let PathValue::Unknown = left { if condition_flavor_56_4 < 1 { condition_flavor_56_4 = 1; }; }; if let PathValue::Unknown = left {
        return bool_unresolved(condition_flavor_56_4);
    }; let mut condition_flavor_58_7: i32 = unresolved_flavor; if let PathValue::Unimplemented = left { condition_flavor_58_7 = 2; }; if let PathValue::Unimplemented = left {
        return bool_unresolved(condition_flavor_58_7);
    };
    let mut condition_flavor_61_4: i32 = unresolved_flavor; if let PathValue::Unknown = right { if condition_flavor_61_4 < 1 { condition_flavor_61_4 = 1; }; }; if let PathValue::Unknown = right {
        return bool_unresolved(condition_flavor_61_4);
    }; let mut condition_flavor_63_7: i32 = unresolved_flavor; if let PathValue::Unimplemented = right { condition_flavor_63_7 = 2; }; if let PathValue::Unimplemented = right {
        return bool_unresolved(condition_flavor_63_7);
    };
    if let PathValue::Null = left {
        return BoolValue::Null;
    };
    if let PathValue::Null = right {
        return BoolValue::Null;
    };
    if let PathValue::Value(a) = left {
        if let PathValue::Value(b) = right {
            let overlap =
                sql__pg_catalog__box_overlap__ke99(path_bounds(&a), path_bounds(&b));
            if overlap != BoolValue::Value(true) {
                return overlap;
            };
            let mut i: usize = 0;
            if a.closed == false {
                i = 1;
            };
            while i < a.points.len() {
                let mut before_i = a.points.len() - 1;
                if i > 0 {
                    before_i = i - 1;
                };
                let mut j: usize = 0;
                if b.closed == false {
                    j = 1;
                };
                while j < b.points.len() {
                    let mut before_j = b.points.len() - 1;
                    if j > 0 {
                        before_j = j - 1;
                    };
                    let first = path_segment(a.points[before_i], a.points[i]);
                    let second = path_segment(b.points[before_j], b.points[j]);
                    let result = sql__pg_catalog__lseg_intersect__ovab(first, second);
                    if result != BoolValue::Value(false) {
                        return result;
                    };
                    j += 1;
                }
                i += 1;
            }
            return make_bool_value(false);
        };
    };
    bool_unresolved(unresolved_flavor)
}
fn path_axis_crossing(x: f64, y: f64, previous_x: f64, previous_y: f64) -> Int4Value {
    let unresolved_flavor: i32 = 0;
    if geometric_coordinate_equal(y, 0.0f64) {
        if geometric_coordinate_equal(x, 0.0f64) {
            return make_int4_value(2147483647);
        };
        if box_coordinate_relation(x, 0.0f64, 2) {
            if geometric_coordinate_equal(previous_y, 0.0f64) {
                if box_coordinate_relation(previous_x, 0.0f64, 2) {
                    return make_int4_value(0);
                };
                return make_int4_value(2147483647);
            };
            if box_coordinate_relation(previous_y, 0.0f64, 0) {
                return make_int4_value(1);
            };
            return make_int4_value(-1);
        };
        if geometric_coordinate_equal(previous_y, 0.0f64) {
            if box_coordinate_relation(previous_x, 0.0f64, 0) {
                return make_int4_value(0);
            };
            return make_int4_value(2147483647);
        };
        return make_int4_value(0);
    };
    let mut direction: i32 = -1;
    if box_coordinate_relation(y, 0.0f64, 2) {
        direction = 1;
    };
    if geometric_coordinate_equal(previous_y, 0.0f64) {
        if box_coordinate_relation(previous_x, 0.0f64, 0) {
            return make_int4_value(0);
        };
        return make_int4_value(direction);
    };
    if (direction < 0 && box_coordinate_relation(previous_y, 0.0f64, 0))
        || (direction > 0 && box_coordinate_relation(previous_y, 0.0f64, 2))
    {
        return make_int4_value(0);
    };
    if box_coordinate_relation(x, 0.0f64, 3) && box_coordinate_relation(previous_x, 0.0f64, 2) {
        return make_int4_value(2 * direction);
    };
    if box_coordinate_relation(x, 0.0f64, 0) && box_coordinate_relation(previous_x, 0.0f64, 1) {
        return make_int4_value(0);
    };
    let first = sql__pg_catalog__float8mul__d3nd(
        sql__pg_catalog__float8mi__r1nu(make_float8_value(x), make_float8_value(previous_x)),
        make_float8_value(y),
    );
    if let Float8Value::Error(error) = first {
        return Int4Value::Error(error);
    };
    let second = sql__pg_catalog__float8mul__d3nd(
        sql__pg_catalog__float8mi__r1nu(make_float8_value(y), make_float8_value(previous_y)),
        make_float8_value(x),
    );
    let difference = sql__pg_catalog__float8mi__r1nu(first.clone(), second.clone());
    if let Float8Value::Error(error) = difference {
        return Int4Value::Error(error);
    };
    let known_difference = float8_semantic(difference.clone());
    if let Float8Value::Value(bits) = known_difference {
        let z = float8_number(bits);
        if geometric_coordinate_equal(z, 0.0f64) {
            return make_int4_value(2147483647);
        };
        if (direction < 0 && box_coordinate_relation(z, 0.0f64, 0))
            || (direction > 0 && box_coordinate_relation(z, 0.0f64, 2))
        {
            return make_int4_value(0);
        };
        return make_int4_value(2 * direction);
    };
    let mut local_flavor_187_4: i32 = unresolved_flavor; if let Float8Value::Unknown = known_difference { if local_flavor_187_4 < 1 { local_flavor_187_4 = 1; }; }; if let Float8Value::Unimplemented = known_difference { local_flavor_187_4 = 2; }; if let Float8Value::Unknown = difference { if local_flavor_187_4 < 1 { local_flavor_187_4 = 1; }; }; if let Float8Value::Unimplemented = difference { local_flavor_187_4 = 2; }; if let Float8Value::Unknown = second { if local_flavor_187_4 < 1 { local_flavor_187_4 = 1; }; }; if let Float8Value::Unimplemented = second { local_flavor_187_4 = 2; }; if let Float8Value::Unknown = first { if local_flavor_187_4 < 1 { local_flavor_187_4 = 1; }; }; if let Float8Value::Unimplemented = first { local_flavor_187_4 = 2; }; int4_unresolved(local_flavor_187_4)
}
fn closed_path_contains(point: PointPayload, path: &PathPayload) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    let first = sql__pg_catalog__point_sub__o53k(
        PointValue::Value(path.points[0]),
        PointValue::Value(point),
    );
    if let PointValue::Error(error) = first {
        return BoolValue::Error(error);
    };
    if let PointValue::Value(start) = first {
        let mut previous = start;
        let mut total: i32 = 0;
        let mut index: usize = 1;
        while index <= path.points.len() {
            let mut next = PointValue::Value(start);
            if index < path.points.len() {
                next = sql__pg_catalog__point_sub__o53k(
                    PointValue::Value(path.points[index]),
                    PointValue::Value(point),
                );
            };
            if let PointValue::Error(error) = next {
                return BoolValue::Error(error);
            };
            let mut advanced = false;
            if let PointValue::Value(current) = next {
                let cross = path_axis_crossing(
                    float8_number(current.x),
                    float8_number(current.y),
                    float8_number(previous.x),
                    float8_number(previous.y),
                );
                if let Int4Value::Error(error) = cross {
                    return BoolValue::Error(error);
                };
                let mut crossing_known = false;
                if let Int4Value::Value(count) = cross {
                    if count == 2147483647 {
                        return make_bool_value(true);
                    };
                    total = total + count;
                    crossing_known = true;
                };
                if crossing_known == false {
                    let mut local_flavor_233_20: i32 = unresolved_flavor; if let Int4Value::Unknown = cross { if local_flavor_233_20 < 1 { local_flavor_233_20 = 1; }; }; if let Int4Value::Unimplemented = cross { local_flavor_233_20 = 2; }; return bool_unresolved(local_flavor_233_20);
                };
                previous = current;
                advanced = true;
            };
            if advanced == false {
                return bool_unresolved(unresolved_flavor);
            };
            index += 1;
        }
        return make_bool_value(total != 0);
    };
    let mut local_flavor_245_4: i32 = unresolved_flavor; if let PointValue::Unknown = first { if local_flavor_245_4 < 1 { local_flavor_245_4 = 1; }; }; if let PointValue::Unimplemented = first { local_flavor_245_4 = 2; }; bool_unresolved(local_flavor_245_4)
}
pub fn sql__pg_catalog__on_ppath__8fo6(point: PointValue, input: PathValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let PointValue::Unknown = point { unresolved_flavor = 1; };
    if let PathValue::Unknown = input { unresolved_flavor = 1; };
    if let PointValue::Unimplemented = point { unresolved_flavor = 2; };
    if let PathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PointValue::Error(error) = point {
        return BoolValue::Error(error);
    };
    if let PathValue::Error(error) = input {
        return BoolValue::Error(error);
    };
    let mut condition_flavor_259_4: i32 = unresolved_flavor; if let PointValue::Unknown = point { if condition_flavor_259_4 < 1 { condition_flavor_259_4 = 1; }; }; if let PointValue::Unimplemented = point { condition_flavor_259_4 = 2; }; if point == PointValue::Unknown || point == PointValue::Unimplemented {
        return bool_unresolved(condition_flavor_259_4);
    };
    let mut condition_flavor_262_4: i32 = unresolved_flavor; if let PathValue::Unknown = input { if condition_flavor_262_4 < 1 { condition_flavor_262_4 = 1; }; }; if let PathValue::Unknown = input {
        return bool_unresolved(condition_flavor_262_4);
    }; let mut condition_flavor_264_7: i32 = unresolved_flavor; if let PathValue::Unimplemented = input { condition_flavor_264_7 = 2; }; if let PathValue::Unimplemented = input {
        return bool_unresolved(condition_flavor_264_7);
    };
    if point == PointValue::Null {
        return BoolValue::Null;
    };
    if let PathValue::Null = input {
        return BoolValue::Null;
    };
    if let PathValue::Value(path) = input {
        if path.points.len() == 0 {
            return bool_unresolved(unresolved_flavor);
        };
        if let PointValue::Value(position) = point {
            if path.closed {
                return closed_path_contains(position, &path);
            };
            let mut previous =
                sql__pg_catalog__point_distance__2haq(point.clone(), PointValue::Value(path.points[0]));
            if let Float8Value::Error(error) = previous {
                return BoolValue::Error(error);
            };
            let mut index: usize = 1;
            while index < path.points.len() {
                let next = sql__pg_catalog__point_distance__2haq(
                    point.clone(),
                    PointValue::Value(path.points[index]),
                );
                let sum = sql__pg_catalog__float8pl__g3ou(previous.clone(), next.clone());
                if let Float8Value::Error(error) = sum {
                    return BoolValue::Error(error);
                };
                let edge = sql__pg_catalog__point_distance__2haq(
                    PointValue::Value(path.points[index - 1]),
                    PointValue::Value(path.points[index]),
                );
                if let Float8Value::Error(error) = edge {
                    return BoolValue::Error(error);
                };
                let mut compared = false;
                let known_sum = float8_semantic(sum.clone());
                if let Float8Value::Value(a) = known_sum {
                    let known_edge = float8_semantic(edge.clone());
                    if let Float8Value::Value(b) = known_edge {
                        if geometric_coordinate_equal(float8_number(a), float8_number(b)) {
                            return make_bool_value(true);
                        };
                        compared = true;
                    };
                };
                if compared == false {
                    let mut local_flavor_315_20: i32 = unresolved_flavor; if let Float8Value::Unknown = known_sum { if local_flavor_315_20 < 1 { local_flavor_315_20 = 1; }; }; if let Float8Value::Unimplemented = known_sum { local_flavor_315_20 = 2; }; if let Float8Value::Unknown = edge { if local_flavor_315_20 < 1 { local_flavor_315_20 = 1; }; }; if let Float8Value::Unimplemented = edge { local_flavor_315_20 = 2; }; if let Float8Value::Unknown = sum { if local_flavor_315_20 < 1 { local_flavor_315_20 = 1; }; }; if let Float8Value::Unimplemented = sum { local_flavor_315_20 = 2; }; if let Float8Value::Unknown = next { if local_flavor_315_20 < 1 { local_flavor_315_20 = 1; }; }; if let Float8Value::Unimplemented = next { local_flavor_315_20 = 2; }; if let Float8Value::Unknown = previous { if local_flavor_315_20 < 1 { local_flavor_315_20 = 1; }; }; if let Float8Value::Unimplemented = previous { local_flavor_315_20 = 2; }; return bool_unresolved(local_flavor_315_20);
                };
                previous = next;
                index += 1;
            }
            return make_bool_value(false);
        };
    };
    bool_unresolved(unresolved_flavor)
}
pub fn sql__pg_catalog__path_contain_pt__ltus(input: PathValue, point: PointValue) -> BoolValue {
    if let PathValue::Error(error) = input {
        return BoolValue::Error(error);
    };
    if let PointValue::Error(error) = point {
        return BoolValue::Error(error);
    };
    // The SQL body is one strict call on the arguments, so a NULL decides beside an unknown.
    if let PathValue::Null = input {
        return BoolValue::Null;
    };
    if let PointValue::Null = point {
        return BoolValue::Null;
    };
    sql__pg_catalog__on_ppath__8fo6(point, input)
}

fn circle_from_center_radius(center: PointValue, radius: Float8Value) -> CircleValue {
    let mut unresolved_flavor: i32 = 0;
    if let PointValue::Unknown = center { unresolved_flavor = 1; };
    if let Float8Value::Unknown = radius { unresolved_flavor = 1; };
    if let Float8Value::UnspecifiedNan = radius { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let PointValue::Unimplemented = center { unresolved_flavor = 2; };
    if let Float8Value::Unimplemented = radius { unresolved_flavor = 2; };
    if let PointValue::Error(error) = center {
        return CircleValue::Error(error);
    };
    if let Float8Value::Error(error) = radius {
        return CircleValue::Error(error);
    };
    let mut condition_flavor_13_4: i32 = unresolved_flavor; if let PointValue::Unknown = center { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let PointValue::Unimplemented = center { condition_flavor_13_4 = 2; }; if let Float8Value::Unknown = radius { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let Float8Value::Unimplemented = radius { condition_flavor_13_4 = 2; }; if (center == PointValue::Unknown || center == PointValue::Unimplemented) || (radius == Float8Value::Unknown || radius == Float8Value::Unimplemented) {
        return circle_unresolved(condition_flavor_13_4);
    };
    if center == PointValue::Null || radius == Float8Value::Null {
        return CircleValue::Null;
    };
    let semantic = float8_semantic(radius.clone());
    if let PointValue::Value(point) = center {
        if let Float8Value::Value(bits) = semantic {
            return CircleValue::Value(CirclePayload {
                x: point.x,
                y: point.y,
                radius: bits,
                wire_known: point.wire_known && radius != Float8Value::UnspecifiedNan,
            });
        };
    };
    let mut local_flavor_30_4: i32 = unresolved_flavor; if let Float8Value::Unknown = semantic { if local_flavor_30_4 < 1 { local_flavor_30_4 = 1; }; }; if let Float8Value::Unimplemented = semantic { local_flavor_30_4 = 2; }; circle_unresolved(local_flavor_30_4)
}
fn circle_center_value(input: CircleValue) -> PointValue {
    let mut unresolved_flavor: i32 = 0;
    if let CircleValue::Unknown = input { unresolved_flavor = 1; };
    if let CircleValue::Unimplemented = input { unresolved_flavor = 2; };
    if let CircleValue::Error(error) = input {
        return PointValue::Error(error);
    };
    if input == CircleValue::Null {
        return PointValue::Null;
    };
    if let CircleValue::Value(value) = input {
        return PointValue::Value(PointPayload {
            x: value.x,
            y: value.y,
            wire_known: value.wire_known
                || (float8_number(value.x) == float8_number(value.x)
                    && float8_number(value.y) == float8_number(value.y)),
        });
    };
    point_unresolved(unresolved_flavor)
}
fn circle_radius_value(input: CircleValue) -> Float8Value {
    let mut unresolved_flavor: i32 = 0;
    if let CircleValue::Unknown = input { unresolved_flavor = 1; };
    if let CircleValue::Unimplemented = input { unresolved_flavor = 2; };
    if let CircleValue::Error(error) = input {
        return Float8Value::Error(error);
    };
    if input == CircleValue::Null {
        return Float8Value::Null;
    };
    if let CircleValue::Value(value) = input {
        let number = float8_number(value.radius);
        if value.wire_known == false && number != number {
            return Float8Value::UnspecifiedNan;
        };
        return make_float8_bits(value.radius);
    };
    float8_unresolved(unresolved_flavor)
}
fn circle_area_value(input: CircleValue) -> Float8Value {
    let radius = circle_radius_value(input);
    box_computed_scalar(sql__pg_catalog__float8mul__d3nd(
        sql__pg_catalog__float8mul__d3nd(radius.clone(), radius),
        make_float8_value(3.141592653589793f64),
    ))
}
fn circle_pair_status(left: CircleValue, right: CircleValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let CircleValue::Unknown = left { unresolved_flavor = 1; };
    if let CircleValue::Unknown = right { unresolved_flavor = 1; };
    if let CircleValue::Unimplemented = left { unresolved_flavor = 2; };
    if let CircleValue::Unimplemented = right { unresolved_flavor = 2; };
    if let CircleValue::Error(error) = left {
        return BoolValue::Error(error);
    };
    if let CircleValue::Error(error) = right {
        return BoolValue::Error(error);
    };
    let mut condition_flavor_91_4: i32 = unresolved_flavor; if let CircleValue::Unknown = left { if condition_flavor_91_4 < 1 { condition_flavor_91_4 = 1; }; }; if let CircleValue::Unimplemented = left { condition_flavor_91_4 = 2; }; if let CircleValue::Unknown = right { if condition_flavor_91_4 < 1 { condition_flavor_91_4 = 1; }; }; if let CircleValue::Unimplemented = right { condition_flavor_91_4 = 2; }; if (left == CircleValue::Unknown || left == CircleValue::Unimplemented) || (right == CircleValue::Unknown || right == CircleValue::Unimplemented) {
        return bool_unresolved(condition_flavor_91_4);
    };
    if left == CircleValue::Null || right == CircleValue::Null {
        return BoolValue::Null;
    };
    make_bool_value(true)
}
fn circle_area_relation(left: CircleValue, right: CircleValue, mode: i32) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let CircleValue::Unknown = left { unresolved_flavor = 1; };
    if let CircleValue::Unknown = right { unresolved_flavor = 1; };
    if let CircleValue::Unimplemented = left { unresolved_flavor = 2; };
    if let CircleValue::Unimplemented = right { unresolved_flavor = 2; };
    let status = circle_pair_status(left.clone(), right.clone());
    if status != BoolValue::Value(true) {
        return status;
    };
    let first = circle_area_value(left);
    if let Float8Value::Error(error) = first {
        return BoolValue::Error(error);
    };
    let second = circle_area_value(right);
    if let Float8Value::Error(error) = second {
        return BoolValue::Error(error);
    };
    let a = float8_semantic(first.clone());
    let b = float8_semantic(second.clone());
    if let Float8Value::Value(aa) = a {
        if let Float8Value::Value(bb) = b {
            let x = float8_number(aa);
            let y = float8_number(bb);
            if mode == 0 {
                return make_bool_value(geometric_coordinate_equal(x, y));
            };
            if mode == 1 {
                return make_bool_value(x + 0.000001f64 < y);
            };
            if mode == 2 {
                return make_bool_value(x > y + 0.000001f64);
            };
            if mode == 3 {
                return make_bool_value(x <= y + 0.000001f64);
            };
            if mode == 4 {
                return make_bool_value(x + 0.000001f64 >= y);
            };
            return make_bool_value(x != y && (x - y).abs() > 0.000001f64);
        };
    };
    let mut local_flavor_141_4: i32 = unresolved_flavor; if let Float8Value::Unknown = b { if local_flavor_141_4 < 1 { local_flavor_141_4 = 1; }; }; if let Float8Value::Unimplemented = b { local_flavor_141_4 = 2; }; if let Float8Value::Unknown = a { if local_flavor_141_4 < 1 { local_flavor_141_4 = 1; }; }; if let Float8Value::Unimplemented = a { local_flavor_141_4 = 2; }; if let Float8Value::Unknown = second { if local_flavor_141_4 < 1 { local_flavor_141_4 = 1; }; }; if let Float8Value::Unimplemented = second { local_flavor_141_4 = 2; }; if let Float8Value::Unknown = first { if local_flavor_141_4 < 1 { local_flavor_141_4 = 1; }; }; if let Float8Value::Unimplemented = first { local_flavor_141_4 = 2; }; if let BoolValue::Unknown = status { if local_flavor_141_4 < 1 { local_flavor_141_4 = 1; }; }; if let BoolValue::Unimplemented = status { local_flavor_141_4 = 2; }; bool_unresolved(local_flavor_141_4)
}
fn circle_same_value(left: CircleValue, right: CircleValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let CircleValue::Unknown = left { unresolved_flavor = 1; };
    if let CircleValue::Unknown = right { unresolved_flavor = 1; };
    if let CircleValue::Unimplemented = left { unresolved_flavor = 2; };
    if let CircleValue::Unimplemented = right { unresolved_flavor = 2; };
    let status = circle_pair_status(left.clone(), right.clone());
    if status != BoolValue::Value(true) {
        return status;
    };
    let a = float8_semantic(circle_radius_value(left.clone()));
    let b = float8_semantic(circle_radius_value(right.clone()));
    if let Float8Value::Value(aa) = a {
        if let Float8Value::Value(bb) = b {
            let x = float8_number(aa);
            let y = float8_number(bb);
            if (x != x && y != y) || geometric_coordinate_equal(x, y) {
                return sql__pg_catalog__point_eq__5be0(
                    circle_center_value(left),
                    circle_center_value(right),
                );
            };
            return make_bool_value(false);
        };
    };
    let mut local_flavor_168_4: i32 = unresolved_flavor; if let Float8Value::Unknown = b { if local_flavor_168_4 < 1 { local_flavor_168_4 = 1; }; }; if let Float8Value::Unimplemented = b { local_flavor_168_4 = 2; }; if let Float8Value::Unknown = a { if local_flavor_168_4 < 1 { local_flavor_168_4 = 1; }; }; if let Float8Value::Unimplemented = a { local_flavor_168_4 = 2; }; if let BoolValue::Unknown = status { if local_flavor_168_4 < 1 { local_flavor_168_4 = 1; }; }; if let BoolValue::Unimplemented = status { local_flavor_168_4 = 2; }; bool_unresolved(local_flavor_168_4)
}
fn circle_binary(input: CircleValue) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let CircleValue::Unknown = input { unresolved_flavor = 1; };
    if let CircleValue::Unimplemented = input { unresolved_flavor = 2; };
    if let CircleValue::Error(error) = input {
        return ByteaValue::Error(error);
    };
    if input == CircleValue::Null {
        return ByteaValue::Null;
    };
    if let CircleValue::Value(value) = input {
        if value.wire_known == false {
            return ByteaValue::Unspecified(24);
        };
        return sql__pg_catalog__byteacat__zitv(
            sql__pg_catalog__point_send__kuoa(circle_center_value(input.clone())),
            sql__pg_catalog__float8send__3bqt(circle_radius_value(input)),
        );
    };
    bytea_unresolved(unresolved_flavor)
}
fn circle_inscribed_box(input: CircleValue) -> BoxValue {
    let mut unresolved_flavor: i32 = 0;
    if let CircleValue::Unknown = input { unresolved_flavor = 1; };
    if let CircleValue::Unimplemented = input { unresolved_flavor = 2; };
    if let CircleValue::Error(error) = input {
        return BoxValue::Error(error);
    };
    if input == CircleValue::Null {
        return BoxValue::Null;
    };
    if let CircleValue::Value(_) = input {
        let center = circle_center_value(input.clone());
        if let PointValue::Value(point) = center {
            let delta = sql__pg_catalog__float8div__kumj(
                circle_radius_value(input),
                make_float8_value(1.4142135623730951f64),
            );
            let x = line_origin_coordinate(point, false);
            let y = line_origin_coordinate(point, true);
            return box_from_scalars(
                box_computed_scalar(sql__pg_catalog__float8pl__g3ou(x.clone(), delta.clone())),
                box_computed_scalar(sql__pg_catalog__float8pl__g3ou(y.clone(), delta.clone())),
                box_computed_scalar(sql__pg_catalog__float8mi__r1nu(x, delta.clone())),
                box_computed_scalar(sql__pg_catalog__float8mi__r1nu(y, delta)),
            );
        };
    };
    box_unresolved(unresolved_flavor)
}
fn circle_from_box(input: BoxValue) -> CircleValue {
    let center = box_midpoint(input.clone());
    let radius = sql__pg_catalog__point_distance__2haq(center.clone(), box_endpoint(input, false));
    circle_from_center_radius(center, radius)
}

pub fn sql__pg_catalog__circle_send__ff2a(input: CircleValue) -> ByteaValue {
    circle_binary(input)
}

pub fn sql__pg_catalog__area__73c3(input: CircleValue) -> Float8Value {
    circle_area_value(input)
}

pub fn sql__pg_catalog__box__pdgq(input: CircleValue) -> BoxValue {
    circle_inscribed_box(input)
}

pub fn sql__pg_catalog__center__rr17(input: CircleValue) -> PointValue {
    circle_center_value(input)
}

pub fn sql__pg_catalog__circle__7fah(input: BoxValue) -> CircleValue {
    circle_from_box(input)
}

pub fn sql__pg_catalog__circle__e6o0(center: PointValue, radius: Float8Value) -> CircleValue {
    circle_from_center_radius(center, radius)
}

pub fn sql__pg_catalog__circle_center__48y8(input: CircleValue) -> PointValue {
    circle_center_value(input)
}

pub fn sql__pg_catalog__circle_eq__wkhc(left: CircleValue, right: CircleValue) -> BoolValue {
    circle_area_relation(left, right, 0)
}

pub fn sql__pg_catalog__circle_ge__66rr(left: CircleValue, right: CircleValue) -> BoolValue {
    circle_area_relation(left, right, 4)
}

pub fn sql__pg_catalog__circle_gt__p2vj(left: CircleValue, right: CircleValue) -> BoolValue {
    circle_area_relation(left, right, 2)
}

pub fn sql__pg_catalog__circle_le__1z8z(left: CircleValue, right: CircleValue) -> BoolValue {
    circle_area_relation(left, right, 3)
}

pub fn sql__pg_catalog__circle_lt__kxb1(left: CircleValue, right: CircleValue) -> BoolValue {
    circle_area_relation(left, right, 1)
}

pub fn sql__pg_catalog__circle_ne__ofb9(left: CircleValue, right: CircleValue) -> BoolValue {
    circle_area_relation(left, right, 5)
}

pub fn sql__pg_catalog__circle_same__1h7o(left: CircleValue, right: CircleValue) -> BoolValue {
    circle_same_value(left, right)
}

pub fn sql__pg_catalog__diameter__e50j(input: CircleValue) -> Float8Value {
    box_computed_scalar(sql__pg_catalog__float8mul__d3nd(
        circle_radius_value(input),
        make_float8_value(2.0f64),
    ))
}

pub fn sql__pg_catalog__point__89o1(input: CircleValue) -> PointValue {
    circle_center_value(input)
}

pub fn sql__pg_catalog__radius__0qp3(input: CircleValue) -> Float8Value {
    circle_radius_value(input)
}

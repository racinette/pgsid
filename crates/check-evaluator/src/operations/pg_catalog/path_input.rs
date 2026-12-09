fn path_parse_named(value: &str, type_name: &str) -> PathValue {
    let unresolved_flavor: i32 = 0;
    let chars: Vec<char> = value.chars().collect();
    let source = GeometryInputText { chars: chars };
    let mut commas: i32 = 0;
    let mut last_paren: usize = 0;
    let mut scan: usize = 0;
    while scan < source.chars.len() {
        if source.chars[scan] == ',' {
            commas = commas + 1;
        };
        if source.chars[scan] == '(' {
            last_paren = scan;
        };
        scan += 1;
    }
    if commas % 2 == 0 {
        return PathValue::Error(sql_error_invalid_input(type_name, value));
    };
    let count = (commas + 1) / 2;
    let mut index = geometry_input_space(&source, 0);
    let mut outer = false;
    if index < source.chars.len() && source.chars[index] == '(' && last_paren == index {
        outer = true;
        index = geometry_input_space(&source, index + 1);
    };
    let mut open = false;
    let mut depth = 0;
    if index < source.chars.len() && source.chars[index] == '[' {
        open = true;
        depth = 1;
        index += 1;
    } else if index < source.chars.len() && source.chars[index] == '(' {
        let next = geometry_input_space(&source, index + 1);
        if next < source.chars.len() && source.chars[next] == '(' {
            depth = 1;
            index = next;
        } else if last_paren == index {
            depth = 1;
            index = next;
        };
    };
    let mut points: Vec<PointPayload> = Vec::new();
    let mut number: i32 = 0;
    while number < count {
        let parsed = geometry_read_point(&source, index, type_name, value);
        let point = parsed.value;
        if let PointValue::Error(error) = point {
            return PathValue::Error(error);
        };
        let mut condition_flavor_54_8: i32 = unresolved_flavor; if let PointValue::Unknown = point { if condition_flavor_54_8 < 1 { condition_flavor_54_8 = 1; }; }; if let PointValue::Unimplemented = point { condition_flavor_54_8 = 2; }; if point == PointValue::Unknown || point == PointValue::Unimplemented {
            return path_unresolved(condition_flavor_54_8);
        };
        if let PointValue::Value(payload) = point {
            points.push(payload);
        };
        index = parsed.end;
        if index < source.chars.len() && source.chars[index] == ',' {
            index += 1;
        };
        number = number + 1;
    }
    if depth == 1 {
        if index >= source.chars.len()
            || (source.chars[index] != ')' && (open == false || source.chars[index] != ']'))
        {
            return PathValue::Error(sql_error_invalid_input(type_name, value));
        };
        index = geometry_input_space(&source, index + 1);
    };
    if outer {
        if index >= source.chars.len() || source.chars[index] != ')' {
            return PathValue::Error(sql_error_invalid_input(type_name, value));
        };
        index = geometry_input_space(&source, index + 1);
    };
    if index != source.chars.len() {
        return PathValue::Error(sql_error_invalid_input(type_name, value));
    };
    make_path_value(PathPayload {
        closed: open == false,
        points: points,
    })
}
fn path_parse(value: &str) -> PathValue {
    path_parse_named(value, "path")
}
pub fn path_from_text(input: TextValue) -> PathValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return PathValue::Error(error);
    };
    if input == TextValue::Null {
        return PathValue::Null;
    };
    if let TextValue::Value(value) = input {
        return path_parse(value.as_str());
    };
    path_unresolved(unresolved_flavor)
}

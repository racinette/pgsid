pub fn box_from_text(input: TextValue) -> BoxValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return BoxValue::Error(error);
    };
    if input == TextValue::Null {
        return BoxValue::Null;
    };
    if let TextValue::Value(value) = input {
        let chars: Vec<char> = value.chars().collect();
        let source = GeometryInputText { chars };
        let index = geometry_input_space(&source, 0);
        if index < source.chars.len() && source.chars[index] == '[' {
            return BoxValue::Error(sql_error_invalid_input("box", value.as_str()));
        };
        let pair = geometry_read_pair(&source, index, "box", value.as_str());
        return box_from_points(pair.first, pair.second, true);
    };
    box_unresolved(unresolved_flavor)
}

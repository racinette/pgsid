const JSONB_BUILD_PARAMETER: u32 = 3452619;

fn jsonb_build_key(input: JsonbInput, argument_index: i32) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbInput::Unknown = input { unresolved_flavor = 1; };
    if let JsonbInput::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbInput::Error(error) = input {
        return TextValue::Error(error);
    };
    if let JsonbInput::ScalarUnknown(_) = input {
        return text_unresolved(1);
    };
    let mut condition_flavor_13_4: i32 = unresolved_flavor; if let JsonbInput::Unknown = input { if condition_flavor_13_4 < 1 { condition_flavor_13_4 = 1; }; }; if let JsonbInput::Unknown = input {
        return text_unresolved(condition_flavor_13_4);
    }; let mut condition_flavor_15_7: i32 = unresolved_flavor; if let JsonbInput::Unimplemented = input { condition_flavor_15_7 = 2; }; if let JsonbInput::Unimplemented = input {
        return text_unresolved(condition_flavor_15_7);
    };
    if let JsonbInput::Boolean(value) = input {
        if value {
            return TextValue::Value("true".to_owned());
        };
        return TextValue::Value("false".to_owned());
    };
    if let JsonbInput::Number(value) = input {
        return TextValue::Value(value);
    };
    if let JsonbInput::Text(value) = input {
        return TextValue::Value(value);
    };
    if let JsonbInput::Null = input {
        return TextValue::Error(sql_error_with_i64(
            JSONB_BUILD_PARAMETER,
            "argument ",
            argument_index as i64,
            ": key must not be null",
        ));
    };
    TextValue::Error(make_sql_error_message(
        JSONB_BUILD_PARAMETER,
        "key value must be scalar, not array, composite, or json",
    ))
}

fn jsonb_build_node(node: JsonbNode, next: usize, key_start: usize, key_end: usize) -> JsonbNode {
    JsonbNode {
        kind: node.kind,
        child: node.child,
        next: next,
        key_start: key_start,
        key_end: key_end,
        text_start: node.text_start,
        text_end: node.text_end,
    }
}

fn jsonb_build(input: JsonbArguments, object: bool) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbArguments::Unknown = input { unresolved_flavor = 1; };
    if let JsonbArguments::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbArguments::Error(error) = input {
        return JsonbValue::Error(error);
    };
    if let JsonbArguments::Null = input {
        return JsonbValue::Null;
    };
    if let JsonbArguments::Values(batch) = input {
        let mut index: usize = 0;
        let mut odd = false;
        let mut partial = false;
        while index < batch.values.len() {
            let argument = batch.values[index].clone();
            if let JsonbInput::Error(error) = argument {
                return JsonbValue::Error(error);
            };
            if let JsonbInput::ScalarUnknown(_) = argument {
                partial = true;
            };
            if let JsonbInput::JsonbNonNull(_maximum) = argument {
                partial = true;
            };
            odd = odd == false;
            index += 1;
        }
        if object && odd {
            return JsonbValue::Error(make_sql_error_message(
                JSONB_BUILD_PARAMETER,
                "argument list must have even number of elements",
            ));
        };
        let mut kind: i32 = 5;
        if object {
            kind = 6;
        };
        let mut characters: Vec<char> = Vec::new();
        let mut nodes: Vec<JsonbNode> = Vec::new();
        nodes.push(JsonbNode {
            kind: -1,
            child: 0,
            next: 0,
            key_start: 0,
            key_end: 0,
            text_start: 0,
            text_end: 0,
        });
        nodes.push(JsonbNode {
            kind: kind,
            child: 0,
            next: 0,
            key_start: 0,
            key_end: 0,
            text_start: 0,
            text_end: 0,
        });
        let mut complete = true;
        let mut maximum = 4i64;
        let mut first: usize = 0;
        let mut tail: usize = 0;
        index = 0;
        while index < batch.values.len() {
            if partial {
                maximum = jsonb_partial_add(maximum, 16i64);
            };
            let key_start = characters.len();
            if object {
                let key = jsonb_build_key(batch.values[index].clone(), (index as i32) + 1);
                if let TextValue::Error(error) = key {
                    return JsonbValue::Error(error);
                };
                let mut condition_flavor_115_16: i32 = unresolved_flavor; if let TextValue::Unknown = key { if condition_flavor_115_16 < 1 { condition_flavor_115_16 = 1; }; }; if let TextValue::Unimplemented = key { condition_flavor_115_16 = 2; }; if (key == TextValue::Unknown || key == TextValue::Unimplemented) || key == TextValue::NonNull {
                    return jsonb_unresolved(condition_flavor_115_16);
                };
                if let TextValue::Value(text) = key {
                    let key_characters: Vec<char> = text.chars().collect();
                    let mut position: usize = 0;
                    while position < key_characters.len() {
                        characters.push(key_characters[position]);
                        if partial {
                            maximum = jsonb_partial_add(maximum, 6i64);
                        };
                        position += 1;
                    }
                };
                index += 1;
            };
            let key_end = characters.len();
            let input = batch.values[index].clone();
            let mut scalar_unknown = false;
            let mut flags = "1111111".to_owned();
            let scalar_input = input.clone();
            if let JsonbInput::ScalarUnknown(mask) = scalar_input {
                scalar_unknown = true;
                flags = mask;
            };
            let mut converted = jsonb_partial_value(jsonb_partial_scalar_bound());
            if scalar_unknown == false {
                converted = sql__pg_catalog__to_jsonb__9y7o(input);
            };
            // A partial value keeps its place in the tree as its own shape or as a hole, so keys,
            // positions and possible kinds survive; its bound already covers that subtree.
            let mut spliced = false;
            let partial_value = converted.clone();
            if let JsonbValue::NonNull(bound) = partial_value {
                complete = false;
                spliced = true;
                maximum = jsonb_partial_add(maximum, bound.maximum);
                if jsonb_has_shape(&bound) {
                    converted = JsonbValue::Value(bound.shape);
                } else {
                    if scalar_unknown == false {
                        flags = jsonb_kind_flags(bound.kind);
                    };
                    converted = JsonbValue::Value(jsonb_hole_payload(flags.as_str()));
                };
            };
            if let JsonbValue::Null = converted {
                converted = make_jsonb_value("null");
            };
            if let JsonbValue::Error(error) = converted {
                return JsonbValue::Error(error);
            };
            let mut condition_flavor_167_12: i32 = unresolved_flavor; if let JsonbValue::Unknown = converted { if condition_flavor_167_12 < 1 { condition_flavor_167_12 = 1; }; }; if let JsonbValue::Unknown = converted {
                return jsonb_unresolved(condition_flavor_167_12);
            }; let mut condition_flavor_169_15: i32 = unresolved_flavor; if let JsonbValue::Unimplemented = converted { condition_flavor_169_15 = 2; }; if let JsonbValue::Unimplemented = converted {
                return jsonb_unresolved(condition_flavor_169_15);
            };
            if let JsonbValue::Value(value) = converted {
                if partial && spliced == false {
                    let bound = jsonb_partial_bound(&value);
                    maximum = jsonb_partial_add(maximum, bound);
                };
                let text_shift = characters.len();
                let node_shift = nodes.len() - 1;
                let root = node_shift + value.root;
                let mut position: usize = 0;
                while position < value.characters.len() {
                    characters.push(value.characters[position]);
                    position += 1;
                }
                position = 1;
                while position < value.nodes.len() {
                    let node = value.nodes[position];
                    let mut child: usize = 0;
                    let mut next: usize = 0;
                    if node.child > 0 {
                        child = node_shift + node.child;
                    };
                    if node.next > 0 {
                        next = node_shift + node.next;
                    };
                    nodes.push(JsonbNode {
                        kind: node.kind,
                        child: child,
                        next: next,
                        key_start: text_shift + node.key_start,
                        key_end: text_shift + node.key_end,
                        text_start: text_shift + node.text_start,
                        text_end: text_shift + node.text_end,
                    });
                    position += 1;
                }
                nodes[root] = jsonb_build_node(nodes[root], 0, key_start, key_end);
                if tail == 0 {
                    first = root;
                } else {
                    let previous = nodes[tail];
                    nodes[tail] =
                        jsonb_build_node(previous, root, previous.key_start, previous.key_end);
                };
                tail = root;
            };
            index += 1;
        }
        nodes[1] = JsonbNode {
            kind: kind,
            child: first,
            next: 0,
            key_start: 0,
            key_end: 0,
            text_start: 0,
            text_end: 0,
        };
        if complete == false {
            let shape = jsonb_normalize_shape(JsonbPayload {
                characters: characters,
                nodes: nodes,
                root: 1,
            });
            return jsonb_partial_tree(maximum, shape);
        };
        return jsonb_rebuild(
            JsonbValue::Value(JsonbPayload {
                characters: characters,
                nodes: nodes,
                root: 1,
            }),
            true,
        );
    };
    jsonb_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__jsonb_build_array__gfm5(input: JsonbArguments) -> JsonbValue {
    jsonb_build(input, false)
}

pub fn sql__pg_catalog__jsonb_build_array__o9ke() -> JsonbValue {
    make_jsonb_value("[]")
}

pub fn sql__pg_catalog__jsonb_build_object__8qt7(input: JsonbArguments) -> JsonbValue {
    jsonb_build(input, true)
}

pub fn sql__pg_catalog__jsonb_build_object__a8ms() -> JsonbValue {
    make_jsonb_value("{}")
}

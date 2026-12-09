const JSONB_PATH_RANK: u32 = 3452630;
const JSONB_PATH_NULL: u32 = 3452548;
const JSONB_PATH_INDEX: u32 = 3484946;
const JSONB_PATH_PARAMETER: u32 = 3452619;

fn jsonb_bulk_key_matches(
    input: &JsonbPayload,
    node: JsonbNode,
    keys: &ArrayPayload,
    object: bool,
) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    if object == false && node.kind != 4 {
        return make_bool_value(false);
    };
    let mut begin = node.text_start;
    let mut end = node.text_end;
    if object {
        begin = node.key_start;
        end = node.key_end;
    };
    let mut uncertain = false;
    let mut key_flavor: i32 = unresolved_flavor;
    let mut index: usize = 0;
    while index < keys.elements.len() {
        let key = array_element_to_text(keys.elements[index].clone());
        if let TextValue::Error(error) = key {
            return BoolValue::Error(error);
        };
        if key == TextValue::Unknown || key == TextValue::NonNull { if key_flavor < 1 { key_flavor = 1; }; };
        if key == TextValue::Unimplemented { key_flavor = 2; };
        if (key == TextValue::Unknown || key == TextValue::Unimplemented) || key == TextValue::NonNull {
            uncertain = true;
        };
        if let TextValue::Value(text) = key {
            let characters = JsonbExtractKey {
                characters: text.chars().collect(),
            };
            if jsonb_extract_matches(input, begin, end, &characters) {
                return make_bool_value(true);
            };
        };
        index += 1;
    }
    if uncertain {
        return bool_unresolved(key_flavor);
    };
    make_bool_value(false)
}

pub fn sql__pg_catalog__jsonb_delete__11uh(input: JsonbValue, keys: ArrayValue) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unknown = keys { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Unimplemented = keys { unresolved_flavor = 2; };
    if let JsonbValue::Error(error) = input {
        return JsonbValue::Error(error);
    };
    if let ArrayValue::Error(error) = keys {
        return JsonbValue::Error(error);
    };
    if let JsonbValue::Null = input {
        return JsonbValue::Null;
    };
    if let ArrayValue::Null = keys {
        return JsonbValue::Null;
    };
    if let JsonbValue::NonNull(facts) = input {
        if let ArrayValue::Value(queries) = keys {
            if queries.element_type != "pg_catalog.text" || queries.element_kind != 8 {
                return jsonb_unresolved(unresolved_flavor);
            };
            if queries.dimensions.len() > 1 {
                return JsonbValue::Error(make_sql_error_message(JSONB_PATH_RANK, "wrong number of array subscripts"));
            };
            if facts.kind >= 0 && facts.kind < 5 {
                return JsonbValue::Error(make_sql_error_message(JSONB_PATH_PARAMETER, "cannot delete from scalar"));
            };
            if facts.kind == 5 || facts.kind == 6 {
                let mut removes = false;
                let mut position: usize = 0;
                while position < queries.elements.len() {
                    let key = queries.elements[position].clone();
                    if let ArrayElement::Error(error) = key {
                        return JsonbValue::Error(error);
                    };
                    let mut is_null = false;
                    if let ArrayElement::Null = key {
                        is_null = true;
                    };
                    if is_null == false {
                        removes = true;
                    };
                    position += 1;
                }
                if jsonb_has_shape(&facts) {
                    let mut current = JsonbValue::NonNull(facts.clone());
                    position = 0;
                    while position < queries.elements.len() {
                        let key = queries.elements[position].clone();
                        let mut is_null = false;
                        if let ArrayElement::Null = key {
                            is_null = true;
                        };
                        if is_null == false {
                            // A key that is not known removes an unknown member.
                            let text = array_element_to_text(key);
                            let mut known = false;
                            if let TextValue::Value(_) = text {
                                known = true;
                            };
                            if known == false {
                                return jsonb_partial_shape(facts.maximum, facts.kind, -1);
                            };
                            current = sql__pg_catalog__jsonb_delete__cow2(current, text);
                        };
                        position += 1;
                    }
                    return current;
                };
                let mut length = facts.length;
                if removes {
                    length = -1;
                };
                return jsonb_partial_shape(facts.maximum, facts.kind, length);
            };
        };
        return jsonb_unresolved(unresolved_flavor);
    };
    if let JsonbValue::Value(value) = input {
        if let ArrayValue::Value(queries) = keys {
            if queries.element_type != "pg_catalog.text" || queries.element_kind != 8 {
                return jsonb_unresolved(unresolved_flavor);
            };
            if queries.dimensions.len() > 1 {
                return JsonbValue::Error(make_sql_error_message(JSONB_PATH_RANK, "wrong number of array subscripts"));
            };
            let root = value.nodes[value.root];
            if root.kind < 5 {
                return JsonbValue::Error(make_sql_error_message(JSONB_PATH_PARAMETER, "cannot delete from scalar"));
            };
            let mut kept: Vec<usize> = Vec::new();
            let mut changed = false;
            let mut child = root.child;
            while child > 0 {
                let node = value.nodes[child];
                let matched = jsonb_bulk_key_matches(&value, node, &queries, root.kind == 6);
                if let BoolValue::Error(error) = matched {
                    return JsonbValue::Error(error);
                };
                let mut condition_flavor_149_16: i32 = unresolved_flavor; if let BoolValue::Unknown = matched { if condition_flavor_149_16 < 1 { condition_flavor_149_16 = 1; }; }; if let BoolValue::Unimplemented = matched { condition_flavor_149_16 = 2; }; if matched == BoolValue::Unknown || matched == BoolValue::Unimplemented {
                    return jsonb_unresolved(condition_flavor_149_16);
                };
                if matched == make_bool_value(true) {
                    changed = true;
                } else {
                    kept.push(child);
                };
                child = node.next;
            }
            if changed == false {
                return JsonbValue::Value(value);
            };
            let mut nodes = value.nodes;
            let mut first: usize = 0;
            let mut index: usize = 0;
            while index < kept.len() {
                if index == 0 {
                    first = kept[index];
                };
                let mut next: usize = 0;
                if index + 1 < kept.len() {
                    next = kept[index + 1];
                };
                nodes[kept[index]] = jsonb_edit_link(nodes[kept[index]], next);
                index += 1;
            }
            nodes[value.root] = jsonb_path_child(root, first);
            return jsonb_rebuild(
                JsonbValue::Value(JsonbPayload {
                    characters: value.characters,
                    nodes: nodes,
                    root: value.root,
                }),
                true,
            );
        };
    };
    jsonb_unresolved(unresolved_flavor)
}

fn jsonb_path_child(node: JsonbNode, child: usize) -> JsonbNode {
    JsonbNode {
        kind: node.kind,
        child: child,
        next: node.next,
        key_start: node.key_start,
        key_end: node.key_end,
        text_start: node.text_start,
        text_end: node.text_end,
    }
}

fn jsonb_path_partial_growth(
    original: JsonbKnowledge,
    replacement: JsonbValue,
    key: &str,
    length: i32,
) -> JsonbValue {
    let added = jsonb_root_facts(replacement, true);
    let mut maximum = jsonb_partial_add(original.maximum, added.maximum);
    // New entries, alignment and an object key can exceed the replaced subtree.
    maximum = jsonb_partial_add(maximum, 32i64);
    if original.kind == 6 {
        let characters: Vec<char> = key.chars().collect();
        let mut index: usize = 0;
        while index < characters.len() {
            maximum = jsonb_partial_add(maximum, 6i64);
            index += 1;
        }
    };
    jsonb_partial_shape(maximum, original.kind, length)
}

fn jsonb_path_edit_partial(
    facts: JsonbKnowledge,
    path: ArrayPayload,
    replacement: JsonbValue,
    mode: i32,
) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = replacement { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = replacement { unresolved_flavor = 2; };
    if path.element_type != "pg_catalog.text" || path.element_kind != 8 {
        return jsonb_unresolved(unresolved_flavor);
    };
    if path.dimensions.len() > 1 {
        return JsonbValue::Error(make_sql_error_message(JSONB_PATH_RANK, "wrong number of array subscripts"));
    };
    if facts.kind < 0 {
        return jsonb_unresolved(unresolved_flavor);
    };
    if facts.kind < 5 {
        if mode == 0 {
            return JsonbValue::Error(make_sql_error_message(JSONB_PATH_PARAMETER, "cannot delete path in scalar"));
        };
        return JsonbValue::Error(make_sql_error_message(JSONB_PATH_PARAMETER, "cannot set path in scalar"));
    };
    if (facts.length == 0 && mode < 2) || path.elements.len() == 0 {
        return JsonbValue::NonNull(facts);
    };
    let first = path.elements[0].clone();
    if let ArrayElement::Null = first {
        return JsonbValue::Error(make_sql_error_message(JSONB_PATH_NULL, "path element at position 1 is null"));
    };
    let converted = array_element_to_text(first);
    if let TextValue::Error(error) = converted {
        return JsonbValue::Error(error);
    };
    if converted == TextValue::NonNull && facts.kind == 6 && path.elements.len() == 1 && mode == 0 {
        return jsonb_partial_shape(facts.maximum, 6, -1);
    };
    if let TextValue::Value(key) = converted {
        let last = path.elements.len() == 1;
        if facts.kind == 6 {
            if last && mode == 0 {
                return jsonb_partial_shape(facts.maximum, 6, -1);
            };
            if last && mode < 3 {
                return jsonb_path_partial_growth(facts, replacement, key.as_str(), -1);
            };
            return jsonb_unresolved(unresolved_flavor);
        };
        let parsed = json_array_path_index(key.as_str());
        if let Int4Value::Value(number) = parsed {
            let mut length = facts.length;
            let mut outside = false;
            if length >= 0 {
                let mut index = number as i64;
                if index < 0i64 {
                    index = index + length as i64;
                };
                outside = index < 0i64 || index >= length as i64;
                if outside && (last == false || mode < 2) {
                    return JsonbValue::NonNull(facts);
                };
            };
            if last == false {
                if length >= 0 && outside == false {
                    let second = path.elements[1].clone();
                    if let ArrayElement::Null = second {
                        return JsonbValue::Error(make_sql_error_message(JSONB_PATH_NULL, "path element at position 2 is null"));
                    };
                };
                return jsonb_unresolved(unresolved_flavor);
            };
            if mode == 0 {
                return sql__pg_catalog__jsonb_delete__btgy(
                    JsonbValue::NonNull(facts),
                    make_int4_value(number),
                );
            };
            if mode < 3 && outside == false && length == 1 {
                let initial = make_jsonb_arguments();
                let element = jsonb_input_from_jsonb(replacement);
                let batch = append_jsonb_argument(initial, element);
                return sql__pg_catalog__jsonb_build_array__gfm5(batch);
            };
            if length >= 0 && (outside || mode >= 3) {
                if length == 2147483647 {
                    return jsonb_unresolved(unresolved_flavor);
                };
                length = length + 1;
            };
            return jsonb_path_partial_growth(facts, replacement, "", length);
        };
        return JsonbValue::Error(sql_error_with_text(
            JSONB_PATH_INDEX,
            "path element at position 1 is not an integer: \"",
            key.as_str(),
            "\"",
        ));
    };
    jsonb_unresolved(unresolved_flavor)
}

// A partial replacement is spliced as its own shape or a hole, and a partial input stays a
// shape; either way the result keeps a bound and is exact again once no hole remains.
fn jsonb_path_splice(
    input: JsonbPayload,
    replacement: JsonbValue,
    parent: usize,
    previous: usize,
    next: usize,
    key: &str,
    remove: bool,
    partial: bool,
    maximum: i64,
) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = replacement { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = replacement { unresolved_flavor = 2; };
    let mut shaped = partial;
    let mut bound = maximum;
    let mut addition = replacement.clone();
    if remove == false && partial {
        let exact = replacement.clone();
        if let JsonbValue::Value(value) = exact {
            let grown = jsonb_partial_add(maximum, jsonb_partial_bound(&value));
            let key_characters: Vec<char> = key.chars().collect();
            let key_length = key_characters.len() as i32;
            let keyed = jsonb_partial_add(grown, 6i64 * (key_length as i64));
            bound = jsonb_partial_add(keyed, 32i64);
        };
    };
    if remove == false {
        let partial_replacement = replacement.clone();
        if let JsonbValue::NonNull(replacement_facts) = partial_replacement {
            let root = input.nodes[input.root];
            let mut length: i32 = -1;
            if root.kind == 5 {
                length = jsonb_relation_count(&input, root) as i32;
                if parent == input.root {
                    let mut replaced = input.nodes[parent].child;
                    if previous > 0 {
                        replaced = input.nodes[previous].next;
                    };
                    if replaced == next {
                        length = length + 1;
                    };
                };
            };
            let mut measured = maximum;
            if partial == false {
                measured = jsonb_partial_bound(&input);
            };
            let facts = JsonbKnowledge {
                maximum: measured,
                kind: root.kind,
                length: length,
                shape: jsonb_empty_shape(),
            };
            // A nested object key also contributes when the root is an array.
            let bound_facts = JsonbKnowledge {
                maximum: facts.maximum,
                kind: input.nodes[parent].kind,
                length: length,
                shape: jsonb_empty_shape(),
            };
            let admitted = jsonb_path_partial_growth(bound_facts, replacement, key, length);
            let mut grown = false;
            let admitted_value = admitted.clone();
            if let JsonbValue::NonNull(bounds) = admitted_value {
                grown = true;
                bound = bounds.maximum;
            };
            if grown == false {
                return admitted;
            };
            shaped = true;
            if jsonb_has_shape(&replacement_facts) {
                addition = JsonbValue::Value(replacement_facts.shape);
            } else {
                let flags = jsonb_kind_flags(replacement_facts.kind);
                addition = JsonbValue::Value(jsonb_hole_payload(flags.as_str()));
            };
        };
    };
    let mut characters = input.characters;
    let mut nodes = input.nodes;
    let mut inserted = next;
    if remove == false {
        let mut ready = false;
        if let JsonbValue::Value(value) = addition {
            ready = true;
            let key_start = characters.len();
            if nodes[parent].kind == 6 {
                let keys: Vec<char> = key.chars().collect();
                let mut index: usize = 0;
                while index < keys.len() {
                    characters.push(keys[index]);
                    index += 1;
                }
            };
            let key_end = characters.len();
            let text_shift = characters.len();
            let node_shift = nodes.len() - 1;
            inserted = node_shift + value.root;
            let mut position: usize = 0;
            while position < value.characters.len() {
                characters.push(value.characters[position]);
                position += 1;
            }
            position = 1;
            while position < value.nodes.len() {
                let node = value.nodes[position];
                let mut child: usize = 0;
                let mut sibling: usize = 0;
                if node.child > 0 {
                    child = node_shift + node.child;
                };
                if node.next > 0 {
                    sibling = node_shift + node.next;
                };
                nodes.push(JsonbNode {
                    kind: node.kind,
                    child: child,
                    next: sibling,
                    key_start: text_shift + node.key_start,
                    key_end: text_shift + node.key_end,
                    text_start: text_shift + node.text_start,
                    text_end: text_shift + node.text_end,
                });
                position += 1;
            }
            nodes[inserted] = jsonb_build_node(nodes[inserted], next, key_start, key_end);
        };
        if ready == false {
            return jsonb_unresolved(unresolved_flavor);
        };
    };
    if previous == 0 {
        nodes[parent] = jsonb_path_child(nodes[parent], inserted);
    } else {
        nodes[previous] = jsonb_edit_link(nodes[previous], inserted);
    };
    let edited = JsonbPayload {
        characters: characters,
        nodes: nodes,
        root: input.root,
    };
    if shaped {
        return jsonb_shape_value(bound, edited);
    };
    jsonb_rebuild(JsonbValue::Value(edited), true)
}

fn jsonb_path_same(input: JsonbPayload, partial: bool, maximum: i64) -> JsonbValue {
    if partial {
        return jsonb_partial_tree(maximum, input);
    };
    JsonbValue::Value(input)
}

// Also edits a shape (partial true): keys and positions are exact there, a step through a hole
// that may be a container returns Unknown so the caller falls back to root facts.
fn jsonb_path_edit_known(
    input: JsonbPayload,
    path: ArrayPayload,
    replacement: JsonbValue,
    mode: i32,
    partial: bool,
    maximum: i64,
) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = replacement { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = replacement { unresolved_flavor = 2; };
    if path.element_type != "pg_catalog.text" || path.element_kind != 8 {
        return jsonb_unresolved(unresolved_flavor);
    };
    if path.dimensions.len() > 1 {
        return JsonbValue::Error(make_sql_error_message(JSONB_PATH_RANK, "wrong number of array subscripts"));
    };
    let root = input.nodes[input.root];
    if root.kind < 5 {
        if mode == 0 {
            return JsonbValue::Error(make_sql_error_message(JSONB_PATH_PARAMETER, "cannot delete path in scalar"));
        };
        return JsonbValue::Error(make_sql_error_message(JSONB_PATH_PARAMETER, "cannot set path in scalar"));
    };
    if (root.child == 0 && mode < 2) || path.elements.len() == 0 {
        return jsonb_path_same(input, partial, maximum);
    };
    let mut parent = input.root;
    let mut position: usize = 0;
    while position < path.elements.len() {
        let element = path.elements[position].clone();
        if let ArrayElement::Null = element {
            return JsonbValue::Error(sql_error_with_i64(
                JSONB_PATH_NULL,
                "path element at position ",
                ((position as i32) as i64) + 1i64,
                " is null",
            ));
        };
        let converted = array_element_to_text(element);
        if partial && converted == TextValue::NonNull {
            return jsonb_unresolved(unresolved_flavor);
        };
        if converted == TextValue::NonNull {
            let node = input.nodes[parent];
            if node.kind < 5 {
                return jsonb_path_same(input, partial, maximum);
            };
            if node.kind == 6 && position + 1 == path.elements.len() && mode == 0 {
                let root_changed = parent == input.root;
                let facts = jsonb_root_facts(JsonbValue::Value(input), true);
                let mut length = facts.length;
                if root_changed {
                    length = -1;
                };
                return jsonb_partial_shape(facts.maximum, facts.kind, length);
            };
        };
        let mut key_flavor: i32 = unresolved_flavor;
        if (converted == TextValue::Unknown || converted == TextValue::NonNull) && key_flavor < 1 { key_flavor = 1; };
        if converted == TextValue::Unimplemented { key_flavor = 2; };
        let mut ready = false;
        if let TextValue::Value(key) = converted {
            ready = true;
            let node = input.nodes[parent];
            if node.kind == 7 {
                if jsonb_hole_allows(&input, parent, 5) || jsonb_hole_allows(&input, parent, 6) {
                    return jsonb_unresolved(unresolved_flavor);
                };
                return jsonb_path_same(input, partial, maximum);
            };
            if node.kind < 5 {
                return jsonb_path_same(input, partial, maximum);
            };
            let mut selected: usize = 0;
            let mut previous: usize = 0;
            let mut next: usize = 0;
            let last = position + 1 == path.elements.len();
            if node.kind == 6 {
                let characters = JsonbExtractKey {
                    characters: key.chars().collect(),
                };
                let mut child = node.child;
                while child > 0 {
                    let field = input.nodes[child];
                    if jsonb_extract_matches(&input, field.key_start, field.key_end, &characters) {
                        selected = child;
                        next = field.next;
                        break;
                    };
                    previous = child;
                    child = field.next;
                }
                if selected > 0 && last && mode >= 3 {
                    return JsonbValue::Error(make_sql_error_message(JSONB_PATH_PARAMETER, "cannot replace existing key"));
                };
            } else {
                let parsed = json_array_path_index(key.as_str());
                let mut count: i64 = 0i64;
                let mut child = node.child;
                while child > 0 {
                    count = count + 1i64;
                    child = input.nodes[child].next;
                }
                let mut wanted: i64 = 0i64;
                let mut valid = false;
                if let Int4Value::Value(number) = parsed {
                    valid = true;
                    wanted = number as i64;
                    if wanted < 0i64 {
                        wanted = count + wanted;
                    };
                };
                if valid == false {
                    return JsonbValue::Error(sql_error_with_i64_text(
                        JSONB_PATH_INDEX,
                        "path element at position ",
                        ((position as i32) as i64) + 1i64,
                        " is not an integer: \"",
                        key.as_str(),
                        "\"",
                    ));
                };
                if wanted < 0i64 {
                    next = node.child;
                } else {
                    let mut offset: i64 = 0i64;
                    child = node.child;
                    while child > 0 {
                        if offset == wanted {
                            selected = child;
                            next = input.nodes[child].next;
                            break;
                        };
                        previous = child;
                        child = input.nodes[child].next;
                        offset = offset + 1i64;
                    }
                };
                if selected > 0 && last {
                    if mode == 3 {
                        next = selected;
                    } else if mode == 4 {
                        previous = selected;
                    };
                };
            };
            if last {
                if selected == 0 && mode < 2 {
                    return jsonb_path_same(input, partial, maximum);
                };
                return jsonb_path_splice(
                    input,
                    replacement,
                    parent,
                    previous,
                    next,
                    key.as_str(),
                    mode == 0,
                    partial,
                    maximum,
                );
            };
            if selected == 0 {
                return jsonb_path_same(input, partial, maximum);
            };
            parent = selected;
        };
        if ready == false {
            return jsonb_unresolved(key_flavor);
        };
        position += 1;
    }
    JsonbValue::Value(input)
}

fn jsonb_path_edit(
    input: JsonbValue,
    path: ArrayValue,
    replacement: JsonbValue,
    flag: BoolValue,
    operation: i32,
) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unknown = path { unresolved_flavor = 1; };
    if let JsonbValue::Unknown = replacement { unresolved_flavor = 1; };
    if let BoolValue::Unknown = flag { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Unimplemented = path { unresolved_flavor = 2; };
    if let JsonbValue::Unimplemented = replacement { unresolved_flavor = 2; };
    if let BoolValue::Unimplemented = flag { unresolved_flavor = 2; };
    if let JsonbValue::Error(error) = input {
        return JsonbValue::Error(error);
    };
    if let ArrayValue::Error(error) = path {
        return JsonbValue::Error(error);
    };
    if let JsonbValue::Error(error) = replacement {
        return JsonbValue::Error(error);
    };
    if let BoolValue::Error(error) = flag {
        return JsonbValue::Error(error);
    };
    if let JsonbValue::Null = input {
        return JsonbValue::Null;
    };
    if let ArrayValue::Null = path {
        return JsonbValue::Null;
    };
    if operation > 0 {
        if let JsonbValue::Null = replacement {
            return JsonbValue::Null;
        };
        if flag == BoolValue::Null {
            return JsonbValue::Null;
        };
    };
    if let ArrayValue::Value(keys) = path {
        if let BoolValue::Value(setting) = flag {
            let mut mode: i32 = 0;
            if operation > 0 {
                let mut condition_flavor_681_16: i32 = unresolved_flavor; if let JsonbValue::Unknown = replacement { if condition_flavor_681_16 < 1 { condition_flavor_681_16 = 1; }; }; if let JsonbValue::Unknown = replacement {
                    return jsonb_unresolved(condition_flavor_681_16);
                }; let mut condition_flavor_683_19: i32 = unresolved_flavor; if let JsonbValue::Unimplemented = replacement { condition_flavor_683_19 = 2; }; if let JsonbValue::Unimplemented = replacement {
                    return jsonb_unresolved(condition_flavor_683_19);
                };
                mode = 1;
                if setting {
                    mode = 2;
                };
                if operation == 2 {
                    mode = mode + 2;
                };
            };
            if let JsonbValue::NonNull(facts) = input {
                if jsonb_has_shape(&facts) && (facts.kind == 5 || facts.kind == 6) {
                    let shape = facts.shape.clone();
                    let edited = jsonb_path_edit_known(
                        shape,
                        keys.clone(),
                        replacement.clone(),
                        mode,
                        true,
                        facts.maximum,
                    );
                    let mut fallback = false;
                    if let JsonbValue::Unknown = edited {
                        fallback = true;
                    }; if let JsonbValue::Unimplemented = edited {
                        fallback = true;
                    };
                    if fallback == false {
                        return edited;
                    };
                };
                return jsonb_path_edit_partial(facts, keys, replacement, mode);
            };
            if let JsonbValue::Value(value) = input {
                return jsonb_path_edit_known(value, keys, replacement, mode, false, 0i64);
            };
        };
    };
    jsonb_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__jsonb_delete_path__1ziq(input: JsonbValue, path: ArrayValue) -> JsonbValue {
    jsonb_path_edit(input, path, JsonbValue::Null, make_bool_value(false), 0)
}

pub fn sql__pg_catalog__jsonb_set__6ysq(
    input: JsonbValue,
    path: ArrayValue,
    replacement: JsonbValue,
    create: BoolValue,
) -> JsonbValue {
    jsonb_path_edit(input, path, replacement, create, 1)
}

pub fn sql__pg_catalog__jsonb_insert__j3iu(
    input: JsonbValue,
    path: ArrayValue,
    replacement: JsonbValue,
    after: BoolValue,
) -> JsonbValue {
    jsonb_path_edit(input, path, replacement, after, 2)
}

pub fn sql__pg_catalog__jsonb_set_lax__lecq(
    input: JsonbValue,
    path: ArrayValue,
    replacement: JsonbValue,
    create: BoolValue,
    treatment: TextValue,
) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unknown = path { unresolved_flavor = 1; };
    if let JsonbValue::Unknown = replacement { unresolved_flavor = 1; };
    if let BoolValue::Unknown = create { unresolved_flavor = 1; };
    if let TextValue::Unknown = treatment { unresolved_flavor = 1; };
    if let TextValue::NonNull = treatment { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let JsonbValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Unimplemented = path { unresolved_flavor = 2; };
    if let JsonbValue::Unimplemented = replacement { unresolved_flavor = 2; };
    if let BoolValue::Unimplemented = create { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = treatment { unresolved_flavor = 2; };
    if let JsonbValue::Error(error) = input {
        return JsonbValue::Error(error);
    };
    if let ArrayValue::Error(error) = path {
        return JsonbValue::Error(error);
    };
    if let JsonbValue::Error(error) = replacement {
        return JsonbValue::Error(error);
    };
    if let BoolValue::Error(error) = create {
        return JsonbValue::Error(error);
    };
    if let TextValue::Error(error) = treatment {
        return JsonbValue::Error(error);
    };
    if let JsonbValue::Null = input {
        return JsonbValue::Null;
    };
    if let ArrayValue::Null = path {
        return JsonbValue::Null;
    };
    if create == BoolValue::Null {
        return JsonbValue::Null;
    };
    let mut condition_flavor_789_4: i32 = unresolved_flavor; if let JsonbValue::Unknown = input { if condition_flavor_789_4 < 1 { condition_flavor_789_4 = 1; }; }; if let JsonbValue::Unknown = input {
        return jsonb_unresolved(condition_flavor_789_4);
    }; let mut condition_flavor_791_7: i32 = unresolved_flavor; if let JsonbValue::Unimplemented = input { condition_flavor_791_7 = 2; }; if let JsonbValue::Unimplemented = input {
        return jsonb_unresolved(condition_flavor_791_7);
    };
    let mut condition_flavor_794_4: i32 = unresolved_flavor; if let ArrayValue::Unknown = path { if condition_flavor_794_4 < 1 { condition_flavor_794_4 = 1; }; }; if let ArrayValue::Unknown = path {
        return jsonb_unresolved(condition_flavor_794_4);
    }; let mut condition_flavor_796_7: i32 = unresolved_flavor; if let ArrayValue::Unimplemented = path { condition_flavor_796_7 = 2; }; if let ArrayValue::Unimplemented = path {
        return jsonb_unresolved(condition_flavor_796_7);
    };
    let mut condition_flavor_799_4: i32 = unresolved_flavor; if let BoolValue::Unknown = create { if condition_flavor_799_4 < 1 { condition_flavor_799_4 = 1; }; }; if let BoolValue::Unimplemented = create { condition_flavor_799_4 = 2; }; if create == BoolValue::Unknown || create == BoolValue::Unimplemented {
        return jsonb_unresolved(condition_flavor_799_4);
    };
    if treatment == TextValue::Null {
        return JsonbValue::Error(make_sql_error_message(
            JSONB_PATH_PARAMETER,
            "null_value_treatment must be \"delete_key\", \"return_target\", \"use_json_null\", or \"raise_exception\"",
        ));
    };
    let mut condition_flavor_805_4: i32 = unresolved_flavor; if let TextValue::Unknown = treatment { if condition_flavor_805_4 < 1 { condition_flavor_805_4 = 1; }; }; if let TextValue::Unimplemented = treatment { condition_flavor_805_4 = 2; }; if (treatment == TextValue::Unknown || treatment == TextValue::Unimplemented) || treatment == TextValue::NonNull {
        return jsonb_unresolved(condition_flavor_805_4);
    };
    let mut condition_flavor_808_4: i32 = unresolved_flavor; if let JsonbValue::Unknown = replacement { if condition_flavor_808_4 < 1 { condition_flavor_808_4 = 1; }; }; if let JsonbValue::Unknown = replacement {
        return jsonb_unresolved(condition_flavor_808_4);
    }; let mut condition_flavor_810_7: i32 = unresolved_flavor; if let JsonbValue::Unimplemented = replacement { condition_flavor_810_7 = 2; }; if let JsonbValue::Unimplemented = replacement {
        return jsonb_unresolved(condition_flavor_810_7);
    };
    let mut is_null = false;
    if let JsonbValue::Null = replacement {
        is_null = true;
    };
    if is_null == false {
        return sql__pg_catalog__jsonb_set__6ysq(input, path, replacement, create);
    };
    if let TextValue::Value(policy) = treatment {
        if policy == "raise_exception" {
            return JsonbValue::Error(make_sql_error_message(JSONB_PATH_NULL, "JSON value must not be null"));
        };
        if policy == "return_target" {
            return input;
        };
        if policy == "delete_key" {
            return sql__pg_catalog__jsonb_delete_path__1ziq(input, path);
        };
        if policy == "use_json_null" {
            return sql__pg_catalog__jsonb_set__6ysq(input, path, make_jsonb_value("null"), create);
        };
        return JsonbValue::Error(make_sql_error_message(
            JSONB_PATH_PARAMETER,
            "null_value_treatment must be \"delete_key\", \"return_target\", \"use_json_null\", or \"raise_exception\"",
        ));
    };
    jsonb_unresolved(unresolved_flavor)
}

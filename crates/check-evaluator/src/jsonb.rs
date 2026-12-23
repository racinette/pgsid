#[derive(Clone, Copy)]
struct JsonbFrame {
    state: i32,
    node: usize,
    tail: usize,
    key_start: usize,
    key_end: usize,
}

#[derive(Clone)]
struct JsonbCharacters {
    characters: Vec<char>,
}

const JSONB_NUMERIC_RANGE: u32 = 3452547;

fn jsonb_node_link(node: JsonbNode, next: usize) -> JsonbNode {
    JsonbNode {
        kind: node.kind,
        child: node.child,
        next: next,
        key_start: node.key_start,
        key_end: node.key_end,
        text_start: node.text_start,
        text_end: node.text_end,
    }
}

fn jsonb_node_child(node: JsonbNode, child: usize) -> JsonbNode {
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

fn jsonb_scalar_ready(source: &JsonSyntaxSource, token: JsonReadToken, utf8: bool) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    let following = json_read_next_token(source, token.end);
    if following.start < source.characters.len() && source.characters[following.start] == '"' {
        let decoded = json_read_decode_string_context(source, following, utf8);
        if let TextValue::Error(error) = decoded {
            return BoolValue::Error(error);
        };
        let mut condition_flavor_49_8: i32 = unresolved_flavor; if let TextValue::Unknown = decoded { if condition_flavor_49_8 < 1 { condition_flavor_49_8 = 1; }; }; if let TextValue::Unimplemented = decoded { condition_flavor_49_8 = 2; }; if (decoded == TextValue::Unknown || decoded == TextValue::Unimplemented) || decoded == TextValue::NonNull {
            return bool_unresolved(condition_flavor_49_8);
        };
    };
    if following.syntax == JSON_SYNTAX_INVALID {
        return BoolValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
    };
    BoolValue::Value(true)
}

fn jsonb_number_text(source: &JsonSyntaxSource, token: JsonReadToken, utf8: bool) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let ready = jsonb_scalar_ready(source, token, utf8);
    if let BoolValue::Error(error) = ready {
        return TextValue::Error(error);
    };
    let mut condition_flavor_65_4: i32 = unresolved_flavor; if let BoolValue::Unknown = ready { if condition_flavor_65_4 < 1 { condition_flavor_65_4 = 1; }; }; if let BoolValue::Unimplemented = ready { condition_flavor_65_4 = 2; }; if ready == BoolValue::Unknown || ready == BoolValue::Unimplemented {
        return text_unresolved(condition_flavor_65_4);
    };
    let mut position = token.start;
    let negative = source.characters[position] == '-';
    if negative {
        position += 1;
    };
    let mut digits: Vec<char> = Vec::new();
    let mut before: i32 = 0;
    let mut point = false;
    let mut first: i32 = -1;
    while position < token.end
        && source.characters[position] != 'e'
        && source.characters[position] != 'E'
    {
        let character = source.characters[position];
        if character == '.' {
            point = true;
        } else {
            if first < 0 && character != '0' {
                first = digits.len() as i32;
            };
            digits.push(character);
            if point == false {
                before = before + 1;
            };
        };
        position += 1;
    }
    let mut exponent: i32 = 0;
    if position < token.end {
        position += 1;
        let mut sign: i32 = 1;
        if source.characters[position] == '-' {
            sign = -1;
            position += 1;
        } else if source.characters[position] == '+' {
            position += 1;
        };
        while position < token.end {
            let digit = source.characters[position] as i32 - 48;
            if exponent > 107374182 || (exponent == 107374182 && digit > 3) {
                return TextValue::Error(make_sql_error_message(JSONB_NUMERIC_RANGE, "value overflows numeric format"));
            };
            exponent = exponent * 10 + digit;
            position += 1;
        }
        exponent = exponent * sign;
    };
    let count = digits.len() as i32;
    let mut scale = (count - before) as i64 - exponent as i64;
    if scale < 0i64 {
        scale = 0i64;
    };
    let boundary = before as i64 + exponent as i64;
    let weight = boundary - first as i64 - 1i64;
    if scale > 16383i64 || (first >= 0 && weight > 131071i64) {
        return TextValue::Error(make_sql_error_message(JSONB_NUMERIC_RANGE, "value overflows numeric format"));
    };
    let mut output = String::new();
    if first >= 0 && negative {
        output.push('-');
    };
    let mut place: i64 = 0i64;
    if first >= 0 && weight > 0i64 {
        place = weight;
    };
    while place >= 0i64 {
        let index = boundary - place - 1i64;
        let mut digit = '0';
        if first >= 0 && index >= 0i64 && index < count as i64 {
            digit = digits[usize::try_from(index as i32).unwrap_or(0)];
        };
        output.push(digit);
        place = place - 1i64;
    }
    if scale > 0i64 {
        output.push('.');
    };
    let mut fraction: i64 = 0i64;
    while fraction < scale {
        let index = boundary + fraction;
        let mut digit = '0';
        if first >= 0 && index >= 0i64 && index < count as i64 {
            digit = digits[usize::try_from(index as i32).unwrap_or(0)];
        };
        output.push(digit);
        fraction = fraction + 1i64;
    }
    let numeric = numeric_parts(output.as_str());
    if numeric.valid == false {
        return TextValue::Error(make_sql_error_message(JSONB_NUMERIC_RANGE, "value overflows numeric format"));
    };
    TextValue::Value(output)
}

fn jsonb_key_compare(source: &JsonbCharacters, left: JsonbNode, right: JsonbNode) -> i32 {
    let a = left.key_end - left.key_start;
    let b = right.key_end - right.key_start;
    if a < b {
        return -1;
    };
    if a > b {
        return 1;
    };
    let mut offset: usize = 0;
    while offset < a {
        let x = source.characters[left.key_start + offset] as i32;
        let y = source.characters[right.key_start + offset] as i32;
        if x < y {
            return -1;
        };
        if x > y {
            return 1;
        };
        offset += 1;
    }
    0
}

fn jsonb_normalize_objects(input: JsonbPayload) -> JsonbPayload {
    let source = JsonbCharacters {
        characters: input.characters,
    };
    let mut nodes = input.nodes;
    let mut index: usize = 1;
    while index < nodes.len() {
        let parent = nodes[index];
        if parent.kind == 6 {
            let mut entries: Vec<usize> = Vec::new();
            let mut scratch: Vec<usize> = Vec::new();
            let mut child = parent.child;
            while child > 0 {
                entries.push(child);
                scratch.push(0);
                child = nodes[child].next;
            }
            let mut width: usize = 1;
            while width < entries.len() {
                let mut begin: usize = 0;
                while begin < entries.len() {
                    let mut middle = begin + width;
                    if middle > entries.len() {
                        middle = entries.len();
                    };
                    let mut end = middle + width;
                    if end > entries.len() {
                        end = entries.len();
                    };
                    let mut a = begin;
                    let mut b = middle;
                    let mut out = begin;
                    while out < end {
                        let mut take_left = b == end;
                        if a < middle && b < end {
                            let comparison =
                                jsonb_key_compare(&source, nodes[entries[a]], nodes[entries[b]]);
                            take_left =
                                comparison < 0 || (comparison == 0 && entries[a] > entries[b]);
                        };
                        if a < middle && take_left {
                            scratch[out] = entries[a];
                            a += 1;
                        } else {
                            scratch[out] = entries[b];
                            b += 1;
                        };
                        out += 1;
                    }
                    begin = end;
                }
                let mut out: usize = 0;
                while out < entries.len() {
                    entries[out] = scratch[out];
                    out += 1;
                }
                width = width + width;
            }
            let mut first: usize = 0;
            let mut last: usize = 0;
            let mut out: usize = 0;
            while out < entries.len() {
                let current = entries[out];
                if last == 0 || jsonb_key_compare(&source, nodes[last], nodes[current]) != 0 {
                    if last == 0 {
                        first = current;
                    } else {
                        nodes[last] = jsonb_node_link(nodes[last], current);
                    };
                    last = current;
                };
                out += 1;
            }
            if last > 0 {
                nodes[last] = jsonb_node_link(nodes[last], 0);
            };
            nodes[index] = jsonb_node_child(parent, first);
        };
        index += 1;
    }
    JsonbPayload {
        characters: source.characters,
        nodes: nodes,
        root: input.root,
    }
}

fn jsonb_parse_text_context(input: TextValue, admission: bool, utf8: bool) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return JsonbValue::Error(error);
    };
    if let TextValue::Null = input {
        return JsonbValue::Null;
    };
    if let TextValue::Value(value) = input {
        let source = JsonSyntaxSource {
            characters: value.chars().collect(),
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
        let mut frames: Vec<JsonbFrame> = Vec::new();
        frames.push(JsonbFrame {
            state: JSON_SYNTAX_ROOT_VALUE,
            node: 0,
            tail: 0,
            key_start: 0,
            key_end: 0,
        });
        let mut depth: usize = 1;
        let mut position: usize = 0;
        let mut root: usize = 0;
        while depth > 0 {
            let token = json_read_next_token(&source, position);
            let mut decoded = TextValue::Null;
            if token.start < source.characters.len() && source.characters[token.start] == '"' {
                decoded = json_read_decode_string_context(&source, token, utf8);
                if let TextValue::Error(error) = decoded {
                    return JsonbValue::Error(error);
                };
                let mut condition_flavor_317_16: i32 = unresolved_flavor; if let TextValue::Unknown = decoded { if condition_flavor_317_16 < 1 { condition_flavor_317_16 = 1; }; }; if let TextValue::Unimplemented = decoded { condition_flavor_317_16 = 2; }; if (decoded == TextValue::Unknown || decoded == TextValue::Unimplemented) || decoded == TextValue::NonNull {
                    return jsonb_unresolved(condition_flavor_317_16);
                };
            };
            if token.syntax == JSON_SYNTAX_INVALID {
                return JsonbValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
            };
            let frame = frames[depth - 1];
            if admission && frame.state == JSON_SYNTAX_OBJECT_VALUE {
                let mut low: i64 = 0i64;
                let mut high: i64 = 0i64;
                let mut key = frame.key_start;
                while key < frame.key_end {
                    low = low + 1i64;
                    high = high + 1i64;
                    if characters[key] as i32 > 127 {
                        high = high + 3i64;
                    };
                    key += 1;
                }
                let decision = jsonb_string_storage_decision(low, high);
                if let BoolValue::Error(error) = decision {
                    return JsonbValue::Error(error);
                };
                let mut condition_flavor_341_16: i32 = unresolved_flavor; if let BoolValue::Unknown = decision { if condition_flavor_341_16 < 1 { condition_flavor_341_16 = 1; }; }; if let BoolValue::Unimplemented = decision { condition_flavor_341_16 = 2; }; if decision == BoolValue::Unknown || decision == BoolValue::Unimplemented {
                    return jsonb_unresolved(condition_flavor_341_16);
                };
            };
            let transition = json_syntax_step(frame.state, token.syntax);
            if transition.action == JSON_SYNTAX_REJECT {
                return JsonbValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
            };
            if transition.action == JSON_SYNTAX_FINISH {
                let payload = JsonbPayload {
                    characters: characters,
                    nodes: nodes,
                    root: root,
                };
                let normalized = jsonb_normalize_objects(payload);
                if admission {
                    let decision = jsonb_storage_admission(&normalized);
                    if let BoolValue::Error(error) = decision {
                        return JsonbValue::Error(error);
                    };
                    let mut condition_flavor_361_20: i32 = unresolved_flavor; if let BoolValue::Unknown = decision { if condition_flavor_361_20 < 1 { condition_flavor_361_20 = 1; }; }; if let BoolValue::Unimplemented = decision { condition_flavor_361_20 = 2; }; if decision == BoolValue::Unknown || decision == BoolValue::Unimplemented {
                        return jsonb_unresolved(condition_flavor_361_20);
                    };
                };
                return JsonbValue::Value(normalized);
            };
            let mut key_start = frame.key_start;
            let mut key_end = frame.key_end;
            let mut tail = frame.tail;
            if transition.action == JSON_SYNTAX_CLOSE {
                depth = depth - 1;
            } else {
                if transition.action == JSON_SYNTAX_KEY {
                    key_start = characters.len();
                    if let TextValue::Value(key) = decoded {
                        let content: Vec<char> = key.chars().collect();
                        let mut i: usize = 0;
                        while i < content.len() {
                            characters.push(content[i]);
                            i += 1;
                        }
                    };
                    key_end = characters.len();
                } else if transition.action == JSON_SYNTAX_VALUE
                    || transition.action == JSON_SYNTAX_OPEN_ARRAY
                    || transition.action == JSON_SYNTAX_OPEN_OBJECT
                {
                    if token.syntax == JSON_SYNTAX_NUMBER {
                        decoded = jsonb_number_text(&source, token, utf8);
                        if let TextValue::Error(error) = decoded {
                            return JsonbValue::Error(error);
                        };
                        let mut condition_flavor_393_24: i32 = unresolved_flavor; if let TextValue::Unknown = decoded { if condition_flavor_393_24 < 1 { condition_flavor_393_24 = 1; }; }; if let TextValue::Unimplemented = decoded { condition_flavor_393_24 = 2; }; if (decoded == TextValue::Unknown || decoded == TextValue::Unimplemented) || decoded == TextValue::NonNull {
                            return jsonb_unresolved(condition_flavor_393_24);
                        };
                    };
                    if admission && token.kind == JSON_READ_QUOTE {
                        let ready = jsonb_scalar_ready(&source, token, utf8);
                        if let BoolValue::Error(error) = ready {
                            return JsonbValue::Error(error);
                        };
                        let mut condition_flavor_402_24: i32 = unresolved_flavor; if let BoolValue::Unknown = ready { if condition_flavor_402_24 < 1 { condition_flavor_402_24 = 1; }; }; if let BoolValue::Unimplemented = ready { condition_flavor_402_24 = 2; }; if ready == BoolValue::Unknown || ready == BoolValue::Unimplemented {
                            return jsonb_unresolved(condition_flavor_402_24);
                        };
                        let size_text = decoded.clone();
                        if let TextValue::Value(text) = size_text {
                            let content: Vec<char> = text.chars().collect();
                            let mut low: i64 = 0i64;
                            let mut high: i64 = 0i64;
                            let mut position: usize = 0;
                            while position < content.len() {
                                low = low + 1i64;
                                high = high + 1i64;
                                if content[position] as i32 > 127 {
                                    high = high + 3i64;
                                };
                                position += 1;
                            }
                            let decision = jsonb_string_storage_decision(low, high);
                            if let BoolValue::Error(error) = decision {
                                return JsonbValue::Error(error);
                            };
                            let mut condition_flavor_423_28: i32 = unresolved_flavor; if let BoolValue::Unknown = decision { if condition_flavor_423_28 < 1 { condition_flavor_423_28 = 1; }; }; if let BoolValue::Unimplemented = decision { condition_flavor_423_28 = 2; }; if decision == BoolValue::Unknown || decision == BoolValue::Unimplemented {
                                return jsonb_unresolved(condition_flavor_423_28);
                            };
                        };
                    };
                    let text_start = characters.len();
                    if let TextValue::Value(text) = decoded {
                        let content: Vec<char> = text.chars().collect();
                        let mut i: usize = 0;
                        while i < content.len() {
                            characters.push(content[i]);
                            i += 1;
                        }
                    };
                    let current = nodes.len();
                    nodes.push(JsonbNode {
                        kind: json_syntax_root_kind(token.syntax),
                        child: 0,
                        next: 0,
                        key_start: key_start,
                        key_end: key_end,
                        text_start: text_start,
                        text_end: characters.len(),
                    });
                    if frame.node == 0 {
                        root = current;
                    } else if tail == 0 {
                        nodes[frame.node] = jsonb_node_child(nodes[frame.node], current);
                    } else {
                        nodes[tail] = jsonb_node_link(nodes[tail], current);
                    };
                    tail = current;
                };
                frames[depth - 1] = JsonbFrame {
                    state: transition.state,
                    node: frame.node,
                    tail: tail,
                    key_start: key_start,
                    key_end: key_end,
                };
                if transition.action == JSON_SYNTAX_OPEN_ARRAY
                    || transition.action == JSON_SYNTAX_OPEN_OBJECT
                {
                    if admission && json_syntax_within_stack(depth) == false {
                        return JsonbValue::Unknown;
                    };
                    let mut state = JSON_SYNTAX_ARRAY_FIRST;
                    if transition.action == JSON_SYNTAX_OPEN_OBJECT {
                        state = JSON_SYNTAX_OBJECT_FIRST;
                    };
                    let child = JsonbFrame {
                        state: state,
                        node: tail,
                        tail: 0,
                        key_start: 0,
                        key_end: 0,
                    };
                    if depth < frames.len() {
                        frames[depth] = child;
                    } else {
                        frames.push(child);
                    };
                    depth += 1;
                };
            };
            position = token.end;
        }
    };
    jsonb_unresolved(unresolved_flavor)
}

fn jsonb_quote(source: &JsonbPayload, begin: usize, end: usize) -> String {
    let mut output = String::new();
    output.push('"');
    let hex: Vec<char> = "0123456789abcdef".chars().collect();
    let mut position = begin;
    while position < end {
        let character = source.characters[position];
        let code = character as i32;
        if character == '"' {
            output.push_str("\\\"");
        } else if character == '\\' {
            output.push_str("\\\\");
        } else if character == '\u{0008}' {
            output.push_str("\\b");
        } else if character == '\u{000c}' {
            output.push_str("\\f");
        } else if character == '\n' {
            output.push_str("\\n");
        } else if character == '\r' {
            output.push_str("\\r");
        } else if character == '\t' {
            output.push_str("\\t");
        } else if code < 32 {
            output.push_str("\\u00");
            output.push(hex[usize::try_from(code / 16).unwrap_or(0)]);
            output.push(hex[usize::try_from(code % 16).unwrap_or(0)]);
        } else {
            output.push(character);
        };
        position += 1;
    }
    output.push('"');
    output
}

#[derive(Clone, Copy)]
struct JsonbOutputFrame {
    node: usize,
    child: usize,
}

fn jsonb_render(input: JsonbValue, require_order: bool, pretty: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbValue::NonNull(_maximum) = input {
        if pretty {
            return text_unresolved(unresolved_flavor);
        };
        return TextValue::NonNull;
    };
    if let JsonbValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if let JsonbValue::Null = input {
        return TextValue::Null;
    };
    if let JsonbValue::Value(value) = input {
        let mut output = String::new();
        let mut frames: Vec<JsonbOutputFrame> = Vec::new();
        let mut depth: usize = 0;
        let mut current = value.root;
        let mut visiting = true;
        while visiting || depth > 0 {
            if visiting {
                let node = value.nodes[current];
                if node.kind == 0 {
                    output.push_str("null");
                } else if node.kind == 1 {
                    output.push_str("false");
                } else if node.kind == 2 {
                    output.push_str("true");
                } else if node.kind == 3 {
                    let mut position = node.text_start;
                    while position < node.text_end {
                        output.push(value.characters[position]);
                        position += 1;
                    }
                } else if node.kind == 4 {
                    let quoted = jsonb_quote(&value, node.text_start, node.text_end);
                    output.push_str(quoted.as_str());
                } else {
                    if node.kind == 6 && require_order {
                        let mut member = node.child;
                        let mut nonempty: usize = 0;
                        let mut unicode = false;
                        while member > 0 {
                            let entry = value.nodes[member];
                            if entry.key_end > entry.key_start {
                                nonempty += 1;
                            };
                            let mut position = entry.key_start;
                            while position < entry.key_end {
                                if value.characters[position] as i32 > 127 {
                                    unicode = true;
                                };
                                position += 1;
                            }
                            member = entry.next;
                        }
                        // Keys sort by their bytes in the server encoding, which the output does not know.
                        if unicode && nonempty > 1 {
                            return text_unresolved(resolution_context(unresolved_flavor));
                        };
                    };
                    if node.kind == 5 {
                        output.push('[');
                    } else {
                        output.push('{');
                    };
                    let frame = JsonbOutputFrame {
                        node: current,
                        child: node.child,
                    };
                    if depth < frames.len() {
                        frames[depth] = frame;
                    } else {
                        frames.push(frame);
                    };
                    depth += 1;
                };
                visiting = false;
            } else {
                let frame = frames[depth - 1];
                let node = value.nodes[frame.node];
                if frame.child == 0 {
                    if pretty {
                        output.push('\n');
                        let mut level: usize = 0;
                        while level + 1 < depth {
                            output.push_str("    ");
                            level += 1;
                        }
                    };
                    if node.kind == 5 {
                        output.push(']');
                    } else {
                        output.push('}');
                    };
                    depth = depth - 1;
                } else {
                    let child = value.nodes[frame.child];
                    if frame.child != node.child {
                        if pretty {
                            output.push(',');
                        } else {
                            output.push_str(", ");
                        };
                    };
                    if pretty {
                        output.push('\n');
                        let mut level: usize = 0;
                        while level < depth {
                            output.push_str("    ");
                            level += 1;
                        }
                    };
                    if node.kind == 6 {
                        let key = jsonb_quote(&value, child.key_start, child.key_end);
                        output.push_str(key.as_str());
                        output.push_str(": ");
                    };
                    frames[depth - 1] = JsonbOutputFrame {
                        node: frame.node,
                        child: child.next,
                    };
                    current = frame.child;
                    visiting = true;
                };
            };
        }
        return TextValue::Value(output);
    };
    text_unresolved(unresolved_flavor)
}

pub fn jsonb_to_pretty_text(input: JsonbValue) -> TextValue {
    jsonb_render(input, true, true)
}

pub fn jsonb_to_text(input: JsonbValue) -> TextValue {
    jsonb_render(input, true, false)
}

#[derive(Clone, Copy)]
struct JsonbInputVisit {
    node: usize,
    parent: i32,
}

fn jsonb_input_span(source: &JsonbPayload, begin: usize, end: usize) -> bool {
    if end < begin || end > source.characters.len() {
        return false;
    };
    let mut position = begin;
    while position < end {
        if source.characters[position] == '\u{0000}' {
            return false;
        };
        position += 1;
    }
    true
}

fn jsonb_input_valid(source: &JsonbPayload) -> bool {
    let mut seen: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    while index < source.nodes.len() {
        seen.push(0);
        index += 1;
    }
    let mut pending: Vec<JsonbInputVisit> = Vec::new();
    pending.push(JsonbInputVisit {
        node: source.root,
        parent: -1,
    });
    let mut depth: usize = 1;
    while depth > 0 {
        depth = depth - 1;
        let visit = pending[depth];
        if visit.node == 0 || visit.node >= source.nodes.len() {
            return false;
        };
        if seen[visit.node] != 0 {
            return false;
        };
        seen[visit.node] = 1;
        let node = source.nodes[visit.node];
        if node.kind < 0 || node.kind > 6 {
            return false;
        };
        if jsonb_input_span(source, node.text_start, node.text_end) == false {
            return false;
        };
        if visit.parent == 6 && jsonb_input_span(source, node.key_start, node.key_end) == false {
            return false;
        };
        if node.kind < 5 && node.child != 0 {
            return false;
        };
        if node.kind == 3 {
            let mut number = String::new();
            let mut position = node.text_start;
            while position < node.text_end {
                number.push(source.characters[position]);
                position += 1;
            }
            let syntax = json_syntax_scan(number.as_str());
            if syntax.valid == false || syntax.kind != 3 {
                return false;
            };
        };
        if visit.parent >= 0 && node.next > 0 {
            let sibling = JsonbInputVisit {
                node: node.next,
                parent: visit.parent,
            };
            if depth < pending.len() {
                pending[depth] = sibling;
            } else {
                pending.push(sibling);
            };
            depth += 1;
        };
        if node.kind >= 5 && node.child > 0 {
            let child = JsonbInputVisit {
                node: node.child,
                parent: node.kind,
            };
            if depth < pending.len() {
                pending[depth] = child;
            } else {
                pending.push(child);
            };
            depth += 1;
        };
    }
    true
}

pub fn jsonb_from_text(input: TextValue) -> JsonbValue {
    jsonb_parse_text(input, true)
}

pub fn jsonb_from_text_context(input: TextValue, utf8: bool) -> JsonbValue {
    jsonb_parse_text_context(input, true, utf8)
}

// The document of a text the server printed, which it holds at any size and depth. The server writes
// a character beyond ASCII as itself, so an escape of one is none of its text.
pub fn jsonb_from_output_text(input: TextValue) -> JsonbValue {
    jsonb_parse_text_context(input, false, false)
}

fn jsonb_parse_text(input: TextValue, admission: bool) -> JsonbValue {
    jsonb_parse_text_context(input, admission, false)
}

pub fn jsonb_to_ordered_text(input: JsonbValue) -> TextValue {
    jsonb_render(input, false, false)
}

pub fn jsonb_to_ordered_pretty_text(input: JsonbValue) -> TextValue {
    jsonb_render(input, false, true)
}

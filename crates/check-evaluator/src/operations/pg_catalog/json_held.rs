// What a public json or jsonb value needs of the document it holds: whether a server is sure to read the
// text it is sent as, and the text two equal documents share.

// A document a server is sent, which its stack may refuse to read past some depth.
pub fn json_sent_value(input: JsonPayload) -> JsonValue {
    if json_syntax_within_stack(input.depth) == false {
        return JsonValue::Unknown;
    };
    JsonValue::Value(input)
}

#[derive(Clone, Copy)]
struct JsonbNested {
    node: usize,
    depth: usize,
}

pub fn jsonb_sent_value(input: JsonbPayload) -> JsonbValue {
    let mut pending: Vec<JsonbNested> = Vec::new();
    pending.push(JsonbNested { node: input.root, depth: 0 });
    let mut count: usize = 1;
    while count > 0 {
        count = count - 1;
        let current = pending[count];
        let node = input.nodes[current.node];
        if node.kind >= 5 {
            let depth = current.depth + 1;
            if json_syntax_within_stack(depth) == false {
                return JsonbValue::Unknown;
            };
            let mut child = node.child;
            while child > 0 {
                let member = input.nodes[child];
                if member.kind >= 5 {
                    let nested = JsonbNested { node: child, depth: depth };
                    if count < pending.len() {
                        pending[count] = nested;
                    } else {
                        pending.push(nested);
                    };
                    count += 1;
                };
                child = member.next;
            }
        };
    }
    JsonbValue::Value(input)
}

// Where the text of a number ends once the zeros that end its fraction are left out.
fn jsonb_key_number_end(input: &JsonbPayload, index: usize) -> usize {
    let start = input.nodes[index].text_start;
    let stop = input.nodes[index].text_end;
    let mut end = stop;
    let mut position = start;
    let mut point = false;
    while position < stop {
        if input.characters[position] == '.' {
            point = true;
        };
        position += 1;
    }
    if point {
        while input.characters[end - 1] == '0' {
            end = end - 1;
        }
        if input.characters[end - 1] == '.' {
            end = end - 1;
        };
    };
    end
}

// The document's text with the zeros that end a fraction left out of every number, as jsonb_hash leaves
// them out: the one difference equal documents may print. Its keys are in the order of a UTF8 server.
pub fn jsonb_key_text(input: JsonbPayload) -> TextValue {
    let mut nodes: Vec<JsonbNode> = Vec::new();
    let mut index: usize = 0;
    while index < input.nodes.len() {
        let node = input.nodes[index];
        let mut text_end = node.text_end;
        if node.kind == 3 {
            text_end = jsonb_key_number_end(&input, index);
        };
        nodes.push(JsonbNode {
            kind: node.kind,
            child: node.child,
            next: node.next,
            key_start: node.key_start,
            key_end: node.key_end,
            text_start: node.text_start,
            text_end: text_end,
        });
        index += 1;
    }
    let trimmed = JsonbPayload {
        characters: input.characters,
        nodes: nodes,
        root: input.root,
    };
    jsonb_text_context(JsonbValue::Value(trimmed), true)
}

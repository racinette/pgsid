#[derive(Clone, Copy)]
struct TsqueryRenderFrame {
    node: usize,
    priority: i32,
    // The operator the node is the right operand of; 0 of any other node.
    right_of: i32,
    step: i32,
}

pub fn sql__pg_catalog__numnode__7bkv(input: TsqueryValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let TsqueryValue::Unknown = input { unresolved_flavor = 1; };
    if let TsqueryValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TsqueryValue::Error(error) = input { return Int4Value::Error(error); };
    if let TsqueryValue::Null = input { return Int4Value::Null; };
    if let TsqueryValue::Value(value) = input { return make_int4_value(value.nodes.len() as i32); };
    int4_unresolved(unresolved_flavor)
}

pub fn tsquery_to_text(input: TsqueryValue) -> TextValue {
    tsquery_written(input, false)
}

// The text whose reading gives the query's own tree. The output function writes a & (b & c) as it
// writes (a & b) & c, and the input function reads that text as the second.
pub fn tsquery_to_input_text(input: TsqueryValue) -> TextValue {
    tsquery_written(input, true)
}

fn tsquery_written(input: TsqueryValue, grouped: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TsqueryValue::Unknown = input { unresolved_flavor = 1; };
    if let TsqueryValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TsqueryValue::Error(error) = input { return TextValue::Error(error); };
    if let TsqueryValue::Null = input { return TextValue::Null; };
    if let TsqueryValue::Value(value) = input { return tsquery_render(&value,value.root,grouped); };
    text_unresolved(unresolved_flavor)
}

// `grouped` puts the right operand of & and | in parentheses where it has the same operator.
fn tsquery_render(value: &TsqueryPayload, root: usize, grouped: bool) -> TextValue {
    let mut output = String::new();
    if value.nodes.len() == 0 { return TextValue::Value(output); };
    let mut frames: Vec<TsqueryRenderFrame> = Vec::new();
    frames.push(TsqueryRenderFrame {node:root,priority:0,right_of:0,step:0});
    let mut depth: usize = 1;
    while depth > 0 {
        depth = depth - 1;
        let frame = frames[depth];
        let node = value.nodes[frame.node].clone();
        if frame.step == 2 { output.push_str(" )"); }
        else if frame.step == 1 {
            if node.kind == 2 { output.push_str(" & "); }
            else if node.kind == 3 { output.push_str(" | "); }
            else if node.distance == 1 { output.push_str(" <-> "); }
            else {
                output.push_str(" <");
                let distance = text_signed_number(node.distance as i64);
                output.push_str(distance.as_str());
                output.push_str("> ");
            };
        } else if node.kind == 0 {
            output.push('\'');
            let chars: Vec<char> = node.text.chars().collect();
            let mut index: usize = 0;
            while index < chars.len() {
                let ch = chars[index];
                if ch == '\'' || ch == '\\' { output.push(ch); };
                output.push(ch);
                index += 1;
            }
            output.push('\'');
            if node.prefix || node.weight != 0 {
                output.push(':');
                if node.prefix { output.push('*'); };
                if (node.weight / 8 % 2) != 0 { output.push('A'); };
                if (node.weight / 4 % 2) != 0 { output.push('B'); };
                if (node.weight / 2 % 2) != 0 { output.push('C'); };
                if (node.weight / 1 % 2) != 0 { output.push('D'); };
            };
        } else {
            let priority = tsquery_priority(node.kind);
            if priority < frame.priority || (node.kind == frame.right_of && (node.kind == 4 || grouped)) {
                output.push_str("( ");
                let closing = TsqueryRenderFrame {node:frame.node,priority:0,right_of:0,step:2};
                if depth < frames.len() { frames[depth] = closing; } else { frames.push(closing); };
                depth += 1;
            };
            if node.kind == 1 { output.push('!'); }
            else {
                let right = TsqueryRenderFrame {node:node.right,priority:priority,right_of:node.kind,step:0};
                if depth < frames.len() { frames[depth] = right; } else { frames.push(right); };
                depth += 1;
                let separator = TsqueryRenderFrame {node:frame.node,priority:0,right_of:0,step:1};
                if depth < frames.len() { frames[depth] = separator; } else { frames.push(separator); };
                depth += 1;
            };
            let left = TsqueryRenderFrame {node:node.left,priority:priority,right_of:0,step:0};
            if depth < frames.len() { frames[depth] = left; } else { frames.push(left); };
            depth += 1;
        };
    }
    TextValue::Value(output)
}

pub fn sql__pg_catalog__querytree__8aj6(input: TsqueryValue) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TsqueryValue::Unknown = input { unresolved_flavor = 1; };
    if let TsqueryValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TsqueryValue::Error(error) = input { return TextValue::Error(error); };
    if let TsqueryValue::Null = input { return TextValue::Null; };
    if let TsqueryValue::Value(value) = input {
        if value.nodes.len() == 0 { return TextValue::Value(String::new()); };
        let unrestricted = value.nodes.len();
        let original_root = value.root;
        let mut nodes = value.nodes;
        let mut roots: Vec<usize> = Vec::new();
        let mut index: usize = 0;
        while index < nodes.len() {
            let node = nodes[index].clone();
            let mut root = index;
            if node.kind == 1 { root = unrestricted; }
            else if node.kind > 1 {
                let left = roots[node.left];
                let right = roots[node.right];
                if node.kind == 3 && (left == unrestricted || right == unrestricted) { root = unrestricted; }
                else if left == unrestricted { root = right; }
                else if right == unrestricted { root = left; }
                else {
                    nodes[index] = TsqueryNode {kind:node.kind,text:node.text,weight:node.weight,prefix:node.prefix,distance:node.distance,left:left,right:right};
                };
            };
            roots.push(root);
            index += 1;
        }
        let root = roots[original_root];
        if root == unrestricted { return TextValue::Value("T".to_owned()); };
        let rendered = TsqueryPayload {nodes:nodes,root:root,native_bytes:-1};
        return tsquery_render(&rendered,root,false);
    };
    text_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__tsquerysend__0660(input: TsqueryValue, utf8: bool) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let TsqueryValue::Unknown = input { unresolved_flavor = 1; };
    if let TsqueryValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TsqueryValue::Error(error) = input { return ByteaValue::Error(error); };
    if let TsqueryValue::Null = input { return ByteaValue::Null; };
    if let TsqueryValue::Value(value) = input {
        let mut output = bytea_empty();
        let count = value.nodes.len() as i32;
        output.push((count / 16777216 % 256) as u8);
        output.push((count / 65536 % 256) as u8);
        output.push((count / 256 % 256) as u8);
        output.push((count % 256) as u8);
        if count == 0 { return ByteaValue::Value(output); };
        let mut stack: Vec<usize> = Vec::new();
        stack.push(value.root);
        let mut depth: usize = 1;
        while depth > 0 {
            depth = depth - 1;
            let node = value.nodes[stack[depth]].clone();
            if node.kind == 0 {
                output.push(1 as u8);
                output.push(node.weight as u8);
                let mut prefix: i32 = 0;
                if node.prefix { prefix = 1; };
                output.push(prefix as u8);
                let chars: Vec<char> = node.text.chars().collect();
                let mut index: usize = 0;
                while index < chars.len() {
                    if utf8 == false && (chars[index] as i32) > 127 { return bytea_unresolved(resolution_context(unresolved_flavor)); };
                    output = bytea_utf8_character(output,chars[index]);
                    index += 1;
                }
                output.push(0 as u8);
            } else {
                output.push(2 as u8);
                output.push(node.kind as u8);
                if node.kind == 4 {
                    let mut distance = node.distance;
                    if distance < 0 { distance = distance + 65536; };
                    output.push((distance / 256) as u8);
                    output.push((distance % 256) as u8);
                };
                if depth < stack.len() { stack[depth] = node.left; } else { stack.push(node.left); };
                depth += 1;
                if node.kind != 1 {
                    if depth < stack.len() { stack[depth] = node.right; } else { stack.push(node.right); };
                    depth += 1;
                };
            };
        }
        return ByteaValue::Value(output);
    };
    bytea_unresolved(unresolved_flavor)
}

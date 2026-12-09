const JSONPATH_EXEC_SUBSCRIPT: u32 = 3452655;
const JSONPATH_EXEC_ARRAY: u32 = 3452661;
const JSONPATH_EXEC_MEMBER: u32 = 3452662;
const JSONPATH_EXEC_OBJECT: u32 = 3452664;
const JSONPATH_EXEC_SINGLETON: u32 = 3452660;
const JSONPATH_EXEC_VARIABLE: u32 = 6820852;
const JSONPATH_EXEC_PARAMETER: u32 = 3452619;
const JSONPATH_EXEC_INTERNAL: u32 = 56966976;
const JSONPATH_EXEC_PROGRAM_LIMIT: u32 = 8584704;

#[derive(Clone, Copy)]
struct JsonpathReference {
    source: i32,
    node: usize,
}

#[derive(Clone)]
struct JsonpathExecutionContext {
    document_characters: Vec<char>,
    document_nodes: Vec<JsonbNode>,
    document_root: usize,
    variables_characters: Vec<char>,
    variables_nodes: Vec<JsonbNode>,
    variables_root: usize,
    literal_nodes: Vec<JsonbNode>,
    path_characters: Vec<char>,
    path_nodes: Vec<JsonpathNode>,
    path_root: usize,
    lax: bool,
    utf8: bool,
    c_collation: bool,
    ctype: i32,
    use_timezone: bool,
    session_timezone: String,
    abbreviations_default: bool,
    time_locale_c: bool,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
    ordered_result: bool,
    document_ids: Vec<NumericValue>,
    variables_ids: Vec<NumericValue>,
    generated_nodes: Vec<JsonbNode>,
    generated_characters: Vec<char>,
    generated_ids: Vec<NumericValue>,
    next_generated_id: i64,
}

#[derive(Clone, Copy)]
struct JsonpathExecutionTask {
    mode: i32,
    step: usize,
    reference: JsonpathReference,
    unwrap: bool,
    ignore: bool,
    level: usize,
    spec: usize,
    from: i32,
    to: i32,
    mark: usize,
    scope: JsonpathExecutionScope,
}

#[derive(Clone)]
struct JsonpathSequence {
    items: Vec<JsonpathReference>,
    numbers: Vec<NumericValue>,
    strings: Vec<TextValue>,
    temporals: Vec<JsonpathTemporalValue>,
    generated_nodes: Vec<JsonbNode>,
    generated_characters: Vec<char>,
    error: u32,
    reported: SqlError,
    hard_error: bool,
    unknown: bool,
    flavor: i32,
}

fn jsonpath_execution_node(
    context: &JsonpathExecutionContext,
    reference: JsonpathReference,
) -> JsonbNode {
    if reference.source == 6 {
        return context.generated_nodes[reference.node];
    };
    if reference.source == 7 {
        return JsonbNode {
            kind: 7,
            child: 0,
            next: 0,
            key_start: 0,
            key_end: 0,
            text_start: 0,
            text_end: 0,
        };
    };
    if reference.source == 5 {
        return JsonbNode {
            kind: 4,
            child: 0,
            next: 0,
            key_start: 0,
            key_end: 0,
            text_start: 0,
            text_end: 0,
        };
    };
    if reference.source == 4 {
        return JsonbNode {
            kind: reference.node as i32,
            child: 0,
            next: 0,
            key_start: 0,
            key_end: 0,
            text_start: 0,
            text_end: 0,
        };
    };
    if reference.source == 3 {
        return JsonbNode {
            kind: 3,
            child: 0,
            next: 0,
            key_start: 0,
            key_end: 0,
            text_start: 0,
            text_end: 0,
        };
    };
    if reference.source == 1 {
        return context.variables_nodes[reference.node];
    };
    if reference.source == 2 {
        return context.literal_nodes[reference.node];
    };
    context.document_nodes[reference.node]
}

fn jsonpath_execution_character(
    context: &JsonpathExecutionContext,
    source: i32,
    index: usize,
) -> char {
    if source == 6 {
        return context.generated_characters[index];
    };
    if source == 1 {
        return context.variables_characters[index];
    };
    if source == 2 {
        return context.path_characters[index];
    };
    context.document_characters[index]
}

fn jsonpath_execution_member(
    context: &JsonpathExecutionContext,
    reference: JsonpathReference,
    step: usize,
) -> usize {
    let key = context.path_nodes[step];
    let object = jsonpath_execution_node(context, reference);
    let mut child = object.child;
    while child > 0 {
        let node = jsonpath_execution_node(
            context,
            JsonpathReference {
                source: reference.source,
                node: child,
            },
        );
        if node.key_end - node.key_start == key.text_end - key.text_start {
            let mut offset: usize = 0;
            let mut equal = true;
            while offset < key.text_end - key.text_start {
                if jsonpath_execution_character(context, reference.source, node.key_start + offset)
                    != context.path_characters[key.text_start + offset]
                {
                    equal = false;
                };
                offset += 1;
            }
            if equal {
                return child;
            };
        };
        child = node.next;
    }
    0
}

// Result order among non-ASCII object keys waits on the server's encoding.
fn jsonpath_execution_ordered(
    context: &JsonpathExecutionContext,
    reference: JsonpathReference,
    continuation: usize,
    collecting: bool,
) -> bool {
    if context.utf8 || (context.ordered_result == false && continuation == 0 && collecting == false)
    {
        return true;
    };
    let node = jsonpath_execution_node(context, reference);
    if node.kind != 6 {
        return true;
    };
    let mut child = node.child;
    let mut nonempty: usize = 0;
    let mut unicode = false;
    while child > 0 {
        let entry = jsonpath_execution_node(
            context,
            JsonpathReference {
                source: reference.source,
                node: child,
            },
        );
        if entry.key_end > entry.key_start {
            nonempty += 1;
        };
        let mut position = entry.key_start;
        while position < entry.key_end {
            if jsonpath_execution_character(context, reference.source, position) as i32 > 127 {
                unicode = true;
            };
            position += 1;
        }
        child = entry.next;
    }
    unicode == false || nonempty <= 1
}

fn jsonpath_execution_utf8_payload(input: JsonbPayload) -> JsonbPayload {
    let mut nodes: Vec<JsonbNode> = Vec::new();
    let mut position: usize = 0;
    while position < input.nodes.len() {
        nodes.push(input.nodes[position]);
        position += 1;
    }
    let mut index: usize = 1;
    while index < nodes.len() {
        let node = nodes[index];
        if node.kind == 6 {
            let children = jsonb_order_children(&input, node);
            if children.len() > 0 {
                nodes[index] = jsonb_format_child(node, children[0]);
                let mut position: usize = 0;
                while position < children.len() {
                    let mut next: usize = 0;
                    if position + 1 < children.len() {
                        next = children[position + 1];
                    };
                    let child = children[position];
                    nodes[child] = jsonb_edit_link(nodes[child], next);
                    position += 1;
                }
            };
        };
        index += 1;
    }
    JsonbPayload {
        characters: input.characters,
        nodes: nodes,
        root: input.root,
    }
}

fn jsonpath_execution_make_task(
    mode: i32,
    step: usize,
    reference: JsonpathReference,
    unwrap: bool,
    ignore: bool,
) -> JsonpathExecutionTask {
    JsonpathExecutionTask {
        mode: mode,
        step: step,
        reference: reference,
        unwrap: unwrap,
        ignore: ignore,
        level: 0,
        spec: 0,
        from: 0,
        to: 0,
        mark: 0,
        scope: jsonpath_execution_empty_scope(),
    }
}

const JSONPATH_PRINTED_SYNTAX: u32 = 6819553;

fn jsonpath_print_operator(kind: i32) -> bool {
    (kind >= JSONPATH_NODE_PLUS && kind <= JSONPATH_NODE_STARTS) || kind == JSONPATH_NODE_REGEX
}

// Whether steps written after an operator printed without brackets would read back as belonging
// to its rightmost piece: an operand that carries steps itself, or a bracketed group that does.
// A number prints its own brackets when steps follow it, so it never takes another's steps.
fn jsonpath_stored_trailing_steps(path: &JsonpathPayload, index: usize) -> bool {
    let mut current = index;
    let mut found = false;
    let mut searching = true;
    while searching {
        let node = path.nodes[current];
        let mut operand: usize = 0;
        if node.kind == JSONPATH_NODE_PLUS || node.kind == JSONPATH_NODE_MINUS {
            operand = node.left;
        } else if node.kind != JSONPATH_NODE_REGEX {
            operand = node.right;
        };
        if operand == 0 {
            searching = false;
        } else {
            let child = path.nodes[operand];
            if jsonpath_print_operator(child.kind)
                && jsonpath_print_priority(child.kind) > jsonpath_print_priority(node.kind)
            {
                current = operand;
            } else {
                found = child.next > 0 && child.kind != JSONPATH_NODE_NUMBER;
                searching = false;
            };
        };
    }
    found
}

// Stored paths arrive as the server's printed text, which drops the brackets of an operator
// nested where its parent's priority is lower, so `(@ + @).abs() > 2` and `@ + @.abs() > 2` print
// alike. A path is read only when no other path prints to the same text; predicates that the
// printer never brackets cannot carry steps in text it can read back.
fn jsonpath_stored_ambiguous(path: &JsonpathPayload, index: usize, brackets: bool) -> bool {
    if index == 0 {
        return false;
    };
    let node = path.nodes[index];
    if jsonpath_print_operator(node.kind) {
        // A predicate takes steps only inside brackets, so only arithmetic can lose its own.
        let arithmetic = node.kind >= JSONPATH_NODE_PLUS && node.kind <= JSONPATH_NODE_MOD;
        if brackets == false
            && arithmetic
            && (node.next > 0 || jsonpath_stored_trailing_steps(path, index))
        {
            return true;
        };
        let priority = jsonpath_print_priority(node.kind);
        if node.left > 0
            && jsonpath_stored_ambiguous(
                path,
                node.left,
                jsonpath_print_priority(path.nodes[node.left].kind) <= priority,
            )
        {
            return true;
        };
        if node.kind != JSONPATH_NODE_REGEX
            && node.right > 0
            && jsonpath_stored_ambiguous(
                path,
                node.right,
                jsonpath_print_priority(path.nodes[node.right].kind) <= priority,
            )
        {
            return true;
        };
    } else if node.kind == JSONPATH_NODE_EXISTS
        || node.kind == JSONPATH_NODE_NOT
        || node.kind == JSONPATH_NODE_IS_UNKNOWN
    {
        if node.next > 0 || jsonpath_stored_ambiguous(path, node.left, false) {
            return true;
        };
    } else if node.kind == JSONPATH_NODE_FILTER {
        if jsonpath_stored_ambiguous(path, node.left, false) {
            return true;
        };
    } else if node.kind == JSONPATH_NODE_INDEX {
        let mut subscript = node.left;
        while subscript > 0 {
            let item = path.nodes[subscript];
            if jsonpath_stored_ambiguous(path, item.left, false)
                || jsonpath_stored_ambiguous(path, item.right, false)
            {
                return true;
            };
            subscript = item.next;
        }
    };
    if node.kind != JSONPATH_NODE_SUBSCRIPT && node.next > 0 {
        return jsonpath_stored_ambiguous(path, node.next, true);
    };
    false
}

fn jsonpath_execution_stored(input: JsonpathValue) -> JsonpathValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonpathValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonpathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonpathValue::StoredText(text) = input {
        // Printed text the server's own grammar rejects lost its grouping in printing, so only
        // the catalog's stored form decides the path.
        let checked = jsonpath_from_text(TextValue::Value(text.clone()), true, true);
        if let JsonpathValue::Error(error) = checked {
            if error.state == JSONPATH_PRINTED_SYNTAX {
                return jsonpath_unresolved(resolution_context(unresolved_flavor));
            };
        };
        let parsed = jsonpath_from_coerced_source_utf8(TextValue::Value(text));
        if let JsonpathValue::Unknown = parsed { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
        if let JsonpathValue::Unimplemented = parsed { unresolved_flavor = 2; };
        if let JsonpathValue::Value(path) = parsed {
            let mut index: usize = 1;
            while index < path.nodes.len() {
                let node = path.nodes[index];
                if node.kind != JSONPATH_NODE_ROOT
                    && node.kind != JSONPATH_NODE_VARIABLE
                    && node.kind != JSONPATH_NODE_STRING
                    && node.kind != JSONPATH_NODE_NUMBER
                    && node.kind != JSONPATH_NODE_NULL
                    && node.kind != JSONPATH_NODE_TRUE
                    && node.kind != JSONPATH_NODE_FALSE
                    && node.kind != JSONPATH_NODE_LAST
                    && node.kind != JSONPATH_NODE_KEY
                    && node.kind != JSONPATH_NODE_ANY_KEY
                    && node.kind != JSONPATH_NODE_ANY_ARRAY
                    && node.kind != JSONPATH_NODE_INDEX
                    && node.kind != JSONPATH_NODE_SUBSCRIPT
                    && node.kind != JSONPATH_NODE_DESCENDANT
                    && node.kind != JSONPATH_NODE_REGEX
                    && node.kind != JSONPATH_NODE_CURRENT
                    && node.kind != JSONPATH_NODE_FILTER
                    && node.kind != JSONPATH_NODE_EXISTS
                    && node.kind != JSONPATH_NODE_NOT
                    && node.kind != JSONPATH_NODE_IS_UNKNOWN
                    && (node.kind < JSONPATH_NODE_PLUS || node.kind > JSONPATH_NODE_STARTS)
                    && jsonpath_method_core(node.kind) == false
                    && jsonpath_temporal_method(node.kind) == false
                    && node.kind != JSONPATH_METHOD_KEYVALUE
                {
                    return jsonpath_unresolved(unresolved_flavor);
                };
                index += 1;
            }
            // The catalog's stored form tells such texts apart, and only the deployment holds it.
            if jsonpath_stored_ambiguous(&path, path.root, true) {
                return jsonpath_unresolved(resolution_context(unresolved_flavor));
            };
            return JsonpathValue::Value(path);
        };
        return jsonpath_unresolved(unresolved_flavor);
    };
    input
}

fn jsonpath_execution_walk(input: JsonpathExecutionContext, existence: bool) -> JsonpathSequence {
    let mut context = input;
    let mut tasks: Vec<JsonpathExecutionTask> = Vec::new();
    let mut count: usize = 1;
    tasks.push(jsonpath_execution_make_task(
        0,
        context.path_root,
        JsonpathReference {
            source: 0,
            node: context.document_root,
        },
        context.lax,
        context.lax,
    ));
    let mut items: Vec<JsonpathReference> = Vec::new();
    let mut item_count: usize = 0;
    let mut numbers: Vec<NumericValue> = Vec::new();
    let mut strings: Vec<TextValue> = Vec::new();
    let mut temporals: Vec<JsonpathTemporalValue> = Vec::new();
    let mut operands: Vec<JsonpathReference> = Vec::new();
    let mut collect_depth: usize = 0;
    let mut collect_base: usize = 0;
    let mut collect_unwrap = false;
    let mut innermost_size: i32 = -1;
    let mut current = JsonpathReference {
        source: 0,
        node: context.document_root,
    };
    let mut exists_stop: usize = 0;
    let mut exists_depth: usize = 0;
    let mut caught_error = false;
    let mut error: u32 = 0;
    let mut reported = make_sql_error(0);
    let mut hard_error = false;
    let mut unknown = false;
    let mut unknown_flavor: i32 = 0;
    while count > 0 && error == 0 && unknown == false {
        count = count - 1;
        let task = tasks[count];
        let value = jsonpath_execution_node(&context, task.reference);
        let mut pending: Vec<JsonpathExecutionTask> = Vec::new();
        let mut computed = NumericValue::Unknown;
        let computed_index = numbers.len();
        let mut computed_text = TextValue::Unknown;
        let computed_text_index = strings.len();
        if task.mode == 1 || task.mode == 3 || task.mode == 5 {
            let mut following = value.next;
            if task.mode == 5 && task.from >= task.to {
                following = 0;
            };
            if following > 0 {
                pending.push(JsonpathExecutionTask {
                    reference: JsonpathReference {
                        source: task.reference.source,
                        node: following,
                    },
                    from: task.from + 1,
                    mode: task.mode,
                    step: task.step,
                    unwrap: task.unwrap,
                    ignore: task.ignore,
                    level: task.level,
                    spec: task.spec,
                    to: task.to,
                    mark: 0,
                    scope: jsonpath_execution_empty_scope(),
                });
            };
            let mut mode: i32 = 0;
            if task.mode == 3 {
                mode = 2;
            };
            let mut selected = jsonpath_execution_make_task(
                mode,
                task.step,
                task.reference,
                task.unwrap,
                task.ignore,
            );
            selected = JsonpathExecutionTask {
                level: task.level,
                mode: selected.mode,
                step: selected.step,
                reference: selected.reference,
                unwrap: selected.unwrap,
                ignore: selected.ignore,
                spec: 0,
                from: 0,
                to: 0,
                mark: 0,
                scope: jsonpath_execution_empty_scope(),
            };
            pending.push(selected);
        };
        if task.mode == 2 {
            let step = context.path_nodes[task.step];
            let within = step.last < 0 || task.level <= usize::try_from(step.last).unwrap_or(0);
            if within {
                if value.child > 0
                    && (step.last < 0 || task.level < usize::try_from(step.last).unwrap_or(0))
                {
                    pending.push(JsonpathExecutionTask {
                        mode: 6,
                        step: task.step,
                        reference: task.reference,
                        level: task.level,
                        unwrap: context.lax,
                        ignore: true,
                        spec: 0,
                        from: 0,
                        to: 0,
                        mark: 0,
                        scope: jsonpath_execution_empty_scope(),
                    });
                };
                let eligible = (step.first >= 0
                    && task.level >= usize::try_from(step.first).unwrap_or(0))
                    || (step.first < 0
                        && step.last < 0
                        && task.level > 0
                        && (value.kind < 5 || value.kind == 7));
                if eligible {
                    pending.push(jsonpath_execution_make_task(
                        0,
                        step.next,
                        task.reference,
                        context.lax,
                        true,
                    ));
                };
            };
        };
        if task.mode == 6 {
            if jsonpath_execution_ordered(
                &context,
                task.reference,
                context.path_nodes[task.step].next,
                collect_depth > 0,
            ) == false
            {
                unknown = true;
                if unknown_flavor < 1 { unknown_flavor = 1; };
            } else {
                pending.push(JsonpathExecutionTask {
                    mode: 3,
                    step: task.step,
                    reference: JsonpathReference {
                        source: task.reference.source,
                        node: value.child,
                    },
                    level: task.level + 1,
                    unwrap: context.lax,
                    ignore: true,
                    spec: 0,
                    from: 0,
                    to: 0,
                    mark: 0,
                    scope: jsonpath_execution_empty_scope(),
                });
            };
        };
        if task.mode == 4 {
            let spec = context.path_nodes[task.spec];
            pending.push(JsonpathExecutionTask {
                mode: 11,
                step: task.step,
                reference: task.reference,
                unwrap: collect_unwrap,
                ignore: task.ignore,
                level: task.level,
                spec: task.spec,
                from: 0,
                to: 0,
                mark: item_count,
                scope: jsonpath_execution_empty_scope(),
            });
            if collect_depth == 0 {
                collect_base = item_count;
            };
            collect_depth += 1;
            collect_unwrap = false;
            pending.push(jsonpath_execution_make_task(
                0,
                spec.left,
                task.reference,
                context.lax,
                task.ignore,
            ));
        };
        if task.mode == 7 {
            let step = context.path_nodes[task.step];
            pending.push(JsonpathExecutionTask {
                mode: 8,
                step: task.step,
                reference: task.reference,
                unwrap: task.unwrap,
                ignore: task.ignore,
                level: item_count,
                spec: 0,
                from: 0,
                to: 0,
                mark: task.mark,
                scope: jsonpath_execution_empty_scope(),
            });
            pending.push(jsonpath_execution_make_task(
                0,
                step.right,
                task.reference,
                context.lax,
                task.ignore,
            ));
        };
        if task.mode == 8 {
            collect_depth = collect_depth - 1;
            collect_unwrap = task.unwrap;
            if task.level - task.mark != 1 || item_count - task.level != 1 {
                error = JSONPATH_EXEC_SINGLETON;
                let mut left_single = task.level - task.mark == 1;
                if left_single {
                    let first = items[task.mark];
                    let mut left = jsonpath_execution_numeric(&context, first);
                    if first.source == 3 {
                        left = numbers[first.node].clone();
                    };
                    if let NumericValue::Null = left {
                        left_single = false;
                    };
                };
                reported = jsonpath_arithmetic_operand_error(context.path_nodes[task.step].kind, left_single == false);
            } else {
                let first = items[task.mark];
                let second = items[task.level];
                let mut left = jsonpath_execution_numeric(&context, first);
                let mut right = jsonpath_execution_numeric(&context, second);
                if first.source == 3 {
                    left = numbers[first.node].clone();
                };
                if second.source == 3 {
                    right = numbers[second.node].clone();
                };
                computed =
                    jsonpath_arithmetic_binary(context.path_nodes[task.step].kind, left, right);
                pending.push(jsonpath_execution_make_task(
                    0,
                    context.path_nodes[task.step].next,
                    JsonpathReference {
                        source: 3,
                        node: numbers.len(),
                    },
                    context.lax,
                    task.ignore,
                ));
            };
            item_count = task.mark;
        };
        if task.mode == 9 {
            collect_depth = collect_depth - 1;
            collect_unwrap = task.unwrap;
            let start = operands.len();
            let mut index = task.mark;
            while index < item_count {
                operands.push(items[index]);
                index += 1;
            }
            item_count = task.mark;
            if operands.len() > start {
                pending.push(JsonpathExecutionTask {
                    mode: 10,
                    step: task.step,
                    reference: task.reference,
                    unwrap: context.lax,
                    ignore: task.ignore,
                    level: start,
                    spec: operands.len(),
                    from: 0,
                    to: 0,
                    mark: 0,
                    scope: jsonpath_execution_empty_scope(),
                });
            };
        };
        if task.mode == 10 {
            let step = context.path_nodes[task.step];
            if task.level + 1 < task.spec {
                pending.push(JsonpathExecutionTask {
                    mode: 10,
                    step: task.step,
                    reference: task.reference,
                    unwrap: task.unwrap,
                    ignore: task.ignore,
                    level: task.level + 1,
                    spec: task.spec,
                    from: 0,
                    to: 0,
                    mark: 0,
                    scope: jsonpath_execution_empty_scope(),
                });
            };
            let selected = operands[task.level];
            let mut number = jsonpath_execution_numeric(&context, selected);
            if selected.source == 3 {
                number = numbers[selected.node].clone();
            };
            let mut numeric = false;
            if let NumericValue::Value(_) = number {
                numeric = true;
            };
            if numeric {
                computed = number;
                if step.kind == JSONPATH_NODE_MINUS {
                    computed = sql__pg_catalog__numeric_uminus__wcmy(computed);
                };
                pending.push(jsonpath_execution_make_task(
                    0,
                    step.next,
                    JsonpathReference {
                        source: 3,
                        node: numbers.len(),
                    },
                    context.lax,
                    task.ignore,
                ));
            } else if context.lax == false
                || step.next > 0
                || ((existence == false || collect_depth > 0)
                    && (exists_stop == 0 || collect_depth != exists_depth))
            {
                error = JSONPATH_EXEC_NUMBER;
                reported = make_sql_error_message(JSONPATH_EXEC_NUMBER, "operand of unary jsonpath operator + is not a numeric value");
                if step.kind == JSONPATH_NODE_MINUS {
                    reported = make_sql_error_message(JSONPATH_EXEC_NUMBER, "operand of unary jsonpath operator - is not a numeric value");
                };
            };
        };
        if task.mode == 11 || task.mode == 12 {
            collect_depth = collect_depth - 1;
            collect_unwrap = task.unwrap;
            let mut index = Int4Value::Error(make_sql_error_message(JSONPATH_EXEC_SUBSCRIPT, "jsonpath array subscript is not a single numeric value"));
            if item_count - task.mark == 1 {
                let selected = items[task.mark];
                let mut number = jsonpath_execution_numeric(&context, selected);
                if selected.source == 3 {
                    number = numbers[selected.node].clone();
                };
                let mut numeric = false;
                if let NumericValue::Value(_) = number {
                    numeric = true;
                };
                if numeric {
                    index = sql__pg_catalog__int4__z4rh(sql__pg_catalog__trunc__dghz(number));
                    if let Int4Value::Error(_) = index {
                        index = Int4Value::Error(make_sql_error_message(JSONPATH_EXEC_SUBSCRIPT, "jsonpath array subscript is out of integer range"));
                    };
                };
            };
            item_count = task.mark;
            if index == Int4Value::Unknown || index == Int4Value::Unimplemented {
                unknown = true;
                if let Int4Value::Unknown = index { if unknown_flavor < 1 { unknown_flavor = 1; }; };
                if let Int4Value::Unimplemented = index { unknown_flavor = 2; };
            };
            let index_error = index.clone();
            if let Int4Value::Error(failure) = index_error {
                error = failure.state;
                reported = failure;
            };
            if let Int4Value::Value(position) = index {
                let spec = context.path_nodes[task.spec];
                if task.mode == 11 && spec.right > 0 {
                    pending.push(JsonpathExecutionTask {
                        mode: 12,
                        step: task.step,
                        reference: task.reference,
                        unwrap: collect_unwrap,
                        ignore: task.ignore,
                        level: task.level,
                        spec: task.spec,
                        from: position,
                        to: 0,
                        mark: item_count,
                        scope: jsonpath_execution_empty_scope(),
                    });
                    if collect_depth == 0 {
                        collect_base = item_count;
                    };
                    collect_depth += 1;
                    collect_unwrap = false;
                    pending.push(jsonpath_execution_make_task(
                        0,
                        spec.right,
                        task.reference,
                        context.lax,
                        task.ignore,
                    ));
                } else {
                    let mut begin = task.from;
                    if task.mode == 11 {
                        begin = position;
                    };
                    pending.push(JsonpathExecutionTask {
                        mode: 13,
                        step: task.step,
                        reference: task.reference,
                        unwrap: context.lax,
                        ignore: task.ignore,
                        level: task.level,
                        spec: task.spec,
                        from: begin,
                        to: position,
                        mark: 0,
                        scope: jsonpath_execution_empty_scope(),
                    });
                };
            };
        };
        if task.mode == 13 {
            let step = context.path_nodes[task.step];
            let spec = context.path_nodes[task.spec];
            let size = task.level as i32;
            if task.ignore == false && (task.from < 0 || task.from > task.to || task.to >= size) {
                error = JSONPATH_EXEC_SUBSCRIPT;
                reported = make_sql_error_message(JSONPATH_EXEC_SUBSCRIPT, "jsonpath array subscript is out of bounds");
            } else {
                if spec.next > 0 {
                    pending.push(JsonpathExecutionTask {
                        mode: 4,
                        step: task.step,
                        reference: task.reference,
                        unwrap: task.unwrap,
                        ignore: task.ignore,
                        level: task.level,
                        spec: spec.next,
                        from: 0,
                        to: 0,
                        mark: 0,
                        scope: jsonpath_execution_empty_scope(),
                    });
                };
                let mut from = task.from;
                let mut to = task.to;
                if from < 0 {
                    from = 0;
                };
                if to >= size {
                    to = size - 1;
                };
                if from <= to {
                    let mut child = task.reference.node;
                    if value.kind == 5 {
                        child = value.child;
                        let mut offset: i32 = 0;
                        while child > 0 && offset < from {
                            child = jsonpath_execution_node(
                                &context,
                                JsonpathReference {
                                    source: task.reference.source,
                                    node: child,
                                },
                            )
                            .next;
                            offset = offset + 1;
                        }
                    };
                    let mut mode: i32 = 0;
                    if value.kind == 5 {
                        mode = 5;
                    };
                    pending.push(JsonpathExecutionTask {
                        mode: mode,
                        step: step.next,
                        reference: JsonpathReference {
                            source: task.reference.source,
                            node: child,
                        },
                        unwrap: context.lax,
                        ignore: task.ignore,
                        level: 0,
                        spec: 0,
                        from: from,
                        to: to,
                        mark: 0,
                        scope: jsonpath_execution_empty_scope(),
                    });
                };
            };
        };
        if task.mode == 14 {
            innermost_size = task.from;
        };
        if task.mode == 15 || task.mode == 16 || task.mode == 17 || task.mode == 23 {
            let step = context.path_nodes[task.step];
            let mut predicate: i32 = 1;
            let mut ready = true;
            if caught_error {
                predicate = 0;
                caught_error = false;
            } else if task.mode == 15 {
                let scope = task.scope;
                pending.push(jsonpath_execution_predicate_task(
                    16,
                    task.step,
                    task.reference,
                    task.ignore,
                    task.mark,
                    item_count,
                    0,
                    scope,
                ));
                collect_unwrap = step.kind != JSONPATH_NODE_STARTS;
                pending.push(jsonpath_execution_make_task(
                    0,
                    step.right,
                    task.reference,
                    context.lax,
                    task.ignore,
                ));
                ready = false;
            } else if task.mode == 17 {
                if item_count > task.mark {
                    predicate = 2;
                };
            } else if task.mode == 23 {
                let mut index = task.mark;
                let mut scanning = true;
                let mut found = false;
                let mut unknown_item = false;
                while index < item_count && scanning && unknown == false && error == 0 {
                    let reference = items[index];
                    let mut text = jsonpath_method_text(&context, reference);
                    if reference.source == 5 {
                        text = strings[reference.node].clone();
                    };
                    let result = jsonpath_regex_predicate(&context, step, reference, text);
                    if result == BoolValue::Unknown || result == BoolValue::Unimplemented {
                        unknown = true;
                        if let BoolValue::Unknown = result { if unknown_flavor < 1 { unknown_flavor = 1; }; };
                        if let BoolValue::Unimplemented = result { unknown_flavor = 2; };
                    };
                    if let BoolValue::Null = result {
                        unknown_item = true;
                        if context.lax == false {
                            predicate = 0;
                            scanning = false;
                        };
                    };
                    if let BoolValue::Value(value) = result {
                        if value {
                            found = true;
                            if context.lax {
                                predicate = 2;
                                scanning = false;
                            };
                        };
                    };
                    if let BoolValue::Error(failure) = result {
                        error = failure.state;
                        reported = failure;
                        hard_error = true;
                    };
                    index += 1;
                }
                if scanning {
                    if found {
                        predicate = 2;
                    } else if unknown_item {
                        predicate = 0;
                    };
                };
            } else {
                let mut left_index = task.mark;
                let mut error_pair = false;
                let mut found_pair = false;
                while left_index < task.level && ready && unknown == false {
                    let mut right_index = task.level;
                    while right_index < item_count && ready && unknown == false {
                        let first = items[left_index];
                        let second = items[right_index];
                        let mut left_number = jsonpath_execution_numeric(&context, first);
                        let mut right_number = jsonpath_execution_numeric(&context, second);
                        if first.source == 3 {
                            left_number = numbers[first.node].clone();
                        };
                        if second.source == 3 {
                            right_number = numbers[second.node].clone();
                        };
                        let mut left_text = TextValue::Unknown;
                        let mut right_text = TextValue::Unknown;
                        if first.source == 5 {
                            left_text = strings[first.node].clone();
                        };
                        if second.source == 5 {
                            right_text = strings[second.node].clone();
                        };
                        let mut result = jsonpath_predicate_pair(
                            &context,
                            step.kind,
                            first,
                            second,
                            left_number,
                            right_number,
                            left_text,
                            right_text,
                        );
                        if first.source == 7
                            && second.source == 7
                            && step.kind != JSONPATH_NODE_STARTS
                        {
                            let comparison = jsonpath_temporal_compare_session(
                                temporals[first.node].clone(),
                                temporals[second.node].clone(),
                                context.use_timezone,
                                context.session_timezone.as_str(),
                            );
                            if comparison == Int4Value::Unknown || comparison == Int4Value::Unimplemented {
                                unknown = true;
                                if let Int4Value::Unknown = comparison { if unknown_flavor < 1 { unknown_flavor = 1; }; };
                                if let Int4Value::Unimplemented = comparison { unknown_flavor = 2; };
                                ready = false;
                            };
                            let comparison_error = comparison.clone();
                            if let Int4Value::Error(failure) = comparison_error {
                                error = failure.state;
                                reported = failure;
                                hard_error = true;
                                ready = false;
                            };
                            if let Int4Value::Value(order) = comparison {
                                let mut matches = false;
                                if step.kind == JSONPATH_NODE_EQ {
                                    matches = order == 0;
                                };
                                if step.kind == JSONPATH_NODE_NE {
                                    matches = order != 0;
                                };
                                if step.kind == JSONPATH_NODE_LT {
                                    matches = order < 0;
                                };
                                if step.kind == JSONPATH_NODE_LE {
                                    matches = order <= 0;
                                };
                                if step.kind == JSONPATH_NODE_GT {
                                    matches = order > 0;
                                };
                                if step.kind == JSONPATH_NODE_GE {
                                    matches = order >= 0;
                                };
                                let mut state: i32 = 1;
                                if matches {
                                    state = 2;
                                };
                                result = JsonpathPredicateValue {
                                    state: state,
                                    deferred: 0,
                                };
                            };
                        };
                        if result.deferred > 0 {
                            unknown = true;
                            if result.deferred > unknown_flavor { unknown_flavor = result.deferred; };
                        } else if result.state == 0 {
                            error_pair = true;
                            if context.lax == false {
                                predicate = 0;
                                ready = false;
                            };
                        } else if result.state == 2 {
                            found_pair = true;
                            if context.lax {
                                predicate = 2;
                                ready = false;
                            };
                        };
                        right_index += 1;
                    }
                    left_index += 1;
                }
                if ready {
                    if found_pair {
                        predicate = 2;
                    } else if error_pair {
                        predicate = 0;
                    };
                };
                ready = true;
            };
            if ready {
                item_count = task.mark;
                collect_depth = task.scope.depth;
                collect_base = task.scope.base;
                collect_unwrap = task.scope.unwrap;
                innermost_size = task.scope.size;
                current = task.scope.current;
                exists_stop = task.scope.exists_stop;
                exists_depth = task.scope.exists_depth;
                pending.push(jsonpath_execution_make_task(
                    0,
                    step.next,
                    JsonpathReference {
                        source: 4,
                        node: usize::try_from(predicate).unwrap_or(0),
                    },
                    context.lax,
                    task.ignore,
                ));
            };
        };
        if task.mode == 18 || task.mode == 19 || task.mode == 20 || task.mode == 21 {
            let step = context.path_nodes[task.step];
            let mut predicate: i32 = 0;
            if item_count - task.mark == 1 {
                predicate = jsonpath_execution_node(&context, items[task.mark]).kind;
            } else {
                error = JSONPATH_EXEC_INTERNAL;
                reported = make_sql_error_message(
                    JSONPATH_EXEC_INTERNAL,
                    "single boolean result is expected",
                );
            };
            item_count = task.mark;
            collect_depth = task.scope.depth;
            collect_base = task.scope.base;
            collect_unwrap = task.scope.unwrap;
            innermost_size = task.scope.size;
            current = task.scope.current;
            exists_stop = task.scope.exists_stop;
            exists_depth = task.scope.exists_depth;
            let mut ready = true;
            if task.mode == 18 {
                if (step.kind == JSONPATH_NODE_AND && predicate == 1)
                    || (step.kind == JSONPATH_NODE_OR && predicate == 2)
                {
                } else {
                    if context.path_nodes[step.right].next > 0 {
                        error = JSONPATH_EXEC_INTERNAL;
                        reported = make_sql_error_message(JSONPATH_EXEC_INTERNAL, "boolean jsonpath item cannot have next item");
                    } else {
                        pending.push(jsonpath_execution_predicate_task(
                            19,
                            task.step,
                            task.reference,
                            task.ignore,
                            item_count,
                            0,
                            predicate,
                            task.scope,
                        ));
                        if collect_depth == 0 {
                            collect_base = item_count;
                        };
                        collect_depth += 1;
                        collect_unwrap = false;
                        exists_stop = 0;
                        exists_depth = 0;
                        pending.push(jsonpath_execution_make_task(
                            0,
                            step.right,
                            task.reference,
                            context.lax,
                            task.ignore,
                        ));
                    };
                    ready = false;
                };
            } else if task.mode == 19 {
                if (step.kind == JSONPATH_NODE_AND && predicate == 2)
                    || (step.kind == JSONPATH_NODE_OR && predicate == 1)
                {
                    predicate = task.from;
                };
            } else if task.mode == 20 {
                if step.kind == JSONPATH_NODE_NOT {
                    if predicate == 1 {
                        predicate = 2;
                    } else if predicate == 2 {
                        predicate = 1;
                    };
                } else {
                    if predicate == 0 {
                        predicate = 2;
                    } else {
                        predicate = 1;
                    };
                };
            } else {
                if predicate == 2 {
                    pending.push(jsonpath_execution_make_task(
                        0,
                        step.next,
                        task.reference,
                        context.lax,
                        task.ignore,
                    ));
                };
                ready = false;
            };
            if ready {
                pending.push(jsonpath_execution_make_task(
                    0,
                    step.next,
                    JsonpathReference {
                        source: 4,
                        node: usize::try_from(predicate).unwrap_or(0),
                    },
                    context.lax,
                    task.ignore,
                ));
            };
        };
        if task.mode == 22 {
            let entry = jsonpath_execution_node(
                &context,
                JsonpathReference {
                    source: task.reference.source,
                    node: task.spec,
                },
            );
            if entry.next > 0 {
                pending.push(jsonpath_keyvalue_task(
                    task.step,
                    task.reference,
                    entry.next,
                    task.ignore,
                ));
            };
            let payload = jsonpath_keyvalue_build(&context, task.reference, task.spec);
            let admission = jsonb_storage_admission(&payload);
            if admission == BoolValue::Unknown || admission == BoolValue::Unimplemented {
                unknown = true;
                if let BoolValue::Unknown = admission { if unknown_flavor < 1 { unknown_flavor = 1; }; };
                if let BoolValue::Unimplemented = admission { unknown_flavor = 2; };
            };
            if let BoolValue::Error(failure) = admission {
                error = failure.state;
                reported = failure;
            };
            if error == 0 && unknown == false {
                let offsets = jsonb_ordered_object_offsets(&payload, context.utf8);
                let root = context.generated_nodes.len();
                let base = root - 1;
                let character_base = context.generated_characters.len();
                let identity = context.next_generated_id;
                let mut generated_nodes = context.generated_nodes;
                let mut generated_characters = context.generated_characters;
                let mut generated_ids = context.generated_ids;
                let mut position: usize = 0;
                while position < payload.characters.len() {
                    generated_characters.push(payload.characters[position]);
                    position += 1;
                }
                position = 1;
                while position < payload.nodes.len() {
                    let node = payload.nodes[position];
                    let mut child: usize = 0;
                    let mut next: usize = 0;
                    if node.child > 0 {
                        child = node.child + base;
                    };
                    if node.next > 0 {
                        next = node.next + base;
                    };
                    generated_nodes.push(JsonbNode {
                        kind: node.kind,
                        child: child,
                        next: next,
                        key_start: node.key_start + character_base,
                        key_end: node.key_end + character_base,
                        text_start: node.text_start + character_base,
                        text_end: node.text_end + character_base,
                    });
                    generated_ids.push(jsonpath_keyvalue_add_base(
                        offsets[position].clone(),
                        identity,
                    ));
                    position += 1;
                }
                context = JsonpathExecutionContext {
                    document_characters: context.document_characters,
                    document_nodes: context.document_nodes,
                    document_root: context.document_root,
                    variables_characters: context.variables_characters,
                    variables_nodes: context.variables_nodes,
                    variables_root: context.variables_root,
                    literal_nodes: context.literal_nodes,
                    path_characters: context.path_characters,
                    path_nodes: context.path_nodes,
                    path_root: context.path_root,
                    lax: context.lax,
                    utf8: context.utf8,
                    c_collation: context.c_collation,
                    ctype: context.ctype,
                    use_timezone: context.use_timezone,
                    session_timezone: context.session_timezone,
                    abbreviations_default: context.abbreviations_default,
                    time_locale_c: context.time_locale_c,
                    regex_profile_supplied: context.regex_profile_supplied,
                    regex_profile_ranges: context.regex_profile_ranges,
                    regex_profile_cases: context.regex_profile_cases,
                    ordered_result: context.ordered_result,
                    document_ids: context.document_ids,
                    variables_ids: context.variables_ids,
                    generated_nodes: generated_nodes,
                    generated_characters: generated_characters,
                    generated_ids: generated_ids,
                    next_generated_id: jsonpath_keyvalue_next_identity(identity),
                };
                pending.push(jsonpath_execution_make_task(
                    0,
                    context.path_nodes[task.step].next,
                    JsonpathReference {
                        source: 6,
                        node: root,
                    },
                    context.lax,
                    task.ignore,
                ));
            };
        };
        if task.mode == 0 && task.step == 0 {
            if collect_depth > 0 && collect_unwrap && context.lax && task.unwrap && value.kind == 5
            {
                if value.child > 0 {
                    pending.push(jsonpath_execution_make_task(
                        1,
                        0,
                        JsonpathReference {
                            source: task.reference.source,
                            node: value.child,
                        },
                        false,
                        task.ignore,
                    ));
                };
            } else {
                if item_count < items.len() {
                    items[item_count] = task.reference;
                } else {
                    items.push(task.reference);
                };
                item_count += 1;
                if context.lax && exists_stop > 0 && collect_depth == exists_depth {
                    count = exists_stop;
                } else if existence && context.lax && collect_depth == 0 {
                    count = 0;
                };
            };
        };
        if task.mode == 0 && task.step > 0 {
            let step = context.path_nodes[task.step];
            if step.kind == JSONPATH_NODE_ROOT {
                pending.push(jsonpath_execution_make_task(
                    0,
                    step.next,
                    JsonpathReference {
                        source: 0,
                        node: context.document_root,
                    },
                    context.lax,
                    task.ignore,
                ));
            } else if step.kind == JSONPATH_NODE_VARIABLE {
                let selected = jsonpath_execution_member(
                    &context,
                    JsonpathReference {
                        source: 1,
                        node: context.variables_root,
                    },
                    task.step,
                );
                if selected == 0 {
                    let mut var_name = String::new();
                    let mut cursor = step.text_start;
                    while cursor < step.text_end {
                        var_name.push(context.path_characters[cursor]);
                        cursor += 1;
                    }
                    error = JSONPATH_EXEC_VARIABLE;
                    reported = sql_error_with_text(
                        JSONPATH_EXEC_VARIABLE,
                        "could not find jsonpath variable \"",
                        var_name.as_str(),
                        "\"",
                    );
                } else {
                    pending.push(jsonpath_execution_make_task(
                        0,
                        step.next,
                        JsonpathReference {
                            source: 1,
                            node: selected,
                        },
                        context.lax,
                        task.ignore,
                    ));
                };
            } else if step.kind == JSONPATH_NODE_STRING
                || step.kind == JSONPATH_NODE_NUMBER
                || step.kind == JSONPATH_NODE_NULL
                || step.kind == JSONPATH_NODE_TRUE
                || step.kind == JSONPATH_NODE_FALSE
            {
                pending.push(jsonpath_execution_make_task(
                    0,
                    step.next,
                    JsonpathReference {
                        source: 2,
                        node: task.step,
                    },
                    context.lax,
                    task.ignore,
                ));
            } else if step.kind == JSONPATH_NODE_KEY || step.kind == JSONPATH_NODE_ANY_KEY {
                if value.kind == 6 {
                    if step.kind == JSONPATH_NODE_KEY {
                        let selected =
                            jsonpath_execution_member(&context, task.reference, task.step);
                        if selected > 0 {
                            pending.push(jsonpath_execution_make_task(
                                0,
                                step.next,
                                JsonpathReference {
                                    source: task.reference.source,
                                    node: selected,
                                },
                                context.lax,
                                task.ignore,
                            ));
                        } else if task.ignore == false {
                            let mut key_name = String::new();
                            let mut cursor = step.text_start;
                            while cursor < step.text_end {
                                key_name.push(context.path_characters[cursor]);
                                cursor += 1;
                            }
                            error = JSONPATH_EXEC_MEMBER;
                            reported = sql_error_with_text(
                                JSONPATH_EXEC_MEMBER,
                                "JSON object does not contain key \"",
                                key_name.as_str(),
                                "\"",
                            );
                        };
                    } else if jsonpath_execution_ordered(
                        &context,
                        task.reference,
                        step.next,
                        collect_depth > 0,
                    ) == false
                    {
                        unknown = true;
                        if unknown_flavor < 1 { unknown_flavor = 1; };
                    } else if value.child > 0 {
                        pending.push(jsonpath_execution_make_task(
                            1,
                            step.next,
                            JsonpathReference {
                                source: task.reference.source,
                                node: value.child,
                            },
                            context.lax,
                            task.ignore,
                        ));
                    };
                } else if value.kind == 5 && task.unwrap {
                    if value.child > 0 {
                        pending.push(jsonpath_execution_make_task(
                            1,
                            task.step,
                            JsonpathReference {
                                source: task.reference.source,
                                node: value.child,
                            },
                            false,
                            task.ignore,
                        ));
                    };
                } else if task.ignore == false {
                    error = JSONPATH_EXEC_MEMBER;
                    reported = make_sql_error_message(JSONPATH_EXEC_MEMBER, "jsonpath member accessor can only be applied to an object");
                    if step.kind == JSONPATH_NODE_ANY_KEY {
                        error = JSONPATH_EXEC_OBJECT;
                        reported = make_sql_error_message(JSONPATH_EXEC_OBJECT, "jsonpath wildcard member accessor can only be applied to an object");
                    };
                };
            } else if step.kind == JSONPATH_NODE_ANY_ARRAY {
                if value.kind == 5 {
                    if value.child > 0 {
                        pending.push(jsonpath_execution_make_task(
                            1,
                            step.next,
                            JsonpathReference {
                                source: task.reference.source,
                                node: value.child,
                            },
                            context.lax,
                            task.ignore,
                        ));
                    };
                } else if context.lax {
                    pending.push(jsonpath_execution_make_task(
                        0,
                        step.next,
                        task.reference,
                        true,
                        task.ignore,
                    ));
                } else if task.ignore == false {
                    error = JSONPATH_EXEC_ARRAY;
                    reported = make_sql_error_message(JSONPATH_EXEC_ARRAY, "jsonpath wildcard array accessor can only be applied to an array");
                };
            } else if step.kind == JSONPATH_NODE_INDEX {
                if value.kind == 5 || context.lax {
                    let mut size: i32 = 1;
                    if value.kind == 5 {
                        size = 0;
                        let mut child = value.child;
                        while child > 0 {
                            size = size + 1;
                            child = jsonpath_execution_node(
                                &context,
                                JsonpathReference {
                                    source: task.reference.source,
                                    node: child,
                                },
                            )
                            .next;
                        }
                    };
                    pending.push(JsonpathExecutionTask {
                        mode: 14,
                        step: 0,
                        reference: task.reference,
                        unwrap: false,
                        ignore: task.ignore,
                        level: 0,
                        spec: 0,
                        from: innermost_size,
                        to: 0,
                        mark: 0,
                        scope: jsonpath_execution_empty_scope(),
                    });
                    innermost_size = size;
                    pending.push(JsonpathExecutionTask {
                        mode: 4,
                        step: task.step,
                        reference: task.reference,
                        unwrap: context.lax,
                        ignore: task.ignore,
                        level: usize::try_from(size).unwrap_or(0),
                        spec: step.left,
                        from: 0,
                        to: 0,
                        mark: 0,
                        scope: jsonpath_execution_empty_scope(),
                    });
                } else if task.ignore == false {
                    error = JSONPATH_EXEC_ARRAY;
                    reported = make_sql_error_message(JSONPATH_EXEC_ARRAY, "jsonpath array accessor can only be applied to an array");
                };
            } else if step.kind == JSONPATH_NODE_LAST {
                if innermost_size < 0 {
                    unknown = true;
                    unknown_flavor = 2;
                } else {
                    let text = int4_to_text(Int4Value::Value(innermost_size - 1));
                    if let TextValue::Value(number) = text {
                        computed = make_numeric_value(number.as_str());
                    };
                    pending.push(jsonpath_execution_make_task(
                        0,
                        step.next,
                        JsonpathReference {
                            source: 3,
                            node: numbers.len(),
                        },
                        context.lax,
                        task.ignore,
                    ));
                };
            } else if step.kind >= JSONPATH_NODE_PLUS && step.kind <= JSONPATH_NODE_MOD {
                let mut mode: i32 = 7;
                if step.kind == JSONPATH_NODE_PLUS || step.kind == JSONPATH_NODE_MINUS {
                    mode = 9;
                };
                pending.push(JsonpathExecutionTask {
                    mode: mode,
                    step: task.step,
                    reference: task.reference,
                    unwrap: collect_unwrap,
                    ignore: task.ignore,
                    level: 0,
                    spec: 0,
                    from: 0,
                    to: 0,
                    mark: item_count,
                    scope: jsonpath_execution_empty_scope(),
                });
                if collect_depth == 0 {
                    collect_base = item_count;
                };
                collect_depth += 1;
                collect_unwrap = true;
                pending.push(jsonpath_execution_make_task(
                    0,
                    step.left,
                    task.reference,
                    context.lax,
                    task.ignore,
                ));
            } else if step.kind == JSONPATH_NODE_CURRENT {
                pending.push(jsonpath_execution_make_task(
                    0,
                    step.next,
                    current,
                    context.lax,
                    task.ignore,
                ));
            } else if (step.kind >= JSONPATH_NODE_EQ && step.kind <= JSONPATH_NODE_GE)
                || step.kind == JSONPATH_NODE_STARTS
                || step.kind == JSONPATH_NODE_EXISTS
                || step.kind == JSONPATH_NODE_REGEX
            {
                let scope = jsonpath_execution_saved_scope(
                    current,
                    innermost_size,
                    collect_depth,
                    collect_base,
                    collect_unwrap,
                    exists_stop,
                    exists_depth,
                );
                let mut mode: i32 = 15;
                if step.kind == JSONPATH_NODE_EXISTS {
                    mode = 17;
                };
                if step.kind == JSONPATH_NODE_REGEX {
                    mode = 23;
                };
                pending.push(jsonpath_execution_predicate_task(
                    mode,
                    task.step,
                    task.reference,
                    task.ignore,
                    item_count,
                    0,
                    0,
                    scope,
                ));
                if collect_depth == 0 {
                    collect_base = item_count;
                };
                collect_depth += 1;
                collect_unwrap = step.kind != JSONPATH_NODE_EXISTS;
                exists_stop = 0;
                exists_depth = 0;
                if step.kind == JSONPATH_NODE_EXISTS && context.lax {
                    exists_stop = count + 1;
                    exists_depth = collect_depth;
                };
                pending.push(jsonpath_execution_make_task(
                    0,
                    step.left,
                    task.reference,
                    context.lax,
                    task.ignore,
                ));
            } else if step.kind == JSONPATH_NODE_AND
                || step.kind == JSONPATH_NODE_OR
                || step.kind == JSONPATH_NODE_NOT
                || step.kind == JSONPATH_NODE_IS_UNKNOWN
                || step.kind == JSONPATH_NODE_FILTER
            {
                if step.kind == JSONPATH_NODE_FILTER && task.unwrap && value.kind == 5 {
                    if value.child > 0 {
                        pending.push(jsonpath_execution_make_task(
                            1,
                            task.step,
                            JsonpathReference {
                                source: task.reference.source,
                                node: value.child,
                            },
                            false,
                            task.ignore,
                        ));
                    };
                } else if context.path_nodes[step.left].next > 0 {
                    error = JSONPATH_EXEC_INTERNAL;
                    reported = make_sql_error_message(JSONPATH_EXEC_INTERNAL, "boolean jsonpath item cannot have next item");
                } else {
                    let scope = jsonpath_execution_saved_scope(
                        current,
                        innermost_size,
                        collect_depth,
                        collect_base,
                        collect_unwrap,
                        exists_stop,
                        exists_depth,
                    );
                    let mut mode: i32 = 18;
                    if step.kind == JSONPATH_NODE_NOT || step.kind == JSONPATH_NODE_IS_UNKNOWN {
                        mode = 20;
                    };
                    if step.kind == JSONPATH_NODE_FILTER {
                        mode = 21;
                        current = task.reference;
                    };
                    pending.push(jsonpath_execution_predicate_task(
                        mode,
                        task.step,
                        task.reference,
                        task.ignore,
                        item_count,
                        0,
                        0,
                        scope,
                    ));
                    if collect_depth == 0 {
                        collect_base = item_count;
                    };
                    collect_depth += 1;
                    collect_unwrap = false;
                    exists_stop = 0;
                    exists_depth = 0;
                    pending.push(jsonpath_execution_make_task(
                        0,
                        step.left,
                        task.reference,
                        context.lax,
                        task.ignore,
                    ));
                };
            } else if step.kind == JSONPATH_METHOD_KEYVALUE {
                if value.kind == 5 && task.unwrap {
                    if value.child > 0 {
                        pending.push(jsonpath_execution_make_task(
                            1,
                            task.step,
                            JsonpathReference {
                                source: task.reference.source,
                                node: value.child,
                            },
                            false,
                            task.ignore,
                        ));
                    };
                } else if value.kind != 6 {
                    error = JSONPATH_EXEC_OBJECT;
                    reported = make_sql_error_message(JSONPATH_EXEC_OBJECT, "jsonpath item method .keyvalue() can only be applied to an object");
                } else if value.child > 0 {
                    let terminal_exists = context.lax
                        && step.next == 0
                        && ((existence && collect_depth == 0)
                            || (exists_stop > 0 && collect_depth == exists_depth));
                    if terminal_exists {
                        pending.push(jsonpath_execution_make_task(
                            0,
                            0,
                            task.reference,
                            false,
                            task.ignore,
                        ));
                    } else if jsonpath_execution_ordered(
                        &context,
                        task.reference,
                        step.next,
                        collect_depth > 0,
                    ) == false
                    {
                        unknown = true;
                        if unknown_flavor < 1 { unknown_flavor = 1; };
                    } else {
                        pending.push(jsonpath_keyvalue_task(
                            task.step,
                            task.reference,
                            value.child,
                            task.ignore,
                        ));
                    };
                };
            } else if jsonpath_temporal_method(step.kind) {
                if task.unwrap && value.kind == 5 {
                    if value.child > 0 {
                        pending.push(jsonpath_execution_make_task(
                            1,
                            task.step,
                            JsonpathReference {
                                source: task.reference.source,
                                node: value.child,
                            },
                            false,
                            task.ignore,
                        ));
                    };
                } else {
                    let mut text = jsonpath_method_text(&context, task.reference);
                    if task.reference.source == 5 {
                        text = strings[task.reference.node].clone();
                    };
                    let temporal = jsonpath_temporal_apply(&context, step, text, value.kind);
                    if temporal.error > 0 {
                        error = temporal.error;
                        reported =
                            make_sql_error_owned(temporal.error, temporal.error_message.clone());
                        hard_error = temporal.hard;
                    };
                    if temporal.unknown {
                        unknown = true;
                        if temporal.flavor > unknown_flavor { unknown_flavor = temporal.flavor; };
                    };
                    if temporal.kind > 0 && temporal.error == 0 && temporal.unknown == false {
                        let index = temporals.len();
                        temporals.push(temporal);
                        pending.push(jsonpath_execution_make_task(
                            0,
                            step.next,
                            JsonpathReference {
                                source: 7,
                                node: index,
                            },
                            context.lax,
                            task.ignore,
                        ));
                    };
                };
            } else if jsonpath_method_core(step.kind) {
                if step.kind == JSONPATH_METHOD_TYPE {
                    let mut type_index = value.kind;
                    if task.reference.source == 7 {
                        type_index = 6 + temporals[task.reference.node].kind;
                    };
                    pending.push(jsonpath_execution_make_task(
                        0,
                        step.next,
                        JsonpathReference {
                            source: 2,
                            node: context.path_nodes.len()
                                + usize::try_from(type_index).unwrap_or(0),
                        },
                        context.lax,
                        task.ignore,
                    ));
                } else if step.kind == JSONPATH_METHOD_SIZE {
                    let mut size: i32 = 1;
                    if value.kind == 5 {
                        size = 0;
                        let mut child = value.child;
                        while child > 0 {
                            size = size + 1;
                            child = jsonpath_execution_node(
                                &context,
                                JsonpathReference {
                                    source: task.reference.source,
                                    node: child,
                                },
                            )
                            .next;
                        }
                    } else if context.lax == false {
                        if task.ignore == false {
                            error = JSONPATH_EXEC_ARRAY;
                            reported = make_sql_error_message(JSONPATH_EXEC_ARRAY, "jsonpath item method .size() can only be applied to an array");
                        };
                        size = -1;
                    };
                    if size >= 0 {
                        let text = int4_to_text(Int4Value::Value(size));
                        if let TextValue::Value(number) = text {
                            computed = make_numeric_value(number.as_str());
                        };
                        pending.push(jsonpath_execution_make_task(
                            0,
                            step.next,
                            JsonpathReference {
                                source: 3,
                                node: numbers.len(),
                            },
                            context.lax,
                            task.ignore,
                        ));
                    };
                } else if task.unwrap && value.kind == 5 {
                    if value.child > 0 {
                        pending.push(jsonpath_execution_make_task(
                            1,
                            task.step,
                            JsonpathReference {
                                source: task.reference.source,
                                node: value.child,
                            },
                            false,
                            task.ignore,
                        ));
                    };
                } else {
                    let mut number = jsonpath_execution_numeric(&context, task.reference);
                    if task.reference.source == 3 {
                        number = numbers[task.reference.node].clone();
                    };
                    let mut text = jsonpath_method_text(&context, task.reference);
                    if task.reference.source == 5 {
                        text = strings[task.reference.node].clone();
                    };
                    let mut source: i32 = 3;
                    let mut node = numbers.len();
                    if step.kind == JSONPATH_METHOD_STRING {
                        if task.reference.source == 7 {
                            computed_text =
                                jsonpath_temporal_render(temporals[task.reference.node].clone());
                        } else {
                            computed_text =
                                jsonpath_conversion_string_value(number, text, value.kind);
                        };
                        source = 5;
                        node = strings.len();
                    } else if step.kind == JSONPATH_METHOD_BOOLEAN {
                        let result = jsonpath_conversion_boolean_value(number, text, value.kind);
                        source = 4;
                        node = 0;
                        if let BoolValue::Value(value) = result {
                            node = 1;
                            if value {
                                node = 2;
                            };
                        };
                        if result == BoolValue::Unknown || result == BoolValue::Unimplemented {
                            unknown = true;
                            if let BoolValue::Unknown = result { if unknown_flavor < 1 { unknown_flavor = 1; }; };
                            if let BoolValue::Unimplemented = result { unknown_flavor = 2; };
                        };
                        if let BoolValue::Error(failure) = result {
                            error = failure.state;
                            reported = failure;
                        };
                    } else if jsonpath_conversion_kind(step.kind) {
                        computed = jsonpath_conversion_numeric_value(
                            &context, step, number, text, value.kind,
                        );
                    } else {
                        computed = jsonpath_method_numeric(step.kind, number, text, value.kind);
                    };
                    pending.push(jsonpath_execution_make_task(
                        0,
                        step.next,
                        JsonpathReference {
                            source: source,
                            node: node,
                        },
                        context.lax,
                        task.ignore,
                    ));
                };
            } else if step.kind == JSONPATH_NODE_DESCENDANT {
                pending.push(jsonpath_execution_make_task(
                    2,
                    task.step,
                    task.reference,
                    context.lax,
                    true,
                ));
            } else {
                unknown = true;
                unknown_flavor = 2;
            };
        };
        let mut computed_unknown = false;
        let mut computed_flavor: i32 = 0;
        let mut numeric_unknown_computed_1 = false; if let NumericValue::Unknown = computed { numeric_unknown_computed_1 = true; }; let mut numeric_unimplemented_computed_2 = false; if let NumericValue::Unimplemented = computed { numeric_unimplemented_computed_2 = true; };
        if numeric_unknown_computed_1 || numeric_unimplemented_computed_2 {
            computed_unknown = true;
        };
        if let NumericValue::Unknown = computed { computed_flavor = 1; };
        if let NumericValue::Unimplemented = computed { computed_flavor = 2; };
        let computed_error = computed.clone();
        if let NumericValue::Error(failure) = computed_error {
            error = failure.state;
            reported = failure;
        };
        if let NumericValue::Value(number_numeric) = computed {
            let number = numeric_text(&number_numeric);
            numbers.push(make_numeric_value(number.as_str()));
        };
        let mut text_unknown = false;
        let mut text_flavor: i32 = 0;
        if (computed_text == TextValue::Unknown || computed_text == TextValue::Unimplemented) || computed_text == TextValue::NonNull {
            text_unknown = true;
        };
        if let TextValue::Unknown = computed_text { text_flavor = 1; };
        if let TextValue::NonNull = computed_text { text_flavor = 1; };
        if let TextValue::Unimplemented = computed_text { text_flavor = 2; };
        let computed_text_error = computed_text.clone();
        if let TextValue::Error(failure) = computed_text_error {
            error = failure.state;
            reported = failure;
        };
        if let TextValue::Value(value) = computed_text {
            strings.push(TextValue::Value(value));
        };
        let mut index: usize = 0;
        while index < pending.len() {
            if text_unknown
                && pending[index].reference.source == 5
                && pending[index].reference.node == computed_text_index
            {
                unknown = true;
                if text_flavor > unknown_flavor { unknown_flavor = text_flavor; };
            };
            if computed_unknown {
                if pending[index].reference.source == 3
                    && pending[index].reference.node == computed_index
                {
                    unknown = true;
                    if computed_flavor > unknown_flavor { unknown_flavor = computed_flavor; };
                };
            };
            if count < tasks.len() {
                tasks[count] = pending[index];
            } else {
                tasks.push(pending[index]);
            };
            count += 1;
            index += 1;
        }
        if error > 0
            && hard_error == false
            && error != JSONPATH_EXEC_VARIABLE
            && error != JSONPATH_EXEC_INTERNAL
            && error != JSONPATH_EXEC_PROGRAM_LIMIT
        {
            let mut position = count;
            let mut handled = false;
            while position > 0 && handled == false {
                position = position - 1;
                let frame = tasks[position];
                if frame.mode == 15 || frame.mode == 16 || frame.mode == 17 || frame.mode == 23 {
                    item_count = frame.mark;
                    collect_depth = frame.scope.depth;
                    collect_base = frame.scope.base;
                    collect_unwrap = frame.scope.unwrap;
                    innermost_size = frame.scope.size;
                    current = frame.scope.current;
                    exists_stop = frame.scope.exists_stop;
                    exists_depth = frame.scope.exists_depth;
                    count = position + 1;
                    caught_error = true;
                    error = 0;
                    reported = make_sql_error(0);
                    handled = true;
                };
            }
        };
    }
    if collect_depth > 0 {
        item_count = collect_base;
    };
    let mut selected: Vec<JsonpathReference> = Vec::new();
    let mut index: usize = 0;
    while index < item_count {
        selected.push(items[index]);
        index += 1;
    }
    if unknown && unknown_flavor == 0 {
        unknown_flavor = 2;
    };
    JsonpathSequence {
        items: selected,
        numbers: numbers,
        strings: strings,
        temporals: temporals,
        generated_nodes: context.generated_nodes,
        generated_characters: context.generated_characters,
        error: error,
        reported: reported,
        hard_error: hard_error,
        unknown: unknown,
        flavor: unknown_flavor,
    }
}

#[derive(Clone, Copy)]
struct JsonpathCopyTask {
    reference: JsonpathReference,
    parent: usize,
    siblings: bool,
}

fn jsonpath_execution_output(
    context: &JsonpathExecutionContext,
    sequence: &JsonpathSequence,
    array: bool,
) -> JsonbValue {
    let unresolved_flavor: i32 = 0;
    if array == false && sequence.items.len() == 0 {
        return JsonbValue::Null;
    };
    let mut nodes: Vec<JsonbNode> = Vec::new();
    let mut characters: Vec<char> = Vec::new();
    let empty = JsonbNode {
        kind: 0,
        child: 0,
        next: 0,
        key_start: 0,
        key_end: 0,
        text_start: 0,
        text_end: 0,
    };
    nodes.push(empty);
    let mut tails: Vec<usize> = Vec::new();
    tails.push(0);
    if array {
        nodes.push(JsonbNode {
            kind: 5,
            child: 0,
            next: 0,
            key_start: 0,
            key_end: 0,
            text_start: 0,
            text_end: 0,
        });
        tails.push(0);
    };
    let mut item: usize = 0;
    while item < sequence.items.len() && (array || item == 0) {
        let mut tasks: Vec<JsonpathCopyTask> = Vec::new();
        let mut count: usize = 1;
        let mut parent: usize = 0;
        if array {
            parent = 1;
        };
        tasks.push(JsonpathCopyTask {
            reference: sequence.items[item],
            parent: parent,
            siblings: false,
        });
        while count > 0 {
            count = count - 1;
            let task = tasks[count];
            let node = jsonpath_execution_result_node(context, sequence, task.reference);
            // A keyvalue id without text is a byte offset that waits on the server's encoding.
            if node.kind == 3 && task.reference.source == 6 && node.text_start == node.text_end {
                return jsonb_unresolved(resolution_context(unresolved_flavor));
            };
            let key_start = characters.len();
            if task.parent > 0 && nodes[task.parent].kind == 6 {
                let mut position = node.key_start;
                while position < node.key_end {
                    characters.push(jsonpath_execution_result_character(
                        context,
                        sequence,
                        task.reference.source,
                        position,
                    ));
                    position += 1;
                }
            };
            let key_end = characters.len();
            let text_start = characters.len();
            if task.reference.source == 3 {
                let number = sequence.numbers[task.reference.node].clone();
                if let NumericValue::Value(text_numeric) = number {
                    let text = numeric_text(&text_numeric);
                    let content: Vec<char> = text.chars().collect();
                    let mut position: usize = 0;
                    while position < content.len() {
                        characters.push(content[position]);
                        position += 1;
                    }
                };
            };
            if task.reference.source == 5 {
                let text = sequence.strings[task.reference.node].clone();
                if let TextValue::Value(value) = text {
                    let content: Vec<char> = value.chars().collect();
                    let mut position: usize = 0;
                    while position < content.len() {
                        characters.push(content[position]);
                        position += 1;
                    }
                };
            };
            if task.reference.source == 7 {
                let rendered =
                    jsonpath_temporal_render(sequence.temporals[task.reference.node].clone());
                if let TextValue::Error(failure) = rendered {
                    return JsonbValue::Error(failure);
                };
                let mut condition_flavor_2023_16: i32 = unresolved_flavor; if let TextValue::Unknown = rendered { if condition_flavor_2023_16 < 1 { condition_flavor_2023_16 = 1; }; }; if let TextValue::Unimplemented = rendered { condition_flavor_2023_16 = 2; }; if (rendered == TextValue::Unknown || rendered == TextValue::Unimplemented) || rendered == TextValue::NonNull {
                    return jsonb_unresolved(condition_flavor_2023_16);
                };
                if let TextValue::Value(text) = rendered {
                    let content: Vec<char> = text.chars().collect();
                    let mut position: usize = 0;
                    while position < content.len() {
                        characters.push(content[position]);
                        position += 1;
                    }
                };
            };
            let mut position = node.text_start;
            while position < node.text_end {
                characters.push(jsonpath_execution_result_character(
                    context,
                    sequence,
                    task.reference.source,
                    position,
                ));
                position += 1;
            }
            let index = nodes.len();
            let mut output_kind = node.kind;
            if task.reference.source == 7 {
                output_kind = 4;
            };
            nodes.push(JsonbNode {
                kind: output_kind,
                child: 0,
                next: 0,
                key_start: key_start,
                key_end: key_end,
                text_start: text_start,
                text_end: characters.len(),
            });
            tails.push(0);
            if task.parent > 0 {
                if tails[task.parent] == 0 {
                    nodes[task.parent] = jsonb_format_child(nodes[task.parent], index);
                } else {
                    let tail = tails[task.parent];
                    nodes[tail] = jsonb_edit_link(nodes[tail], index);
                };
                tails[task.parent] = index;
            };
            if task.siblings && node.next > 0 {
                let next = JsonpathCopyTask {
                    reference: JsonpathReference {
                        source: task.reference.source,
                        node: node.next,
                    },
                    parent: task.parent,
                    siblings: true,
                };
                if count < tasks.len() {
                    tasks[count] = next;
                } else {
                    tasks.push(next);
                };
                count += 1;
            };
            if node.child > 0 {
                let next = JsonpathCopyTask {
                    reference: JsonpathReference {
                        source: task.reference.source,
                        node: node.child,
                    },
                    parent: index,
                    siblings: true,
                };
                if count < tasks.len() {
                    tasks[count] = next;
                } else {
                    tasks.push(next);
                };
                count += 1;
            };
        }
        item += 1;
    }
    jsonb_rebuild(
        JsonbValue::Value(JsonbPayload {
            characters: characters,
            nodes: nodes,
            root: 1,
        }),
        true,
    )
}

fn jsonpath_execution_boolean(value: bool) -> JsonbValue {
    if value {
        return jsonb_from_text(TextValue::Value("true".to_owned()));
    };
    jsonb_from_text(TextValue::Value("false".to_owned()))
}

pub fn jsonpath_empty_regex_profile_facts() -> Vec<usize> {
    let facts: Vec<usize> = Vec::new();
    facts
}

fn jsonpath_evaluate(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    mode: i32,
    utf8: bool,
    operator: bool,
    c_collation: bool,
    ctype: i32,
    use_timezone: bool,
) -> JsonbValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        mode,
        utf8,
        operator,
        c_collation,
        ctype,
        use_timezone,
        "",
        false,
        false,
        false,
        profile_ranges,
        profile_cases,
    )
}

fn jsonpath_evaluate_session(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    mode: i32,
    utf8: bool,
    operator: bool,
    c_collation: bool,
    ctype: i32,
    use_timezone: bool,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = document { unresolved_flavor = 1; };
    if let JsonpathValue::Unknown = path { unresolved_flavor = 1; };
    if let JsonbValue::Unknown = variables { unresolved_flavor = 1; };
    if let BoolValue::Unknown = silent { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = document { unresolved_flavor = 2; };
    if let JsonpathValue::Unimplemented = path { unresolved_flavor = 2; };
    if let JsonbValue::Unimplemented = variables { unresolved_flavor = 2; };
    if let BoolValue::Unimplemented = silent { unresolved_flavor = 2; };
    if let JsonbValue::Error(error) = document {
        return JsonbValue::Error(error);
    };
    if let JsonpathValue::Error(error) = path {
        return JsonbValue::Error(error);
    };
    if let JsonbValue::Error(error) = variables {
        return JsonbValue::Error(error);
    };
    if let BoolValue::Error(error) = silent {
        return JsonbValue::Error(error);
    };
    if let JsonbValue::Null = document {
        return JsonbValue::Null;
    };
    if let JsonpathValue::Null = path {
        return JsonbValue::Null;
    };
    if let JsonbValue::Null = variables {
        return JsonbValue::Null;
    };
    if let BoolValue::Null = silent {
        return JsonbValue::Null;
    };
    if let JsonbValue::Value(input) = document {
        if let JsonbValue::Value(vars) = variables {
            if let BoolValue::Value(suppress) = silent {
                let mut condition_flavor_2214_16: i32 = unresolved_flavor; if let JsonpathValue::Unknown = path { if condition_flavor_2214_16 < 1 { condition_flavor_2214_16 = 1; }; }; if let JsonpathValue::Unknown = path {
                    return jsonb_unresolved(condition_flavor_2214_16);
                }; let mut condition_flavor_2216_19: i32 = unresolved_flavor; if let JsonpathValue::Unimplemented = path { condition_flavor_2216_19 = 2; }; if let JsonpathValue::Unimplemented = path {
                    return jsonb_unresolved(condition_flavor_2216_19);
                };
                if vars.nodes[vars.root].kind != 6 {
                    return JsonbValue::Error(make_sql_error_message(JSONPATH_EXEC_PARAMETER, "\"vars\" argument is not an object"));
                };
                let resolved = jsonpath_execution_stored(path);
                let mut resolved_flavor: i32 = unresolved_flavor;
                if let JsonpathValue::Unknown = resolved { if resolved_flavor < 1 { resolved_flavor = 1; }; };
                if let JsonpathValue::Unimplemented = resolved { resolved_flavor = 2; };
                if let JsonpathValue::Value(query) = resolved {
                    let context = jsonpath_execution_make_context(
                        input,
                        vars,
                        query,
                        mode >= 2,
                        utf8,
                        operator == false,
                        c_collation,
                        ctype,
                        use_timezone,
                        session,
                        defaults,
                        locale_c,
                        profile_supplied,
                        profile_ranges,
                        profile_cases,
                    );
                    let sequence = jsonpath_execution_walk(context.clone(), mode == 0);
                    if sequence.unknown {
                        let mut sequence_flavor: i32 = unresolved_flavor;
                        if sequence.flavor > sequence_flavor { sequence_flavor = sequence.flavor; };
                        return jsonb_unresolved(sequence_flavor);
                    };
                    if sequence.error > 0
                        && (suppress == false
                            || sequence.hard_error
                            || sequence.error == JSONPATH_EXEC_VARIABLE
                            || sequence.error == JSONPATH_EXEC_PROGRAM_LIMIT)
                    {
                        return JsonbValue::Error(sequence.reported);
                    };
                    if mode == 0 {
                        if sequence.error > 0 {
                            return JsonbValue::Null;
                        };
                        return jsonpath_execution_boolean(sequence.items.len() > 0);
                    };
                    if mode == 1 {
                        if sequence.items.len() == 1 {
                            let node = jsonpath_execution_result_node(
                                &context,
                                &sequence,
                                sequence.items[0],
                            );
                            if node.kind == 0 {
                                return JsonbValue::Null;
                            };
                            if node.kind == 1 || node.kind == 2 {
                                return jsonpath_execution_boolean(node.kind == 2);
                            };
                        };
                        if suppress {
                            return JsonbValue::Null;
                        };
                        return JsonbValue::Error(make_sql_error_message(JSONPATH_EXEC_SINGLETON, "single boolean result is expected"));
                    };
                    return jsonpath_execution_output(&context, &sequence, mode == 2);
                };
                return jsonb_unresolved(resolved_flavor);
            };
        };
    };
    jsonb_unresolved(unresolved_flavor)
}

fn jsonpath_execution_bool_result(input: JsonbValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbValue::Error(error) = input {
        return BoolValue::Error(error);
    };
    if let JsonbValue::Null = input {
        return BoolValue::Null;
    };
    if let JsonbValue::Value(value) = input {
        return BoolValue::Value(value.nodes[value.root].kind == 2);
    };
    bool_unresolved(unresolved_flavor)
}

pub fn jsonpath_exists_utf8(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document, path, variables, silent, 0, true, false, false, 0, false,
    ))
}

pub fn sql__pg_catalog__jsonb_path_exists__81t5(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document, path, variables, silent, 0, false, false, false, 0, false,
    ))
}

pub fn jsonpath_match_utf8(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document, path, variables, silent, 1, true, false, false, 0, false,
    ))
}

pub fn sql__pg_catalog__jsonb_path_match__421e(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document, path, variables, silent, 1, false, false, false, 0, false,
    ))
}

pub fn jsonpath_query_array_utf8(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> JsonbValue {
    jsonpath_evaluate(
        document, path, variables, silent, 2, true, false, false, 0, false,
    )
}

pub fn sql__pg_catalog__jsonb_path_query_array__qidf(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> JsonbValue {
    jsonpath_evaluate(
        document, path, variables, silent, 2, false, false, false, 0, false,
    )
}

pub fn jsonpath_query_first_utf8(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> JsonbValue {
    jsonpath_evaluate(
        document, path, variables, silent, 3, true, false, false, 0, false,
    )
}

pub fn sql__pg_catalog__jsonb_path_query_first__w0y6(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> JsonbValue {
    jsonpath_evaluate(
        document, path, variables, silent, 3, false, false, false, 0, false,
    )
}

pub fn jsonpath_exists_opr_utf8(document: JsonbValue, path: JsonpathValue) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document,
        path,
        jsonb_from_text(TextValue::Value("{}".to_owned())),
        BoolValue::Value(true),
        0,
        true,
        true,
        false,
        0,
        false,
    ))
}

pub fn sql__pg_catalog__jsonb_path_exists_opr__8snd(
    document: JsonbValue,
    path: JsonpathValue,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document,
        path,
        jsonb_from_text(TextValue::Value("{}".to_owned())),
        BoolValue::Value(true),
        0,
        false,
        true,
        false,
        0,
        false,
    ))
}

pub fn jsonpath_match_opr_utf8(document: JsonbValue, path: JsonpathValue) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document,
        path,
        jsonb_from_text(TextValue::Value("{}".to_owned())),
        BoolValue::Value(true),
        1,
        true,
        true,
        false,
        0,
        false,
    ))
}

pub fn sql__pg_catalog__jsonb_path_match_opr__juo6(
    document: JsonbValue,
    path: JsonpathValue,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document,
        path,
        jsonb_from_text(TextValue::Value("{}".to_owned())),
        BoolValue::Value(true),
        1,
        false,
        true,
        false,
        0,
        false,
    ))
}

pub fn jsonpath_exists_context(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document,
        path,
        variables,
        silent,
        0,
        utf8,
        false,
        c_collation,
        ctype,
        false,
    ))
}

pub fn jsonpath_match_context(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document,
        path,
        variables,
        silent,
        1,
        utf8,
        false,
        c_collation,
        ctype,
        false,
    ))
}

pub fn jsonpath_query_array_context(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
) -> JsonbValue {
    jsonpath_evaluate(
        document,
        path,
        variables,
        silent,
        2,
        utf8,
        false,
        c_collation,
        ctype,
        false,
    )
}

pub fn jsonpath_query_first_context(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
) -> JsonbValue {
    jsonpath_evaluate(
        document,
        path,
        variables,
        silent,
        3,
        utf8,
        false,
        c_collation,
        ctype,
        false,
    )
}

pub fn jsonpath_exists_opr_context(
    document: JsonbValue,
    path: JsonpathValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document,
        path,
        jsonb_from_text(TextValue::Value("{}".to_owned())),
        BoolValue::Value(true),
        0,
        utf8,
        true,
        c_collation,
        ctype,
        false,
    ))
}

pub fn jsonpath_match_opr_context(
    document: JsonbValue,
    path: JsonpathValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document,
        path,
        jsonb_from_text(TextValue::Value("{}".to_owned())),
        BoolValue::Value(true),
        1,
        utf8,
        true,
        c_collation,
        ctype,
        false,
    ))
}

pub fn sql__pg_catalog__jsonb_path_exists_tz__46e9(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document, path, variables, silent, 0, false, false, false, 0, true,
    ))
}

pub fn jsonpath_exists_tz_context(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document,
        path,
        variables,
        silent,
        0,
        utf8,
        false,
        c_collation,
        ctype,
        true,
    ))
}

pub fn sql__pg_catalog__jsonb_path_match_tz__dd2q(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document, path, variables, silent, 1, false, false, false, 0, true,
    ))
}

pub fn jsonpath_match_tz_context(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate(
        document,
        path,
        variables,
        silent,
        1,
        utf8,
        false,
        c_collation,
        ctype,
        true,
    ))
}

pub fn sql__pg_catalog__jsonb_path_query_array_tz__qy5e(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> JsonbValue {
    jsonpath_evaluate(
        document, path, variables, silent, 2, false, false, false, 0, true,
    )
}

pub fn jsonpath_query_array_tz_context(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
) -> JsonbValue {
    jsonpath_evaluate(
        document,
        path,
        variables,
        silent,
        2,
        utf8,
        false,
        c_collation,
        ctype,
        true,
    )
}

pub fn sql__pg_catalog__jsonb_path_query_first_tz__55ep(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
) -> JsonbValue {
    jsonpath_evaluate(
        document, path, variables, silent, 3, false, false, false, 0, true,
    )
}

pub fn jsonpath_query_first_tz_context(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
) -> JsonbValue {
    jsonpath_evaluate(
        document,
        path,
        variables,
        silent,
        3,
        utf8,
        false,
        c_collation,
        ctype,
        true,
    )
}

pub fn jsonpath_exists_tz_session(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        0,
        utf8,
        false,
        c_collation,
        ctype,
        true,
        session,
        defaults,
        locale_c,
        profile_supplied,
        profile_ranges,
        profile_cases,
    ))
}

pub fn jsonpath_match_tz_session(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        1,
        utf8,
        false,
        c_collation,
        ctype,
        true,
        session,
        defaults,
        locale_c,
        profile_supplied,
        profile_ranges,
        profile_cases,
    ))
}

pub fn jsonpath_query_array_tz_session(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> JsonbValue {
    jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        2,
        utf8,
        false,
        c_collation,
        ctype,
        true,
        session,
        defaults,
        locale_c,
        profile_supplied,
        profile_ranges,
        profile_cases,
    )
}

pub fn jsonpath_query_first_tz_session(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> JsonbValue {
    jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        3,
        utf8,
        false,
        c_collation,
        ctype,
        true,
        session,
        defaults,
        locale_c,
        profile_supplied,
        profile_ranges,
        profile_cases,
    )
}

pub fn jsonpath_exists_session(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        0,
        utf8,
        false,
        c_collation,
        ctype,
        false,
        session,
        defaults,
        locale_c,
        profile_supplied,
        profile_ranges,
        profile_cases,
    ))
}

pub fn jsonpath_match_session(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> BoolValue {
    jsonpath_execution_bool_result(jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        1,
        utf8,
        false,
        c_collation,
        ctype,
        false,
        session,
        defaults,
        locale_c,
        profile_supplied,
        profile_ranges,
        profile_cases,
    ))
}

pub fn jsonpath_query_array_session(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> JsonbValue {
    jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        2,
        utf8,
        false,
        c_collation,
        ctype,
        false,
        session,
        defaults,
        locale_c,
        profile_supplied,
        profile_ranges,
        profile_cases,
    )
}

pub fn jsonpath_query_first_session(
    document: JsonbValue,
    path: JsonpathValue,
    variables: JsonbValue,
    silent: BoolValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> JsonbValue {
    jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        3,
        utf8,
        false,
        c_collation,
        ctype,
        false,
        session,
        defaults,
        locale_c,
        profile_supplied,
        profile_ranges,
        profile_cases,
    )
}

pub fn jsonpath_exists_opr_session(
    document: JsonbValue,
    path: JsonpathValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> BoolValue {
    let variables = jsonb_from_text(make_text_value("{}"));
    let silent = make_bool_value(true);
    jsonpath_execution_bool_result(jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        0,
        utf8,
        true,
        c_collation,
        ctype,
        false,
        session,
        defaults,
        locale_c,
        profile_supplied,
        profile_ranges,
        profile_cases,
    ))
}

pub fn jsonpath_match_opr_session(
    document: JsonbValue,
    path: JsonpathValue,
    c_collation: bool,
    utf8: bool,
    ctype: i32,
    session: &str,
    defaults: bool,
    locale_c: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> BoolValue {
    let variables = jsonb_from_text(make_text_value("{}"));
    let silent = make_bool_value(true);
    jsonpath_execution_bool_result(jsonpath_evaluate_session(
        document,
        path,
        variables,
        silent,
        1,
        utf8,
        true,
        c_collation,
        ctype,
        false,
        session,
        defaults,
        locale_c,
        profile_supplied,
        profile_ranges,
        profile_cases,
    ))
}

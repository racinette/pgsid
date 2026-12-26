// Whether a pattern matches alike under every character type: a case-sensitive one without classes,
// escapes, options or a brace whose reading asks for the digit after it.
fn jsonpath_regex_locale_neutral(pattern: &str, flags: i32) -> bool {
    if flags % 2 == 1 {
        return false;
    };
    if flags >= 16 {
        return true;
    };
    let characters: Vec<char> = pattern.chars().collect();
    let mut index: usize = 0;
    while index < characters.len() {
        if characters[index] == '[' || characters[index] == '\\' {
            return false;
        };
        if characters[index] == '(' && index + 1 < characters.len() && characters[index + 1] == '?'
        {
            return false;
        };
        if characters[index] == '{'
            && index + 1 < characters.len()
            && characters[index + 1] as i32 > 127
        {
            return false;
        };
        index += 1;
    }
    true
}

fn jsonpath_regex_predicate(
    context: &JsonpathExecutionContext,
    step: JsonpathNode,
    reference: JsonpathReference,
    input: TextValue,
) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    let node = jsonpath_execution_node(context, reference);
    if node.kind != 4 {
        return BoolValue::Null;
    };
    if let TextValue::Value(subject) = input {
        let mut pattern = String::new();
        let mut position = step.text_start;
        while position < step.text_end {
            pattern.push(context.path_characters[position]);
            position += 1;
        }
        let options = jsonpath_regex_options(step.flags);
        if context.utf8 == false
            && (ctype_ascii(subject.as_str()) == false
                || regex_ascii_pattern(pattern.as_str(), options.syntax == Syntax::Literal)
                    == false)
        {
            return bool_unresolved(resolution_context(unresolved_flavor));
        };
        // A captured profile is the database's own, whatever its character type is called.
        let mut ctype = context.ctype;
        if ctype == 0 && ctype_captured(context.regex_ranges.as_str()) {
            ctype = 4;
        };
        let mut rule: i32 = 1;
        if jsonpath_regex_locale_neutral(pattern.as_str(), step.flags) == false {
            rule = regex_ctype_rule(
                pattern.as_str(),
                subject.as_str(),
                options,
                ctype,
            );
        };
        if rule == 0 {
            return bool_unresolved(resolution_context(unresolved_flavor));
        };
        let result = regex_profiled_find(
            pattern.as_str(),
            subject.as_str(),
            0,
            options,
            rule,
            context.regex_ranges.as_str(),
            context.regex_cases.as_str(),
        );
        if result == MatchOutcome::InvalidPattern {
            return BoolValue::Error(make_sql_error(SQLSTATE_INVALID_REGEX));
        };
        if result == MatchOutcome::Uncertain {
            return bool_unresolved(unresolved_flavor);
        };
        return BoolValue::Value(result != MatchOutcome::NoMatch);
    };
    bool_unresolved(unresolved_flavor)
}

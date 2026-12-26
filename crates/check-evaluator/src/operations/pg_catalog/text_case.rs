// Either part of a character profile, three numbers to an entry.
struct TextCaseFacts {
    facts: Vec<usize>,
}

// A character's mapping by a profile's cases, which are in the order of their characters; one without
// any maps to itself.
fn text_profile_case(character: char, cases: &TextCaseFacts, upper: bool) -> char {
    let point = character as i32;
    let mut low: i32 = 0;
    let mut high: i32 = (cases.facts.len() as i32) / 3;
    while low < high {
        let middle = low + (high - low) / 2;
        let at = usize::try_from(middle * 3).unwrap_or(0);
        let entry = cases.facts[at] as i32;
        if entry == point {
            let mut mapped = cases.facts[at + 1] as i32;
            if upper {
                mapped = cases.facts[at + 2] as i32;
            };
            return char::from_u32(mapped as u32).unwrap_or(character);
        };
        if entry < point {
            low = middle + 1;
        } else {
            high = middle;
        };
    }
    character
}

// Whether a profile's ranges put the character among the alphanumeric ones.
fn text_profile_alphanumeric(character: char, ranges: &TextCaseFacts) -> bool {
    let point = character as i32;
    let mut low: i32 = 0;
    let mut high: i32 = (ranges.facts.len() as i32) / 3;
    while low < high {
        let middle = low + (high - low) / 2;
        let at = usize::try_from(middle * 3).unwrap_or(0);
        let first = ranges.facts[at] as i32;
        let last = ranges.facts[at + 1] as i32;
        if point < first {
            high = middle;
        } else if point > last {
            low = middle + 1;
        } else {
            let classes = ranges.facts[at + 2] as i32;
            return (classes / 16) % 2 != 0;
        };
    }
    false
}

// The text in lower case, in upper case where `mode` is 1 and in title case where it is 2, by the C
// rules.
fn text_case_value(input: TextValue, mode: i32) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return TextValue::Error(error);
    }
    let mut condition_flavor_8_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_8_4 < 1 { condition_flavor_8_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_8_4 = 2; }; if (input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull {
        return text_unresolved(condition_flavor_8_4);
    }
    if input == TextValue::Null {
        return TextValue::Null;
    }
    if let TextValue::Value(value) = input {
        let characters: Vec<char> = value.chars().collect();
        let mut output = String::new();
        let mut previous_alphanumeric = false;
        let mut index: usize = 0;
        while index < characters.len() {
            let original = characters[index];
            let code = original as i32;
            let uppercase = mode == 1 || (mode == 2 && previous_alphanumeric == false);
            let mut character = original.to_ascii_lowercase();
            if uppercase {
                character = original;
                if code >= 97 && code <= 122 {
                    let upper_code = code - 32;
                    character = char::from_u32(upper_code as u32).unwrap_or(original);
                }
            }
            output.push(character);
            previous_alphanumeric = (code >= 65 && code <= 90)
                || (code >= 97 && code <= 122)
                || (code >= 48 && code <= 57);
            index += 1;
        }
        return TextValue::Value(output);
    }
    text_unresolved(unresolved_flavor)
}

// How a text's case is mapped under a character type known this far: 1 by the C rules, 2 by its
// tables, and 0 where it is not known.
fn text_case_rule(text: &str, ctype: i32) -> i32 {
    if ctype < 2 {
        return ctype;
    };
    if ctype == 3 || ctype == 4 {
        return 2;
    };
    if ctype >= 8 && ctype_covers(text, ctype) == false {
        return 0;
    };
    if ctype_ascii(text) && (ctype < 8 || ctype_ascii_cased(ctype) == false) {
        return 1;
    };
    if ctype == 2 || ctype == 5 {
        return 0;
    };
    2
}

// The text in lower or upper case.
fn text_case_mapped(
    input: TextValue,
    upper: bool,
    ctype: i32,
    _profile_ranges: &str,
    profile_cases: &str,
) -> TextValue {
    if let TextValue::Value(value) = input {
        let rule = text_case_rule(value.as_str(), ctype);
        if rule == 1 {
            let mut mode: i32 = 0;
            if upper {
                mode = 1;
            };
            return text_case_value(TextValue::Value(value), mode);
        };
        if rule == 0 {
            return TextValue::Unknown;
        };
        let cases = TextCaseFacts { facts: ctype_cases(ctype, profile_cases) };
        let characters: Vec<char> = value.chars().collect();
        let mut output = String::new();
        let mut index: usize = 0;
        while index < characters.len() {
            output.push(text_profile_case(characters[index], &cases, upper));
            index += 1;
        }
        return TextValue::Value(output);
    };
    text_case_value(input, 0)
}

// The text in title case: a character after an alphanumeric one is mapped to lower case and any other
// to upper case, and it is asked of the character it maps to whether it is alphanumeric.
fn text_title_mapped(
    input: TextValue,
    ctype: i32,
    profile_ranges: &str,
    profile_cases: &str,
) -> TextValue {
    if let TextValue::Value(value) = input {
        let rule = text_case_rule(value.as_str(), ctype);
        if rule == 1 {
            return text_case_value(TextValue::Value(value), 2);
        };
        if rule == 0 {
            return TextValue::Unknown;
        };
        let ranges = TextCaseFacts { facts: ctype_classes(ctype, profile_ranges) };
        let cases = TextCaseFacts { facts: ctype_cases(ctype, profile_cases) };
        let characters: Vec<char> = value.chars().collect();
        let mut output = String::new();
        let mut alphanumeric = false;
        let mut index: usize = 0;
        while index < characters.len() {
            let character = text_profile_case(characters[index], &cases, alphanumeric == false);
            output.push(character);
            alphanumeric = text_profile_alphanumeric(character, &ranges);
            index += 1;
        }
        return TextValue::Value(output);
    };
    text_case_value(input, 2)
}

// Each function below has a second entry point that takes how far the collation's character type is
// known, with the character profile; the first runs under the C rules.

pub fn sql__pg_catalog__casefold__bgkh(
    input: TextValue,
) -> TextValue {
    regex_profiled__pg_catalog__casefold__bgkh(
        input,
        1,
        "",
        "",
    )
}

pub fn regex_profiled__pg_catalog__casefold__bgkh(
    input: TextValue,
    regex_ctype: i32,
    regex_profile_ranges: &str,
    regex_profile_cases: &str,
) -> TextValue {
    text_case_mapped(
        input,
        false,
        regex_ctype,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__initcap__fyn6(
    input: TextValue,
) -> TextValue {
    regex_profiled__pg_catalog__initcap__fyn6(
        input,
        1,
        "",
        "",
    )
}

pub fn regex_profiled__pg_catalog__initcap__fyn6(
    input: TextValue,
    regex_ctype: i32,
    regex_profile_ranges: &str,
    regex_profile_cases: &str,
) -> TextValue {
    text_title_mapped(
        input,
        regex_ctype,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__lower__hcg0(
    input: TextValue,
) -> TextValue {
    regex_profiled__pg_catalog__lower__hcg0(
        input,
        1,
        "",
        "",
    )
}

pub fn regex_profiled__pg_catalog__lower__hcg0(
    input: TextValue,
    regex_ctype: i32,
    regex_profile_ranges: &str,
    regex_profile_cases: &str,
) -> TextValue {
    text_case_mapped(
        input,
        false,
        regex_ctype,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__upper__valc(
    input: TextValue,
) -> TextValue {
    regex_profiled__pg_catalog__upper__valc(
        input,
        1,
        "",
        "",
    )
}

pub fn regex_profiled__pg_catalog__upper__valc(
    input: TextValue,
    regex_ctype: i32,
    regex_profile_ranges: &str,
    regex_profile_cases: &str,
) -> TextValue {
    text_case_mapped(
        input,
        true,
        regex_ctype,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

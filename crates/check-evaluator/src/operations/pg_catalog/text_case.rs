// Numbers of a character type's tables: of its classes and its mappings, three to an entry.
struct TextCaseFacts {
    facts: Vec<usize>,
}

// A character's mapping by a profile's cases, which are in the order of their characters; one without
// any maps to itself.
fn text_profile_case(character: char, tables: &TextCaseTables, upper: bool) -> char {
    let point = character as i32;
    let mut low: i32 = 0;
    let mut high: i32 = (tables.cases.facts.len() as i32) / 3;
    while low < high {
        let middle = low + (high - low) / 2;
        let at = usize::try_from(middle * 3).unwrap_or(0);
        let entry = tables.cases.facts[at] as i32;
        if entry == point {
            let mut mapped = tables.cases.facts[at + 1] as i32;
            if upper {
                mapped = tables.cases.facts[at + 2] as i32;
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

// The characters of a text and what their case is mapped by under a character type with tables: the
// characters with another case, those whose case is another than that, and what decides whether a
// word ends.
struct TextCaseTables {
    characters: Vec<char>,
    cases: TextCaseFacts,
    strings: TextCaseFacts,
    ignorable: TextCaseFacts,
    cased: TextCaseFacts,
    begun: bool,
}

fn text_case_facts_of(text: &str, ctype: i32, profile_cases: &str) -> TextCaseTables {
    let mut strings: usize = 0;
    let mut begun = false;
    if ctype >= 8 {
        strings = CTYPE_CHANGED_STRINGS[ctype_place_change(ctype)];
        begun = CTYPE_WORD_BEGUN[ctype_place_library(ctype)] == 1;
    };
    TextCaseTables {
        characters: text.chars().collect(),
        cases: TextCaseFacts { facts: ctype_cases(ctype, profile_cases) },
        strings: TextCaseFacts { facts: ctype_table(CTYPE_STRING_TABLES[strings]) },
        ignorable: TextCaseFacts { facts: ctype_table(CTYPE_WORD_IGNORABLE[strings]) },
        cased: TextCaseFacts { facts: ctype_table(CTYPE_WORD_CASED[strings]) },
        begun,
    }
}

// A number of the runs of ignorable characters, or of those of characters with a case.
fn text_case_run(index: usize, cased: bool, tables: &TextCaseTables) -> i32 {
    if cased {
        return tables.cased.facts[index] as i32;
    };
    tables.ignorable.facts[index] as i32
}

// Whether a character is in one of the runs, each its distance from the end of the one before and
// one less than how many characters it has.
fn text_case_listed(character: char, cased: bool, tables: &TextCaseTables) -> bool {
    let point = character as i32;
    let mut count: usize = tables.ignorable.facts.len();
    if cased {
        count = tables.cased.facts.len();
    };
    let mut end: i32 = 0;
    let mut index: usize = 0;
    while index < count {
        let first = end + text_case_run(index, cased, tables);
        if point < first {
            return false;
        };
        end = first + text_case_run(index + 1, cased, tables);
        if point <= end {
            return true;
        };
        index += 2;
    }
    false
}

fn text_cased(character: char, tables: &TextCaseTables) -> bool {
    text_profile_case(character, tables, false) != character
        || text_profile_case(character, tables, true) != character
        || text_case_listed(character, true, tables)
}

// Whether the character at a place ends a word: one with a case stands before it and none after it,
// with none but ignorable characters between.
fn text_word_ends(place: usize, tables: &TextCaseTables) -> bool {
    let mut before = false;
    let mut passed = true;
    let mut index: usize = place;
    while index > 0 && passed {
        index = index - 1;
        if text_case_listed(tables.characters[index], false, tables) == false {
            passed = false;
            before = text_cased(tables.characters[index], tables);
        };
    }
    if passed && place > 0 {
        before = tables.begun;
    };
    if before == false {
        return false;
    };
    index = place + 1;
    while index < tables.characters.len() {
        if text_case_listed(tables.characters[index], false, tables) == false {
            return text_cased(tables.characters[index], tables) == false;
        };
        index += 1;
    }
    true
}

// The character at a place in lower case, in upper case where `mode` is 1, in title case where it is
// 2, and folded where it is 3.
fn text_case_character(place: usize, mode: i32, tables: &TextCaseTables) -> String {
    let mut output = String::new();
    let character = tables.characters[place];
    let point = character as i32;
    // A sigma that ends a word has another lower case.
    if mode == 0
        && character == 'Σ'
        && tables.ignorable.facts.len() > 0
        && text_word_ends(place, tables)
    {
        output.push('ς');
        return output;
    };
    let mut end: i32 = 0;
    let mut index: usize = 0;
    while index < tables.strings.facts.len() && end <= point {
        let first = end + tables.strings.facts[index] as i32;
        end = first + tables.strings.facts[index + 1] as i32 + 1;
        index += 2;
        let mut kind: i32 = 0;
        while kind < 4 {
            let mut left = tables.strings.facts[index];
            index += 1;
            while left > 0 {
                if kind == mode && point >= first && point < end {
                    let mapped = point + ctype_table_signed(tables.strings.facts[index] as i32);
                    output.push(char::from_u32(mapped as u32).unwrap_or(character));
                };
                index += 1;
                left = left - 1;
            }
            kind = kind + 1;
        }
    }
    if output == "" {
        output.push(text_profile_case(character, tables, mode == 1 || mode == 2));
    };
    output
}

// The text in lower case, in upper case where `mode` is 1, and folded where it is 3.
fn text_case_mapped(
    input: TextValue,
    mode: i32,
    ctype: i32,
    _profile_ranges: &str,
    profile_cases: &str,
) -> TextValue {
    if let TextValue::Value(value) = input {
        let rule = text_case_rule(value.as_str(), ctype);
        if rule == 1 {
            return text_case_value(TextValue::Value(value), mode);
        };
        if rule == 0 {
            return TextValue::Unknown;
        };
        let tables = text_case_facts_of(value.as_str(), ctype, profile_cases);
        let mut output = String::new();
        let mut index: usize = 0;
        while index < tables.characters.len() {
            output.push_str(text_case_character(index, mode, &tables).as_str());
            index += 1;
        }
        return TextValue::Value(output);
    };
    text_case_value(input, 0)
}

// The text in title case. A C library's character after an alphanumeric one is mapped to lower case
// and any other to upper case, and it is asked of the character it maps to whether it is
// alphanumeric. The builtin provider asks it of the character itself, and maps to title case the
// first of those that are alphanumeric and the first of those that are not.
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
        let builtin = ctype_builtin(ctype);
        let ranges = TextCaseFacts { facts: ctype_classes(ctype, profile_ranges) };
        let tables = text_case_facts_of(value.as_str(), ctype, profile_cases);
        let mut output = String::new();
        let mut previous = false;
        let mut index: usize = 0;
        while index < tables.characters.len() {
            let own = text_profile_alphanumeric(tables.characters[index], &ranges);
            let mut mode: i32 = 2;
            if (builtin && index > 0 && own == previous) || (builtin == false && previous) {
                mode = 0;
            };
            let mapped = text_case_character(index, mode, &tables);
            output.push_str(mapped.as_str());
            previous = own;
            if builtin == false {
                let images: Vec<char> = mapped.chars().collect();
                previous = text_profile_alphanumeric(images[0], &ranges);
            };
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
        3,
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
        0,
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
        1,
        regex_ctype,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

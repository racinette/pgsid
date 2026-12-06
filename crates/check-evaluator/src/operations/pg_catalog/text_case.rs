// A declared character profile: its ranges are each a first and last point with the classes they
// are in, and its cases each a point with its lowercase and uppercase mappings, in point order.
struct TextCaseProfile {
    ranges: Vec<usize>,
    cases: Vec<usize>,
}

// A character's mapping by the profile; a point without one maps to itself.
fn text_profile_case(character: char, profile: &TextCaseProfile, upper: bool) -> char {
    let point = character as i32;
    let mut low: i32 = 0;
    let mut high: i32 = (profile.cases.len() as i32) / 3;
    while low < high {
        let middle = low + (high - low) / 2;
        let at = usize::try_from(middle * 3).unwrap_or(0);
        let entry = profile.cases[at] as i32;
        if entry == point {
            let mut mapped = profile.cases[at + 1] as i32;
            if upper {
                mapped = profile.cases[at + 2] as i32;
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

// Whether the profile puts the character among the alphanumeric ones.
fn text_profile_alphanumeric(character: char, profile: &TextCaseProfile) -> bool {
    let point = character as i32;
    let mut low: i32 = 0;
    let mut high: i32 = (profile.ranges.len() as i32) / 3;
    while low < high {
        let middle = low + (high - low) / 2;
        let at = usize::try_from(middle * 3).unwrap_or(0);
        let first = profile.ranges[at] as i32;
        let last = profile.ranges[at + 1] as i32;
        if point < first {
            high = middle;
        } else if point > last {
            low = middle + 1;
        } else {
            let classes = profile.ranges[at + 2] as i32;
            return (classes / 16) % 2 != 0;
        };
    }
    false
}

fn text_case_value(input: TextValue, mode: i32) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    text_case_profiled(input, mode, false, profile_ranges, profile_cases)
}

fn text_case_profiled(
    input: TextValue,
    mode: i32,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> TextValue {
    let profile = TextCaseProfile {
        ranges: profile_ranges,
        cases: profile_cases,
    };
    text_case_by(input, mode, profile_supplied, &profile)
}

fn text_case_by(
    input: TextValue,
    mode: i32,
    profile_supplied: bool,
    profile: &TextCaseProfile,
) -> TextValue {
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
        while profile_supplied && index < characters.len() {
            // Title case maps a character after an alphanumeric one to lowercase and any other to
            // uppercase, and asks of the character it maps to whether it is alphanumeric.
            let uppercase = mode == 1 || (mode == 2 && previous_alphanumeric == false);
            let character = text_profile_case(characters[index], profile, uppercase);
            output.push(character);
            previous_alphanumeric = text_profile_alphanumeric(character, profile);
            index += 1;
        }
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

// Each function below has a second entry point that maps case and classifies characters by the
// declared character profile of a libc ctype other than C; the first runs under C rules.

pub fn sql__pg_catalog__casefold__bgkh(
    input: TextValue,
) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__casefold__bgkh(
        input,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__casefold__bgkh(
    input: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> TextValue {
    text_case_profiled(
        input,
        0,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__initcap__fyn6(
    input: TextValue,
) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__initcap__fyn6(
        input,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__initcap__fyn6(
    input: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> TextValue {
    text_case_profiled(
        input,
        2,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__lower__hcg0(
    input: TextValue,
) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__lower__hcg0(
        input,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__lower__hcg0(
    input: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> TextValue {
    text_case_profiled(
        input,
        0,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

pub fn sql__pg_catalog__upper__valc(
    input: TextValue,
) -> TextValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__upper__valc(
        input,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__upper__valc(
    input: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> TextValue {
    text_case_profiled(
        input,
        1,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}

// Name operands match as their text; the C collation that name columns carry selects the same
// byte and ASCII case semantics as the text implementations, and other collations defer when bound.

// The case-insensitive functions below have a second entry point that lowercases by the declared
// character profile of a libc ctype other than C; the first runs under C rules.

pub fn sql__pg_catalog__namelike__8szr(input: TextValue, pattern: TextValue) -> BoolValue {
    text_like(input, pattern, false, false)
}
pub fn sql__pg_catalog__namenlike__hgo6(input: TextValue, pattern: TextValue) -> BoolValue {
    text_like(input, pattern, false, true)
}
pub fn sql__pg_catalog__nameiclike__qo7r(
    input: TextValue,
    pattern: TextValue,
) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__nameiclike__qo7r(
        input,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__nameiclike__qo7r(
    input: TextValue,
    pattern: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> BoolValue {
    text_like_lowered(
        input,
        pattern,
        false,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}
pub fn sql__pg_catalog__nameicnlike__tmbm(
    input: TextValue,
    pattern: TextValue,
) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__nameicnlike__tmbm(
        input,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__nameicnlike__tmbm(
    input: TextValue,
    pattern: TextValue,
    regex_profile_supplied: bool,
    regex_profile_ranges: Vec<usize>,
    regex_profile_cases: Vec<usize>,
) -> BoolValue {
    text_like_lowered(
        input,
        pattern,
        true,
        regex_profile_supplied,
        regex_profile_ranges,
        regex_profile_cases,
    )
}
pub fn sql__pg_catalog__like__4uwr(input: TextValue, pattern: TextValue) -> BoolValue {
    text_like(input, pattern, false, false)
}
pub fn sql__pg_catalog__notlike__5dzp(input: TextValue, pattern: TextValue) -> BoolValue {
    text_like(input, pattern, false, true)
}

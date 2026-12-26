// Name operands match as their text; the C collation that name columns carry selects the same
// byte and ASCII case semantics as the text implementations, and other collations defer when bound.

// The case-insensitive functions below have a second entry point that takes how far the collation's
// character type is known, with the character profile; the first runs under the C rules.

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
    regex_profiled__pg_catalog__nameiclike__qo7r(
        input,
        pattern,
        1,
        "",
        "",
    )
}

pub fn regex_profiled__pg_catalog__nameiclike__qo7r(
    input: TextValue,
    pattern: TextValue,
    regex_ctype: i32,
    regex_profile_ranges: &str,
    regex_profile_cases: &str,
) -> BoolValue {
    text_like_lowered(
        input,
        pattern,
        false,
        regex_ctype,
        regex_profile_ranges,
        regex_profile_cases,
    )
}
pub fn sql__pg_catalog__nameicnlike__tmbm(
    input: TextValue,
    pattern: TextValue,
) -> BoolValue {
    regex_profiled__pg_catalog__nameicnlike__tmbm(
        input,
        pattern,
        1,
        "",
        "",
    )
}

pub fn regex_profiled__pg_catalog__nameicnlike__tmbm(
    input: TextValue,
    pattern: TextValue,
    regex_ctype: i32,
    regex_profile_ranges: &str,
    regex_profile_cases: &str,
) -> BoolValue {
    text_like_lowered(
        input,
        pattern,
        true,
        regex_ctype,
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

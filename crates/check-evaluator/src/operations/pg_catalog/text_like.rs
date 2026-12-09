/*
 * PostgreSQL Database Management System
 * (also known as Postgres, formerly known as Postgres95)
 *
 * Portions Copyright (c) 1996-2026, PostgreSQL Global Development Group
 *
 * Portions Copyright (c) 1994, The Regents of the University of California
 *
 * Permission to use, copy, modify, and distribute this software and its
 * documentation for any purpose, without fee, and without a written agreement
 * is hereby granted, provided that the above copyright notice and this
 * paragraph and the following two paragraphs appear in all copies.
 *
 * IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR
 * DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING
 * LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS
 * DOCUMENTATION, EVEN IF THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE
 * POSSIBILITY OF SUCH DAMAGE.
 *
 * THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES,
 * INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
 * AND FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
 * ON AN "AS IS" BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO
 * PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.
 */

const TEXT_LIKE_ESCAPE_ERROR: u32 = 3452621;

fn text_like_character(value: char, insensitive: bool) -> char {
    if insensitive {
        return value.to_ascii_lowercase();
    }
    value
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct TextLikeFrame {
    text: usize,
    pattern: usize,
    searching: bool,
    first: char,
}

fn text_like_match(input: &str, pattern: &str, insensitive: bool) -> Int4Value {
    let text: Vec<char> = input.chars().collect();
    let chars: Vec<char> = pattern.chars().collect();
    let mut frames: Vec<TextLikeFrame> = Vec::new();
    frames.push(TextLikeFrame {
        text: 0,
        pattern: 0,
        searching: false,
        first: '0',
    });
    let mut depth: usize = 1;
    while depth > 0 {
        let current = depth - 1;
        let frame = frames[current];
        let mut t = frame.text;
        let mut p = frame.pattern;
        let mut searching = frame.searching;
        let mut first = frame.first;
        let mut failed = false;
        if searching {
            while t < text.len() && text_like_character(text[t], insensitive) != first {
                t = t + 1;
            }
            if t >= text.len() {
                return Int4Value::Value(-1);
            }
            frames[current] = TextLikeFrame {
                text: t + 1,
                pattern: p,
                searching: true,
                first: first,
            };
            let child = TextLikeFrame {
                text: t,
                pattern: p,
                searching: false,
                first: '0',
            };
            if depth < frames.len() {
                frames[depth] = child;
            } else {
                frames.push(child);
            }
            depth += 1;
        } else {
            if t < text.len() && p < chars.len() {
                if chars[p] == '%' {
                    p = p + 1;
                    let mut wildcards = true;
                    while p < chars.len() && wildcards {
                        if chars[p] == '%' {
                            p = p + 1;
                        } else if chars[p] == '_' {
                            if t >= text.len() {
                                return Int4Value::Value(-1);
                            }
                            t = t + 1;
                            p = p + 1;
                        } else {
                            wildcards = false;
                        };
                    }
                    if p >= chars.len() {
                        return Int4Value::Value(1);
                    }
                    let mut literal = p;
                    if chars[p] == '\\' {
                        literal = literal + 1;
                        if literal >= chars.len() {
                            return Int4Value::Error(make_sql_error_message(TEXT_LIKE_ESCAPE_ERROR, "LIKE pattern must not end with escape character"));
                        }
                    }
                    first = text_like_character(chars[literal], insensitive);
                    searching = true;
                } else if chars[p] == '_' {
                    t = t + 1;
                    p = p + 1;
                } else {
                    if chars[p] == '\\' {
                        p = p + 1;
                        if p >= chars.len() {
                            return Int4Value::Error(make_sql_error_message(TEXT_LIKE_ESCAPE_ERROR, "LIKE pattern must not end with escape character"));
                        }
                    }
                    if text_like_character(text[t], insensitive)
                        != text_like_character(chars[p], insensitive)
                    {
                        failed = true;
                    } else {
                        t = t + 1;
                        p = p + 1;
                    };
                };
            } else if t < text.len() {
                failed = true;
            } else {
                while p < chars.len() && chars[p] == '%' {
                    p = p + 1;
                }
                if p >= chars.len() {
                    return Int4Value::Value(1);
                }
                return Int4Value::Value(-1);
            }
            if failed {
                depth = depth - 1;
            } else {
                frames[current] = TextLikeFrame {
                    text: t,
                    pattern: p,
                    searching: searching,
                    first: first,
                };
            };
        };
    }
    Int4Value::Value(0)
}

fn text_like(input: TextValue, pattern: TextValue, insensitive: bool, negate: bool) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = pattern { unresolved_flavor = 1; };
    if let TextValue::NonNull = pattern { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = pattern { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return BoolValue::Error(error);
    }
    if let TextValue::Error(error) = pattern {
        return BoolValue::Error(error);
    }
    let mut condition_flavor_149_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_149_4 < 1 { condition_flavor_149_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_149_4 = 2; }; if let TextValue::Unknown = pattern { if condition_flavor_149_4 < 1 { condition_flavor_149_4 = 1; }; }; if let TextValue::Unimplemented = pattern { condition_flavor_149_4 = 2; }; if ((input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull) || ((pattern == TextValue::Unknown || pattern == TextValue::Unimplemented) || pattern == TextValue::NonNull) {
        return bool_unresolved(condition_flavor_149_4);
    }
    if input == TextValue::Null || pattern == TextValue::Null {
        return BoolValue::Null;
    }
    if let TextValue::Value(value) = input {
        if let TextValue::Value(pat) = pattern {
            let result = text_like_match(value.as_str(), pat.as_str(), insensitive);
            if let Int4Value::Error(error) = result {
                return BoolValue::Error(error);
            }
            if let Int4Value::Value(matched) = result {
                return BoolValue::Value((matched == 1) != negate);
            }
        }
    }
    bool_unresolved(unresolved_flavor)
}

// ILIKE under a libc ctype other than C lowercases the text and the pattern as lower() does,
// character by character, and matches them as LIKE does.
fn text_like_lowered(
    input: TextValue,
    pattern: TextValue,
    negate: bool,
    profile_supplied: bool,
    profile_ranges: Vec<usize>,
    profile_cases: Vec<usize>,
) -> BoolValue {
    if profile_supplied == false {
        return text_like(input, pattern, true, negate);
    };
    let profile = TextCaseProfile {
        ranges: profile_ranges,
        cases: profile_cases,
    };
    let lowered = text_case_by(input, 0, true, &profile);
    let lowered_pattern = text_case_by(pattern, 0, true, &profile);
    text_like(lowered, lowered_pattern, false, negate)
}

// The case-insensitive functions below have a second entry point that lowercases by the declared
// character profile of a libc ctype other than C; the first runs under C rules.

pub fn sql__pg_catalog__bpchariclike__apon(
    input: TextValue,
    pattern: TextValue,
) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__bpchariclike__apon(
        input,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__bpchariclike__apon(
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
pub fn sql__pg_catalog__bpcharicnlike__blnm(
    input: TextValue,
    pattern: TextValue,
) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__bpcharicnlike__blnm(
        input,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__bpcharicnlike__blnm(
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
pub fn sql__pg_catalog__bpcharlike__3trv(input: TextValue, pattern: TextValue) -> BoolValue {
    text_like(input, pattern, false, false)
}
pub fn sql__pg_catalog__bpcharnlike__hafu(input: TextValue, pattern: TextValue) -> BoolValue {
    text_like(input, pattern, false, true)
}
pub fn sql__pg_catalog__like__zn9s(input: TextValue, pattern: TextValue) -> BoolValue {
    text_like(input, pattern, false, false)
}
pub fn sql__pg_catalog__notlike__45mm(input: TextValue, pattern: TextValue) -> BoolValue {
    text_like(input, pattern, false, true)
}
pub fn sql__pg_catalog__texticlike__qnr5(
    input: TextValue,
    pattern: TextValue,
) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__texticlike__qnr5(
        input,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__texticlike__qnr5(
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
pub fn sql__pg_catalog__texticnlike__mjxh(
    input: TextValue,
    pattern: TextValue,
) -> BoolValue {
    let profile_ranges: Vec<usize> = Vec::new();
    let profile_cases: Vec<usize> = Vec::new();
    regex_profiled__pg_catalog__texticnlike__mjxh(
        input,
        pattern,
        false,
        profile_ranges,
        profile_cases,
    )
}

pub fn regex_profiled__pg_catalog__texticnlike__mjxh(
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
pub fn sql__pg_catalog__textlike__4fik(input: TextValue, pattern: TextValue) -> BoolValue {
    text_like(input, pattern, false, false)
}
pub fn sql__pg_catalog__textnlike__7ux0(input: TextValue, pattern: TextValue) -> BoolValue {
    text_like(input, pattern, false, true)
}

pub fn sql__pg_catalog__like_escape__xfrr(input: TextValue, escape: TextValue) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unknown = escape { unresolved_flavor = 1; };
    if let TextValue::NonNull = escape { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Unimplemented = escape { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return TextValue::Error(error);
    }
    if let TextValue::Error(error) = escape {
        return TextValue::Error(error);
    }
    let mut condition_flavor_212_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_212_4 < 1 { condition_flavor_212_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_212_4 = 2; }; if let TextValue::Unknown = escape { if condition_flavor_212_4 < 1 { condition_flavor_212_4 = 1; }; }; if let TextValue::Unimplemented = escape { condition_flavor_212_4 = 2; }; if ((input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull) || ((escape == TextValue::Unknown || escape == TextValue::Unimplemented) || escape == TextValue::NonNull) {
        return text_unresolved(condition_flavor_212_4);
    }
    if input == TextValue::Null || escape == TextValue::Null {
        return TextValue::Null;
    }
    if let TextValue::Value(value) = input {
        if let TextValue::Value(esc) = escape {
            let octets = text_build_octets(value.as_str());
            if octets > 536870909i64 {
                return TextValue::Error(sql_error_palloc(
                    TEXT_SEARCH_INTERNAL_ERROR,
                    octets * 2i64 + 4i64,
                ));
            }
            let chars: Vec<char> = value.chars().collect();
            let escape_chars: Vec<char> = esc.chars().collect();
            if escape_chars.len() > 1 {
                return TextValue::Error(make_sql_error_message(TEXT_LIKE_ESCAPE_ERROR, "invalid escape string"));
            }
            if escape_chars.len() == 1 && escape_chars[0] == '\\' {
                return TextValue::Value(value);
            }
            let mut output = String::new();
            let mut index: usize = 0;
            let mut after_escape = false;
            while index < chars.len() {
                let character = chars[index];
                let mut is_escape = false;
                if escape_chars.len() == 1 {
                    is_escape = character == escape_chars[0] && after_escape == false;
                }
                if is_escape {
                    output.push('\\');
                    after_escape = true;
                } else {
                    if character == '\\' && after_escape == false {
                        output.push('\\');
                    }
                    output.push(character);
                    after_escape = false;
                };
                index += 1;
            }
            return TextValue::Value(output);
        }
    }
    text_unresolved(unresolved_flavor)
}

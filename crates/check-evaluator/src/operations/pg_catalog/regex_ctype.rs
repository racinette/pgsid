// Whether a pattern matches ASCII characters alone by what it is written in: no character beyond
// them stands in it, and no escape that can write one.
fn regex_ascii_pattern(pattern: &str, literal: bool) -> bool {
    let characters: Vec<char> = pattern.chars().collect();
    let mut index: usize = 0;
    while index < characters.len() {
        let character = characters[index];
        if character as i32 > 127 {
            return false;
        };
        if literal == false && character == '\\' && index + 1 < characters.len() {
            let escaped = characters[index + 1];
            if escaped == 'u' || escaped == 'U' || escaped == 'x' || escaped == '0' {
                return false;
            };
            if numeric_wire_decimal_digit(escaped) >= 0
                && index + 2 < characters.len()
                && numeric_wire_decimal_digit(characters[index + 2]) >= 0
            {
                return false;
            };
            index += 1;
        };
        index += 1;
    }
    true
}

// Whether what a pattern says turns on the character type before any subject is matched: PostgreSQL
// skips the spaces of its expanded syntax by the character type, and reads by it whether a digit
// follows an opening brace.
fn regex_ctype_syntax(pattern: &str, options: RegexOptions) -> bool {
    if options.syntax == Syntax::Literal {
        return false;
    };
    let characters: Vec<char> = pattern.chars().collect();
    let mut expanded = options.expanded;
    let mut index: usize = 0;
    if characters.len() > 3
        && characters[0] == '*'
        && characters[1] == '*'
        && characters[2] == '*'
        && characters[3] == ':'
    {
        index = 4;
    };
    if index + 1 < characters.len() && characters[index] == '(' && characters[index + 1] == '?' {
        index += 2;
        while index < characters.len() && characters[index] != ')' {
            if characters[index] == 'x' {
                expanded = true;
            };
            index += 1;
        }
    };
    index = 0;
    while index < characters.len() {
        let point = characters[index] as i32;
        if expanded && (point > 127 || (point >= 28 && point <= 31)) {
            return true;
        };
        if point > 127 && index > 0 && characters[index - 1] == '{' {
            return true;
        };
        index += 1;
    }
    false
}

// Whether a pattern asks which characters are punctuation.
fn regex_asks_punctuation(pattern: &str) -> bool {
    let sought: Vec<char> = "[:punct:]".chars().collect();
    let characters: Vec<char> = pattern.chars().collect();
    let mut index: usize = 0;
    let mut matched: usize = 0;
    while index < characters.len() {
        if characters[index] == sought[matched] {
            matched += 1;
        } else if characters[index] == '[' {
            matched = 1;
        } else {
            matched = 0;
        };
        if matched == sought.len() {
            return true;
        };
        index += 1;
    }
    false
}

// How a pattern is matched against a subject under a character type known this far: 1 by the C
// rules, 3 by the character profile, 0 where the character type leaves it open, and 2 where the
// pattern's own reading does.
fn regex_ctype_rule(pattern: &str, subject: &str, options: RegexOptions, ctype: i32) -> i32 {
    if ctype < 2 {
        return ctype;
    };
    if ctype != 4
        && ctype_ascii(subject)
        && regex_ascii_pattern(pattern, options.syntax == Syntax::Literal)
        && (ctype != 5 || regex_asks_punctuation(pattern) == false)
    {
        return 1;
    };
    if ctype == 2 || ctype == 5 {
        return 0;
    };
    if regex_ctype_syntax(pattern, options) {
        return 2;
    };
    3
}

fn regex_ctype_profile(ranges: &str, cases: &str) -> RegexCharacterProfile {
    make_regex_character_profile(ctype_ranges(ranges), ctype_cases(ranges, cases))
}

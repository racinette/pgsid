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
// rules, 0 where the character type leaves it open, 2 where the pattern's own reading does, and
// otherwise by the tables of the character type, which is what this is then.
fn regex_ctype_rule(pattern: &str, subject: &str, options: RegexOptions, ctype: i32) -> i32 {
    if ctype < 2 {
        return ctype;
    };
    let ascii = ctype_ascii(subject)
        && regex_ascii_pattern(pattern, options.syntax == Syntax::Literal);
    if ctype == 2 || ctype == 5 {
        if ascii && (ctype == 2 || regex_asks_punctuation(pattern) == false) {
            return 1;
        };
        return 0;
    };
    if ctype >= 8 {
        if ctype_versioned(ctype) == false
            && (ascii == false
                || ctype_covers(subject, ctype) == false
                || ctype_covers(pattern, ctype) == false)
        {
            return 0;
        };
        if ascii
            && ctype_ascii_classed(ctype) == false
            && (ctype_own(ctype) || ctype_ascii_cased(ctype) == false)
        {
            return 1;
        };
    };
    if regex_ctype_syntax(pattern, options) {
        return 2;
    };
    ctype
}

// The case mappings a pattern is matched by. PostgreSQL maps an ASCII character by the C rules under
// the database's own character type, and by the locale's under an explicit collation.
fn regex_ctype_cases(ctype: i32, cases: &str) -> Vec<usize> {
    let mapped = ctype_cases(ctype, cases);
    if ctype_own(ctype) == false {
        return mapped;
    };
    let mut facts: Vec<usize> = Vec::new();
    let mut point: usize = 65;
    while point <= 122 {
        if point <= 90 {
            facts.push(point);
            facts.push(point + 32);
            facts.push(point);
        } else if point >= 97 {
            facts.push(point);
            facts.push(point);
            facts.push(point - 32);
        };
        point += 1;
    }
    let mut index: usize = 0;
    while index < mapped.len() {
        if mapped[index] > 127 {
            facts.push(mapped[index]);
            facts.push(mapped[index + 1]);
            facts.push(mapped[index + 2]);
        };
        index += 3;
    }
    facts
}

fn regex_ctype_profile(ctype: i32, ranges: &str, cases: &str) -> RegexCharacterProfile {
    make_regex_character_profile(ctype_classes(ctype, ranges), regex_ctype_cases(ctype, cases))
}

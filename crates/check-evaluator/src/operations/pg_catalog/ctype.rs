// How far a character type is known, which decides character classes and case mappings: 0 where it is
// not, 1 for C, and 2 for one that classes and maps ASCII as C does, of which no more is known. 3 is
// one of a library whose classes and mappings of every character are at hand, which treats ASCII as C
// does, and 4 one whose captured profile states them, those of ASCII too. 5 is 2, but for which ASCII
// characters are punctuation.

fn ctype_ascii(text: &str) -> bool {
    let characters: Vec<char> = text.chars().collect();
    let mut index: usize = 0;
    while index < characters.len() {
        if characters[index] as i32 > 127 {
            return false;
        };
        index += 1;
    }
    true
}

// A locale's name without the codeset, or an empty one where that is not UTF-8.
fn ctype_locale(name: &str) -> String {
    let codeset: Vec<char> = ".UTF-8".chars().collect();
    let mut locale = String::new();
    let characters: Vec<char> = name.chars().collect();
    let mut index: usize = 0;
    let mut position: usize = 0;
    while index < characters.len() {
        let character = characters[index];
        if position < codeset.len() && (position > 0 || character == '.') {
            if character != codeset[position] {
                return String::new();
            };
            position += 1;
        } else {
            locale.push(character);
        };
        index += 1;
    }
    if position < codeset.len() {
        return String::new();
    };
    locale
}

// Whether the names, with a space around each, have this one.
fn ctype_named(names: &str, name: &str) -> bool {
    let sought: Vec<char> = name.chars().collect();
    let listed: Vec<char> = names.chars().collect();
    let mut index: usize = 0;
    let mut matched: usize = 0;
    let mut failed = false;
    while index < listed.len() {
        let character = listed[index];
        if character == ' ' {
            if failed == false && matched > 0 && matched == sought.len() {
                return true;
            };
            matched = 0;
            failed = false;
        } else if failed == false {
            if matched < sought.len() && sought[matched] == character {
                matched += 1;
            } else {
                failed = true;
            };
        };
        index += 1;
    }
    false
}

// The place of a character profile that names a library among the libraries, or how many there are.
fn ctype_library(ranges: &str) -> usize {
    let mut index: usize = 0;
    while index < CTYPE_LIBRARIES.len() {
        if CTYPE_LIBRARIES[index] == ranges {
            return index;
        };
        index += 1;
    }
    index
}

// Whether a character profile states the classes and mappings themselves: one of glibc alone is a
// library whose version is not known.
fn ctype_captured(ranges: &str) -> bool {
    ranges != "" && ranges != "glibc" && ctype_library(ranges) == CTYPE_LIBRARIES.len()
}

fn ctype_known(name: &str, utf8: bool, ranges: &str, own: bool) -> i32 {
    if name == "C" {
        return 1;
    };
    let locale = ctype_locale(name);
    if name != "C.UTF-8" && ctype_named(CTYPE_LOCALES[0], locale.as_str()) == false {
        return 0;
    };
    let captured = ctype_captured(ranges);
    if ranges == "" || captured {
        if own && captured && utf8 {
            return 4;
        };
        // C.UTF-8 has the letters, digits and spaces of ASCII in every library.
        if name == "C.UTF-8" {
            return 5;
        };
        return 0;
    };
    let library = ctype_library(ranges);
    if utf8
        && library < CTYPE_LIBRARIES.len()
        && ctype_named(CTYPE_LIBRARY_LACKS[library], locale.as_str()) == false
    {
        return 3;
    };
    2
}

// How far the database's own character type is known, whose classes and mappings a character profile
// states or names the library of.
pub fn setting_ctype(name: &str, utf8: bool, ranges: &str) -> i32 {
    ctype_known(name, utf8, ranges, true)
}

// How far a collation's character type is known. A captured profile states the database's own alone.
pub fn setting_collation_ctype(name: &str, utf8: bool, ranges: &str) -> i32 {
    ctype_known(name, utf8, ranges, false)
}

// The numbers of a packed table.
fn ctype_table(text: &str) -> Vec<usize> {
    let characters: Vec<char> = text.chars().collect();
    let mut numbers: Vec<usize> = Vec::new();
    let mut value: i32 = 0;
    let mut index: usize = 0;
    while index < characters.len() {
        let digit = characters[index] as i32;
        if digit >= 93 {
            numbers.push(usize::try_from(value * 32 + digit - 93).unwrap_or(0));
            value = 0;
        } else {
            value = value * 32 + digit - 40;
        };
        index += 1;
    }
    numbers
}

fn ctype_table_signed(value: i32) -> i32 {
    if value % 2 == 1 {
        return 0 - value / 2 - 1;
    };
    value / 2
}

// The numbers of a regular expression character profile's table, written in decimal with a comma
// between two of them.
fn ctype_stated(text: &str) -> Vec<usize> {
    let mut facts: Vec<usize> = Vec::new();
    let characters: Vec<char> = text.chars().collect();
    let mut index: usize = 0;
    let mut value: usize = 0;
    while index < characters.len() {
        let character = characters[index];
        if character == ',' {
            facts.push(value);
            value = 0;
        } else {
            let twice = value + value;
            let digit = (character as u32) - ('0' as u32);
            value = twice + twice + twice + twice + twice + digit as usize;
        };
        index += 1;
    }
    if characters.len() > 0 {
        facts.push(value);
    };
    facts
}

// The runs of characters in the same classes that a character profile states, or that the library it
// names has: of each run the first character, the last and the classes.
fn ctype_ranges(ranges: &str) -> Vec<usize> {
    let library = ctype_library(ranges);
    if library == CTYPE_LIBRARIES.len() {
        return ctype_stated(ranges);
    };
    let table = ctype_table(CTYPE_CLASS_TABLES[CTYPE_LIBRARY_CLASSES[library]]);
    let mut facts: Vec<usize> = Vec::new();
    let mut first: usize = 0;
    let mut index: usize = 0;
    while index < table.len() {
        let last = first + table[index + 1];
        facts.push(first);
        facts.push(last);
        facts.push(CTYPE_CLASS_MASKS[table[index]]);
        first = last + 1;
        index += 2;
    }
    facts
}

// The characters with another case, as a character profile states them or the library it names has
// them: each with its lower and its upper case.
fn ctype_cases(ranges: &str, cases: &str) -> Vec<usize> {
    let library = ctype_library(ranges);
    if library == CTYPE_LIBRARIES.len() {
        return ctype_stated(cases);
    };
    let table = ctype_table(CTYPE_CASE_TABLES[CTYPE_LIBRARY_CASES[library]]);
    let mut facts: Vec<usize> = Vec::new();
    let mut point: i32 = 0;
    let mut index: usize = 0;
    while index < table.len() {
        point = point + table[index] as i32;
        let kind = table[index + 1] as i32;
        index += 2;
        let mut left = kind / 2 + 1;
        if kind % 2 == 0 {
            while left > 0 {
                let mut half: i32 = 0;
                while half < 2 {
                    facts.push(usize::try_from(point + half).unwrap_or(0));
                    facts.push(usize::try_from(point + 1).unwrap_or(0));
                    facts.push(usize::try_from(point).unwrap_or(0));
                    half = half + 1;
                }
                point = point + 2;
                left = left - 1;
            }
        } else {
            let lower = ctype_table_signed(table[index] as i32);
            let upper = ctype_table_signed(table[index + 1] as i32);
            index += 2;
            while left > 0 {
                facts.push(usize::try_from(point).unwrap_or(0));
                facts.push(usize::try_from(point + lower).unwrap_or(0));
                facts.push(usize::try_from(point + upper).unwrap_or(0));
                point = point + 1;
                left = left - 1;
            }
        };
    }
    facts
}

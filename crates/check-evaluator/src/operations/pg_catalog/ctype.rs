// How far a character type is known, which decides character classes and case mappings: 0 where it is
// not, 1 for C, and 2 for one that classes and maps ASCII as C does, of which no more is known. 3 and
// 4 are the database's own under a captured profile, 3 where ASCII is mapped as C maps it. 5 is 2, but
// for which ASCII characters are punctuation. From 8 on it is one whose tables are at hand: twice the
// place of a library and of a difference from its common table, and one more for the database's own.
// A library is a version of what the server reads its characters by: a C library, or PostgreSQL
// itself for a locale of its builtin provider.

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

// A locale's name without the codeset, or an empty one where that is not UTF-8. A name without any
// stands for UTF-8 in some locales alone.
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
    if position == codeset.len()
        || (position == 0 && ctype_named(CTYPE_UNNAMED_LOCALES[0], locale.as_str()))
    {
        return locale;
    };
    String::new()
}

// The name of a locale of the builtin provider, or an empty one for any other.
fn ctype_builtin_locale(name: &str) -> String {
    let suffix: Vec<char> = " (builtin)".chars().collect();
    let characters: Vec<char> = name.chars().collect();
    let mut locale = String::new();
    let mut index: usize = 0;
    while index < characters.len() {
        if characters[index] == ' ' {
            let mut place: usize = 0;
            while place < suffix.len() {
                if index + place >= characters.len() || characters[index + place] != suffix[place] {
                    return String::new();
                };
                place += 1;
            }
            return locale;
        };
        locale.push(characters[index]);
        index += 1;
    }
    String::new()
}

// The place among the libraries of the character tables of a server of this version: those of the
// last release of its major version that changed them.
fn ctype_server_library(version: i32) -> usize {
    let mut library: usize = CTYPE_SERVER_PLACE;
    let mut index: usize = 0;
    while index < CTYPE_SERVER_VERSIONS.len() {
        let release = CTYPE_SERVER_VERSIONS[index];
        if release <= version && release / 10000 == version / 10000 {
            library = CTYPE_SERVER_PLACE + index + 1;
        };
        index += 1;
    }
    library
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

// Whether a character profile states the classes and mappings themselves.
fn ctype_captured(ranges: &str) -> bool {
    ranges != "" && ctype_library(ranges) == CTYPE_LIBRARIES.len()
}

// The place of a library and of a locale's difference from its common table, or -1 where no version
// of the library has the locale. One that the library lacks is taken as under a library whose
// version is not known.
fn ctype_table_place(name: &str, library: usize) -> i32 {
    let locale = ctype_locale(name);
    let source = CTYPE_LIBRARY_SOURCES[library];
    let mut index: usize = 0;
    while index < CTYPE_LOCALES.len() {
        if CTYPE_LOCALE_SOURCES[index] == source
            && (CTYPE_LOCALES[index] == " * " || ctype_named(CTYPE_LOCALES[index], locale.as_str()))
        {
            let row = ctype_table(CTYPE_LOCALE_TABLES[index]);
            let places = CTYPE_CHANGED_CLASSES.len() as i32;
            if row[library - source] == 0 {
                return source as i32 * places + row[0] as i32 - 1;
            };
            return library as i32 * places + row[library - source] as i32 - 1;
        };
        index += 1;
    }
    -1
}

// The place of a character type's library among the libraries.
fn ctype_place_library(ctype: i32) -> usize {
    let places = CTYPE_CHANGED_CLASSES.len() as i32;
    usize::try_from((ctype / 2 - 4) / places).unwrap_or(0)
}

// The place of a character type's difference from its library's common table.
fn ctype_place_change(ctype: i32) -> usize {
    let places = CTYPE_CHANGED_CLASSES.len() as i32;
    usize::try_from((ctype / 2 - 4) % places).unwrap_or(0)
}

// Whether the version of a character type's library is known.
fn ctype_versioned(ctype: i32) -> bool {
    let library = ctype_place_library(ctype);
    CTYPE_LIBRARY_SOURCES[library] != library
}

// Whether a character type is of the builtin provider.
fn ctype_builtin(ctype: i32) -> bool {
    ctype >= 8 && ctype_place_library(ctype) >= CTYPE_SERVER_PLACE
}

// Whether a character type is the database's own rather than an explicit collation's.
fn ctype_own(ctype: i32) -> bool {
    ctype == 3 || ctype == 4 || (ctype >= 8 && ctype % 2 == 1)
}

// Whether a character type with tables has ASCII characters in other classes than C.
fn ctype_ascii_classed(ctype: i32) -> bool {
    let change = ctype_place_change(ctype);
    let classes = ctype_table(CTYPE_CHANGED_CLASSES[change]);
    CTYPE_OPEN_CHARACTERS[change] != "" || (classes.len() > 0 && classes[0] < 128)
}

// Whether a character type with tables maps ASCII characters otherwise than C.
fn ctype_ascii_cased(ctype: i32) -> bool {
    let change = ctype_place_change(ctype);
    let cases = ctype_table(CTYPE_CHANGED_CASES[change]);
    CTYPE_OPEN_CHARACTERS[change] != "" || (cases.len() > 0 && cases[0] < 128)
}

// Whether a character type with tables has the classes and mappings of each character of a text: a
// library whose version is not known has those of the ASCII ones that every held version treats alike.
fn ctype_covers(text: &str, ctype: i32) -> bool {
    if ctype_versioned(ctype) {
        return true;
    };
    if ctype_ascii(text) == false {
        return false;
    };
    let open: Vec<char> = CTYPE_OPEN_CHARACTERS[ctype_place_change(ctype)].chars().collect();
    let characters: Vec<char> = text.chars().collect();
    let mut index: usize = 0;
    while index < characters.len() {
        let mut place: usize = 0;
        while place < open.len() {
            if open[place] == characters[index] {
                return false;
            };
            place += 1;
        }
        index += 1;
    }
    true
}

fn ctype_known(name: &str, utf8: bool, ranges: &str, version: i32, own: bool) -> i32 {
    if name == "C" {
        return 1;
    };
    let builtin = ctype_builtin_locale(name);
    if builtin != "" {
        // A server has the provider's other locales in UTF-8 alone.
        let table = ctype_table_place(builtin.as_str(), ctype_server_library(version));
        if table < 0 {
            return 0;
        };
        if own {
            return 9 + table * 2;
        };
        return 8 + table * 2;
    };
    let captured = ctype_captured(ranges);
    let mut library: usize = 0;
    if ranges != "" && captured == false {
        library = ctype_library(ranges);
    };
    let place = ctype_table_place(name, library);
    let mut ctype: i32 = 0;
    if place >= 0 {
        ctype = 8 + place * 2;
    };
    let ordinary = ctype > 0 && ctype_ascii_cased(ctype) == false;
    if captured && own && utf8 && name != "" {
        if ordinary {
            return 3;
        };
        return 4;
    };
    if ranges == "" || captured {
        // C.UTF-8 has the letters, digits and spaces of ASCII in every library.
        if name == "C.UTF-8" {
            return 5;
        };
        return 0;
    };
    if place < 0 {
        return 0;
    };
    if utf8 == false {
        // One byte is mapped by the C rules in some places alone.
        if ordinary && ctype_ascii_classed(ctype) == false {
            return 2;
        };
        return 0;
    };
    if own {
        return ctype + 1;
    };
    ctype
}

// How far the database's own character type is known, whose classes and mappings a character profile
// states or names the library of, or, for a locale of the builtin provider, the server's version.
pub fn setting_ctype(name: &str, utf8: bool, ranges: &str, version: i32) -> i32 {
    ctype_known(name, utf8, ranges, version, true)
}

// How far a collation's character type is known. A captured profile states the database's own alone.
pub fn setting_collation_ctype(name: &str, utf8: bool, ranges: &str, version: i32) -> i32 {
    ctype_known(name, utf8, ranges, version, false)
}

// How the mappings a captured profile states treat the letters of an English name, as the numbers of
// a character type's treatment of them, or 0 where they are none of those.
fn ctype_stated_names(cases: &str) -> i32 {
    let facts = ctype_stated(cases);
    let mut plain: i32 = 0;
    let mut dotted: i32 = 0;
    let mut index: usize = 0;
    while index < facts.len() {
        let point = facts[index];
        let mut lower = point;
        let mut upper = point;
        if point >= 65 && point <= 90 {
            lower = point + 32;
        };
        if point >= 97 && point <= 122 {
            upper = point - 32;
        };
        // The dotted capital, the dotless i, the long s and the Kelvin sign.
        if point == 304 {
            lower = 105;
        };
        if point == 305 {
            upper = 73;
        };
        if point == 383 {
            upper = 83;
        };
        if point == 8490 {
            lower = 107;
        };
        if facts[index + 1] < 128 || facts[index + 2] < 128 {
            if facts[index + 1] == lower && facts[index + 2] == upper {
                if lower != upper {
                    plain = plain + 1;
                };
            } else if (point == 73 && facts[index + 1] == 305)
                || (point == 105 && facts[index + 2] == 304)
            {
                dotted = dotted + 1;
            } else {
                return 0;
            };
        };
        index += 3;
    }
    if plain == 52 && dotted == 0 {
        return 1;
    };
    if plain == 56 && dotted == 0 {
        return 2;
    };
    if plain == 54 && dotted == 2 {
        return 3;
    };
    0
}

// How the character type treats the letters of an English name, in ASCII and beyond it: 1 where as C
// does, which maps ASCII alone, and 0 where it is not known. 5 maps ASCII as C does and 6 as in
// Turkish, and what either maps beyond it is not known. In every other one the long s is mapped to
// S. 2 is one that maps ASCII as C does, the dotless i to I and the dotted capital to i; 3 is one
// as in Turkish, where the upper case of i is the dotted capital and the lower case of I the dotless
// i; and 4 is 2 with characters mapped to several, by which a ligature of st is two letters and the
// dotted capital is none.
pub fn setting_ctype_names(ctype: i32, cases: &str) -> i32 {
    if ctype >= 8 {
        return CTYPE_CHANGED_NAMES[ctype_place_change(ctype)];
    };
    let mut known = ctype;
    if ctype == 3 || ctype == 4 {
        known = ctype_stated_names(cases);
    };
    if ctype == 2 || ctype == 5 || (ctype == 3 && known == 0) {
        known = 5;
    };
    known
}

// Whether text under a locale is ordered by its characters' code points, as by C: under every one of
// the builtin provider, whose name ends in "(builtin)", and of musl, and under C.UTF-8 from some release of
// glibc on, as the library a character profile names tells.
pub fn setting_codepoint_order(name: &str, ranges: &str) -> bool {
    if name == "C" {
        return true;
    };
    let characters: Vec<char> = name.chars().collect();
    if characters.len() == 0 {
        return false;
    };
    if characters.len() > 1
        && characters[characters.len() - 2] == 'n'
        && characters[characters.len() - 1] == ')'
    {
        return true;
    };
    let mut index: usize = 0;
    while name == "C.UTF-8" && index < CTYPE_CODEPOINT_LIBRARIES.len() {
        if CTYPE_CODEPOINT_LIBRARIES[index] == ranges {
            return true;
        };
        index += 1;
    }
    let library: Vec<char> = ranges.chars().collect();
    library.len() > 0 && library[0] == 'm'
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

// The runs of characters in the same classes that a packed table changes: of each the first character,
// the last and the classes.
fn ctype_table_runs(table: Vec<usize>) -> Vec<usize> {
    let mut facts: Vec<usize> = Vec::new();
    let mut first: usize = 0;
    let mut index: usize = 0;
    while index < table.len() {
        first += table[index];
        let last = first + table[index + 2];
        facts.push(first);
        facts.push(last);
        facts.push(CTYPE_CLASS_MASKS[table[index + 1]]);
        first = last + 1;
        index += 3;
    }
    facts
}

// The runs of characters in the same classes of two tables: where both have a character, the second's.
fn ctype_runs_over(under: Vec<usize>, over: Vec<usize>) -> Vec<usize> {
    let mut facts: Vec<usize> = Vec::new();
    let mut next: usize = 0;
    let mut index: usize = 0;
    let mut change: usize = 0;
    while index < under.len() || change < over.len() {
        let mut first: usize = next;
        if index < under.len() && under[index] > next {
            first = under[index];
        };
        if change < over.len() && (index >= under.len() || over[change] <= first) {
            facts.push(over[change]);
            facts.push(over[change + 1]);
            facts.push(over[change + 2]);
            next = over[change + 1] + 1;
            change += 3;
        } else {
            let mut last = under[index + 1];
            let classes = under[index + 2];
            if change < over.len() && over[change] <= last {
                last = over[change] - 1;
            } else {
                index += 3;
            };
            if first <= last {
                facts.push(first);
                facts.push(last);
                facts.push(classes);
                next = last + 1;
            };
        };
    }
    facts
}
// The runs of a common table with those that change it. A table holds what it changes in another one,
// and the first is of characters in no class.
fn ctype_table_classes(table: usize, changes: Vec<usize>) -> Vec<usize> {
    if table == 0 {
        let mut facts: Vec<usize> = Vec::new();
        facts.push(0);
        facts.push(1114111);
        facts.push(0);
        return ctype_runs_over(facts, changes);
    };
    ctype_table_classes(
        CTYPE_CLASS_BASES[table],
        ctype_runs_over(ctype_table_runs(ctype_table(CTYPE_CLASS_TABLES[table])), changes),
    )
}

// The runs of characters in the same classes of a character type: those a captured profile states, or
// its library's common ones and what its locale changes in them.
fn ctype_classes(ctype: i32, ranges: &str) -> Vec<usize> {
    if ctype < 8 {
        return ctype_stated(ranges);
    };
    ctype_table_classes(
        CTYPE_LIBRARY_CLASSES[ctype_place_library(ctype)],
        ctype_table_runs(ctype_table(CTYPE_CHANGED_CLASSES[ctype_place_change(ctype)])),
    )
}

// The mappings of a packed table: each character with its lower and its upper case.
fn ctype_table_cases(table: Vec<usize>) -> Vec<usize> {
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

// The mappings of two tables, in the characters' order: where both have a character, the second's.
fn ctype_cases_over(common: Vec<usize>, changes: Vec<usize>) -> Vec<usize> {
    let mut facts: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    let mut change: usize = 0;
    while index < common.len() || change < changes.len() {
        if change < changes.len() && (index >= common.len() || changes[change] <= common[index]) {
            if index < common.len() && changes[change] == common[index] {
                index += 3;
            };
            facts.push(changes[change]);
            facts.push(changes[change + 1]);
            facts.push(changes[change + 2]);
            change += 3;
        } else {
            facts.push(common[index]);
            facts.push(common[index + 1]);
            facts.push(common[index + 2]);
            index += 3;
        };
    }
    facts
}

// The mappings of a common table with those that change it. A table holds what it changes in another
// one, and the first is of characters without another case.
fn ctype_table_mappings(table: usize, changes: Vec<usize>) -> Vec<usize> {
    if table == 0 {
        return changes;
    };
    ctype_table_mappings(
        CTYPE_CASE_BASES[table],
        ctype_cases_over(ctype_table_cases(ctype_table(CTYPE_CASE_TABLES[table])), changes),
    )
}

// The characters with another case of a character type: those a captured profile states, or its
// library's common ones and what its locale changes in them.
fn ctype_cases(ctype: i32, cases: &str) -> Vec<usize> {
    if ctype < 8 {
        return ctype_stated(cases);
    };
    ctype_table_mappings(
        CTYPE_LIBRARY_CASES[ctype_place_library(ctype)],
        ctype_table_cases(ctype_table(CTYPE_CHANGED_CASES[ctype_place_change(ctype)])),
    )
}

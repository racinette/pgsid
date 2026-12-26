// How far a character type is known, which decides character classes and case mappings: 0 where it is
// not, 1 for C, and 2 for one that classes and maps ASCII as C does, of which no more is known. 3 and
// 4 are the database's own under a captured profile, 3 where ASCII is mapped as C maps it. 5 is 2, but
// for which ASCII characters are punctuation. From 8 on it is one whose tables are at hand: twice the
// place of a library and of a difference from its common table, and one more for the database's own.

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

// The place of a library and of a locale's difference from its common table, or -1 where no library
// has the locale. One that the library lacks is taken as under a library whose version is not known,
// which is the first.
fn ctype_table_place(name: &str, library: usize) -> i32 {
    let locale = ctype_locale(name);
    let mut index: usize = 0;
    while index < CTYPE_LOCALES.len() {
        if ctype_named(CTYPE_LOCALES[index], locale.as_str()) {
            let row = ctype_table(CTYPE_LOCALE_TABLES[index]);
            let places = CTYPE_CHANGED_CLASSES.len() as i32;
            if row[library] == 0 {
                return row[0] as i32 - 1;
            };
            return library as i32 * places + row[library] as i32 - 1;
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
    if ctype_place_library(ctype) > 0 {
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

fn ctype_known(name: &str, utf8: bool, ranges: &str, own: bool) -> i32 {
    if name == "C" {
        return 1;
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
// states or names the library of.
pub fn setting_ctype(name: &str, utf8: bool, ranges: &str) -> i32 {
    ctype_known(name, utf8, ranges, true)
}

// How far a collation's character type is known. A captured profile states the database's own alone.
pub fn setting_collation_ctype(name: &str, utf8: bool, ranges: &str) -> i32 {
    ctype_known(name, utf8, ranges, false)
}

// Whether the character type changes the case of ASCII letters alone among ASCII text.
pub fn setting_ctype_ascii(ctype: i32) -> bool {
    if ctype >= 8 {
        return ctype_ascii_cased(ctype) == false;
    };
    ctype > 0 && ctype != 4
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

// The runs of characters in the same classes of a packed table: of each the first character, the last
// and the classes. A run of changes stands after its distance from the end of the one before.
fn ctype_table_runs(table: Vec<usize>, changes: bool) -> Vec<usize> {
    let mut facts: Vec<usize> = Vec::new();
    let mut first: usize = 0;
    let mut index: usize = 0;
    while index < table.len() {
        if changes {
            first += table[index];
            index += 1;
        };
        let last = first + table[index + 1];
        facts.push(first);
        facts.push(last);
        facts.push(CTYPE_CLASS_MASKS[table[index]]);
        first = last + 1;
        index += 2;
    }
    facts
}

// The runs of characters in the same classes of a character type: those a captured profile states, or
// its library's common ones and what its locale changes in them.
fn ctype_classes(ctype: i32, ranges: &str) -> Vec<usize> {
    if ctype < 8 {
        return ctype_stated(ranges);
    };
    let library = ctype_place_library(ctype);
    let common = ctype_table_runs(
        ctype_table(CTYPE_CLASS_TABLES[CTYPE_LIBRARY_CLASSES[library]]),
        false,
    );
    let changes = ctype_table_runs(
        ctype_table(CTYPE_CHANGED_CLASSES[ctype_place_change(ctype)]),
        true,
    );
    let mut facts: Vec<usize> = Vec::new();
    let mut next: usize = 0;
    let mut index: usize = 0;
    let mut change: usize = 0;
    while index < common.len() {
        let last = common[index + 1];
        if next > last {
            index += 3;
        } else {
            let mut first = common[index];
            if next > first {
                first = next;
            };
            if change < changes.len() && changes[change] <= last {
                if changes[change] > first {
                    facts.push(first);
                    facts.push(changes[change] - 1);
                    facts.push(common[index + 2]);
                };
                facts.push(changes[change]);
                facts.push(changes[change + 1]);
                facts.push(changes[change + 2]);
                next = changes[change + 1] + 1;
                change += 3;
            } else {
                facts.push(first);
                facts.push(last);
                facts.push(common[index + 2]);
                next = last + 1;
                index += 3;
            };
        };
    }
    facts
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

// The common mappings with a locale's own in their place, in the characters' order.
fn ctype_cases_changed(common: Vec<usize>, changes: Vec<usize>) -> Vec<usize> {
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

// The characters with another case of a character type: those a captured profile states, or its
// library's common ones and what its locale changes in them.
fn ctype_cases(ctype: i32, cases: &str) -> Vec<usize> {
    if ctype < 8 {
        return ctype_stated(cases);
    };
    ctype_cases_changed(
        ctype_table_cases(ctype_table(
            CTYPE_CASE_TABLES[CTYPE_LIBRARY_CASES[ctype_place_library(ctype)]],
        )),
        ctype_table_cases(ctype_table(CTYPE_CHANGED_CASES[ctype_place_change(ctype)])),
    )
}

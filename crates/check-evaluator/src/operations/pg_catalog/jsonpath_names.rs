const JSONPATH_TEMPLATE_MONTH_WORDS: &[&str] = &[
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const JSONPATH_TEMPLATE_MONTH_SHORT_WORDS: &[&str] = &[
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];
const JSONPATH_TEMPLATE_DAY_WORDS: &[&str] = &[
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
];
const JSONPATH_TEMPLATE_DAY_SHORT_WORDS: &[&str] =
    &["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const JSONPATH_TEMPLATE_ROMAN_WORDS: &[&str] = &[
    "XII", "XI", "X", "IX", "VIII", "VII", "VI", "V", "IV", "III", "II", "I",
];
const JSONPATH_TEMPLATE_AM_PM_WORDS: &[&str] = &["AM", "PM", "A.M.", "P.M."];

// Where a name that stands at a place ends, or 0 where another text stands there. A name matches as
// it is written, and as both are once mapped to upper and then to lower case, by which few
// characters beyond ASCII become letters of a name: `ctype_names` tells which. The answer is past the
// end of the text where it turns on such a character and `ctype_names` tells of ASCII alone.
fn jsonpath_template_name_end(
    source: &JsonpathTemporalSource,
    position: usize,
    name: &str,
    ctype_names: i32,
) -> usize {
    let characters: Vec<char> = name.chars().collect();
    let mut end = position;
    let mut index: usize = 0;
    while index < characters.len() {
        if end == source.characters.len() {
            return 0;
        };
        let character = source.characters[end];
        if ctype_names == 0 && character != characters[index] {
            return 0;
        };
        if ctype_names > 4 && character as u32 > 127 {
            return source.characters.len() + 1;
        };
        let mut folded = character.to_ascii_lowercase();
        // The long s, the dotless i and the dotted capital.
        if ctype_names > 1 && character == '\u{017f}' {
            folded = 's';
        };
        if (ctype_names == 2 || ctype_names == 4) && character == '\u{0131}' {
            folded = 'i';
        };
        if (ctype_names == 2 || ctype_names == 3) && character == '\u{0130}' {
            folded = 'i';
        };
        if (ctype_names == 3 || ctype_names == 6) && character == 'I' {
            folded = '\u{0131}';
        };
        if ctype_names == 4
            && (character == '\u{fb05}' || character == '\u{fb06}')
            && index + 1 < characters.len()
            && characters[index] == 's'
        {
            index += 1;
            folded = 't';
        };
        if folded != characters[index].to_ascii_lowercase() {
            return 0;
        };
        end += 1;
        index += 1;
    }
    end
}

fn jsonpath_template_named_read(
    source: &JsonpathTemporalSource,
    position: usize,
    kind: i32,
    ctype_names: i32,
) -> JsonpathTemplateRead {
    let mut index: usize = 0;
    let mut limit: usize = 12;
    let mut open = ctype_names == 0 && position < source.characters.len();
    if kind == 42 {
        limit = 2;
    };
    if kind == 43 {
        index = 2;
        limit = 4;
    };
    if kind == 46 || kind == 47 {
        limit = 7;
    };
    while index < limit {
        let mut name = String::new();
        if kind == 42 || kind == 43 {
            name = JSONPATH_TEMPLATE_AM_PM_WORDS[index].to_owned();
        };
        if kind == 44 {
            name = JSONPATH_TEMPLATE_MONTH_WORDS[index].to_owned();
        };
        if kind == 45 {
            name = JSONPATH_TEMPLATE_MONTH_SHORT_WORDS[index].to_owned();
        };
        if kind == 46 {
            name = JSONPATH_TEMPLATE_DAY_WORDS[index].to_owned();
        };
        if kind == 47 {
            name = JSONPATH_TEMPLATE_DAY_SHORT_WORDS[index].to_owned();
        };
        if kind == 48 {
            name = JSONPATH_TEMPLATE_ROMAN_WORDS[index].to_owned();
        };
        let end = jsonpath_template_name_end(source, position, name.as_str(), ctype_names);
        if end > source.characters.len() {
            open = true;
        } else if end > 0 {
            let mut value = index as i32;
            if kind == 42 || kind == 43 {
                value = value % 2;
            };
            if kind == 44 || kind == 45 {
                value = value + 1;
            };
            if kind == 48 {
                value = 12 - value;
            };
            return JsonpathTemplateRead {
                value: value,
                end: end,
                width: end - position,
                error: JSONPATH_TEMPLATE_READ_OK,
            };
        };
        index += 1;
    }
    let mut error: i32 = JSONPATH_TEMPLATE_READ_FORMAT;
    if open {
        error = JSONPATH_TEMPLATE_READ_CONTEXT;
    };
    JsonpathTemplateRead {
        value: 0,
        end: position,
        width: 0,
        error: error,
    }
}

fn jsonpath_template_ordinal_field(kind: i32) -> bool {
    (kind >= 1 && kind <= 18) || (kind >= 24 && kind <= 30) || (kind >= 33 && kind <= 41)
}

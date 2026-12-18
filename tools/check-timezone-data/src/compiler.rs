// Pure-Rust compiler from IANA `tzdata.zi` (as vendored from PostgreSQL) to TZif v2/v3 bytes,
// ported from PostgreSQL 18.6's `src/timezone/zic.c` in slim mode with the tzcode 2024a fix
// preserving finite rules that overlap `max` rules (e.g. Asia/Gaza and Asia/Hebron 2072-2086).

use std::collections::BTreeMap;

const SECS_PER_MIN: i64 = 60;
const MINS_PER_HOUR: i64 = 60;
const HOURS_PER_DAY: i64 = 24;
const DAYS_PER_WEEK: i64 = 7;
const SECS_PER_HOUR: i64 = SECS_PER_MIN * MINS_PER_HOUR;
const SECS_PER_DAY: i64 = SECS_PER_HOUR * HOURS_PER_DAY;
const EPOCH_YEAR: i64 = 1970;
const EPOCH_WDAY: i64 = 4; // Thursday
const YEARS_PER_REPEAT: i64 = 400;
const DAYS_PER_REPEAT: i64 = 146_097;
const ZIC_MIN: i64 = i64::MIN;
const ZIC_MAX: i64 = i64::MAX;
const MIN_TIME: i64 = i64::MIN;
const MAX_TIME: i64 = i64::MAX;
const Y2038_BOUNDARY: i64 = 1i64 << 31;

const LEN_MONTHS: [[i32; 12]; 2] = [
    [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31],
    [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31],
];
const LEN_YEARS: [i64; 2] = [365, 366];

const LINE_CODES: &[(&str, LineKind)] = &[
    ("Rule", LineKind::Rule),
    ("Zone", LineKind::Zone),
    ("Link", LineKind::Link),
];

const MONTHS: &[(&str, usize)] = &[
    ("January", 0),
    ("February", 1),
    ("March", 2),
    ("April", 3),
    ("May", 4),
    ("June", 5),
    ("July", 6),
    ("August", 7),
    ("September", 8),
    ("October", 9),
    ("November", 10),
    ("December", 11),
];

const WEEKDAYS: &[(&str, i32)] = &[
    ("Sunday", 0),
    ("Monday", 1),
    ("Tuesday", 2),
    ("Wednesday", 3),
    ("Thursday", 4),
    ("Friday", 5),
    ("Saturday", 6),
];

const LAST_WEEKDAYS: &[(&str, i32)] = &[
    ("lastSunday", 0),
    ("lastMonday", 1),
    ("lastTuesday", 2),
    ("lastWednesday", 3),
    ("lastThursday", 4),
    ("lastFriday", 5),
    ("lastSaturday", 6),
];

const BEGIN_YEARS: &[(&str, YearKeyword)] = &[
    ("minimum", YearKeyword::Minimum),
    ("maximum", YearKeyword::Maximum),
];

const END_YEARS: &[(&str, YearKeyword)] = &[
    ("minimum", YearKeyword::Minimum),
    ("maximum", YearKeyword::Maximum),
    ("only", YearKeyword::Only),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LineKind {
    Rule,
    Zone,
    Link,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum YearKeyword {
    Minimum,
    Maximum,
    Only,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DayCode {
    Dom,
    DowGeq,
    DowLeq,
}

#[derive(Clone, Debug)]
struct Rule {
    name: String,
    loyear: i64,
    hiyear: i64,
    lowasnum: bool,
    hiwasnum: bool,
    month: usize,
    dycode: DayCode,
    dayofmonth: i32,
    wday: i32,
    tod: i64,
    todisstd: bool,
    todisut: bool,
    isdst: bool,
    save: i64,
    abbrvar: String,
    todo: bool,
    temp: i64,
}

impl Default for Rule {
    fn default() -> Self {
        Self {
            name: String::new(),
            loyear: 0,
            hiyear: 0,
            lowasnum: false,
            hiwasnum: false,
            month: 0,
            dycode: DayCode::Dom,
            dayofmonth: 1,
            wday: 0,
            tod: 0,
            todisstd: false,
            todisut: false,
            isdst: false,
            save: 0,
            abbrvar: String::new(),
            todo: false,
            temp: 0,
        }
    }
}

#[derive(Clone, Debug)]
struct ZoneLine {
    name: Option<String>,
    stdoff: i64,
    rule_field: String,
    format: String,
    format_specifier: Option<char>,
    save: i64,
    isdst: bool,
    rules: Vec<Rule>,
    has_until: bool,
    until_rule: Rule,
    until_time: i64,
}

#[derive(Clone, Copy, Debug)]
struct AtType {
    at: i64,
    dontmerge: bool,
    type_index: usize,
}

struct ZoneBuilder {
    attypes: Vec<AtType>,
    utoffs: Vec<i64>,
    isdsts: Vec<bool>,
    desigidx: Vec<usize>,
    chars: Vec<u8>,
}

impl ZoneBuilder {
    fn new() -> Self {
        Self {
            attypes: Vec::new(),
            utoffs: Vec::new(),
            isdsts: Vec::new(),
            desigidx: Vec::new(),
            chars: Vec::new(),
        }
    }

    fn addtt(&mut self, starttime: i64, type_index: usize) {
        self.attypes.push(AtType {
            at: starttime,
            dontmerge: false,
            type_index,
        });
    }

    fn addtype(&mut self, utoff: i64, abbr: &str, isdst: bool) -> usize {
        assert!(
            i64::from(i32::MIN) <= utoff && utoff <= i64::from(i32::MAX),
            "UT offset out of range: {utoff}"
        );
        let needle = cstr_bytes(abbr);
        let j = match find_cstr(&self.chars, &needle) {
            Some(pos) => {
                for i in 0..self.utoffs.len() {
                    if utoff == self.utoffs[i] && isdst == self.isdsts[i] && pos == self.desigidx[i]
                    {
                        return i;
                    }
                }
                pos
            }
            None => {
                let pos = self.chars.len();
                self.chars.extend_from_slice(&needle);
                pos
            }
        };
        assert!(self.utoffs.len() < 256, "too many local time types");
        let index = self.utoffs.len();
        self.utoffs.push(utoff);
        self.isdsts.push(isdst);
        self.desigidx.push(j);
        index
    }

    fn abbr_at(&self, offset: usize) -> &[u8] {
        let rest = &self.chars[offset..];
        let len = rest.iter().position(|&b| b == 0).unwrap();
        &rest[..len]
    }
}

fn cstr_bytes(s: &str) -> Vec<u8> {
    assert!(s.is_ascii(), "non-ASCII timezone abbreviation: {s:?}");
    let mut bytes = Vec::with_capacity(s.len() + 1);
    bytes.extend_from_slice(s.as_bytes());
    bytes.push(0);
    bytes
}

fn find_cstr(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.len() > haystack.len() {
        return None;
    }
    (0..=haystack.len() - needle.len()).find(|&j| haystack[j..].starts_with(needle))
}

fn is_leap(year: i64) -> usize {
    usize::from(year % 4 == 0 && (year % 100 != 0 || year % 400 == 0))
}

fn oadd(t1: i64, t2: i64) -> i64 {
    t1.checked_add(t2).expect("timezone arithmetic overflow")
}

fn tadd(t1: i64, t2: i64) -> i64 {
    if t1 == MAX_TIME && t2 > 0 {
        return MAX_TIME;
    }
    if t1 == MIN_TIME && t2 < 0 {
        return MIN_TIME;
    }
    let sum = i128::from(t1) + i128::from(t2);
    sum.clamp(i128::from(MIN_TIME), i128::from(MAX_TIME)) as i64
}

fn byword<T: Copy>(word: &str, table: &[(&str, T)]) -> Option<T> {
    let lower = word.to_ascii_lowercase();
    let mut found = None;
    for &(name, value) in table {
        if name.to_ascii_lowercase() == lower {
            return Some(value);
        }
        if name.to_ascii_lowercase().starts_with(&lower) {
            if found.is_some() {
                return None;
            }
            found = Some(value);
        }
    }
    found
}

fn split_fields(line: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let bytes = line.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] == b'#' {
            break;
        }
        let mut field = Vec::new();
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
            if bytes[i] == b'"' {
                i += 1;
                while i < bytes.len() && bytes[i] != b'"' {
                    field.push(bytes[i]);
                    i += 1;
                }
                assert!(
                    i < bytes.len(),
                    "unterminated quote in tzdata line: {line:?}"
                );
                i += 1;
            } else if bytes[i] == b'#' {
                break;
            } else {
                field.push(bytes[i]);
                i += 1;
            }
        }
        let s = String::from_utf8(field).expect("UTF-8 tzdata field");
        if s == "-" {
            fields.push(String::new());
        } else {
            fields.push(s);
        }
        if i < bytes.len() && bytes[i] == b'#' {
            break;
        }
    }
    fields
}

fn gethms(mut s: &str) -> i64 {
    if s.is_empty() {
        return 0;
    }
    let sign = if let Some(rest) = s.strip_prefix('-') {
        s = rest;
        -1i64
    } else {
        1i64
    };
    let (main, frac) = match s.split_once('.') {
        Some((m, f)) => (m, Some(f)),
        None => (s, None),
    };
    let parts: Vec<&str> = main.split(':').collect();
    assert!((1..=3).contains(&parts.len()), "invalid HMS time: {s:?}");
    let hh: i64 = parts[0].parse().expect("invalid hour in HMS");
    let mm: i64 = if parts.len() >= 2 {
        parts[1].parse().expect("invalid minute in HMS")
    } else {
        0
    };
    let mut ss: i64 = if parts.len() == 3 {
        parts[2].parse().expect("invalid second in HMS")
    } else {
        0
    };
    assert!(
        hh >= 0 && (0..MINS_PER_HOUR).contains(&mm) && (0..=SECS_PER_MIN).contains(&ss),
        "out-of-range HMS time: {s:?}"
    );
    if let Some(frac) = frac {
        assert!(
            parts.len() == 3 && !frac.is_empty() && frac.bytes().all(|b| b.is_ascii_digit()),
            "invalid fractional seconds in HMS: {s:?}"
        );
        let tenths = i64::from(frac.as_bytes()[0] - b'0');
        let rest_zero = frac.bytes().skip(1).all(|b| b == b'0');
        let threshold = 5 + i64::from(((ss & 1) == 0) && rest_zero);
        if tenths >= threshold {
            ss += 1;
        }
    }
    oadd(sign * hh * SECS_PER_HOUR, sign * (mm * SECS_PER_MIN + ss))
}

fn getsave(field: &str) -> (i64, bool) {
    let (body, forced_dst) = if let Some(rest) = field.strip_suffix('d') {
        (rest, Some(true))
    } else if let Some(rest) = field.strip_suffix('s') {
        (rest, Some(false))
    } else {
        (field, None)
    };
    let save = gethms(body);
    let isdst = forced_dst.unwrap_or(save != 0);
    (save, isdst)
}

fn rulesub(
    loyear_str: &str,
    hiyear_str: &str,
    type_str: &str,
    month_str: &str,
    day_str: &str,
    time_str: &str,
) -> Rule {
    let month =
        byword(month_str, MONTHS).unwrap_or_else(|| panic!("invalid month name: {month_str:?}"));
    let (time_body, todisstd, todisut) = if let Some(last) = time_str.chars().last() {
        let prefix = &time_str[..time_str.len() - last.len_utf8()];
        match last.to_ascii_lowercase() {
            's' => (prefix, true, false),
            'w' => (prefix, false, false),
            'g' | 'u' | 'z' => (prefix, true, true),
            _ => (time_str, false, false),
        }
    } else {
        (time_str, false, false)
    };
    let tod = gethms(time_body);

    let (loyear, lowasnum) = match byword(loyear_str, BEGIN_YEARS) {
        Some(YearKeyword::Minimum) => (ZIC_MIN, false),
        Some(YearKeyword::Maximum) => (ZIC_MAX, false),
        Some(YearKeyword::Only) => unreachable!(),
        None => (
            loyear_str
                .parse::<i64>()
                .unwrap_or_else(|_| panic!("invalid starting year: {loyear_str:?}")),
            true,
        ),
    };
    let (hiyear, hiwasnum) = match byword(hiyear_str, END_YEARS) {
        Some(YearKeyword::Minimum) => (ZIC_MIN, false),
        Some(YearKeyword::Maximum) => (ZIC_MAX, false),
        Some(YearKeyword::Only) => (loyear, false),
        None => (
            hiyear_str
                .parse::<i64>()
                .unwrap_or_else(|_| panic!("invalid ending year: {hiyear_str:?}")),
            true,
        ),
    };
    assert!(
        loyear <= hiyear,
        "starting year {loyear} greater than ending year {hiyear}"
    );
    assert!(type_str.is_empty(), "unsupported year type {type_str:?}");

    let (dycode, wday, dayofmonth) = if let Some(wd) = byword(day_str, LAST_WEEKDAYS) {
        (DayCode::DowLeq, wd, LEN_MONTHS[1][month])
    } else if let Some((wd_str, dom_str)) = day_str.split_once("<=") {
        let wd = byword(wd_str, WEEKDAYS).unwrap_or_else(|| panic!("invalid weekday: {wd_str:?}"));
        let dom: i32 = dom_str
            .parse()
            .unwrap_or_else(|_| panic!("invalid day of month: {day_str:?}"));
        assert!(
            dom > 0 && dom <= LEN_MONTHS[1][month],
            "day of month out of range: {day_str:?}"
        );
        (DayCode::DowLeq, wd, dom)
    } else if let Some((wd_str, dom_str)) = day_str.split_once(">=") {
        let wd = byword(wd_str, WEEKDAYS).unwrap_or_else(|| panic!("invalid weekday: {wd_str:?}"));
        let dom: i32 = dom_str
            .parse()
            .unwrap_or_else(|_| panic!("invalid day of month: {day_str:?}"));
        assert!(
            dom > 0 && dom <= LEN_MONTHS[1][month],
            "day of month out of range: {day_str:?}"
        );
        (DayCode::DowGeq, wd, dom)
    } else {
        let dom: i32 = day_str
            .parse()
            .unwrap_or_else(|_| panic!("invalid day of month: {day_str:?}"));
        assert!(
            dom > 0 && dom <= LEN_MONTHS[1][month],
            "day of month out of range: {day_str:?}"
        );
        (DayCode::Dom, 0, dom)
    };

    Rule {
        loyear,
        hiyear,
        lowasnum,
        hiwasnum,
        month,
        dycode,
        dayofmonth,
        wday,
        tod,
        todisstd,
        todisut,
        ..Rule::default()
    }
}

fn rpytime(rp: &Rule, mut wantedy: i64) -> i64 {
    if wantedy == ZIC_MIN {
        return MIN_TIME;
    }
    if wantedy == ZIC_MAX {
        return MAX_TIME;
    }
    let mut dayoff = 0i64;
    let mut m = 0usize;
    let mut y = EPOCH_YEAR;
    if y < wantedy {
        wantedy -= y;
        dayoff = (wantedy / YEARS_PER_REPEAT) * DAYS_PER_REPEAT;
        wantedy %= YEARS_PER_REPEAT;
        wantedy += y;
    } else if wantedy < 0 {
        dayoff = (wantedy / YEARS_PER_REPEAT) * DAYS_PER_REPEAT;
        wantedy %= YEARS_PER_REPEAT;
    }
    while wantedy != y {
        let delta = if wantedy > y {
            let d = LEN_YEARS[is_leap(y)];
            y += 1;
            d
        } else {
            y -= 1;
            -LEN_YEARS[is_leap(y)]
        };
        dayoff = oadd(dayoff, delta);
    }
    while m != rp.month {
        dayoff = oadd(dayoff, i64::from(LEN_MONTHS[is_leap(y)][m]));
        m += 1;
    }
    let mut i = rp.dayofmonth;
    if m == 1 && i == 29 && is_leap(y) == 0 {
        assert_eq!(rp.dycode, DayCode::DowLeq, "use of 2/29 in non leap-year");
        i -= 1;
    }
    i -= 1;
    dayoff = oadd(dayoff, i64::from(i));
    if rp.dycode == DayCode::DowGeq || rp.dycode == DayCode::DowLeq {
        let mut wday = if dayoff >= 0 {
            (EPOCH_WDAY + dayoff) % DAYS_PER_WEEK
        } else {
            let mut w = EPOCH_WDAY - ((-dayoff) % DAYS_PER_WEEK);
            if w < 0 {
                w += DAYS_PER_WEEK;
            }
            w
        };
        let target_wday = i64::from(rp.wday);
        while wday != target_wday {
            if rp.dycode == DayCode::DowGeq {
                dayoff = oadd(dayoff, 1);
                wday = (wday + 1) % DAYS_PER_WEEK;
            } else {
                dayoff = oadd(dayoff, -1);
                wday = if wday == 0 {
                    DAYS_PER_WEEK - 1
                } else {
                    wday - 1
                };
            }
        }
    }
    if dayoff < MIN_TIME / SECS_PER_DAY {
        return MIN_TIME;
    }
    if dayoff > MAX_TIME / SECS_PER_DAY {
        return MAX_TIME;
    }
    tadd(dayoff * SECS_PER_DAY, rp.tod)
}

fn abbroffset(mut offset: i64) -> String {
    let sign = if offset < 0 {
        offset = -offset;
        '-'
    } else {
        '+'
    };
    let seconds = offset % SECS_PER_MIN;
    offset /= SECS_PER_MIN;
    let minutes = offset % MINS_PER_HOUR;
    offset /= MINS_PER_HOUR;
    assert!(offset < 100, "%z UT offset magnitude exceeds 99:59:59");
    let mut out = format!("{sign}{:02}", offset);
    if minutes != 0 || seconds != 0 {
        out.push_str(&format!("{:02}", minutes));
        if seconds != 0 {
            out.push_str(&format!("{:02}", seconds));
        }
    }
    out
}

fn doabbr(zp: &ZoneLine, letters: Option<&str>, isdst: bool, save: i64, doquotes: bool) -> String {
    let mut abbr = if let Some((std_part, dst_part)) = zp.format.split_once('/') {
        if isdst {
            dst_part.to_string()
        } else {
            std_part.to_string()
        }
    } else if zp.format_specifier == Some('z') {
        let offset_str = abbroffset(zp.stdoff + save);
        zp.format.replacen("%s", &offset_str, 1)
    } else if zp.format_specifier == Some('s') {
        let sub = letters.unwrap_or("%s");
        zp.format.replacen("%s", sub, 1)
    } else {
        zp.format.clone()
    };
    if doquotes && (abbr.is_empty() || !abbr.bytes().all(|b| b.is_ascii_alphabetic())) {
        abbr = format!("<{abbr}>");
    }
    abbr
}

fn stringoffset(mut offset: i64) -> Option<String> {
    let mut out = String::new();
    if offset < 0 {
        offset = -offset;
        out.push('-');
    }
    let seconds = offset % SECS_PER_MIN;
    offset /= SECS_PER_MIN;
    let minutes = offset % MINS_PER_HOUR;
    offset /= MINS_PER_HOUR;
    let hours = offset;
    if hours >= HOURS_PER_DAY * DAYS_PER_WEEK {
        return None;
    }
    out.push_str(&hours.to_string());
    if minutes != 0 || seconds != 0 {
        out.push_str(&format!(":{:02}", minutes));
        if seconds != 0 {
            out.push_str(&format!(":{:02}", seconds));
        }
    }
    Some(out)
}

fn stringrule(rp: &Rule, save: i64, stdoff: i64) -> Option<(String, i32)> {
    let mut tod = rp.tod;
    let mut compat = 0;
    let mut out = String::new();
    if rp.dycode == DayCode::Dom {
        if rp.dayofmonth == 29 && rp.month == 1 {
            return None;
        }
        let total: i32 = LEN_MONTHS[0][..rp.month].iter().sum();
        if rp.month <= 1 {
            out.push_str(&(total + rp.dayofmonth - 1).to_string());
        } else {
            out.push_str(&format!("J{}", total + rp.dayofmonth));
        }
    } else {
        let mut wday = rp.wday;
        let week = if rp.dycode == DayCode::DowGeq {
            let wdayoff = (rp.dayofmonth - 1) % (DAYS_PER_WEEK as i32);
            if wdayoff != 0 {
                compat = 2013;
            }
            wday -= wdayoff;
            tod += i64::from(wdayoff) * SECS_PER_DAY;
            1 + (rp.dayofmonth - 1) / (DAYS_PER_WEEK as i32)
        } else if rp.dayofmonth == LEN_MONTHS[1][rp.month] {
            5
        } else {
            let wdayoff = rp.dayofmonth % (DAYS_PER_WEEK as i32);
            if wdayoff != 0 {
                compat = 2013;
            }
            wday -= wdayoff;
            tod += i64::from(wdayoff) * SECS_PER_DAY;
            rp.dayofmonth / (DAYS_PER_WEEK as i32)
        };
        if wday < 0 {
            wday += DAYS_PER_WEEK as i32;
        }
        out.push_str(&format!("M{}.{}.{}", rp.month + 1, week, wday));
    }
    if rp.todisut {
        tod += stdoff;
    }
    if rp.todisstd && !rp.isdst {
        tod += save;
    }
    if tod != 2 * SECS_PER_HOUR {
        out.push('/');
        out.push_str(&stringoffset(tod)?);
        if tod < 0 {
            compat = compat.max(2013);
        } else if SECS_PER_DAY <= tod {
            compat = compat.max(1994);
        }
    }
    Some((out, compat))
}

fn rule_cmp(a: Option<&Rule>, b: Option<&Rule>) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    match (a, b) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Less,
        (Some(_), None) => Ordering::Greater,
        (Some(a), Some(b)) => a
            .hiyear
            .cmp(&b.hiyear)
            .then_with(|| a.month.cmp(&b.month))
            .then_with(|| a.dayofmonth.cmp(&b.dayofmonth)),
    }
}

fn stringzone(stanzas: &[ZoneLine]) -> (String, i32) {
    let zp = stanzas.last().expect("zone must have at least one line");
    let mut stdrp: Option<&Rule> = None;
    let mut dstrp: Option<&Rule> = None;
    for rp in &zp.rules {
        if rp.hiwasnum || rp.hiyear != ZIC_MAX {
            continue;
        }
        if !rp.isdst {
            if stdrp.is_none() {
                stdrp = Some(rp);
            } else {
                return (String::new(), -1);
            }
        } else if dstrp.is_none() {
            dstrp = Some(rp);
        } else {
            return (String::new(), -1);
        }
    }

    let mut owned_std = None;
    let mut owned_dst = None;
    if stdrp.is_none() && dstrp.is_none() {
        let mut stdabbrrp: Option<&Rule> = None;
        for rp in &zp.rules {
            if !rp.isdst && rule_cmp(stdabbrrp, Some(rp)).is_lt() {
                stdabbrrp = Some(rp);
            }
            if rule_cmp(stdrp, Some(rp)).is_lt() {
                stdrp = Some(rp);
            }
        }
        if let Some(latest) = stdrp.filter(|rp| rp.isdst) {
            owned_dst = Some(Rule {
                month: 0,
                dycode: DayCode::Dom,
                dayofmonth: 1,
                tod: 0,
                todisstd: false,
                todisut: false,
                isdst: latest.isdst,
                save: latest.save,
                abbrvar: latest.abbrvar.clone(),
                ..Rule::default()
            });
            owned_std = Some(Rule {
                month: 11,
                dycode: DayCode::Dom,
                dayofmonth: 31,
                tod: SECS_PER_DAY + latest.save,
                todisstd: false,
                todisut: false,
                isdst: false,
                save: 0,
                abbrvar: stdabbrrp.map(|r| r.abbrvar.clone()).unwrap_or_default(),
                ..Rule::default()
            });
        }
    }
    if owned_std.is_some() {
        stdrp = owned_std.as_ref();
        dstrp = owned_dst.as_ref();
    }

    if stdrp.is_none() && (!zp.rules.is_empty() || zp.isdst) {
        return (String::new(), -1);
    }
    let abbrvar = stdrp.map(|r| r.abbrvar.as_str()).unwrap_or("");
    let mut result = doabbr(zp, Some(abbrvar), false, 0, true);
    let Some(off) = stringoffset(-zp.stdoff) else {
        return (String::new(), -1);
    };
    result.push_str(&off);
    let Some(dstrp) = dstrp else {
        return (result, 0);
    };
    let stdrp = stdrp.expect("stdrp must exist when dstrp exists");
    result.push_str(&doabbr(
        zp,
        Some(&dstrp.abbrvar),
        dstrp.isdst,
        dstrp.save,
        true,
    ));
    if dstrp.save != SECS_PER_HOUR {
        let Some(dst_off) = stringoffset(-(zp.stdoff + dstrp.save)) else {
            return (String::new(), -1);
        };
        result.push_str(&dst_off);
    }
    let mut compat = 0;
    result.push(',');
    let Some((dst_rule, c1)) = stringrule(dstrp, dstrp.save, zp.stdoff) else {
        return (String::new(), -1);
    };
    compat = compat.max(c1);
    result.push_str(&dst_rule);
    result.push(',');
    let Some((std_rule, c2)) = stringrule(stdrp, dstrp.save, zp.stdoff) else {
        return (String::new(), -1);
    };
    compat = compat.max(c2);
    result.push_str(&std_rule);
    (result, compat)
}

fn compile_zone(stanzas: &mut [ZoneLine]) -> Vec<u8> {
    let mut builder = ZoneBuilder::new();
    let mut prodstic = stanzas.len() == 1;
    let mut min_year = EPOCH_YEAR;
    let mut max_year = EPOCH_YEAR;

    let zonecount = stanzas.len();
    for (i, zp) in stanzas.iter().enumerate() {
        if i < zonecount - 1 {
            min_year = min_year.min(zp.until_rule.loyear);
            max_year = max_year.max(zp.until_rule.loyear);
        }
        for rp in &zp.rules {
            if rp.lowasnum {
                min_year = min_year.min(rp.loyear);
                max_year = max_year.max(rp.loyear);
            }
            if rp.hiwasnum {
                min_year = min_year.min(rp.hiyear);
                max_year = max_year.max(rp.hiyear);
            }
            if rp.lowasnum || rp.hiwasnum {
                prodstic = false;
            }
        }
    }

    let (envvar, compat) = stringzone(stanzas);
    let version = if compat < 2013 { b'2' } else { b'3' };
    let do_extend = compat < 0;
    if do_extend {
        let years_of_observations = YEARS_PER_REPEAT + 2;
        min_year = if min_year >= ZIC_MIN + years_of_observations {
            min_year - years_of_observations
        } else {
            ZIC_MIN
        };
        max_year = if max_year <= ZIC_MAX - years_of_observations {
            max_year + years_of_observations
        } else {
            ZIC_MAX
        };
        if prodstic {
            min_year = 1900;
            max_year = min_year + years_of_observations;
        }
    }
    let max_year0 = max_year;

    let mut defaulttype: Option<usize> = None;
    let mut lastatmax: Option<usize> = None;
    let mut starttime = 0i64;
    let mut prev_until_gt_min = false;

    for (i, zp) in stanzas.iter_mut().enumerate() {
        let useuntil = i < zonecount - 1;
        let mut usestart = i > 0 && prev_until_gt_min;
        prev_until_gt_min = zp.until_time > MIN_TIME;
        if useuntil && zp.until_time == MIN_TIME {
            continue;
        }

        let stdoff = zp.stdoff;
        let mut save = 0i64;
        let mut startbuf = String::new();
        let mut startoff = zp.stdoff;

        if zp.rules.is_empty() {
            save = zp.save;
            startbuf = doabbr(zp, None, zp.isdst, save, false);
            let ty = builder.addtype(oadd(zp.stdoff, save), &startbuf, zp.isdst);
            if usestart {
                builder.addtt(starttime, ty);
                usestart = false;
            } else {
                defaulttype = Some(ty);
            }
        } else {
            // Maximum finite rule ending year on this stanza: in slim mode, we only stop
            // emitting recurring `max` rules once no finite rules remain in `year` or later
            // (fixing glibc 2.39's bug where Asia/Gaza and Asia/Hebron dropped 2072-2086).
            let max_finite_hiyear = zp
                .rules
                .iter()
                .filter(|rp| rp.hiyear != ZIC_MAX)
                .map(|rp| rp.hiyear)
                .max()
                .unwrap_or(ZIC_MIN);
            let mut prev_was_max = false;

            for year in min_year..=max_year {
                if useuntil && year > zp.until_rule.hiyear {
                    break;
                }
                for rp in &mut zp.rules {
                    rp.todo = year >= rp.loyear && year <= rp.hiyear;
                    if rp.todo {
                        rp.temp = rpytime(rp, year);
                        rp.todo = rp.temp < Y2038_BOUNDARY || year <= max_year0;
                    }
                }
                loop {
                    let untiltime = if useuntil {
                        let mut u = zp.until_time;
                        if !zp.until_rule.todisut {
                            u = tadd(u, -stdoff);
                        }
                        if !zp.until_rule.todisstd {
                            u = tadd(u, -save);
                        }
                        u
                    } else {
                        0
                    };

                    let mut best: Option<(usize, i64)> = None;
                    for (j, rp) in zp.rules.iter().enumerate() {
                        if !rp.todo {
                            continue;
                        }
                        let mut offset = if rp.todisut { 0 } else { stdoff };
                        if !rp.todisstd {
                            offset = oadd(offset, save);
                        }
                        let mut jtime = rp.temp;
                        if jtime == MIN_TIME || jtime == MAX_TIME {
                            continue;
                        }
                        jtime = tadd(jtime, -offset);
                        match best {
                            None => best = Some((j, jtime)),
                            Some((_, ktime)) if jtime < ktime => best = Some((j, jtime)),
                            Some((_, ktime)) if jtime == ktime => {
                                panic!("two rules for same instant in zone {:?}", zp.name);
                            }
                            _ => {}
                        }
                    }
                    let Some((k, ktime)) = best else {
                        break;
                    };
                    zp.rules[k].todo = false;
                    if useuntil && ktime >= untiltime {
                        break;
                    }
                    let rp_save = zp.rules[k].save;
                    let rp_isdst = zp.rules[k].isdst;
                    let rp_hiyear = zp.rules[k].hiyear;
                    let rp_abbrvar = zp.rules[k].abbrvar.clone();

                    save = rp_save;
                    if usestart && ktime == starttime {
                        usestart = false;
                    }
                    if usestart {
                        if ktime < starttime {
                            startoff = oadd(zp.stdoff, save);
                            startbuf = doabbr(zp, Some(&rp_abbrvar), rp_isdst, rp_save, false);
                            continue;
                        }
                        if startbuf.is_empty() && startoff == oadd(zp.stdoff, save) {
                            startbuf = doabbr(zp, Some(&rp_abbrvar), rp_isdst, rp_save, false);
                        }
                    }
                    let ab = doabbr(zp, Some(&rp_abbrvar), rp_isdst, rp_save, false);
                    let offset = oadd(zp.stdoff, rp_save);
                    if !useuntil
                        && !do_extend
                        && year > max_finite_hiyear
                        && prev_was_max
                        && rp_hiyear == ZIC_MAX
                    {
                        break;
                    }
                    let ty = builder.addtype(offset, &ab, rp_isdst);
                    if defaulttype.is_none() && !rp_isdst {
                        defaulttype = Some(ty);
                    }
                    if rp_hiyear == ZIC_MAX
                        && !lastatmax.is_some_and(|idx| ktime < builder.attypes[idx].at)
                    {
                        lastatmax = Some(builder.attypes.len());
                    }
                    builder.addtt(ktime, ty);
                    prev_was_max = rp_hiyear == ZIC_MAX;
                }
            }
        }

        if usestart {
            if startbuf.is_empty() && !zp.format.contains('%') && !zp.format.contains('/') {
                startbuf = zp.format.clone();
            }
            assert!(
                !startbuf.is_empty(),
                "cannot determine abbreviation after until time"
            );
            let isdst = startoff != zp.stdoff;
            let ty = builder.addtype(startoff, &startbuf, isdst);
            if defaulttype.is_none() && !isdst {
                defaulttype = Some(ty);
            }
            if !useuntil
                && !do_extend
                && !lastatmax.is_some_and(|idx| starttime < builder.attypes[idx].at)
            {
                lastatmax = Some(builder.attypes.len());
            }
            builder.addtt(starttime, ty);
        }

        if useuntil {
            let mut next_start = zp.until_time;
            if !zp.until_rule.todisstd {
                next_start = tadd(next_start, -save);
            }
            if !zp.until_rule.todisut {
                next_start = tadd(next_start, -stdoff);
            }
            starttime = next_start;
        }
    }

    let defaulttype = defaulttype.unwrap_or(0);
    if let Some(idx) = lastatmax {
        builder.attypes[idx].dontmerge = true;
    }
    if do_extend {
        let xr = Rule {
            month: 0,
            dycode: DayCode::Dom,
            dayofmonth: 1,
            tod: 0,
            ..Rule::default()
        };
        let lastat = builder.attypes.iter().max_by_key(|a| a.at).copied();
        if lastat.is_none_or(|a| a.at < rpytime(&xr, max_year - 1)) {
            builder.addtt(
                rpytime(&xr, max_year + 1),
                lastat.map(|a| a.type_index).unwrap_or(defaulttype),
            );
            builder.attypes.last_mut().unwrap().dontmerge = true;
        }
    }

    encode_tzif(builder, &envvar, version, defaulttype)
}

fn encode_tzif(mut builder: ZoneBuilder, footer: &str, version: u8, defaulttype: usize) -> Vec<u8> {
    builder.attypes.sort_by_key(|a| a.at);

    // Optimize pass matching PostgreSQL zic.c lines 2116-2146.
    let mut toi = 0usize;
    for fromi in 0..builder.attypes.len() {
        let cur = builder.attypes[fromi];
        if toi != 0 {
            let prev = builder.attypes[toi - 1];
            let prev_prev_type = if toi == 1 {
                0
            } else {
                builder.attypes[toi - 2].type_index
            };
            if cur.at + builder.utoffs[prev.type_index] <= prev.at + builder.utoffs[prev_prev_type]
            {
                builder.attypes[toi - 1].type_index = cur.type_index;
                continue;
            }
        }
        if toi == 0
            || cur.dontmerge
            || builder.utoffs[builder.attypes[toi - 1].type_index] != builder.utoffs[cur.type_index]
            || builder.isdsts[builder.attypes[toi - 1].type_index] != builder.isdsts[cur.type_index]
            || builder.desigidx[builder.attypes[toi - 1].type_index]
                != builder.desigidx[cur.type_index]
        {
            builder.attypes[toi] = cur;
            toi += 1;
        }
    }
    builder.attypes.truncate(toi);

    let typecnt = builder.utoffs.len();
    let mut omittype = vec![true; typecnt];
    omittype[defaulttype] = false;
    for at in &builder.attypes {
        omittype[at.type_index] = false;
    }
    let old0 = omittype.iter().position(|&omit| !omit).unwrap_or(typecnt);

    let mut typemap = vec![0u8; typecnt];
    let mut thistypecnt = 0usize;
    for (i, &omit) in omittype.iter().enumerate().skip(old0) {
        if !omit {
            let mapped = if i == old0 {
                defaulttype
            } else if i == defaulttype {
                old0
            } else {
                i
            };
            typemap[mapped] = u8::try_from(thistypecnt).unwrap();
            thistypecnt += 1;
        }
    }

    let mut indmap = vec![None::<usize>; builder.chars.len().max(1)];
    let mut thischars: Vec<u8> = Vec::new();
    for (i, &omit) in omittype.iter().enumerate().skip(old0) {
        if omit {
            continue;
        }
        let d = builder.desigidx[i];
        if indmap[d].is_some() {
            continue;
        }
        let abbr = builder.abbr_at(d);
        let mut needle = Vec::with_capacity(abbr.len() + 1);
        needle.extend_from_slice(abbr);
        needle.push(0);
        let pos = match find_cstr(&thischars, &needle) {
            Some(pos) => pos,
            None => {
                let pos = thischars.len();
                thischars.extend_from_slice(&needle);
                pos
            }
        };
        indmap[d] = Some(pos);
    }

    let mut out = Vec::new();
    // Pass 1 (slim minimal 32-bit block, matching zic.c lines 2431-2466).
    write_header(&mut out, version, 0, 0, 0, 0, 1, 1);
    out.extend_from_slice(&0i32.to_be_bytes());
    out.push(0);
    out.push(0);
    out.push(0);

    // Pass 2 (64-bit block).
    write_header(
        &mut out,
        version,
        0,
        0,
        0,
        u32::try_from(builder.attypes.len()).unwrap(),
        u32::try_from(thistypecnt).unwrap(),
        u32::try_from(thischars.len()).unwrap(),
    );
    for at in &builder.attypes {
        out.extend_from_slice(&at.at.to_be_bytes());
    }
    for at in &builder.attypes {
        out.push(typemap[at.type_index]);
    }
    for i in old0..typecnt {
        let h = if i == old0 {
            defaulttype
        } else if i == defaulttype {
            old0
        } else {
            i
        };
        if !omittype[h] {
            out.extend_from_slice(&i32::try_from(builder.utoffs[h]).unwrap().to_be_bytes());
            out.push(u8::from(builder.isdsts[h]));
            out.push(u8::try_from(indmap[builder.desigidx[h]].unwrap()).unwrap());
        }
    }
    out.extend_from_slice(&thischars);
    out.push(b'\n');
    out.extend_from_slice(footer.as_bytes());
    out.push(b'\n');
    out
}

#[allow(clippy::too_many_arguments)]
fn write_header(
    out: &mut Vec<u8>,
    version: u8,
    utcnt: u32,
    stdcnt: u32,
    leapcnt: u32,
    timecnt: u32,
    typecnt: u32,
    charcnt: u32,
) {
    out.extend_from_slice(b"TZif");
    out.push(version);
    out.extend_from_slice(&[0u8; 15]);
    out.extend_from_slice(&utcnt.to_be_bytes());
    out.extend_from_slice(&stdcnt.to_be_bytes());
    out.extend_from_slice(&leapcnt.to_be_bytes());
    out.extend_from_slice(&timecnt.to_be_bytes());
    out.extend_from_slice(&typecnt.to_be_bytes());
    out.extend_from_slice(&charcnt.to_be_bytes());
}

fn parse_zone_line(fields: &[String], is_cont: bool) -> ZoneLine {
    let (name, offset) = if is_cont {
        assert!(
            (3..=7).contains(&fields.len()),
            "wrong number of fields on Zone continuation line: {fields:?}"
        );
        (None, 0usize)
    } else {
        assert!(
            (5..=9).contains(&fields.len()),
            "wrong number of fields on Zone line: {fields:?}"
        );
        (Some(fields[1].clone()), 2usize)
    };
    let stdoff = gethms(&fields[offset]);
    let rule_field = fields[offset + 1].clone();
    let raw_format = &fields[offset + 2];
    let (format, format_specifier) = if let Some(pos) = raw_format.find('%') {
        let spec = raw_format[pos + 1..].chars().next().expect("trailing %");
        assert!(
            (spec == 's' || spec == 'z')
                && !raw_format[pos + 2..].contains('%')
                && !raw_format.contains('/'),
            "invalid abbreviation format: {raw_format:?}"
        );
        let normalized = if spec == 'z' {
            raw_format.replacen("%z", "%s", 1)
        } else {
            raw_format.clone()
        };
        (normalized, Some(spec))
    } else {
        (raw_format.clone(), None)
    };

    let has_until = fields.len() > offset + 3;
    let (until_rule, until_time) = if has_until {
        let month = fields.get(offset + 4).map(String::as_str).unwrap_or("Jan");
        let day = fields.get(offset + 5).map(String::as_str).unwrap_or("1");
        let time = fields.get(offset + 6).map(String::as_str).unwrap_or("0");
        let rule = rulesub(&fields[offset + 3], "only", "", month, day, time);
        let until_time = rpytime(&rule, rule.loyear);
        (rule, until_time)
    } else {
        (Rule::default(), 0)
    };

    ZoneLine {
        name,
        stdoff,
        rule_field,
        format,
        format_specifier,
        save: 0,
        isdst: false,
        rules: Vec::new(),
        has_until,
        until_rule,
        until_time,
    }
}

pub fn compile_tzdata(source: &str) -> BTreeMap<String, Vec<u8>> {
    let mut rules_by_name: BTreeMap<String, Vec<Rule>> = BTreeMap::new();
    let mut zone_groups: Vec<(String, Vec<ZoneLine>)> = Vec::new();
    let mut links: Vec<(String, String)> = Vec::new();
    let mut want_cont = false;

    for raw_line in source.lines() {
        let fields = split_fields(raw_line);
        if fields.is_empty() {
            continue;
        }
        if want_cont {
            let line = parse_zone_line(&fields, true);
            want_cont = line.has_until;
            zone_groups.last_mut().unwrap().1.push(line);
            continue;
        }
        let kind = byword(&fields[0], LINE_CODES)
            .unwrap_or_else(|| panic!("unknown tzdata line type: {:?}", fields[0]));
        match kind {
            LineKind::Rule => {
                assert_eq!(
                    fields.len(),
                    10,
                    "wrong number of fields on Rule line: {fields:?}"
                );
                let (save, isdst) = getsave(&fields[8]);
                let mut rule = rulesub(
                    &fields[2], &fields[3], &fields[4], &fields[5], &fields[6], &fields[7],
                );
                rule.name = fields[1].clone();
                rule.save = save;
                rule.isdst = isdst;
                rule.abbrvar = fields[9].clone();
                rules_by_name
                    .entry(rule.name.clone())
                    .or_default()
                    .push(rule);
            }
            LineKind::Zone => {
                let line = parse_zone_line(&fields, false);
                let name = line.name.clone().unwrap();
                want_cont = line.has_until;
                zone_groups.push((name, vec![line]));
            }
            LineKind::Link => {
                assert_eq!(
                    fields.len(),
                    3,
                    "wrong number of fields on Link line: {fields:?}"
                );
                links.push((fields[1].clone(), fields[2].clone()));
            }
        }
    }
    assert!(!want_cont, "expected Zone continuation line not found");

    for (_, stanzas) in &mut zone_groups {
        for zp in stanzas.iter_mut() {
            if let Some(rules) = rules_by_name.get(&zp.rule_field) {
                zp.rules = rules.clone();
            } else {
                let (save, isdst) = getsave(&zp.rule_field);
                zp.save = save;
                zp.isdst = isdst;
                assert!(
                    zp.format_specifier != Some('s'),
                    "%s in ruleless zone {:?}",
                    zp.name
                );
            }
        }
    }

    let mut compiled: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for (name, mut stanzas) in zone_groups {
        let bytes = compile_zone(&mut stanzas);
        assert!(
            compiled.insert(name.clone(), bytes).is_none(),
            "duplicate zone name: {name}"
        );
    }

    // Resolve links (allowing chained links).
    let mut pending = links;
    while !pending.is_empty() {
        let before = pending.len();
        let mut next = Vec::new();
        for (target, link_name) in pending {
            if let Some(bytes) = compiled.get(&target).cloned() {
                compiled.insert(link_name, bytes);
            } else {
                next.push((target, link_name));
            }
        }
        assert!(next.len() < before, "unresolved timezone links: {next:?}");
        pending = next;
    }

    compiled
}

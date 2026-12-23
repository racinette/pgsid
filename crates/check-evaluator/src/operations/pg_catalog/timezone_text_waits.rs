// What timestamptz input waits on, where a text's answer turns on the session.

fn timestamptz_text_decided(
    text: &str,
    zone: &str,
    date_order: i32,
    abbreviations: bool,
) -> bool {
    let read = timestamptz_from_text_context(
        make_text_value(text),
        zone,
        date_order,
        abbreviations,
        -1,
        true,
        false,
    );
    if let TimestamptzValue::Unknown = read {
        return false;
    };
    if let TimestamptzValue::Unimplemented = read {
        return false;
    };
    true
}

// The settings, each by its name, that a text left undecided under those given waits on: those
// whose value given, with the others known, still leaves it undecided. None where knowing every one
// would not decide it, as for a text that reads the clock.
pub fn timestamptz_text_waits(
    text: &str,
    zone: &str,
    date_order: i32,
    abbreviations: bool,
) -> Vec<TextValue> {
    let mut waits: Vec<TextValue> = Vec::new();
    if timestamptz_text_decided(text, "UTC", 1, true) == false {
        return waits;
    };
    if timestamptz_text_decided(text, zone, 1, true) == false {
        waits.push(make_text_value("timeZone"));
    };
    if timestamptz_text_decided(text, "UTC", date_order, true) == false {
        waits.push(make_text_value("dateStyle"));
    };
    if timestamptz_text_decided(text, "UTC", 1, abbreviations) == false {
        waits.push(make_text_value("timeZoneAbbreviations"));
    };
    waits
}

use pgsid::{ArrayNulls, Client, ConnectError, IdentifierInput, LongBits, MathLibrary, SettingGap, Settings, TimeZone, Transact, XpathRecursionLimit};
use serde_json::{json, Value};

fn settings(s: &Settings) -> Value {
    fn text(value: &Option<impl ToString>) -> Value {
        json!(value.as_ref().map(ToString::to_string))
    }
    json!({
        "serverEncoding": text(&s.server_encoding),
        "clientEncoding": text(&s.client_encoding),
        "defaultCollation": text(&s.default_collation),
        "defaultCtype": text(&s.default_ctype),
        "regexCharacterProfile": s.regex_character_profile.as_ref().map(|value| match value.library() {
            Some(library) => json!(library),
            None => json!(value.ranges().len()),
        }),
        "nativeByteOrder": text(&s.native_byte_order),
        "maxIdentifierBytes": s.max_identifier_bytes.map(|value| value.get()),
        "trigonometry": text(&s.trigonometry),
        "mathLibrary": text(&s.math_library),
        "identifierInput": s.identifier_input.map(|value| {
            json!({ "binaryPrefix": value.binary_prefix, "bareHexPrefix": value.bare_hex_prefix, "longBits": value.long_bits.get() })
        }),
        "arrayNulls": s.array_nulls.map(|value| value.get()),
        "quoteAllIdentifiers": s.quote_all_identifiers.map(|value| value.get()),
        "byteaOutput": text(&s.bytea_output),
        "timeZoneAbbreviations": text(&s.time_zone_abbreviations),
        "timeZone": text(&s.time_zone),
        "intervalStyle": text(&s.interval_style),
        "dateStyle": s.date_style.map(|value| format!("{}, {}", value.format, value.order)),
        "xmlOption": text(&s.xml_option),
        "xmlBinary": text(&s.xml_binary),
        "timeLocale": text(&s.time_locale),
        "moneyLocale": text(&s.money_locale),
        "numericLocale": text(&s.numeric_locale),
        "moneyFractionDigits": s.money_fraction_digits.map(|value| value.get()),
        "extraFloatDigits": s.extra_float_digits.map(|value| value.get()),
        "xpathRecursionLimit": s.xpath_recursion_limit.map(|value| value.get()),
        "serverVersion": s.server_version.map(|value| value.get()),
        "xpathPowerOfTenBits": s.xpath_power_of_ten_bits.as_ref().map(|value| value.words().len()),
    })
}

fn gaps(items: &[SettingGap]) -> Value {
    items.iter().map(|item| json!([item.setting, item.reason])).collect()
}

async fn report(client: &mut (impl Transact + Send), given: &Settings) -> Value {
    match Client::connect(client, given.clone()).await {
        Ok(mut connected) => {
            let shared = connected.transaction().await.unwrap();
            let collation = shared.default_collation();
            let report = json!({
                "settings": settings(shared.settings()),
                "gaps": gaps(shared.gaps()),
                "collation": [collation.name, collation.is_default, collation.order.is_some()],
                "version": shared.server_version(),
            });
            shared.rollback().await.unwrap();
            report
        }
        Err(error) => {
            let text = error.to_string();
            let ConnectError::Settings { contradictions, gaps: open } = error else { panic!("{text}") };
            let contradictions: Value =
                contradictions.iter().map(|item| json!([item.setting, item.given, item.server])).collect();
            json!({ "error": text, "contradictions": contradictions, "gaps": gaps(&open) })
        }
    }
}

#[tokio::main]
async fn main() {
    let zone = Some(TimeZone::declared("Pacific/Chatham"));
    let given = [
        Settings::default(),
        Settings { strict: true, ..Settings::default() },
        Settings { time_zone: zone.clone(), ..Settings::default() },
        Settings { time_zone: zone, strict: true, ..Settings::default() },
        Settings {
            math_library: Some(MathLibrary::Musl),
            xpath_recursion_limit: Some(XpathRecursionLimit::declared(100)),
            array_nulls: Some(ArrayNulls::new(true)),
            ..Settings::default()
        },
        Settings { identifier_input: Some(IdentifierInput::new(true, true, LongBits::Bits32)), ..Settings::default() },
    ];
    let mut reports = serde_json::Map::new();
    for url in std::env::var("PGSID_CONNECTION_URLS").unwrap().split_whitespace() {
        let (mut client, connection) = tokio_postgres::connect(url, tokio_postgres::NoTls).await.unwrap();
        tokio::spawn(connection);
        let mut reported = Vec::new();
        for item in &given {
            reported.push(report(&mut client, item).await);
        }
        // In a transaction, which goes on.
        let mut transaction = client.transaction().await.unwrap();
        reported.push(report(&mut transaction, &given[0]).await);
        transaction.commit().await.unwrap();
        reports.insert(url.to_owned(), Value::Array(reported));
    }
    println!("{}", Value::Object(reports));
}

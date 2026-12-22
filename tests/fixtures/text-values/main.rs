//! Answers the cases on standard input, one string each: what the runtime's text values come to.

use pgsid::evaluator::checkruntime::{BoolValue, Int4Value, TextValue};
use pgsid::evaluator::pg_catalog::{
    sql__pg_catalog__bttextcmp__puxw, sql__pg_catalog__text_lt__zinq, sql__pg_catalog__textcat__s76e,
    sql__pg_catalog__texteq__aet8,
};
use pgsid::text_arguments::{collation, TextArgument};
use pgsid::wrap::text_value;
use pgsid::{Bpchar, Collation, MaxIdentifierBytes, Name, Settings, SqlError, Text, Varchar};

#[derive(serde::Deserialize)]
struct Case {
    op: String,
    encoding: String,
    #[serde(default, rename = "type")]
    ty: String,
    a: String,
    #[serde(default)]
    b: String,
}

fn hex(value: &str) -> String {
    value.bytes().map(|byte| format!("{byte:02x}")).collect()
}

fn text(value: &str) -> Option<String> {
    let bytes = (0..value.len()).step_by(2).map(|at| u8::from_str_radix(&value[at..at + 2], 16).unwrap());
    String::from_utf8(bytes.collect()).ok()
}

fn made<T: TextArgument>(value: Result<T, SqlError>) -> String {
    match value {
        Ok(value) => format!("ok {}", hex(value.string())),
        Err(error) => format!("{} {}", error.code(), error.message()),
    }
}

fn answer(case: &Case) -> Option<String> {
    let settings = &Settings {
        server_encoding: Some(case.encoding.parse().unwrap()),
        max_identifier_bytes: Some(MaxIdentifierBytes::new(63).unwrap()),
        ..Default::default()
    };
    if case.op == "collation" {
        let of = |name: &str| match name {
            "C" => Text::with_collation(settings, "a", &Collation::C).unwrap(),
            "POSIX" => Text::with_collation(settings, "a", &Collation::POSIX).unwrap(),
            _ => Text::new(settings, "a").unwrap(),
        };
        let (left, right) = (of(&case.a), of(&case.b));
        return collation("lt", "string comparison", &[&left, &right]).map(|derived| derived.name.to_string());
    }
    let a = text(&case.a)?;
    if case.op == "make" {
        return Some(match case.ty.as_str() {
            "text" => made(Text::new(settings, a)),
            "varchar" => made(Varchar::new(settings, a)),
            "bpchar" => made(Bpchar::new(settings, a)),
            _ => made(Name::new(settings, a)),
        });
    }
    let left = text_value(&Text::new(settings, a).unwrap());
    let right = text_value(&Text::new(settings, text(&case.b)?).unwrap());
    if case.op == "textcat" {
        let TextValue::Value(value) = sql__pg_catalog__textcat__s76e(left, right) else { panic!("textcat") };
        return Some(hex(&value));
    }
    if case.op == "bttextcmp" {
        let Int4Value::Value(value) = sql__pg_catalog__bttextcmp__puxw(left, right, true, false) else {
            panic!("bttextcmp")
        };
        return Some(value.signum().to_string());
    }
    let result = match case.op.as_str() {
        "text_lt" => sql__pg_catalog__text_lt__zinq(left, right),
        _ => sql__pg_catalog__texteq__aet8(left, right),
    };
    let BoolValue::Value(value) = result else { panic!("{}", case.op) };
    Some(value.to_string())
}

fn main() {
    let cases: Vec<Case> = serde_json::from_reader(std::io::stdin()).unwrap();
    std::panic::set_hook(Box::new(|_| {}));
    let answers: Vec<Option<String>> = cases
        .iter()
        .map(|case| match std::panic::catch_unwind(|| answer(case)) {
            Ok(answer) => answer,
            Err(panic) => {
                let message = panic.downcast::<String>().map(|message| *message).unwrap_or_default();
                Some(match message.strip_suffix(" (SQLSTATE 42P22)") {
                    Some(raised) => format!("42P22 {}", raised.split_once("lt: ").unwrap().1),
                    None if message.contains("is unanswered") => "unanswered".to_owned(),
                    None => message,
                })
            }
        })
        .collect();
    println!("{}", serde_json::to_string(&answers).unwrap());
}

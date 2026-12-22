mod db;
mod expressions {
    pub mod days;
}
mod queries {
    pub mod stays;
}

use db::pgsid::{CheckError, Client, QueryError, Timestamptz};
use expressions::days::{day, DayParams};
use pgsid::{Settings, TimeZone};
use queries::stays::{get_stay, insert_stay, GetStayParams, InsertStayParams};

fn outcome(result: Result<(), QueryError>) -> String {
    match result {
        Ok(()) => "accepted".to_owned(),
        Err(QueryError::Check(CheckError::Violation { constraint, .. })) => format!("unsent {constraint}"),
        Err(QueryError::Database(error)) => {
            format!("sent {}", error.as_db_error().and_then(|db| db.constraint()).unwrap_or_default())
        }
        Err(other) => panic!("{other}"),
    }
}

/// The day the instant falls on by the settings, or what the call panics with.
fn starts(settings: &Settings, at: Timestamptz) -> String {
    let params = DayParams { at: Some(at) };
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| day(settings, &params))) {
        Ok(answer) => {
            let Some(Timestamptz::Finite(start)) = answer.unwrap() else { panic!("no finite day") };
            start.timestamp().to_string()
        }
        Err(panic) => *panic.downcast::<String>().unwrap(),
    }
}

#[tokio::main]
async fn main() {
    let input: serde_json::Value = serde_json::from_str(&std::env::var("PGSID_STAYS").unwrap()).unwrap();
    let text = |value: &serde_json::Value, key: &str| value[key].as_str().unwrap().to_owned();
    let mut sessions = Vec::new();
    for item in input["Sessions"].as_array().unwrap() {
        let (client, connection) = tokio_postgres::connect(&text(item, "URL"), tokio_postgres::NoTls).await.unwrap();
        tokio::spawn(connection);
        client.batch_execute(&text(item, "Setup")).await.unwrap();
        sessions.push(Client::connect(client, Settings::default()).await.unwrap());
    }
    let mut outcomes = Vec::new();
    let mut days = Vec::new();
    for client in &mut sessions {
        let mut own = Vec::new();
        for given in input["Cases"].as_array().unwrap() {
            let transaction = client.transaction().await.unwrap();
            let at = Timestamptz::Finite(text(given, "At").parse().unwrap());
            let row = InsertStayParams { id: 1, at, label: Some(text(given, "Label")) };
            let mut said = outcome(insert_stay(&transaction, &row).await);
            if said == "accepted" {
                let read = get_stay(&transaction, &GetStayParams { id: Some(1) }).await.unwrap().unwrap();
                let Timestamptz::Finite(back) = read.at else { panic!("an infinite instant") };
                said += &format!(" {}", back.timestamp());
            }
            own.push(said);
            transaction.rollback().await.unwrap();
        }
        outcomes.push(own);
        let at = || Timestamptz::Finite(text(&input["Cases"][0], "At").parse().unwrap());
        let settings = client.settings();
        let copied = Settings { time_zone: Some(TimeZone::new("Asia/Kolkata").unwrap()), ..settings.clone() };
        let lacking = Settings { time_zone: None, ..settings.clone() };
        days.push([starts(settings, at()), starts(&copied, at()), starts(&lacking, at())]);
    }
    println!("{}", serde_json::json!({ "outcomes": outcomes, "days": days }));
}

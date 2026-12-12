fn expression_type(oid: u32, name: &str, schema: &str, kind: postgres_types::Kind) -> postgres_types::Type {
    postgres_types::Type::from_oid(oid).unwrap_or_else(|| postgres_types::Type::new(name.to_owned(), oid, kind, schema.to_owned()))
}

fn expression_bytes(value: &(dyn postgres_types::ToSql + Sync), ty: &postgres_types::Type) -> Result<evaluator::checkruntime::ByteaValue, ExpressionError> {
    if !matches!(value.encode_format(ty), postgres_types::Format::Binary) {
        return Err(ExpressionError::Unsupported { reason: "The evaluator reads this parameter only in binary.".to_owned() });
    }
    let mut out = bytes::BytesMut::new();
    match value.to_sql_checked(ty, &mut out).map_err(ExpressionError::Conversion)? {
        postgres_types::IsNull::Yes => Ok(evaluator::checkruntime::ByteaValue::Null),
        postgres_types::IsNull::No => Ok(evaluator::checkruntime::ByteaValue::Value(
            out.iter().map(|byte| format!("{byte:02x}")).collect(),
        )),
    }
}

// The bytes of the text a value is sent as, which the server converts before its input reads them.
fn expression_text(value: &(dyn postgres_types::ToSql + Sync), ty: &postgres_types::Type) -> Result<evaluator::checkruntime::ByteaValue, ExpressionError> {
    if !matches!(value.encode_format(ty), postgres_types::Format::Text) {
        return Err(ExpressionError::Unsupported { reason: "The evaluator reads this parameter only as text.".to_owned() });
    }
    let mut out = bytes::BytesMut::new();
    match value.to_sql_checked(ty, &mut out).map_err(ExpressionError::Conversion)? {
        postgres_types::IsNull::Yes => Ok(evaluator::checkruntime::ByteaValue::Null),
        postgres_types::IsNull::No => Ok(evaluator::checkruntime::ByteaValue::Value(
            out.iter().map(|byte| format!("{byte:02x}")).collect(),
        )),
    }
}

// A value only the database decides says why and names the declarable settings it waits on, as a
// CHECK's evaluation does, where the evaluation tells them through the requirement code given.
fn expression_value<V: postgres_types::FromSqlOwned>(ty: &postgres_types::Type, value: evaluator::checkruntime::ByteaValue, requirement: impl FnOnce() -> i32) -> Result<V, ExpressionError> {
    let raw: Option<Vec<u8>> = match value {
        evaluator::checkruntime::ByteaValue::Value(hex) => Some(
            (0..hex.len() / 2)
                .map(|index| u8::from_str_radix(&hex[index * 2..index * 2 + 2], 16).unwrap_or(0))
                .collect(),
        ),
        evaluator::checkruntime::ByteaValue::Null => None,
        evaluator::checkruntime::ByteaValue::Error(error) => {
            let mut code = String::new();
            let mut state = error.state;
            for _ in 0..5 {
                code.insert(0, char::from_digit(state % 36, 36).unwrap_or('0').to_ascii_uppercase());
                state /= 36;
            }
            return Err(ExpressionError::Sql(SqlError::new(code, expression_message(error))));
        }
        evaluator::checkruntime::ByteaValue::Unimplemented => {
            return Err(ExpressionError::Unsupported { reason: "The evaluator does not implement the behaviour the value needs.".to_owned() })
        }
        _ => {
            let reason = requirement();
            return Err(ExpressionError::Database {
                waits: evaluator::checkruntime::check_requirement_waits(reason)
                    .into_iter()
                    .filter_map(|wait| match wait {
                        evaluator::checkruntime::TextValue::Value(name) => Some(name),
                        _ => None,
                    })
                    .collect(),
                reason: match evaluator::checkruntime::check_requirement_message(reason) {
                    evaluator::checkruntime::TextValue::Value(message) => message.trim_end().to_owned(),
                    _ => "The value depends on the database or the session.".to_owned(),
                },
            })
        }
    };
    V::from_sql_nullable(ty, raw.as_deref()).map_err(ExpressionError::Conversion)
}

const EXPRESSION_CHARACTER_NOT_IN_REPERTOIRE: u32 = 3452617;

// The server's message for an error, where the error's SQLSTATE says what it names. Only receiving
// a parameter's text raises this one, and that text is a Rust string, valid UTF-8, so the one byte
// the server's validation of it refuses is a NUL. Any other error takes its SQLSTATE's message.
fn expression_message(error: evaluator::checkruntime::SqlError) -> String {
    if error.state == EXPRESSION_CHARACTER_NOT_IN_REPERTOIRE {
        return "invalid byte sequence for encoding \"UTF8\": 0x00".to_owned();
    }
    evaluator::checkruntime::sql_error_message(error).message.to_owned()
}

fn expression_read(value: evaluator::checkruntime::ByteaValue, requirement: impl FnOnce() -> i32) -> Result<(), ExpressionError> {
    expression_value::<Option<Vec<u8>>>(&postgres_types::Type::BYTEA, value, requirement).map(|_| ())
}

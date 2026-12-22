fn expression_type(oid: u32, name: &str, schema: &str, kind: postgres_types::Kind) -> postgres_types::Type {
    postgres_types::Type::from_oid(oid).unwrap_or_else(|| postgres_types::Type::new(name.to_owned(), oid, kind, schema.to_owned()))
}

fn expression_bytes(name: &str, value: &(dyn postgres_types::ToSql + Sync), ty: &postgres_types::Type) -> Result<::pgsid::evaluator::checkruntime::ByteaValue, ExpressionError> {
    if !matches!(value.encode_format(ty), postgres_types::Format::Binary) {
        ::pgsid::unanswered(name, "The evaluator reads this parameter only in binary.", &[], None);
    }
    let mut out = bytes::BytesMut::new();
    match value.to_sql_checked(ty, &mut out).map_err(ExpressionError::Conversion)? {
        postgres_types::IsNull::Yes => Ok(::pgsid::evaluator::checkruntime::ByteaValue::Null),
        postgres_types::IsNull::No => Ok(::pgsid::evaluator::checkruntime::ByteaValue::Value(out.to_vec())),
    }
}

// The bytes of the text a value is sent as, which the server converts before its input reads them.
fn expression_text(name: &str, value: &(dyn postgres_types::ToSql + Sync), ty: &postgres_types::Type) -> Result<::pgsid::evaluator::checkruntime::ByteaValue, ExpressionError> {
    if !matches!(value.encode_format(ty), postgres_types::Format::Text) {
        ::pgsid::unanswered(name, "The evaluator reads this parameter only as text.", &[], None);
    }
    let mut out = bytes::BytesMut::new();
    match value.to_sql_checked(ty, &mut out).map_err(ExpressionError::Conversion)? {
        postgres_types::IsNull::Yes => Ok(::pgsid::evaluator::checkruntime::ByteaValue::Null),
        postgres_types::IsNull::No => Ok(::pgsid::evaluator::checkruntime::ByteaValue::Value(out.to_vec())),
    }
}

// The value of the expression named. A value the evaluator does not answer panics, saying why and
// naming the settings it waits on: those the evaluation tells through the requirement code given,
// or where it tells none, the absent ones among those it reads.
fn expression_value<V: postgres_types::FromSqlOwned>(name: &str, ty: &postgres_types::Type, value: ::pgsid::evaluator::checkruntime::ByteaValue, requirement: impl FnOnce() -> i32, absent: impl FnOnce() -> Vec<&'static str>) -> Result<V, ExpressionError> {
    let raw: Option<Vec<u8>> = match value {
        ::pgsid::evaluator::checkruntime::ByteaValue::Value(bytes) => Some(bytes),
        ::pgsid::evaluator::checkruntime::ByteaValue::Null => None,
        ::pgsid::evaluator::checkruntime::ByteaValue::Error(error) => {
            let mut code = String::new();
            let mut state = error.state;
            for _ in 0..5 {
                code.insert(0, char::from_digit(state % 36, 36).unwrap_or('0').to_ascii_uppercase());
                state /= 36;
            }
            return Err(ExpressionError::Sql(SqlError::new(code, expression_message(error))));
        }
        ::pgsid::evaluator::checkruntime::ByteaValue::Unimplemented => {
            ::pgsid::unanswered(name, "The evaluator does not implement the behaviour the value needs.", &[], None)
        }
        _ => {
            let reason = requirement();
            // The evaluator names a setting by its configuration key, which ends in the setting's name.
            let waits: Vec<String> = ::pgsid::evaluator::checkruntime::check_requirement_waits(reason)
                .into_iter()
                .filter_map(|wait| match wait {
                    ::pgsid::evaluator::checkruntime::TextValue::Value(key) => Some(key),
                    _ => None,
                })
                .collect();
            let mut settings: Vec<&str> = waits.iter().filter_map(|key| key.rsplit('.').next()).collect();
            if settings.is_empty() {
                settings = absent();
            }
            match ::pgsid::evaluator::checkruntime::check_requirement_message(reason) {
                ::pgsid::evaluator::checkruntime::TextValue::Value(message) => ::pgsid::unanswered(name, message.trim_end(), &settings, None),
                _ => ::pgsid::unanswered(name, "The value depends on the database or the session.", &settings, None),
            }
        }
    };
    V::from_sql_nullable(ty, raw.as_deref()).map_err(ExpressionError::Conversion)
}

const EXPRESSION_CHARACTER_NOT_IN_REPERTOIRE: u32 = 3452617;

// The server's message for an error, where the error's SQLSTATE says what it names. Only receiving
// a parameter's text raises this one, and that text is a Rust string, valid UTF-8, so the one byte
// the server's validation of it refuses is a NUL. Any other error takes its SQLSTATE's message.
fn expression_message(error: ::pgsid::evaluator::checkruntime::SqlError) -> String {
    if error.state == EXPRESSION_CHARACTER_NOT_IN_REPERTOIRE {
        return "invalid byte sequence for encoding \"UTF8\": 0x00".to_owned();
    }
    ::pgsid::evaluator::checkruntime::sql_error_message(error).message.to_owned()
}

fn expression_read(name: &str, value: ::pgsid::evaluator::checkruntime::ByteaValue, requirement: impl FnOnce() -> i32, absent: impl FnOnce() -> Vec<&'static str>) -> Result<(), ExpressionError> {
    expression_value::<Option<Vec<u8>>>(name, &postgres_types::Type::BYTEA, value, requirement, absent).map(|_| ())
}

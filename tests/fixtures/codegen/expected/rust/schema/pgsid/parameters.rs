/// Reads a parameter of text as the server's input reads it.
pub fn read_25(parameter: &'static str, value: super::super::pgsid::CheckValue<&String>) -> Result<bool, super::super::pgsid::QueryError> {
    super::super::pgsid::evaluator::checks::parameter_reading(parameter, &value, || {
        let reading = super::super::pgsid::evaluator::checks::read(&value, super::super::pgsid::evaluator::checkruntime::TextValue::Unknown, super::super::pgsid::evaluator::checkruntime::TextValue::Null, |value| super::super::pgsid::evaluator::checks::text_value(&value, false));
        super::super::pgsid::evaluator::checks::text_fault(&reading)
    })
}

/// Reads a parameter of jsonb as the server's input reads it.
pub fn read_3802(parameter: &'static str, value: super::super::pgsid::CheckValue<&super::super::pgsid::Json>) -> Result<bool, super::super::pgsid::QueryError> {
    super::super::pgsid::evaluator::checks::parameter_reading(parameter, &value, || {
        let reading = super::super::pgsid::evaluator::checks::read(&value, super::super::pgsid::evaluator::checkruntime::JsonbValue::Unknown, super::super::pgsid::evaluator::checkruntime::JsonbValue::Null, |value| super::super::pgsid::evaluator::checkruntime::jsonb_from_text_context(super::super::pgsid::evaluator::checks::text(&value.text(), false), false));
        match &reading {
            super::super::pgsid::evaluator::checkruntime::JsonbValue::Error(error) => Some(super::super::pgsid::evaluator::checks::Fault::Error(error.clone())),
            super::super::pgsid::evaluator::checkruntime::JsonbValue::Unknown => Some(super::super::pgsid::evaluator::checks::Fault::Database),
            super::super::pgsid::evaluator::checkruntime::JsonbValue::Unimplemented => Some(super::super::pgsid::evaluator::checks::Fault::Unsupported),
            _ => None,
        }
    })
}

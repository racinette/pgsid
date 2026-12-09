const METADATA_NONCOLLATABLE_TYPE: u32 = 6822148;

pub fn sql__pg_catalog__format_type__bj8v(identity: OidValue, modifier: Int4Value) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let OidValue::Unknown = identity { unresolved_flavor = 1; };
    if let Int4Value::Unknown = modifier { unresolved_flavor = 1; };
    if let OidValue::Unimplemented = identity { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = modifier { unresolved_flavor = 2; };
    if let OidValue::Error(error) = identity {
        return TextValue::Error(error);
    };
    if let Int4Value::Error(error) = modifier {
        return TextValue::Error(error);
    };
    if identity == OidValue::Null {
        return TextValue::Null;
    };
    if let OidValue::Value(value) = identity {
        if value == 0i64 {
            return make_text_value("-");
        };
        // Any other identity names a type only the catalog can describe.
        return text_unresolved(resolution_context(unresolved_flavor));
    };
    text_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__pg_collation_for__808q(
    argument: BoolValue,
    collation: BoolValue,
    type_name: &str,
) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let BoolValue::Unknown = argument { unresolved_flavor = 1; };
    if let BoolValue::Unknown = collation { unresolved_flavor = 1; };
    if let BoolValue::Unimplemented = argument { unresolved_flavor = 2; };
    if let BoolValue::Unimplemented = collation { unresolved_flavor = 2; };
    if let BoolValue::Error(error) = argument {
        return TextValue::Error(error);
    };
    // An argument that carries no collation, such as an implicit conflict, reports none.
    if collation == BoolValue::Null {
        return TextValue::Null;
    };
    if collation == BoolValue::Value(false) {
        return TextValue::Error(sql_error_with_text(
            METADATA_NONCOLLATABLE_TYPE,
            "collations are not supported by type ",
            type_name,
            "",
        ));
    };
    if collation == BoolValue::Value(true) {
        return TextValue::NonNull;
    };
    text_unresolved(unresolved_flavor)
}

const CONTAINER_BINARY_MISSING_SEND_ERROR: u32 = 6822435;

pub(crate) fn array_binary_initial(
    input: &ArrayOutputPayload,
    support: i32,
    element_type: &str,
) -> ByteaValue {
    let unresolved_flavor: i32 = 0;
    if input.state == -2 {
        let pending_error = input.error.clone();
        if let OptionalSqlError::Error(error) = pending_error {
            return ByteaValue::Error(error);
        };
        return bytea_unresolved(unresolved_flavor);
    };
    if input.state == 0 {
        return ByteaValue::Null;
    };
    if input.state == 1 {
        if support == 0 {
            return ByteaValue::Error(sql_error_with_text(
                CONTAINER_BINARY_MISSING_SEND_ERROR,
                "no binary output function available for type ",
                element_type,
                "",
            ));
        };
        if support < 0 {
            return bytea_unresolved(unresolved_flavor);
        };
        let mut result = ByteaValue::Unspecified(12);
        let mut index: usize = 0;
        while index < input.dimensions.len() {
            result = sql__pg_catalog__byteacat__zitv(result, ByteaValue::Unspecified(8));
            index += 1;
        }
        return result;
    };
    bytea_unresolved(array_output_flavor(input.state, unresolved_flavor))
}

#[doc(hidden)]
pub fn container_binary_missing(
    input: ArrayElement,
    absent: bool,
    catalog: bool,
    type_name: &str,
) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayElement::Error(error) = input {
        return ByteaValue::Error(error);
    };
    if let ArrayElement::Null = input {
        return ByteaValue::Null;
    };
    let mut condition_flavor_39_4: i32 = unresolved_flavor; if let ArrayElement::Unknown = input { if condition_flavor_39_4 < 1 { condition_flavor_39_4 = 1; }; }; if let ArrayElement::Unknown = input {
        return bytea_unresolved(condition_flavor_39_4);
    }; let mut condition_flavor_41_7: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = input { condition_flavor_41_7 = 2; }; if let ArrayElement::Unimplemented = input {
        return bytea_unresolved(condition_flavor_41_7);
    };
    if absent {
        return ByteaValue::Error(sql_error_with_text(
            CONTAINER_BINARY_MISSING_SEND_ERROR,
            "no binary output function available for type ",
            type_name,
            "",
        ));
    };
    // An element type or enum definition left uncaptured is held in the deployment's catalog.
    if catalog {
        return bytea_unresolved(resolution_context(unresolved_flavor));
    };
    bytea_unresolved(unresolved_flavor)
}

#[doc(hidden)]
pub fn container_binary_continues(input: ByteaValue) -> bool {
    if let ByteaValue::Error(_) = input {
        return false;
    };
    input != ByteaValue::Null && (input != ByteaValue::Unknown && input != ByteaValue::Unimplemented)
}

#[doc(hidden)]
pub fn array_binary_has_element(
    input: &ArrayOutputPayload,
    index: Int4Value,
    output: ByteaValue,
) -> bool {
    array_output_has_element(input, index) && container_binary_continues(output)
}

#[doc(hidden)]
pub fn container_binary_cell(input: ArrayElement, output: ByteaValue) -> ByteaValue {
    if let ArrayElement::Error(error) = input {
        return ByteaValue::Error(error);
    };
    if let ArrayElement::Null = input {
        return ByteaValue::Null;
    };
    output
}

pub(crate) fn container_binary_append(
    input: ByteaValue,
    output: ByteaValue,
    prefix: i32,
) -> ByteaValue {
    let framed = sql__pg_catalog__byteacat__zitv(input, ByteaValue::Unspecified(prefix));
    if output == ByteaValue::Null {
        return framed;
    };
    sql__pg_catalog__byteacat__zitv(framed, output)
}

pub fn sql__pg_catalog__array_send__g245(input: ArrayValue, output: ByteaValue) -> ByteaValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ByteaValue::Unknown = output { unresolved_flavor = 1; };
    if let ByteaValue::Unspecified(_width) = output { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ByteaValue::Unimplemented = output { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return ByteaValue::Error(error);
    };
    if let ArrayValue::Null = input {
        return ByteaValue::Null;
    };
    if let ArrayValue::Value(_) = input {
        return output;
    };
    bytea_unresolved(unresolved_flavor)
}

fn container_binary_word(value: i64) -> ByteaValue {
    binary_send_bits(Int8Value::Value(value), 4)
}

// array_send's header once the element type's OID is known: the dimension count, whether the
// array carries a null bitmap, the element type, and each dimension's length and lower bound.
#[doc(hidden)]
pub fn array_binary_header(
    input: &ArrayOutputPayload,
    support: i32,
    element_oid: i64,
    element_type: &str,
) -> ByteaValue {
    let initial = array_binary_initial(input, support, element_type);
    if element_oid < 0i64 || input.state != 1 || support <= 0 {
        return initial;
    };
    let mut count: i32 = 0;
    let mut index: usize = 0;
    while index < input.dimensions.len() {
        count = count + 1;
        index += 1;
    }
    let mut flag = ByteaValue::Unspecified(4);
    let bitmap_state = input.null_bitmap.clone();
    if let BoolValue::Value(bitmap) = bitmap_state {
        let mut bit: i64 = 0i64;
        if bitmap {
            bit = 1i64;
        };
        flag = container_binary_word(bit);
    };
    let mut result = sql__pg_catalog__byteacat__zitv(container_binary_word(count as i64), flag);
    result = sql__pg_catalog__byteacat__zitv(result, container_binary_word(element_oid));
    index = 0;
    while index < input.dimensions.len() {
        let dimension = input.dimensions[index];
        result = sql__pg_catalog__byteacat__zitv(result, container_binary_word(dimension.length as i64));
        result = sql__pg_catalog__byteacat__zitv(result, container_binary_word(dimension.lower as i64));
        index += 1;
    }
    result
}

// One element or field framed as array_send and record_send frame it: a field's type OID where
// the frame has one (an unknown OID being -1, an element's frame having none, -2), then the
// byte count, or -1 for NULL, then the bytes.
#[doc(hidden)]
pub fn container_binary_frame(input: ByteaValue, output: ByteaValue, oid: i64) -> ByteaValue {
    let mut framed = input;
    if oid >= 0i64 {
        framed = sql__pg_catalog__byteacat__zitv(framed, container_binary_word(oid));
    };
    if oid == -1i64 {
        framed = sql__pg_catalog__byteacat__zitv(framed, ByteaValue::Unspecified(4));
    };
    if output == ByteaValue::Null {
        return sql__pg_catalog__byteacat__zitv(framed, container_binary_word(-1i64));
    };
    let length = bytea_length(output.clone());
    if let Int4Value::Value(count) = length {
        framed = sql__pg_catalog__byteacat__zitv(framed, container_binary_word(count as i64));
        return sql__pg_catalog__byteacat__zitv(framed, output);
    };
    container_binary_append(framed, output, 4)
}

// record_send's leading count of the columns it writes.
#[doc(hidden)]
pub fn record_binary_count(count: i32) -> ByteaValue {
    container_binary_word(count as i64)
}

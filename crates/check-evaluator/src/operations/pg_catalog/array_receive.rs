// array_recv, split where the server calls the element type's own receive function: the header
// and each element's bytes are read here, the caller receives the elements in order, and the
// array is assembled from them with the errors the server raises in that order.

const ARRAY_RECEIVE_DATATYPE_MISMATCH: u32 = 6822148;
const ARRAY_RECEIVE_PROGRAM_LIMIT: u32 = 8584704;
const ARRAY_RECEIVE_MAX_DIMENSIONS: i64 = 6i64;
// MaxArraySize where a Datum is eight bytes wide, and where it is four.
const ARRAY_RECEIVE_PORTABLE_ITEMS: i64 = 134217727i64;
const ARRAY_RECEIVE_MAX_ITEMS: i64 = 268435455i64;
// FirstGenbkiObjectId: below it an OID is the bootstrap catalog's, the same in every database.
const ARRAY_RECEIVE_FIRST_GENBKI_OID: i64 = 10000i64;

// What array_recv read: each element's bytes, NULL for a length of -1, and how reading ended.
// A state of 1 read every element, 0 is a NULL array, -1 unresolved; -2 failed before the
// elements, and -3 failed reading the element after the last cell, which the server reaches
// only once the cells before it are received.
pub struct ArrayReceivePlan {
    pub cells: Vec<ByteaValue>,
    pub dimensions: Vec<ArrayDimension>,
    pub state: i32,
    pub flavor: i32,
    pub error: OptionalSqlError,
    pub leftover: bool,
}

fn array_receive_stopped(state: i32, flavor: i32) -> ArrayReceivePlan {
    let cells: Vec<ByteaValue> = Vec::new();
    let dimensions: Vec<ArrayDimension> = Vec::new();
    ArrayReceivePlan {
        cells: cells,
        dimensions: dimensions,
        state: state,
        flavor: flavor,
        error: OptionalSqlError::None,
        leftover: false,
    }
}

fn array_receive_failed(state: i32, error: SqlError) -> ArrayReceivePlan {
    let cells: Vec<ByteaValue> = Vec::new();
    let dimensions: Vec<ArrayDimension> = Vec::new();
    ArrayReceivePlan {
        cells: cells,
        dimensions: dimensions,
        state: state,
        flavor: 0,
        error: OptionalSqlError::Error(error),
        leftover: false,
    }
}

// A failure reading the element after the cells already read.
fn array_receive_cut(
    cells: Vec<ByteaValue>,
    dimensions: Vec<ArrayDimension>,
    error: SqlError,
) -> ArrayReceivePlan {
    ArrayReceivePlan {
        cells: cells,
        dimensions: dimensions,
        state: -3,
        flavor: 0,
        error: OptionalSqlError::Error(error),
        leftover: false,
    }
}

pub fn array_receive_start(input: ByteaValue, element_oid: i64, whole: bool) -> ArrayReceivePlan {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return array_receive_failed(-2, error);
    };
    if input == ByteaValue::Null {
        return array_receive_stopped(0, 0);
    };
    if let ByteaValue::Value(data) = input {
        let mut message = receive_take(receive_buffer(data.as_str()), 4);
        if message.failed {
            return array_receive_failed(-2, make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let count = receive_signed(&message, 4);
        if count < 0i64 {
            return array_receive_failed(
                -2,
                sql_error_with_i64(
                    RECEIVE_INVALID_BINARY_REPRESENTATION,
                    "invalid number of dimensions: ",
                    count,
                    "",
                ),
            );
        };
        if count > ARRAY_RECEIVE_MAX_DIMENSIONS {
            return array_receive_failed(
                -2,
                sql_error_with_two_i64(
                    ARRAY_RECEIVE_PROGRAM_LIMIT,
                    "number of array dimensions (",
                    count,
                    ") exceeds the maximum allowed (",
                    6i64,
                    ")",
                ),
            );
        };
        message = receive_take(message, 4);
        if message.failed {
            return array_receive_failed(-2, make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let flags = receive_signed(&message, 4);
        if flags != 0i64 && flags != 1i64 {
            return array_receive_failed(
                -2,
                make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "invalid array flags"),
            );
        };
        message = receive_take(message, 4);
        if message.failed {
            return array_receive_failed(-2, make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        // An element type differing from the expected one fails only between bootstrap types;
        // otherwise the expected type is used.
        let sent = receive_unsigned(&message, 4);
        if sent != element_oid
            && sent < ARRAY_RECEIVE_FIRST_GENBKI_OID
            && element_oid < ARRAY_RECEIVE_FIRST_GENBKI_OID
        {
            let sent_text = sql_error_i64_text(sent);
            let sent_name = sql_error_builtin_oid_type_name(sent);
            let expected_text = sql_error_i64_text(element_oid);
            let expected_name = sql_error_builtin_oid_type_name(element_oid);
            let mut msg = "binary data has array element type ".to_owned();
            msg.push_str(sent_text.as_str());
            msg.push_str(" (");
            msg.push_str(sent_name.as_str());
            msg.push_str(") instead of expected ");
            msg.push_str(expected_text.as_str());
            msg.push_str(" (");
            msg.push_str(expected_name.as_str());
            msg.push(')');
            return array_receive_failed(
                -2,
                make_sql_error_owned(ARRAY_RECEIVE_DATATYPE_MISMATCH, msg),
            );
        };
        let mut dimensions: Vec<ArrayDimension> = Vec::new();
        let mut level: i64 = 0i64;
        while level < count {
            message = receive_take(message, 4);
            if message.failed {
                return array_receive_failed(-2, make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
            };
            let length = receive_signed(&message, 4) as i32;
            message = receive_take(message, 4);
            if message.failed {
                return array_receive_failed(-2, make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
            };
            let lower = receive_signed(&message, 4) as i32;
            dimensions.push(ArrayDimension { lower: lower, length: length });
            level = level + 1i64;
        }
        // ArrayGetNItems, then ArrayCheckBounds.
        let mut items: i64 = 0i64;
        if dimensions.len() > 0 {
            items = 1i64;
        };
        let mut index: usize = 0;
        while index < dimensions.len() {
            let dimension = dimensions[index];
            if dimension.length < 0 {
                return array_receive_failed(
                    -2,
                    make_sql_error_message(
                        ARRAY_RECEIVE_PROGRAM_LIMIT,
                        "array size exceeds the maximum allowed (134217727)",
                    ),
                );
            };
            items = items * (dimension.length as i64);
            if items > 2147483647i64 {
                return array_receive_failed(
                    -2,
                    make_sql_error_message(
                        ARRAY_RECEIVE_PROGRAM_LIMIT,
                        "array size exceeds the maximum allowed (134217727)",
                    ),
                );
            };
            index += 1;
        }
        if items > ARRAY_RECEIVE_MAX_ITEMS {
            return array_receive_failed(
                -2,
                make_sql_error_message(
                    ARRAY_RECEIVE_PROGRAM_LIMIT,
                    "array size exceeds the maximum allowed (134217727)",
                ),
            );
        };
        if items > ARRAY_RECEIVE_PORTABLE_ITEMS {
            return array_receive_stopped(-1, 1);
        };
        index = 0;
        while index < dimensions.len() {
            let dimension = dimensions[index];
            if (dimension.length as i64) + (dimension.lower as i64) > 2147483647i64 {
                return array_receive_failed(
                    -2,
                    sql_error_with_i64(
                        ARRAY_RECEIVE_PROGRAM_LIMIT,
                        "array lower bound is too large: ",
                        dimension.lower as i64,
                        "",
                    ),
                );
            };
            index += 1;
        }
        let mut cells: Vec<ByteaValue> = Vec::new();
        // An array of no elements has no dimensions, whatever the header said.
        let mut kept: Vec<ArrayDimension> = Vec::new();
        if items > 0i64 {
            index = 0;
            while index < dimensions.len() {
                kept.push(dimensions[index]);
                index += 1;
            }
        };
        let mut read: i64 = 0i64;
        while read < items {
            message = receive_take(message, 4);
            if message.failed {
                return array_receive_cut(cells, kept, make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
            };
            let length = receive_signed(&message, 4);
            let narrow_remaining = (message.bytes.len() - message.cursor) as i32;
            let remaining = narrow_remaining as i64;
            if length < -1i64 || length > remaining {
                return array_receive_cut(
                    cells,
                    kept,
                    make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "insufficient data left in message"),
                );
            };
            if length == -1i64 {
                cells.push(ByteaValue::Null);
            } else {
                let start = message.cursor;
                let narrow_length = length as i32;
                message = receive_take(message, usize::try_from(narrow_length).unwrap_or(0));
                let mut bytes = String::new();
                let mut position = start;
                while position < message.cursor {
                    let byte = message.bytes[position] as i32;
                    bytes = bytea_append_byte(bytes, byte);
                    position += 1;
                }
                cells.push(ByteaValue::Value(bytes));
            };
            read = read + 1i64;
        }
        let leftover = receive_unread(&message, whole);
        return ArrayReceivePlan {
            cells: cells,
            dimensions: kept,
            state: 1,
            flavor: 0,
            error: OptionalSqlError::None,
            leftover: leftover,
        };
    };
    array_receive_stopped(-1, flavor)
}

pub fn array_receive_cells(plan: &ArrayReceivePlan) -> Vec<ByteaValue> {
    let mut cells: Vec<ByteaValue> = Vec::new();
    let mut index: usize = 0;
    while index < plan.cells.len() {
        cells.push(plan.cells[index].clone());
        index += 1;
    }
    cells
}

// The array the server builds from the received elements: the first element that failed, in
// order, then a failure reading past the last cell, then bytes the array left unread.
pub fn array_receive_finish(
    plan: ArrayReceivePlan,
    elements: Vec<ArrayElement>,
    element_type: &str,
    element_kind: i32,
) -> ArrayValue {
    if plan.state == 0 {
        return ArrayValue::Null;
    };
    if plan.state == -2 {
        let pending_error = plan.error;
        if let OptionalSqlError::Error(error) = pending_error {
            return ArrayValue::Error(error);
        };
        return array_unresolved(plan.flavor);
    };
    if plan.state == -1 {
        return array_unresolved(plan.flavor);
    };
    let mut index: usize = 0;
    while index < elements.len() {
        let element = elements[index].clone();
        if let ArrayElement::Error(error) = element {
            return ArrayValue::Error(error);
        };
        if let ArrayElement::Unknown = element {
            return array_unresolved(1);
        };
        if let ArrayElement::Unimplemented = element {
            return array_unresolved(2);
        };
        index += 1;
    }
    if plan.state == -3 {
        let pending_error = plan.error;
        if let OptionalSqlError::Error(error) = pending_error {
            return ArrayValue::Error(error);
        };
        return array_unresolved(plan.flavor);
    };
    if plan.leftover {
        return ArrayValue::Error(make_sql_error_message(
            RECEIVE_INVALID_BINARY_REPRESENTATION,
            "invalid message format",
        ));
    };
    let mut builder = make_array_arguments(element_type, element_kind);
    index = 0;
    while index < plan.dimensions.len() {
        let dimension = plan.dimensions[index];
        builder = append_array_dimension(builder, dimension.lower, dimension.length);
        index += 1;
    }
    index = 0;
    while index < elements.len() {
        builder = append_array_argument(builder, elements[index].clone());
        index += 1;
    }
    finish_array_arguments(builder)
}

// The column type OIDs a record is expected to hold, written as decimals separated by commas: how
// many there are, and the one at a position.
fn record_receive_count(columns: &str) -> usize {
    let characters: Vec<char> = columns.chars().collect();
    if characters.len() == 0 {
        return 0;
    };
    let mut count: usize = 1;
    let mut index: usize = 0;
    while index < characters.len() {
        if characters[index] as i32 == 44 {
            count += 1;
        };
        index += 1;
    }
    count
}

fn record_receive_type(columns: &str, column: usize) -> i64 {
    let characters: Vec<char> = columns.chars().collect();
    let mut current: i64 = 0i64;
    let mut position: usize = 0;
    let mut index: usize = 0;
    while index < characters.len() {
        let code = characters[index] as i32;
        if code == 44 {
            if position == column {
                return current;
            };
            position += 1;
            current = 0i64;
        } else {
            let digit = code - 48;
            current = current * 10i64 + (digit as i64);
        };
        index += 1;
    }
    current
}

// record_recv, split as array_recv is: the column count, then each column's type and bytes, in
// order, checked against the column types the caller expects.
pub fn record_receive_start(input: ByteaValue, columns: &str, whole: bool) -> ArrayReceivePlan {
    let expected = record_receive_count(columns);
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return array_receive_failed(-2, error);
    };
    if input == ByteaValue::Null {
        return array_receive_stopped(0, 0);
    };
    if let ByteaValue::Value(data) = input {
        let mut message = receive_take(receive_buffer(data.as_str()), 4);
        if message.failed {
            return array_receive_failed(-2, make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let count = receive_signed(&message, 4);
        let narrow_columns = expected as i32;
        if count != narrow_columns as i64 {
            return array_receive_failed(
                -2,
                sql_error_with_two_i64(
                    ARRAY_RECEIVE_DATATYPE_MISMATCH,
                    "wrong number of columns: ",
                    count,
                    ", expected ",
                    narrow_columns as i64,
                    "",
                ),
            );
        };
        let mut cells: Vec<ByteaValue> = Vec::new();
        let dimensions: Vec<ArrayDimension> = Vec::new();
        let mut column: usize = 0;
        while column < expected {
            message = receive_take(message, 4);
            if message.failed {
                return array_receive_cut(cells, dimensions, make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
            };
            // A column type differing from the declared one fails only between bootstrap types.
            let sent = receive_unsigned(&message, 4);
            let wanted = record_receive_type(columns, column);
            if sent != wanted
                && sent < ARRAY_RECEIVE_FIRST_GENBKI_OID
                && wanted < ARRAY_RECEIVE_FIRST_GENBKI_OID
            {
                let sent_text = sql_error_i64_text(sent);
                let sent_name = sql_error_builtin_oid_type_name(sent);
                let wanted_text = sql_error_i64_text(wanted);
                let wanted_name = sql_error_builtin_oid_type_name(wanted);
                let col_text = sql_error_i64_text(((column as i32) as i64) + 1i64);
                let mut msg = "binary data has type ".to_owned();
                msg.push_str(sent_text.as_str());
                msg.push_str(" (");
                msg.push_str(sent_name.as_str());
                msg.push_str(") instead of expected ");
                msg.push_str(wanted_text.as_str());
                msg.push_str(" (");
                msg.push_str(wanted_name.as_str());
                msg.push_str(") in record column ");
                msg.push_str(col_text.as_str());
                return array_receive_cut(
                    cells,
                    dimensions,
                    make_sql_error_owned(ARRAY_RECEIVE_DATATYPE_MISMATCH, msg),
                );
            };
            message = receive_take(message, 4);
            if message.failed {
                return array_receive_cut(cells, dimensions, make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
            };
            let length = receive_signed(&message, 4);
            let narrow_remaining = (message.bytes.len() - message.cursor) as i32;
            let remaining = narrow_remaining as i64;
            if length < -1i64 || length > remaining {
                return array_receive_cut(
                    cells,
                    dimensions,
                    make_sql_error_message(RECEIVE_INVALID_BINARY_REPRESENTATION, "insufficient data left in message"),
                );
            };
            if length == -1i64 {
                cells.push(ByteaValue::Null);
            } else {
                let start = message.cursor;
                let narrow_length = length as i32;
                message = receive_take(message, usize::try_from(narrow_length).unwrap_or(0));
                let mut bytes = String::new();
                let mut position = start;
                while position < message.cursor {
                    let byte = message.bytes[position] as i32;
                    bytes = bytea_append_byte(bytes, byte);
                    position += 1;
                }
                cells.push(ByteaValue::Value(bytes));
            };
            column += 1;
        }
        let leftover = receive_unread(&message, whole);
        return ArrayReceivePlan {
            cells: cells,
            dimensions: dimensions,
            state: 1,
            flavor: 0,
            error: OptionalSqlError::None,
            leftover: leftover,
        };
    };
    array_receive_stopped(-1, flavor)
}

// One column's bytes, or NULL for a column past where reading stopped, whose value the record
// never reaches.
pub fn record_receive_cell(plan: &ArrayReceivePlan, column: i32) -> ByteaValue {
    let index = usize::try_from(column).unwrap_or(0);
    if index >= plan.cells.len() {
        return ByteaValue::Null;
    };
    plan.cells[index].clone()
}

// The record the server builds from the received columns, with the errors of array_recv's
// assembly in the same order.
pub fn record_receive_finish(
    plan: ArrayReceivePlan,
    fields: Vec<ArrayElement>,
    type_name: &str,
) -> CompositeValue {
    if plan.state == 0 {
        return CompositeValue::Null;
    };
    if plan.state == -2 {
        let pending_error = plan.error;
        if let OptionalSqlError::Error(error) = pending_error {
            return CompositeValue::Error(error);
        };
        return composite_unresolved(plan.flavor);
    };
    if plan.state == -1 {
        return composite_unresolved(plan.flavor);
    };
    let mut index: usize = 0;
    while index < plan.cells.len() && index < fields.len() {
        let field = fields[index].clone();
        if let ArrayElement::Error(error) = field {
            return CompositeValue::Error(error);
        };
        if let ArrayElement::Unknown = field {
            return composite_unresolved(1);
        };
        if let ArrayElement::Unimplemented = field {
            return composite_unresolved(2);
        };
        index += 1;
    }
    if plan.state == -3 {
        let pending_error = plan.error;
        if let OptionalSqlError::Error(error) = pending_error {
            return CompositeValue::Error(error);
        };
        return composite_unresolved(plan.flavor);
    };
    if plan.leftover {
        return CompositeValue::Error(make_sql_error_message(
            RECEIVE_INVALID_BINARY_REPRESENTATION,
            "invalid message format",
        ));
    };
    let mut record = make_composite_fields(type_name);
    index = 0;
    while index < fields.len() {
        record = append_composite_field(record, fields[index].clone());
        index += 1;
    }
    record
}

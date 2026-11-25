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
    pub error: SqlError,
    pub leftover: bool,
}

fn array_receive_stopped(state: i32, flavor: i32, error: SqlError) -> ArrayReceivePlan {
    let cells: Vec<ByteaValue> = Vec::new();
    let dimensions: Vec<ArrayDimension> = Vec::new();
    ArrayReceivePlan {
        cells: cells,
        dimensions: dimensions,
        state: state,
        flavor: flavor,
        error: error,
        leftover: false,
    }
}

fn array_receive_failed(state: i32, error: u32) -> ArrayReceivePlan {
    array_receive_stopped(state, 0, make_sql_error(error))
}

// A failure reading the element after the cells already read.
fn array_receive_cut(
    cells: Vec<ByteaValue>,
    dimensions: Vec<ArrayDimension>,
    error: u32,
) -> ArrayReceivePlan {
    ArrayReceivePlan {
        cells: cells,
        dimensions: dimensions,
        state: -3,
        flavor: 0,
        error: make_sql_error(error),
        leftover: false,
    }
}

pub fn array_receive_start(input: ByteaValue, element_oid: i64) -> ArrayReceivePlan {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return array_receive_stopped(-2, 0, error);
    };
    if input == ByteaValue::Null {
        return array_receive_failed(0, 0);
    };
    if let ByteaValue::Value(data) = input {
        let mut message = receive_take(receive_buffer(data.as_str()), 4);
        if message.failed {
            return array_receive_failed(-2, RECEIVE_PROTOCOL_VIOLATION);
        };
        let count = receive_signed(&message, 4);
        if count < 0i64 {
            return array_receive_failed(-2, RECEIVE_INVALID_BINARY_REPRESENTATION);
        };
        if count > ARRAY_RECEIVE_MAX_DIMENSIONS {
            return array_receive_failed(-2, ARRAY_RECEIVE_PROGRAM_LIMIT);
        };
        message = receive_take(message, 4);
        if message.failed {
            return array_receive_failed(-2, RECEIVE_PROTOCOL_VIOLATION);
        };
        let flags = receive_signed(&message, 4);
        if flags != 0i64 && flags != 1i64 {
            return array_receive_failed(-2, RECEIVE_INVALID_BINARY_REPRESENTATION);
        };
        message = receive_take(message, 4);
        if message.failed {
            return array_receive_failed(-2, RECEIVE_PROTOCOL_VIOLATION);
        };
        // An element type differing from the expected one fails only between bootstrap types;
        // otherwise the expected type is used.
        let sent = receive_unsigned(&message, 4);
        if sent != element_oid
            && sent < ARRAY_RECEIVE_FIRST_GENBKI_OID
            && element_oid < ARRAY_RECEIVE_FIRST_GENBKI_OID
        {
            return array_receive_failed(-2, ARRAY_RECEIVE_DATATYPE_MISMATCH);
        };
        let mut dimensions: Vec<ArrayDimension> = Vec::new();
        let mut level: i64 = 0i64;
        while level < count {
            message = receive_take(message, 4);
            if message.failed {
                return array_receive_failed(-2, RECEIVE_PROTOCOL_VIOLATION);
            };
            let length = receive_signed(&message, 4) as i32;
            message = receive_take(message, 4);
            if message.failed {
                return array_receive_failed(-2, RECEIVE_PROTOCOL_VIOLATION);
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
                return array_receive_failed(-2, ARRAY_RECEIVE_PROGRAM_LIMIT);
            };
            items = items * (dimension.length as i64);
            if items > 2147483647i64 {
                return array_receive_failed(-2, ARRAY_RECEIVE_PROGRAM_LIMIT);
            };
            index += 1;
        }
        if items > ARRAY_RECEIVE_MAX_ITEMS {
            return array_receive_failed(-2, ARRAY_RECEIVE_PROGRAM_LIMIT);
        };
        if items > ARRAY_RECEIVE_PORTABLE_ITEMS {
            return array_receive_stopped(-1, 1, make_sql_error(0));
        };
        index = 0;
        while index < dimensions.len() {
            let dimension = dimensions[index];
            if (dimension.length as i64) + (dimension.lower as i64) > 2147483647i64 {
                return array_receive_failed(-2, ARRAY_RECEIVE_PROGRAM_LIMIT);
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
                return array_receive_cut(cells, kept, RECEIVE_PROTOCOL_VIOLATION);
            };
            let length = receive_signed(&message, 4);
            let narrow_remaining = (message.bytes.len() - message.cursor) as i32;
            let remaining = narrow_remaining as i64;
            if length < -1i64 || length > remaining {
                return array_receive_cut(cells, kept, RECEIVE_INVALID_BINARY_REPRESENTATION);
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
        let leftover = receive_unread(&message);
        return ArrayReceivePlan {
            cells: cells,
            dimensions: kept,
            state: 1,
            flavor: 0,
            error: make_sql_error(0),
            leftover: leftover,
        };
    };
    array_receive_stopped(-1, flavor, make_sql_error(0))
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
        return ArrayValue::Error(plan.error);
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
        return ArrayValue::Error(plan.error);
    };
    if plan.leftover {
        return ArrayValue::Error(make_sql_error(RECEIVE_INVALID_BINARY_REPRESENTATION));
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

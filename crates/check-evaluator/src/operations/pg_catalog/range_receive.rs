// range_recv and multirange_recv, split where the server calls a receive function of its own: a
// range's flags and bound bytes are read here, the caller receives each bound with the subtype's
// receive function, and the range is made from them; a multirange's member bytes are read here,
// the caller receives each member as a range, and the multirange is made from them, each with the
// errors the server raises in its order.

// RANGE_EMPTY, RANGE_LB_INC, RANGE_UB_INC, RANGE_LB_INF and RANGE_UB_INF: range_recv masks the
// flags to these.
const RANGE_RECEIVE_EMPTY: i32 = 1;
const RANGE_RECEIVE_LB_INC: i32 = 2;
const RANGE_RECEIVE_UB_INC: i32 = 4;
const RANGE_RECEIVE_LB_INF: i32 = 8;
const RANGE_RECEIVE_UB_INF: i32 = 16;
const MULTIRANGE_RECEIVE_PROGRAM_LIMIT: u32 = 8584704;

// What range_recv read: the flags and each bound's bytes. A state of 1 read every byte, 0 is a
// NULL range, -1 unresolved, -2 failed before the lower bound is received; `cut` is a failure
// reading the upper bound's bytes, which the server reaches once the lower bound is received.
pub struct RangeReceivePlan {
    pub state: i32,
    pub flavor: i32,
    pub error: OptionalSqlError,
    pub flags: i32,
    pub lower: ByteaValue,
    pub upper: ByteaValue,
    pub cut: OptionalSqlError,
    pub leftover: bool,
}

fn range_receive_stopped(state: i32, flavor: i32, error: OptionalSqlError) -> RangeReceivePlan {
    RangeReceivePlan {
        state: state,
        flavor: flavor,
        error: error,
        flags: 0,
        lower: ByteaValue::Null,
        upper: ByteaValue::Null,
        cut: OptionalSqlError::None,
        leftover: false,
    }
}

fn range_receive_has_bound(flags: i32, upper: bool) -> bool {
    let mut infinite = RANGE_RECEIVE_LB_INF;
    if upper {
        infinite = RANGE_RECEIVE_UB_INF;
    };
    flags % (2 * RANGE_RECEIVE_EMPTY) < RANGE_RECEIVE_EMPTY && flags % (2 * infinite) < infinite
}

// A bound's length, pq_getmsgint's unsigned four bytes taken as pq_getmsgbytes's int, then its
// bytes; a length past the bytes left, or one an int holds as negative, fails.
fn range_receive_bound_bytes(message: ReceiveMessage, partial: bool) -> RangeBoundBytes {
    let counted = receive_take(message, 4);
    if counted.failed {
        return RangeBoundBytes {
            message: counted,
            bytes: ByteaValue::Null,
            error: OptionalSqlError::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message")),
        };
    };
    let length = receive_signed(&counted, 4);
    let narrow_remaining = (counted.bytes.len() - counted.cursor) as i32;
    if length < 0i64 || length > (narrow_remaining as i64) {
        return RangeBoundBytes {
            message: counted,
            bytes: ByteaValue::Null,
            error: OptionalSqlError::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message")),
        };
    };
    let start = counted.cursor;
    let narrow_length = length as i32;
    let taken = receive_take(counted, usize::try_from(narrow_length).unwrap_or(0));
    let mut bytes = String::new();
    let mut position = start;
    while position < taken.cursor {
        bytes = bytea_append_byte(bytes, taken.bytes[position] as i32);
        position += 1;
    }
    let mut received = ByteaValue::Value(bytes.clone());
    if partial {
        received = receive_partial(bytes);
    };
    RangeBoundBytes { message: taken, bytes: received, error: OptionalSqlError::None }
}

struct RangeBoundBytes {
    message: ReceiveMessage,
    bytes: ByteaValue,
    error: OptionalSqlError,
}

pub fn range_receive_start(input: ByteaValue) -> RangeReceivePlan {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return range_receive_stopped(-2, 0, OptionalSqlError::Error(error));
    };
    if input == ByteaValue::Null {
        return range_receive_stopped(0, 0, OptionalSqlError::None);
    };
    if let ByteaValue::Value(data) = input {
        let message = receive_take(receive_buffer(data.as_str()), 1);
        if message.failed {
            return range_receive_stopped(
                -2,
                0,
                OptionalSqlError::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "no data left in message")),
            );
        };
        let flags = (receive_unsigned(&message, 1) as i32) % 32;
        let mut lower = ByteaValue::Null;
        let mut current = message;
        if range_receive_has_bound(flags, false) {
            let read = range_receive_bound_bytes(current, true);
            let failure = read.error;
            if let OptionalSqlError::Error(error) = failure {
                return range_receive_stopped(-2, 0, OptionalSqlError::Error(error));
            };
            lower = read.bytes;
            current = read.message;
        };
        let mut upper = ByteaValue::Null;
        let mut cut = OptionalSqlError::None;
        if range_receive_has_bound(flags, true) {
            let read = range_receive_bound_bytes(current, true);
            cut = read.error;
            upper = read.bytes;
            current = read.message;
        };
        // pq_getmsgend, which range_recv calls on its own bytes, partial or not.
        let leftover = current.failed == false && current.cursor != current.bytes.len();
        return RangeReceivePlan {
            state: 1,
            flavor: 0,
            error: OptionalSqlError::None,
            flags: flags,
            lower: lower,
            upper: upper,
            cut: cut,
            leftover: leftover,
        };
    };
    range_receive_stopped(-1, flavor, OptionalSqlError::None)
}

// A bound's bytes, for the subtype's receive function, which leaves none of them checked as
// unread; NULL for a bound the range does not have.
pub fn range_receive_bound(plan: &RangeReceivePlan, upper: bool) -> ByteaValue {
    if upper {
        return plan.upper.clone();
    };
    plan.lower.clone()
}

// The received bound as the range is made with it: none for a bound the range does not have.
pub fn range_receive_present(plan: &RangeReceivePlan, upper: bool, element: ArrayElement) -> ArrayElement {
    if plan.state != 1 || range_receive_has_bound(plan.flags, upper) == false {
        return ArrayElement::Null;
    };
    element
}

// The inclusive flags as the range constructor spells them.
pub fn range_receive_flags(plan: &RangeReceivePlan) -> TextValue {
    let mut flags = String::new();
    if plan.flags % (2 * RANGE_RECEIVE_LB_INC) < RANGE_RECEIVE_LB_INC {
        flags.push('(');
    } else {
        flags.push('[');
    };
    if plan.flags % (2 * RANGE_RECEIVE_UB_INC) < RANGE_RECEIVE_UB_INC {
        flags.push(')');
    } else {
        flags.push(']');
    };
    TextValue::Value(flags)
}

// The range the server makes: the first failure in its order, else the empty range for the
// empty flag and the range made from the bounds otherwise, with make_range's own errors.
pub fn range_receive_finish(
    plan: RangeReceivePlan,
    lower: ArrayElement,
    upper: ArrayElement,
    empty: RangeValue,
    made: RangeValue,
) -> RangeValue {
    if plan.state == 0 {
        return RangeValue::Null;
    };
    if plan.state == -2 {
        let pending_error = plan.error;
        if let OptionalSqlError::Error(error) = pending_error {
            return RangeValue::Error(error);
        };
        return range_unresolved(plan.flavor);
    };
    if plan.state == -1 {
        return range_unresolved(plan.flavor);
    };
    if range_receive_has_bound(plan.flags, false) {
        if let ArrayElement::Error(error) = lower {
            return RangeValue::Error(error);
        };
        if let ArrayElement::Unknown = lower {
            return range_unresolved(1);
        };
        if let ArrayElement::Unimplemented = lower {
            return range_unresolved(2);
        };
    };
    let pending_cut = plan.cut;
    if let OptionalSqlError::Error(error) = pending_cut {
        return RangeValue::Error(error);
    };
    if range_receive_has_bound(plan.flags, true) {
        if let ArrayElement::Error(error) = upper {
            return RangeValue::Error(error);
        };
        if let ArrayElement::Unknown = upper {
            return range_unresolved(1);
        };
        if let ArrayElement::Unimplemented = upper {
            return range_unresolved(2);
        };
    };
    if plan.leftover {
        return RangeValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "invalid message format"));
    };
    if plan.flags % (2 * RANGE_RECEIVE_EMPTY) >= RANGE_RECEIVE_EMPTY {
        return empty;
    };
    made
}

// multirange_recv: the member count, which palloc_array must be able to hold as pointers, then
// each member's length and bytes, which the server receives as a range before it reads the next.
pub fn multirange_receive_start(input: ByteaValue) -> ArrayReceivePlan {
    let flavor = receive_flavor(input.clone());
    if let ByteaValue::Error(error) = input {
        return array_receive_failed(-2, error);
    };
    if input == ByteaValue::Null {
        return array_receive_stopped(0, 0);
    };
    if let ByteaValue::Value(data) = input {
        let counted = receive_take(receive_buffer(data.as_str()), 4);
        if counted.failed {
            return array_receive_failed(-2, make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "insufficient data left in message"));
        };
        let count = receive_signed(&counted, 4);
        // palloc_mul(sizeof(RangeType *), count): a negative count wraps past any size_t, and a
        // product past MaxAllocSize fails palloc. The pointer is eight bytes wide or four, as the
        // platform has it, so between the two products the platform decides.
        if count < 0i64 {
            let wrapped = integer_base_text(make_int8_value(count), true, 10i64);
            let mut text = "invalid memory allocation request size 8 * ".to_owned();
            if let TextValue::Value(digits) = wrapped {
                text.push_str(digits.as_str());
            };
            return array_receive_failed(-2, make_sql_error_owned(MULTIRANGE_RECEIVE_PROGRAM_LIMIT, text));
        };
        if count * 4i64 > RECEIVE_MAX_ALLOC_SIZE {
            return array_receive_failed(-2, sql_error_palloc(RECEIVE_INTERNAL_ERROR, count * 8i64));
        };
        if count * 8i64 > RECEIVE_MAX_ALLOC_SIZE {
            return array_receive_stopped(-1, 1);
        };
        let mut cells: Vec<ByteaValue> = Vec::new();
        let dimensions: Vec<ArrayDimension> = Vec::new();
        let mut current = counted;
        let mut read: i64 = 0i64;
        while read < count {
            let member = range_receive_bound_bytes(current, false);
            let failure = member.error;
            if let OptionalSqlError::Error(error) = failure {
                return array_receive_cut(cells, dimensions, error);
            };
            cells.push(member.bytes);
            current = member.message;
            read = read + 1i64;
        }
        // pq_getmsgend, which multirange_recv calls on its own bytes, partial or not.
        let leftover = current.cursor != current.bytes.len();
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

// The members the multirange is made from, as the array its constructor takes: the first member
// that failed, in order, then a failure reading past the last member, then bytes left unread.
pub fn multirange_receive_finish(plan: ArrayReceivePlan, members: Vec<ArrayElement>, range_type: &str) -> ArrayValue {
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
    while index < members.len() && index < plan.cells.len() {
        let member = members[index].clone();
        if let ArrayElement::Error(error) = member {
            return ArrayValue::Error(error);
        };
        if let ArrayElement::Unknown = member {
            return array_unresolved(1);
        };
        if let ArrayElement::Unimplemented = member {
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
        return ArrayValue::Error(make_sql_error_message(RECEIVE_PROTOCOL_VIOLATION, "invalid message format"));
    };
    let mut builder = make_array_arguments(range_type, 42);
    index = 0;
    while index < members.len() {
        builder = append_array_argument(builder, members[index].clone());
        index += 1;
    }
    finish_array_constructor(builder)
}

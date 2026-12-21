// The rows a sorted subquery holds until its scan ends, each a run of cells, and a stable merge
// sort over them, stepped so the caller computes each comparison from the cells it names. A
// second pass compares each row with the one before it in the sorted order, marking the rows
// that tie with it and how many leading keys the two share.

// A state of 0 is collecting rows, 1 sorting, 4 sorted; -2 a comparison failed, 3 one waited on
// database state and 5 one was not computed.
#[derive(Clone)]
#[doc(hidden)]
pub struct RowSortPayload {
    pub cells: Vec<ArrayElement>,
    pub order: Vec<usize>,
    pub buffer: Vec<usize>,
    pub ties: Vec<usize>,
    pub levels: Vec<usize>,
    pub rows: i32,
    pub width: i32,
    pub run: i32,
    pub segment: i32,
    pub left: i32,
    pub right: i32,
    pub output: i32,
    pub phase: i32,
    pub tie: i32,
    pub state: i32,
    pub error: OptionalSqlError,
}

#[doc(hidden)]
pub fn row_buffer_start(width: i32) -> RowSortPayload {
    let cells: Vec<ArrayElement> = Vec::new();
    let order: Vec<usize> = Vec::new();
    let buffer: Vec<usize> = Vec::new();
    let ties: Vec<usize> = Vec::new();
    let levels: Vec<usize> = Vec::new();
    RowSortPayload {
        cells: cells,
        order: order,
        buffer: buffer,
        ties: ties,
        levels: levels,
        rows: 0,
        width: width,
        run: 1,
        segment: 0,
        left: 0,
        right: 0,
        output: 0,
        phase: 1,
        tie: 1,
        state: 0,
        error: OptionalSqlError::None,
    }
}

#[doc(hidden)]
pub fn row_buffer_push(input: RowSortPayload, cell: ArrayElement) -> RowSortPayload {
    let mut cells = input.cells;
    cells.push(cell);
    RowSortPayload {
        cells: cells,
        order: input.order,
        buffer: input.buffer,
        ties: input.ties,
        levels: input.levels,
        rows: input.rows,
        width: input.width,
        run: input.run,
        segment: input.segment,
        left: input.left,
        right: input.right,
        output: input.output,
        phase: input.phase,
        tie: input.tie,
        state: input.state,
        error: input.error,
    }
}

// The rows read so far, in the order they were read, ready to sort; fewer than two are sorted.
#[doc(hidden)]
pub fn row_sort_begin(input: RowSortPayload) -> RowSortPayload {
    let mut rows: i32 = 0;
    if input.width > 0 {
        rows = (input.cells.len() as i32) / input.width;
    };
    let mut order: Vec<usize> = Vec::new();
    let mut buffer: Vec<usize> = Vec::new();
    let mut ties: Vec<usize> = Vec::new();
    let mut levels: Vec<usize> = Vec::new();
    let mut index: i32 = 0;
    while index < rows {
        let position = usize::try_from(index).unwrap_or(0);
        order.push(position);
        buffer.push(position);
        ties.push(0);
        levels.push(0);
        index = index + 1;
    }
    let mut state: i32 = 1;
    if rows < 2 {
        state = 4;
    };
    RowSortPayload {
        cells: input.cells,
        order: order,
        buffer: buffer,
        ties: ties,
        levels: levels,
        rows: rows,
        width: input.width,
        run: 1,
        segment: 0,
        left: 0,
        right: 1,
        output: 0,
        phase: 1,
        tie: 1,
        state: state,
        error: input.error,
    }
}

#[doc(hidden)]
pub fn row_sort_continues(input: &RowSortPayload) -> bool {
    input.state == 1
}

fn row_sort_middle(input: &RowSortPayload) -> i32 {
    let value = (input.segment as i64) + (input.run as i64);
    if value > (input.rows as i64) {
        return input.rows;
    };
    value as i32
}

fn row_sort_end(input: &RowSortPayload) -> i32 {
    let value = (input.segment as i64) + 2i64 * (input.run as i64);
    if value > (input.rows as i64) {
        return input.rows;
    };
    value as i32
}

// Whether this step compares two rows: the merge takes from both runs while each has rows left,
// and the second pass compares every row after the first with the row before it.
#[doc(hidden)]
pub fn row_sort_needs_pair(input: &RowSortPayload) -> bool {
    if input.state != 1 {
        return false;
    };
    if input.phase == 2 {
        return input.tie < input.rows;
    };
    input.left < row_sort_middle(input) && input.right < row_sort_end(input)
}

// A cell of the left or the right row this step compares.
#[doc(hidden)]
pub fn row_sort_cell(input: &RowSortPayload, column: i32, right: bool) -> ArrayElement {
    let mut row = input.left;
    if right {
        row = input.right;
    };
    if input.phase == 2 {
        row = input.tie - 1;
        if right {
            row = input.tie;
        };
    };
    let row_index = usize::try_from(row).unwrap_or(input.order.len());
    if row_index >= input.order.len() || column < 0 || column >= input.width {
        return ArrayElement::Unimplemented;
    };
    let offset = (input.order[row_index] as i32) * input.width + column;
    let position = usize::try_from(offset).unwrap_or(input.cells.len());
    if position >= input.cells.len() {
        return ArrayElement::Unimplemented;
    };
    input.cells[position].clone()
}

// How two keys order when either is NULL, placed after every value unless NULLs come first;
// NULL when both are values, whose order the key's comparison gives.
#[doc(hidden)]
pub fn row_sort_null_pair(left: ArrayElement, right: ArrayElement, nulls_first: bool) -> Int4Value {
    let compared = array_comparison_pair(left, right, false);
    if nulls_first {
        if let Int4Value::Value(value) = compared {
            return Int4Value::Value(0 - value);
        };
    };
    compared
}

// A descending key's comparison of two values, which reverses the ascending one.
#[doc(hidden)]
pub fn row_sort_reverse(input: Int4Value) -> Int4Value {
    if let Int4Value::Value(value) = input {
        if value > 0 {
            return Int4Value::Value(-1);
        };
        if value < 0 {
            return Int4Value::Value(1);
        };
    };
    input
}

// Whether a key's comparison leaves the rows equal, so the next key decides.
#[doc(hidden)]
pub fn row_sort_equal(input: Int4Value) -> bool {
    input == Int4Value::Value(0)
}

// One step, given the comparison of the pair it names and how many leading keys compared equal.
#[doc(hidden)]
pub fn row_sort_step(input: RowSortPayload, compared: Int4Value, level: Int4Value) -> RowSortPayload {
    let middle = row_sort_middle(&input);
    let end = row_sort_end(&input);
    let required = row_sort_needs_pair(&input);
    let mut state = input.state;
    let mut error = input.error;
    let mut run = input.run;
    let mut segment = input.segment;
    let mut left = input.left;
    let mut right = input.right;
    let mut output = input.output;
    let mut phase = input.phase;
    let mut tie = input.tie;
    let order = input.order;
    let mut buffer = input.buffer;
    let mut ties = input.ties;
    let mut levels = input.levels;
    if state == 1 {
        let mut comparison: i32 = 0;
        if required {
            if compared == Int4Value::Unknown {
                state = 3;
            };
            if compared == Int4Value::Unimplemented || compared == Int4Value::Null {
                state = 5;
            };
            if let Int4Value::Value(value) = compared {
                comparison = value;
            };
            if let Int4Value::Error(failed) = compared {
                state = -2;
                error = OptionalSqlError::Error(failed);
            };
        };
        if state == 1 {
            if phase == 2 {
                let position = usize::try_from(tie).unwrap_or(ties.len());
                if comparison == 0 {
                    ties[position] = 1;
                };
                if let Int4Value::Value(shared) = level {
                    levels[position] = usize::try_from(shared).unwrap_or(0);
                };
                tie = tie + 1;
                if tie >= input.rows {
                    state = 4;
                };
            } else {
                // The left run's row goes first unless the right one orders strictly before it,
                // which keeps rows that tie in the order they were read.
                let mut chosen = left;
                if left >= middle || (right < end && comparison > 0) {
                    chosen = right;
                    right = right + 1;
                } else {
                    left = left + 1;
                };
                let destination = usize::try_from(output).unwrap_or(buffer.len());
                let origin = usize::try_from(chosen).unwrap_or(order.len());
                buffer[destination] = order[origin];
                output = output + 1;
                if output >= end {
                    segment = end;
                    left = segment;
                    let next = (segment as i64) + (run as i64);
                    right = input.rows;
                    if next < (input.rows as i64) {
                        right = next as i32;
                    };
                    if segment >= input.rows {
                        let next_run = 2i64 * (run as i64);
                        run = input.rows;
                        if next_run < (input.rows as i64) {
                            run = next_run as i32;
                        };
                        segment = 0;
                        left = 0;
                        right = run;
                        output = 0;
                        if run >= input.rows {
                            phase = 2;
                        };
                        return RowSortPayload {
                            cells: input.cells,
                            order: buffer,
                            buffer: order,
                            ties: ties,
                            levels: levels,
                            rows: input.rows,
                            width: input.width,
                            run: run,
                            segment: segment,
                            left: left,
                            right: right,
                            output: output,
                            phase: phase,
                            tie: tie,
                            state: state,
                            error: error,
                        };
                    };
                };
            };
        };
    };
    RowSortPayload {
        cells: input.cells,
        order: order,
        buffer: buffer,
        ties: ties,
        levels: levels,
        rows: input.rows,
        width: input.width,
        run: run,
        segment: segment,
        left: left,
        right: right,
        output: output,
        phase: phase,
        tie: tie,
        state: state,
        error: error,
    }
}

// How the sort ended: zero once sorted, or the failure or the undecided comparison that ended it.
#[doc(hidden)]
pub fn row_sort_status(input: &RowSortPayload) -> Int4Value {
    if input.state == -2 {
        let pending_error = input.error.clone();
        if let OptionalSqlError::Error(error) = pending_error {
            return Int4Value::Error(error);
        };
        return Int4Value::Unimplemented;
    };
    if input.state == 3 {
        return Int4Value::Unknown;
    };
    if input.state == 5 {
        return Int4Value::Unimplemented;
    };
    Int4Value::Value(0)
}

// Whether the sorted rows have another to fetch while the scan goes on.
#[doc(hidden)]
pub fn row_sorted_more(running: CheckOutcome, position: Int4Value, input: &RowSortPayload) -> bool {
    if running != CheckOutcome::True || input.state != 4 {
        return false;
    };
    if let Int4Value::Value(index) = position {
        return index >= 0 && index < input.rows;
    };
    false
}

// A cell of the row at this position in the sorted order.
#[doc(hidden)]
pub fn row_sorted_cell(input: &RowSortPayload, position: Int4Value, column: i32) -> ArrayElement {
    if let Int4Value::Value(index) = position {
        let row_index = usize::try_from(index).unwrap_or(input.order.len());
        if row_index < input.order.len() && column >= 0 && column < input.width {
            let offset = (input.order[row_index] as i32) * input.width + column;
            let cell = usize::try_from(offset).unwrap_or(input.cells.len());
            if cell < input.cells.len() {
                return input.cells[cell].clone();
            };
        };
    };
    ArrayElement::Unimplemented
}

// Whether the row at this position ties with the one before it.
#[doc(hidden)]
pub fn row_sorted_tie(input: &RowSortPayload, position: Int4Value) -> bool {
    if let Int4Value::Value(index) = position {
        let row_index = usize::try_from(index).unwrap_or(input.ties.len());
        if row_index < input.ties.len() {
            return input.ties[row_index] == 1;
        };
    };
    false
}

// Whether two rows that tie differ in one of their first cells, so a sort that orders ties
// otherwise yields those cells in another order.
#[doc(hidden)]
pub fn row_sort_ambiguous(input: &RowSortPayload, columns: i32) -> bool {
    let mut index: i32 = 1;
    while index < input.rows {
        let row_index = usize::try_from(index).unwrap_or(0);
        let before = usize::try_from(index - 1).unwrap_or(0);
        if input.ties[row_index] == 1 {
            let mut column: i32 = 0;
            while column < columns {
                let previous = (input.order[before] as i32) * input.width + column;
                let current = (input.order[row_index] as i32) * input.width + column;
                let first = usize::try_from(previous).unwrap_or(0);
                let second = usize::try_from(current).unwrap_or(0);
                if array_sort_same_element(input.cells[first].clone(), input.cells[second].clone()) == false {
                    return true;
                };
                column = column + 1;
            }
        };
        index = index + 1;
    }
    false
}

// Whether two rows that differ share the leading keys ORDER BY wrote, so a sort that orders them
// otherwise yields them in another order; with no keys written, whether two rows differ at all.
#[doc(hidden)]
pub fn row_sort_order_open(input: &RowSortPayload, written: i32) -> bool {
    let mut index: i32 = 1;
    while index < input.rows {
        let row_index = usize::try_from(index).unwrap_or(0);
        let shared = input.levels[row_index] as i32;
        if input.ties[row_index] == 0 && shared >= written {
            return true;
        };
        index = index + 1;
    }
    false
}

// Whether the row at this position shares its first `on` keys with the one before it.
#[doc(hidden)]
pub fn row_sorted_repeats(input: &RowSortPayload, position: Int4Value, on: i32) -> bool {
    if let Int4Value::Value(index) = position {
        let row_index = usize::try_from(index).unwrap_or(input.levels.len());
        if index > 0 && row_index < input.levels.len() {
            return (input.levels[row_index] as i32) >= on;
        };
    };
    false
}

// Whether two rows hold the same first cells, one at a position in each buffer's sorted order.
fn row_sort_same_rows(first: &RowSortPayload, first_position: i32, second: &RowSortPayload, second_position: i32, columns: i32) -> bool {
    let first_row = usize::try_from(first_position).unwrap_or(first.order.len());
    let second_row = usize::try_from(second_position).unwrap_or(second.order.len());
    if first_row >= first.order.len() || second_row >= second.order.len() {
        return false;
    };
    let mut column: i32 = 0;
    while column < columns {
        let left = (first.order[first_row] as i32) * first.width + column;
        let right = (second.order[second_row] as i32) * second.width + column;
        let left_cell = usize::try_from(left).unwrap_or(0);
        let right_cell = usize::try_from(right).unwrap_or(0);
        if array_sort_same_element(first.cells[left_cell].clone(), second.cells[right_cell].clone()) == false {
            return false;
        };
        column = column + 1;
    }
    true
}

// Whether a row DISTINCT ON keeps, the first of the rows sharing its first `on` keys, ties on
// every key with a row that differs in one of its first cells, so a sort that orders ties
// otherwise keeps that row instead.
#[doc(hidden)]
pub fn row_sort_kept_ambiguous(input: &RowSortPayload, columns: i32, on: i32) -> bool {
    let mut index: i32 = 0;
    while index < input.rows {
        let row_index = usize::try_from(index).unwrap_or(0);
        if index == 0 || (input.levels[row_index] as i32) < on {
            let mut next = index + 1;
            while next < input.rows && input.ties[usize::try_from(next).unwrap_or(0)] == 1 {
                if row_sort_same_rows(input, index, input, next, columns) == false {
                    return true;
                };
                next = next + 1;
            }
        };
        index = index + 1;
    }
    false
}

// Whether the buffer holds no row.
#[doc(hidden)]
pub fn row_buffer_empty(input: &RowSortPayload) -> bool {
    input.cells.len() == 0
}

// An INTERSECT or EXCEPT merging the groups of its two arms' sorted rows, as nodeSetOp.c's
// sorted strategy does, and the rows it yields: each the position of a row of the first arm in
// its sorted order, once per copy. Each group it yields from keeps where its rows start in the
// first arm, and one past where they start in the second, 0 for none. The command is 0 INTERSECT, 1 INTERSECT ALL, 2 EXCEPT
// and 3 EXCEPT ALL. A state of 1 is merging, 4 merged; -2 a comparison failed, 3 one waited on
// database state and 5 one was not computed.
#[derive(Clone)]
#[doc(hidden)]
pub struct SetOpPayload {
    pub emitted: Vec<usize>,
    pub groups: Vec<usize>,
    pub matches: Vec<usize>,
    pub command: i32,
    pub left: i32,
    pub right: i32,
    pub state: i32,
    pub error: OptionalSqlError,
}

#[doc(hidden)]
pub fn set_operation_start(command: i32, left: &RowSortPayload) -> SetOpPayload {
    let emitted: Vec<usize> = Vec::new();
    let groups: Vec<usize> = Vec::new();
    let matches: Vec<usize> = Vec::new();
    let mut state: i32 = 1;
    if left.rows == 0 {
        state = 4;
    };
    SetOpPayload {
        emitted: emitted,
        groups: groups,
        matches: matches,
        command: command,
        left: 0,
        right: 0,
        state: state,
        error: OptionalSqlError::None,
    }
}

#[doc(hidden)]
pub fn set_operation_continues(input: &SetOpPayload) -> bool {
    input.state == 1
}

// How many sorted rows from this position on tie with the row there.
fn set_operation_group(input: &RowSortPayload, start: i32) -> i32 {
    let mut end = start + 1;
    while end < input.rows && input.ties[usize::try_from(end).unwrap_or(0)] == 1 {
        end = end + 1;
    }
    end - start
}

// Whether this step compares the first rows of the two arms' current groups, which it does
// while the second arm has a group left.
#[doc(hidden)]
pub fn set_operation_needs_pair(input: &SetOpPayload, right: &RowSortPayload) -> bool {
    input.state == 1 && input.right < right.rows
}

#[doc(hidden)]
pub fn set_operation_left(input: &SetOpPayload) -> Int4Value {
    Int4Value::Value(input.left)
}

#[doc(hidden)]
pub fn set_operation_right(input: &SetOpPayload) -> Int4Value {
    Int4Value::Value(input.right)
}

// One step, given how the current groups' first rows compare: the first arm's group goes first
// with no match, the two groups match, or the second's goes first and is passed over. A group of
// the first arm yields as many copies as set_output_count gives.
#[doc(hidden)]
pub fn set_operation_step(input: SetOpPayload, left: &RowSortPayload, right: &RowSortPayload, compared: Int4Value) -> SetOpPayload {
    let mut emitted = input.emitted;
    let mut groups = input.groups;
    let mut matches = input.matches;
    let mut state = input.state;
    let mut error = input.error;
    let mut left_start = input.left;
    let mut right_start = input.right;
    if state == 1 {
        let mut comparison: i32 = -1;
        if right_start < right.rows {
            comparison = 0;
            if compared == Int4Value::Unknown {
                state = 3;
            };
            if compared == Int4Value::Unimplemented || compared == Int4Value::Null {
                state = 5;
            };
            if let Int4Value::Value(value) = compared {
                comparison = value;
            };
            if let Int4Value::Error(failed) = compared {
                state = -2;
                error = OptionalSqlError::Error(failed);
            };
        };
        if state == 1 {
            if comparison > 0 {
                right_start = right_start + set_operation_group(right, right_start);
            } else {
                let left_count = set_operation_group(left, left_start);
                let mut right_count: i32 = 0;
                let mut matched: i32 = -1;
                if comparison == 0 {
                    right_count = set_operation_group(right, right_start);
                    matched = right_start;
                    right_start = right_start + right_count;
                };
                let mut output: i32 = 0;
                if input.command == 0 && left_count > 0 && right_count > 0 {
                    output = 1;
                };
                if input.command == 1 {
                    output = left_count;
                    if right_count < left_count {
                        output = right_count;
                    };
                };
                if input.command == 2 && left_count > 0 && right_count == 0 {
                    output = 1;
                };
                if input.command == 3 && left_count > right_count {
                    output = left_count - right_count;
                };
                if output > 0 {
                    groups.push(usize::try_from(left_start).unwrap_or(0));
                    matches.push(usize::try_from(matched + 1).unwrap_or(0));
                };
                let mut copy: i32 = 0;
                while copy < output {
                    emitted.push(usize::try_from(left_start).unwrap_or(0));
                    copy = copy + 1;
                }
                left_start = left_start + left_count;
                if left_start >= left.rows {
                    state = 4;
                };
            };
        };
    };
    SetOpPayload {
        emitted: emitted,
        groups: groups,
        matches: matches,
        command: input.command,
        left: left_start,
        right: right_start,
        state: state,
        error: error,
    }
}

// How the merge ended: zero once merged, or the failure or the undecided comparison that ended it.
#[doc(hidden)]
pub fn set_operation_status(input: &SetOpPayload) -> Int4Value {
    if input.state == -2 {
        let pending_error = input.error.clone();
        if let OptionalSqlError::Error(error) = pending_error {
            return Int4Value::Error(error);
        };
        return Int4Value::Unimplemented;
    };
    if input.state == 3 {
        return Int4Value::Unknown;
    };
    if input.state == 5 {
        return Int4Value::Unimplemented;
    };
    Int4Value::Value(0)
}

// Whether the merged rows have another to yield while the scan goes on.
#[doc(hidden)]
pub fn set_operation_more(running: CheckOutcome, position: Int4Value, input: &SetOpPayload) -> bool {
    if running != CheckOutcome::True || input.state != 4 {
        return false;
    };
    if let Int4Value::Value(index) = position {
        return index >= 0 && index < (input.emitted.len() as i32);
    };
    false
}

// The sorted position, in the first arm, of the row yielded at this position.
#[doc(hidden)]
pub fn set_operation_row(input: &SetOpPayload, position: Int4Value) -> Int4Value {
    if let Int4Value::Value(index) = position {
        let row_index = usize::try_from(index).unwrap_or(input.emitted.len());
        if row_index < input.emitted.len() {
            return Int4Value::Value(input.emitted[row_index] as i32);
        };
    };
    Int4Value::Unimplemented
}

// Whether a group yielded holds a row that differs from the one it keeps, in its first arm's
// rows or, where `both`, in the matching rows of the second arm, so a plan that keeps another
// of them yields that row instead.
#[doc(hidden)]
pub fn set_operation_ambiguous(input: &SetOpPayload, left: &RowSortPayload, right: &RowSortPayload, both: bool) -> bool {
    let mut group: i32 = 0;
    while group < (input.groups.len() as i32) {
        let group_index = usize::try_from(group).unwrap_or(0);
        let start = input.groups[group_index] as i32;
        let count = set_operation_group(left, start);
        let mut index: i32 = 1;
        while index < count {
            if row_sort_same_rows(left, start, left, start + index, left.width) == false {
                return true;
            };
            index = index + 1;
        }
        let matched = (input.matches[group_index] as i32) - 1;
        if both && matched >= 0 {
            let others = set_operation_group(right, matched);
            let mut other: i32 = 0;
            while other < others {
                if row_sort_same_rows(left, start, right, matched + other, left.width) == false {
                    return true;
                };
                other = other + 1;
            }
        };
        group = group + 1;
    }
    false
}

// Whether the operation yields groups a hash would yield in another order.
#[doc(hidden)]
pub fn set_operation_order_open(input: &SetOpPayload) -> bool {
    input.groups.len() > 1
}

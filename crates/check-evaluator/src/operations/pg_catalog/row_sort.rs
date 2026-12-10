// The rows a sorted subquery holds until its scan ends, each a run of cells, and a stable merge
// sort over them, stepped so the caller computes each comparison from the cells it names. A
// second pass compares each row with the one before it in the sorted order, marking the rows
// that tie with it and how many leading keys the two share.

// A state of 0 is collecting rows, 1 sorting, 4 sorted; -2 a comparison failed, 3 one waited on
// database state and 5 one was not computed.
#[derive(Clone)]
pub(crate) struct RowSortPayload {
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

pub(crate) fn row_buffer_start(width: i32) -> RowSortPayload {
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

pub(crate) fn row_buffer_push(input: RowSortPayload, cell: ArrayElement) -> RowSortPayload {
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
pub(crate) fn row_sort_begin(input: RowSortPayload) -> RowSortPayload {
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

pub(crate) fn row_sort_continues(input: &RowSortPayload) -> bool {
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
pub(crate) fn row_sort_needs_pair(input: &RowSortPayload) -> bool {
    if input.state != 1 {
        return false;
    };
    if input.phase == 2 {
        return input.tie < input.rows;
    };
    input.left < row_sort_middle(input) && input.right < row_sort_end(input)
}

// A cell of the left or the right row this step compares.
pub(crate) fn row_sort_cell(input: &RowSortPayload, column: i32, right: bool) -> ArrayElement {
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
pub(crate) fn row_sort_null_pair(left: ArrayElement, right: ArrayElement, nulls_first: bool) -> Int4Value {
    let compared = array_comparison_pair(left, right, false);
    if nulls_first {
        if let Int4Value::Value(value) = compared {
            return Int4Value::Value(0 - value);
        };
    };
    compared
}

// A descending key's comparison of two values, which reverses the ascending one.
pub(crate) fn row_sort_reverse(input: Int4Value) -> Int4Value {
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
pub(crate) fn row_sort_equal(input: Int4Value) -> bool {
    input == Int4Value::Value(0)
}

// One step, given the comparison of the pair it names and how many leading keys compared equal.
pub(crate) fn row_sort_step(input: RowSortPayload, compared: Int4Value, level: Int4Value) -> RowSortPayload {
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
pub(crate) fn row_sort_status(input: &RowSortPayload) -> Int4Value {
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
pub(crate) fn row_sorted_more(running: CheckOutcome, position: Int4Value, input: &RowSortPayload) -> bool {
    if running != CheckOutcome::True || input.state != 4 {
        return false;
    };
    if let Int4Value::Value(index) = position {
        return index >= 0 && index < input.rows;
    };
    false
}

// A cell of the row at this position in the sorted order.
pub(crate) fn row_sorted_cell(input: &RowSortPayload, position: Int4Value, column: i32) -> ArrayElement {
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
pub(crate) fn row_sorted_tie(input: &RowSortPayload, position: Int4Value) -> bool {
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
pub(crate) fn row_sort_ambiguous(input: &RowSortPayload, columns: i32) -> bool {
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
pub(crate) fn row_sort_order_open(input: &RowSortPayload, written: i32) -> bool {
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

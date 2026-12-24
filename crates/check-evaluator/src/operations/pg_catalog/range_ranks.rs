// The rules of a range and a multirange over the order of their bounds alone. Each bound is given as
// its place among the bounds compared: those of equal values have one place, and places order as the
// values do. The caller orders the values, so these rules are those of every subtype.

const RANGE_UNBOUNDED_UPPER: i32 = 2147483647;

// The flags of a range's bounds: 1 for an inclusive lower one, 2 for an inclusive upper one.
pub fn range_bound_flags(flags: &str) -> Int4Value {
    if flags == "[]" {
        return make_int4_value(3);
    };
    if flags == "[)" {
        return make_int4_value(1);
    };
    if flags == "(]" {
        return make_int4_value(2);
    };
    if flags == "()" {
        return make_int4_value(0);
    };
    Int4Value::Error(make_sql_error_message(
        RANGE_CONSTRUCTOR_FLAGS_ERROR,
        "invalid range bound flags",
    ))
}

// Whether two present bounds, which `order` compares, hold no value between them.
pub fn range_bounds_empty(order: i32, lower_inclusive: bool, upper_inclusive: bool) -> BoolValue {
    if order > 0 {
        return BoolValue::Error(make_sql_error_message(
            RANGE_CONSTRUCTOR_DATA_ERROR,
            "range lower bound must be less than or equal to range upper bound",
        ));
    };
    BoolValue::Value(order == 0 && (lower_inclusive == false || upper_inclusive == false))
}

// The value after a bound's, which the canonical functions of int4range, int8range and daterange
// put in place of an exclusive lower bound and an inclusive upper one. An infinite date has none,
// which is NULL, and stays as it is written.
pub fn range_next_bound(input: ArrayElement) -> ArrayElement {
    if let ArrayElement::Int4(bound) = input {
        if bound == 2147483647 {
            return ArrayElement::Error(make_sql_error_message(
                RANGE_CONSTRUCTOR_INTEGER_OVERFLOW,
                "integer out of range",
            ));
        };
        return ArrayElement::Int4(bound + 1);
    };
    if let ArrayElement::Int8(bound) = input {
        if bound == 9223372036854775807i64 {
            return ArrayElement::Error(make_sql_error_message(
                RANGE_CONSTRUCTOR_INTEGER_OVERFLOW,
                "bigint out of range",
            ));
        };
        return ArrayElement::Int8(bound + 1i64);
    };
    if let ArrayElement::Date(bound) = input {
        if bound == -2147483647 - 1 || bound == 2147483647 {
            return ArrayElement::Null;
        };
        if bound >= 2145031948 {
            return ArrayElement::Error(make_sql_error_message(
                RANGE_CONSTRUCTOR_DATE_OVERFLOW,
                "date out of range",
            ));
        };
        return ArrayElement::Date(bound + 1);
    };
    ArrayElement::Null
}

// The rank of a lower bound among the ends of ranges, from its value's place, counted from 0. An
// exclusive one is after an inclusive one of the same value, and an unbounded one before every other.
pub fn range_lower_rank(place: i32, inclusive: bool) -> i32 {
    if inclusive {
        return 2 * place + 1;
    };
    2 * place + 2
}

pub fn range_unbounded_lower_rank() -> i32 {
    0
}

// The rank of an upper bound. An inclusive one is after an exclusive one of the same value, and an
// unbounded one after every other. The rank of an upper bound is a lower one's where the two touch,
// and above it where the ranges they end and begin overlap.
pub fn range_upper_rank(place: i32, inclusive: bool) -> i32 {
    if inclusive {
        return 2 * place + 2;
    };
    2 * place + 1
}

pub fn range_unbounded_upper_rank() -> i32 {
    RANGE_UNBOUNDED_UPPER
}

// The rank of both ends of the empty range, which is before every other range.
pub fn range_empty_rank() -> i32 {
    -1
}

// The order of two ranges, by the ranks of their ends.
pub fn range_rank_order(left_lower: i32, left_upper: i32, right_lower: i32, right_upper: i32) -> i32 {
    if left_lower < right_lower {
        return -1;
    };
    if left_lower > right_lower {
        return 1;
    };
    if left_upper < right_upper {
        return -1;
    };
    if left_upper > right_upper {
        return 1;
    };
    0
}

// The ranks of a range's two ends.
#[derive(Clone)]
pub struct RangeEnds {
    pub lower: i32,
    pub upper: i32,
}

// The ends of ranges, in the order given.
pub struct RangeEndsList {
    pub ranges: Vec<RangeEnds>,
}

// The order of two multiranges, by the ranks of the ends of each one's ranges in turn.
pub fn multirange_ranks_order(
    left: &RangeEndsList,
    right: &RangeEndsList,
) -> i32 {
    let mut index: usize = 0;
    while index < left.ranges.len() && index < right.ranges.len() {
        let order = range_rank_order(
            left.ranges[index].lower,
            left.ranges[index].upper,
            right.ranges[index].lower,
            right.ranges[index].upper,
        );
        if order != 0 {
            return order;
        };
        index += 1;
    }
    if left.ranges.len() < right.ranges.len() {
        return -1;
    };
    if left.ranges.len() > right.ranges.len() {
        return 1;
    };
    0
}

fn multirange_rank_order(ends: &RangeEndsList, left: usize, right: usize) -> i32 {
    range_rank_order(ends.ranges[left].lower, ends.ranges[left].upper, ends.ranges[right].lower, ends.ranges[right].upper)
}

fn multirange_rank_median(
    ends: &RangeEndsList,
    a: usize,
    b: usize,
    c: usize,
) -> usize {
    let ab = multirange_rank_order(ends, a, b);
    let bc = multirange_rank_order(ends, b, c);
    if ab < 0 && bc < 0 {
        return b;
    };
    if ab >= 0 && bc > 0 {
        return b;
    };
    let ac = multirange_rank_order(ends, a, c);
    if ac < 0 {
        if ab < 0 {
            return c;
        };
        return a;
    };
    if ab < 0 {
        return a;
    };
    c
}

// The places of ranges in the order PostgreSQL's qsort leaves them, which tells the two of equal ranges
// whose bounds are written unlike, such as 1.0 and 1.00.
fn multirange_rank_sorted(ends: &RangeEndsList) -> Vec<usize> {
    let mut order: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    while index < ends.ranges.len() {
        order.push(index);
        index += 1;
    }
    let mut starts: Vec<usize> = Vec::new();
    let mut lengths: Vec<usize> = Vec::new();
    starts.push(0);
    lengths.push(order.len());
    let mut tasks: usize = 1;
    while tasks > 0 {
        tasks = tasks - 1;
        let start = starts[tasks];
        let count = lengths[tasks];
        let end = start + count;
        let mut partition = count >= 7;
        if count < 7 {
            let mut next = start + 1;
            while next < end {
                let mut position = next;
                let mut shifting = true;
                while position > start && shifting {
                    let compared =
                        multirange_rank_order(ends, order[position - 1], order[position]);
                    if compared > 0 {
                        let saved = order[position];
                        order[position] = order[position - 1];
                        order[position - 1] = saved;
                        position = position - 1;
                    } else {
                        shifting = false;
                    };
                }
                next += 1;
            }
        };
        if partition {
            let mut next = start + 1;
            let mut presorted = true;
            while next < end && presorted {
                let compared = multirange_rank_order(ends, order[next - 1], order[next]);
                if compared > 0 {
                    presorted = false;
                };
                next += 1;
            }
            partition = presorted == false;
        };
        if partition {
            let half = (count as i32) / 2;
            let middle = start + usize::try_from(half).unwrap_or(0);
            let mut pivot = order[middle];
            if count > 7 {
                let mut low = order[start];
                let mut mid = pivot;
                let mut high = order[end - 1];
                if count > 40 {
                    let eighth = (count as i32) / 8;
                    let distance = usize::try_from(eighth).unwrap_or(0);
                    low = multirange_rank_median(
                        ends,
                        low,
                        order[start + distance],
                        order[start + distance + distance],
                    );
                    mid = multirange_rank_median(
                        ends,
                        order[middle - distance],
                        mid,
                        order[middle + distance],
                    );
                    high = multirange_rank_median(
                        ends,
                        order[end - 1 - (distance + distance)],
                        order[end - 1 - distance],
                        high,
                    );
                };
                pivot = multirange_rank_median(ends, low, mid, high);
            };
            let mut pivot_position = start;
            while order[pivot_position] != pivot {
                pivot_position += 1;
            }
            let saved = order[start];
            order[start] = pivot;
            order[pivot_position] = saved;
            let mut equal_low = start + 1;
            let mut scan_low = equal_low;
            let mut scan_high = end - 1;
            let mut equal_high = scan_high;
            let mut searching = true;
            while searching {
                let mut advance = true;
                while scan_low <= scan_high && advance {
                    let comparison = multirange_rank_order(ends, order[scan_low], pivot);
                    if comparison <= 0 {
                        if comparison == 0 {
                            let saved = order[equal_low];
                            order[equal_low] = order[scan_low];
                            order[scan_low] = saved;
                            equal_low += 1;
                        };
                        scan_low += 1;
                    } else {
                        advance = false;
                    };
                }
                advance = true;
                while scan_low <= scan_high && advance {
                    let comparison = multirange_rank_order(ends, order[scan_high], pivot);
                    if comparison >= 0 {
                        if comparison == 0 {
                            let saved = order[equal_high];
                            order[equal_high] = order[scan_high];
                            order[scan_high] = saved;
                            equal_high = equal_high - 1;
                        };
                        scan_high = scan_high - 1;
                    } else {
                        advance = false;
                    };
                }
                if scan_low > scan_high {
                    searching = false;
                } else {
                    let saved = order[scan_low];
                    order[scan_low] = order[scan_high];
                    order[scan_high] = saved;
                    scan_low += 1;
                    scan_high = scan_high - 1;
                };
            }
            let mut swap_count = equal_low - start;
            if swap_count > scan_low - equal_low {
                swap_count = scan_low - equal_low;
            };
            let mut swapped: usize = 0;
            while swapped < swap_count {
                let left = start + swapped;
                let right = scan_low - swap_count + swapped;
                let saved = order[left];
                order[left] = order[right];
                order[right] = saved;
                swapped += 1;
            }
            swap_count = equal_high - scan_high;
            if swap_count > end - equal_high - 1 {
                swap_count = end - equal_high - 1;
            };
            swapped = 0;
            while swapped < swap_count {
                let left = scan_low + swapped;
                let right = end - swap_count + swapped;
                let saved = order[left];
                order[left] = order[right];
                order[right] = saved;
                swapped += 1;
            }
            let left_count = scan_low - equal_low;
            let right_count = equal_high - scan_high;
            let mut large_start = start;
            let mut large_count = left_count;
            let mut small_start = end - right_count;
            let mut small_count = right_count;
            if left_count <= right_count {
                large_start = small_start;
                large_count = right_count;
                small_start = start;
                small_count = left_count;
            };
            if large_count > 1 {
                if tasks < starts.len() {
                    starts[tasks] = large_start;
                    lengths[tasks] = large_count;
                } else {
                    starts.push(large_start);
                    lengths.push(large_count);
                };
                tasks += 1;
            };
            if small_count > 1 {
                if tasks < starts.len() {
                    starts[tasks] = small_start;
                    lengths[tasks] = small_count;
                } else {
                    starts.push(small_start);
                    lengths.push(small_count);
                };
                tasks += 1;
            };
        };
    }
    order
}

// A range of a multirange: the ranges given whose lower and whose upper bound it has.
#[derive(Clone)]
pub struct MultirangeMember {
    pub lower: usize,
    pub upper: usize,
}

// The ranges of a multirange.
pub struct MultirangeMembers {
    pub ranges: Vec<MultirangeMember>,
}

// The ranges of the multirange of those given, by the ranks of their ends: sorted, without the empty
// ones, and with each that overlaps or touches the one before it joined to it.
pub fn multirange_rank_members(ends: &RangeEndsList) -> MultirangeMembers {
    let mut ranges: Vec<MultirangeMember> = Vec::new();
    let order = multirange_rank_sorted(ends);
    let mut index: usize = 0;
    let mut lower: usize = 0;
    let mut upper: usize = 0;
    let mut open = false;
    while index < order.len() {
        let current = order[index];
        if ends.ranges[current].lower >= 0 {
            if open && ends.ranges[upper].upper >= ends.ranges[current].lower {
                // Of two equal bounds the later range's stands.
                if ends.ranges[lower].lower == ends.ranges[current].lower {
                    lower = current;
                };
                if ends.ranges[upper].upper <= ends.ranges[current].upper {
                    upper = current;
                };
            } else {
                if open {
                    ranges.push(MultirangeMember { lower, upper });
                };
                lower = current;
                upper = current;
                open = true;
            };
        };
        index += 1;
    }
    if open {
        ranges.push(MultirangeMember { lower, upper });
    };
    MultirangeMembers { ranges }
}

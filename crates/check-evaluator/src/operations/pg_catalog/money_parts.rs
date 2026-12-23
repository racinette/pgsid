// The amount of a count of units given in decimal digits, a minus before a negative one, as a target
// whose integers are unbounded gives it. No server function takes a count, so one past 64 bits is
// refused as arithmetic that passes them is.
pub fn money_from_digits(digits: &str) -> MoneyValue {
    let refused = MoneyValue::Error(make_sql_error_message(
        SQLSTATE_NUMERIC_VALUE_OUT_OF_RANGE,
        "money out of range",
    ));
    let characters: Vec<char> = digits.chars().collect();
    let mut index: usize = 0;
    let mut negative = false;
    if characters.len() > 0 && characters[0] == '-' {
        negative = true;
        index = 1;
    };
    // The count is kept negative, whose range holds one more.
    let mut units: i64 = 0i64;
    while index < characters.len() {
        let digit = numeric_wire_decimal_digit(characters[index]) as i64;
        if units < -922337203685477580i64 || (units == -922337203685477580i64 && digit > 8i64) {
            return refused;
        };
        units = units * 10i64 - digit;
        index += 1;
    }
    if negative {
        return make_money_value(units);
    };
    if units == -9223372036854775808i64 {
        return refused;
    };
    make_money_value(0i64 - units)
}

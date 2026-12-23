// The binary form of a numeric beside its base-10000 digits: a sign word and a display scale word,
// and what numeric_recv refuses in each part of it.

const NUMERIC_WIRE_INVALID_REPRESENTATION: u32 = 3484947;
const NUMERIC_WIRE_NEGATIVE: i32 = 16384;
const NUMERIC_WIRE_NAN: i32 = 49152;
const NUMERIC_WIRE_PINF: i32 = 53248;
const NUMERIC_WIRE_NINF: i32 = 61440;

// The sign word numeric_send writes: NUMERIC_POS, NUMERIC_NEG, NUMERIC_NAN, NUMERIC_PINF or
// NUMERIC_NINF.
pub fn numeric_wire_sign(value: &NumericVar) -> i32 {
    if value.sign == NUMERIC_SIGN_NAN {
        return NUMERIC_WIRE_NAN;
    }
    if value.sign == NUMERIC_SIGN_PINF {
        return NUMERIC_WIRE_PINF;
    }
    if value.sign == NUMERIC_SIGN_NINF {
        return NUMERIC_WIRE_NINF;
    }
    if numeric_var_signum(value) < 0 {
        return NUMERIC_WIRE_NEGATIVE;
    }
    0
}

// The display scale word numeric_send writes, which for an infinity is a bit of its stored header.
pub fn numeric_wire_dscale(value: &NumericVar) -> i32 {
    if value.sign == NUMERIC_SIGN_PINF || value.sign == NUMERIC_SIGN_NINF {
        return 32;
    }
    if value.sign == NUMERIC_SIGN_NAN {
        return 0;
    }
    value.dscale
}

fn numeric_wire_invalid(message: &'static str) -> OptionalSqlError {
    OptionalSqlError::Error(make_sql_error_message(NUMERIC_WIRE_INVALID_REPRESENTATION, message))
}

fn numeric_wire_sign_refusal(sign: i32) -> OptionalSqlError {
    if sign == 0
        || sign == NUMERIC_WIRE_NEGATIVE
        || sign == NUMERIC_WIRE_NAN
        || sign == NUMERIC_WIRE_PINF
        || sign == NUMERIC_WIRE_NINF
    {
        return OptionalSqlError::None;
    }
    numeric_wire_invalid("invalid sign in external \"numeric\" value")
}

fn numeric_wire_scale_refusal(scale: i32) -> OptionalSqlError {
    if scale >= 0 && scale <= 16383 {
        return OptionalSqlError::None;
    }
    numeric_wire_invalid("invalid scale in external \"numeric\" value")
}

fn numeric_wire_digit_refusal(digit: i32) -> OptionalSqlError {
    if digit >= 0 && digit <= 9999 {
        return OptionalSqlError::None;
    }
    numeric_wire_invalid("invalid digit in external \"numeric\" value")
}

// The value of parts none of which is refused: digits past the display scale are dropped, and the
// rest takes the form make_result stores.
fn numeric_wire_value(weight: i32, sign: i32, scale: i32, digits: Vec<usize>) -> NumericValue {
    if sign == NUMERIC_WIRE_NAN {
        return NumericValue::Value(numeric_var_special(NUMERIC_SIGN_NAN));
    }
    if sign == NUMERIC_WIRE_PINF {
        return NumericValue::Value(numeric_var_special(NUMERIC_SIGN_PINF));
    }
    if sign == NUMERIC_WIRE_NINF {
        return NumericValue::Value(numeric_var_special(NUMERIC_SIGN_NINF));
    }
    let mut var_sign: i32 = 1;
    if sign == NUMERIC_WIRE_NEGATIVE {
        var_sign = -1;
    }
    numeric_var_result(numeric_var_trunc(
        NumericVar {
            sign: var_sign,
            weight: weight,
            dscale: scale,
            digits: digits,
        },
        scale,
    ))
}

// numeric_recv over the parts of a message already taken apart, refusing what it refuses, in the
// order it reads them.
pub fn numeric_from_wire(weight: i32, sign: i32, scale: i32, digits: Vec<usize>) -> NumericValue {
    let sign_refusal = numeric_wire_sign_refusal(sign);
    if let OptionalSqlError::Error(error) = sign_refusal {
        return NumericValue::Error(error);
    };
    let scale_refusal = numeric_wire_scale_refusal(scale);
    if let OptionalSqlError::Error(error) = scale_refusal {
        return NumericValue::Error(error);
    };
    let mut index: usize = 0;
    while index < digits.len() {
        let digit_refusal = numeric_wire_digit_refusal(digits[index] as i32);
        if let OptionalSqlError::Error(error) = digit_refusal {
            return NumericValue::Error(error);
        };
        index += 1;
    }
    numeric_wire_value(weight, sign, scale, digits)
}

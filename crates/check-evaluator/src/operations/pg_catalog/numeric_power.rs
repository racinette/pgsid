/*
 * PostgreSQL Database Management System
 * (also known as Postgres, formerly known as Postgres95)
 *
 * Portions Copyright (c) 1996-2026, PostgreSQL Global Development Group
 *
 * Portions Copyright (c) 1994, The Regents of the University of California
 *
 * Permission to use, copy, modify, and distribute this software and its
 * documentation for any purpose, without fee, and without a written agreement
 * is hereby granted, provided that the above copyright notice and this
 * paragraph and the following two paragraphs appear in all copies.
 *
 * IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR
 * DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING
 * LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS
 * DOCUMENTATION, EVEN IF THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE
 * POSSIBILITY OF SUCH DAMAGE.
 *
 * THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES,
 * INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
 * AND FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
 * ON AN "AS IS" BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO
 * PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.
 */

const NUMERIC_POWER_INVALID_ARGUMENT: u32 = 3452595;

// PostgreSQL's numeric_sign_internal: the infinities count as their sign.
fn numeric_power_sign(value: &NumericVar) -> i32 {
    let kind = numeric_var_kind(value);
    if kind == 0 {
        return -1;
    }
    if kind == 2 {
        return 1;
    }
    numeric_var_signum(value)
}

// PostgreSQL's numeric_is_integral: NaN is not integral and the infinities are.
fn numeric_power_integral(value: &NumericVar) -> bool {
    let kind = numeric_var_kind(value);
    if kind == 3 {
        return false;
    }
    if kind != 1 {
        return true;
    }
    numeric_var_count(value) == 0 || numeric_var_count(value) <= value.weight + 1
}

// An integral finite value whose last NBASE digit is odd.
fn numeric_power_odd(value: &NumericVar) -> bool {
    let count = numeric_var_count(value);
    count > 0 && count == value.weight + 1 && numeric_var_digit(value, count - 1) % 2 == 1
}

// PostgreSQL's power_var_int: repeated squaring, each product truncated to the significant
// digits the result needs, and a reciprocal for a negative exponent.
fn numeric_var_power_int(
    base: &NumericVar,
    exp: i32,
    exp_dscale: i32,
    musl: bool,
) -> NumericVarOutcome {
    let one = numeric_var_from_i64(1i64);
    let mut f: f64 = 0.0f64;
    if numeric_var_count(base) != 0 {
        let mut mantissa = numeric_var_digit(base, 0) as f64;
        let mut p = base.weight * NUMERIC_VAR_DEC_DIGITS;
        let mut i: i32 = 1;
        while i < numeric_var_count(base) && i * NUMERIC_VAR_DEC_DIGITS < 16 {
            mantissa = mantissa * 10000.0f64 + (numeric_var_digit(base, i) as f64);
            p = p - NUMERIC_VAR_DEC_DIGITS;
            i = i + 1;
        }
        // A power of ten has an exact logarithm in every math library; any other mantissa's
        // last bits depend on the library.
        let mut exact = false;
        let mut logarithm: f64 = 0.0f64;
        let mut power: f64 = 1.0f64;
        let mut j: i32 = 0;
        while j <= 16 {
            if mantissa == power {
                exact = true;
                logarithm = j as f64;
            }
            power = power * 10.0f64;
            j = j + 1;
        }
        if exact == false {
            logarithm = musl_log10(mantissa);
        }
        let weight = logarithm + (p as f64);
        f = (exp as f64) * weight;
        // The logarithm's error is scaled by the exponent; a zero exponent makes the estimate
        // exactly zero whatever the library returns.
        let margin =
            (exp as f64).abs() * (0.00000000000001f64 + 0.000000000000001f64 * weight.abs())
                + 0.000000000000001f64 * f.abs();
        // Far past the overflow and underflow limits, the result does not depend on the
        // truncation.
        if exact == false
            && musl == false
            && exp != 0
            && f <= 131073.0f64
            && f >= -1002.0f64
            && numeric_var_near_integer(f, margin)
        {
            return numeric_var_uncertain();
        }
    }
    if f > 131072.0f64 {
        return numeric_var_overflow();
    }
    if f + 1.0f64 < -1000.0f64 {
        return numeric_var_succeeded(numeric_var_zero(NUMERIC_VAR_MAX_DISPLAY_SCALE));
    }
    let mut rscale = NUMERIC_VAR_MIN_SIG_DIGITS - f as i32;
    if rscale < base.dscale {
        rscale = base.dscale;
    }
    if rscale < exp_dscale {
        rscale = exp_dscale;
    }
    if rscale < 0 {
        rscale = 0;
    }
    if rscale > NUMERIC_VAR_MAX_DISPLAY_SCALE {
        rscale = NUMERIC_VAR_MAX_DISPLAY_SCALE;
    }
    if exp == 0 {
        return numeric_var_succeeded(numeric_var_rescaled(one, rscale));
    }
    if exp == 1 {
        return numeric_var_succeeded(numeric_var_round(numeric_var_shifted(base, 0), rscale));
    }
    if exp == -1 {
        return numeric_var_succeeded(numeric_var_div(&one, base, rscale, true, true));
    }
    if exp == 2 {
        return numeric_var_succeeded(numeric_var_mul(base, base, rscale));
    }
    if numeric_var_count(base) == 0 {
        return numeric_var_succeeded(numeric_var_zero(rscale));
    }
    let mut sig_digits = 1 + rscale + f as i32;
    // The logarithm of a 32-bit integer lies far from any integer, so every library truncates
    // it alike.
    sig_digits = sig_digits + (musl_log((exp as f64).abs())) as i32 + 8;
    let mut neg = exp < 0;
    let mut mask = exp as i64;
    if mask < 0i64 {
        mask = 0i64 - mask;
    }
    let mut base_prod = numeric_var_shifted(base, 0);
    let mut result = numeric_var_shifted(&one, 0);
    if mask % 2i64 == 1i64 {
        result = numeric_var_shifted(base, 0);
    }
    mask = mask / 2i64;
    while mask > 0i64 {
        let mut local_rscale = sig_digits - 2 * base_prod.weight * NUMERIC_VAR_DEC_DIGITS;
        if 2 * base_prod.dscale < local_rscale {
            local_rscale = 2 * base_prod.dscale;
        }
        if local_rscale < 0 {
            local_rscale = 0;
        }
        base_prod = numeric_var_mul(&base_prod, &base_prod, local_rscale);
        if mask % 2i64 == 1i64 {
            let mut product_rscale =
                sig_digits - (base_prod.weight + result.weight) * NUMERIC_VAR_DEC_DIGITS;
            if base_prod.dscale + result.dscale < product_rscale {
                product_rscale = base_prod.dscale + result.dscale;
            }
            if product_rscale < 0 {
                product_rscale = 0;
            }
            result = numeric_var_mul(&base_prod, &result, product_rscale);
        }
        if base_prod.weight > 32767 || result.weight > 32767 {
            if neg == false {
                return numeric_var_overflow();
            }
            result = numeric_var_zero(0);
            neg = false;
            mask = 0i64;
        } else {
            mask = mask / 2i64;
        };
    }
    if neg {
        return numeric_var_succeeded(numeric_var_div(&one, &result, rscale, true, false));
    }
    numeric_var_succeeded(numeric_var_round(result, rscale))
}

// PostgreSQL's power_var: an integral exponent within 32 bits uses repeated squaring;
// otherwise exp(ln(base) * exp), with ln figured first roughly to size the result and then to
// the precision it needs. Callers have already rejected a negative base with a fractional
// exponent.
fn numeric_var_power(base_arg: &NumericVar, exp: &NumericVar, musl: bool) -> NumericVarOutcome {
    if numeric_var_count(exp) == 0 || numeric_var_count(exp) <= exp.weight + 1 {
        if numeric_var_count(exp) == 0 {
            return numeric_var_power_int(base_arg, 0, exp.dscale, musl);
        }
        if exp.weight <= 2 {
            let mut value: i64 = 0i64;
            let mut i: i32 = 0;
            while i <= exp.weight {
                let digit = numeric_var_digit(exp, i) as i64;
                value = value * 10000i64 + digit;
                i = i + 1;
            }
            if exp.sign < 0 {
                value = 0i64 - value;
            }
            if value >= -2147483648i64 && value <= 2147483647i64 {
                return numeric_var_power_int(base_arg, value as i32, exp.dscale, musl);
            }
        }
    }
    let zero = numeric_var_zero(0);
    if numeric_var_cmp(base_arg, &zero) == 0 {
        return numeric_var_succeeded(numeric_var_zero(NUMERIC_VAR_MIN_SIG_DIGITS));
    }
    let mut res_sign: i32 = 1;
    if base_arg.sign < 0
        && numeric_var_count(exp) > 0
        && numeric_var_count(exp) == exp.weight + 1
        && numeric_var_digit(exp, numeric_var_count(exp) - 1) % 2 == 1
    {
        res_sign = -1;
    }
    let base = numeric_var_signed(numeric_var_shifted(base_arg, 0), 1);
    let ln_estimate = numeric_var_ln_dweight(&base, musl);
    if ln_estimate.uncertain {
        return numeric_var_uncertain();
    }
    let ln_dweight = ln_estimate.value;
    let mut local_rscale = 8 - ln_dweight;
    if local_rscale < 0 {
        local_rscale = 0;
    }
    let rough_ln_base = numeric_var_ln(&base, local_rscale);
    let rough_ln_num = numeric_var_mul(&rough_ln_base, exp, local_rscale);
    let mut val = numeric_var_to_double(&rough_ln_num);
    if val.abs() > 6020.0f64 {
        if val > 0.0f64 {
            return numeric_var_overflow();
        }
        return numeric_var_succeeded(numeric_var_zero(NUMERIC_VAR_MAX_DISPLAY_SCALE));
    }
    val = val * NUMERIC_EXP_LOG10_E;
    let mut rscale = NUMERIC_VAR_MIN_SIG_DIGITS - val as i32;
    if rscale < base.dscale {
        rscale = base.dscale;
    }
    if rscale < exp.dscale {
        rscale = exp.dscale;
    }
    if rscale < 0 {
        rscale = 0;
    }
    if rscale > NUMERIC_VAR_MAX_DISPLAY_SCALE {
        rscale = NUMERIC_VAR_MAX_DISPLAY_SCALE;
    }
    let mut sig_digits = rscale + val as i32;
    if sig_digits < 0 {
        sig_digits = 0;
    }
    local_rscale = sig_digits - ln_dweight + 8;
    if local_rscale < 0 {
        local_rscale = 0;
    }
    let ln_base = numeric_var_ln(&base, local_rscale);
    let ln_num = numeric_var_mul(&ln_base, exp, local_rscale);
    let outcome = numeric_var_exp(&ln_num, rscale);
    if outcome.overflow || outcome.uncertain {
        return outcome;
    }
    let result = outcome.value;
    if res_sign < 0 && numeric_var_count(&result) > 0 {
        return numeric_var_succeeded(numeric_var_signed(result, -1));
    }
    numeric_var_succeeded(result)
}

// PostgreSQL's numeric_power: NaN, infinity and zero cases, then power_var.
fn numeric_power_values(base: NumericVar, exponent: NumericVar, musl: bool) -> NumericValue {
    let one = numeric_var_from_i64(1i64);
    let minus_one = numeric_var_from_i64(-1i64);
    let base_kind = numeric_var_kind(&base);
    let exponent_kind = numeric_var_kind(&exponent);
    if base_kind == 3 {
        if exponent_kind == 1 && numeric_var_signum(&exponent) == 0 {
            return make_numeric_value("1");
        }
        return make_numeric_value("NaN");
    }
    if exponent_kind == 3 {
        if base_kind == 1 && numeric_var_cmp(&base, &one) == 0 {
            return make_numeric_value("1");
        }
        return make_numeric_value("NaN");
    }
    let sign1 = numeric_power_sign(&base);
    let sign2 = numeric_power_sign(&exponent);
    if sign1 == 0 && sign2 < 0 {
        return NumericValue::Error(make_sql_error_message(NUMERIC_POWER_INVALID_ARGUMENT, "zero raised to a negative power is undefined"));
    }
    if sign1 < 0 && numeric_power_integral(&exponent) == false {
        return NumericValue::Error(make_sql_error_message(NUMERIC_POWER_INVALID_ARGUMENT, "a negative number raised to a non-integer power yields a complex result"));
    }
    if base_kind != 1 || exponent_kind != 1 {
        if base_kind == 1 && numeric_var_cmp(&base, &one) == 0 {
            return make_numeric_value("1");
        }
        if sign2 == 0 {
            return make_numeric_value("1");
        }
        if sign1 == 0 && sign2 > 0 {
            return make_numeric_value("0");
        }
        if exponent_kind != 1 {
            let mut abs_x_gt_one = true;
            if base_kind == 1 {
                if numeric_var_cmp(&base, &minus_one) == 0 {
                    return make_numeric_value("1");
                }
                abs_x_gt_one = numeric_var_cmp_abs(&base, &one) > 0;
            }
            if abs_x_gt_one == (sign2 > 0) {
                return make_numeric_value("Infinity");
            }
            return make_numeric_value("0");
        }
        if base_kind == 2 {
            if sign2 > 0 {
                return make_numeric_value("Infinity");
            }
            return make_numeric_value("0");
        }
        if sign2 < 0 {
            return make_numeric_value("0");
        }
        if numeric_power_odd(&exponent) {
            return make_numeric_value("-Infinity");
        }
        return make_numeric_value("Infinity");
    }
    numeric_var_outcome_result(numeric_var_power(&base, &exponent, musl))
}

pub fn sql__pg_catalog__numeric_power__n7g8(
    left: NumericValue,
    right: NumericValue,
    musl: bool,
) -> NumericValue {
    let mut unresolved_flavor: i32 = 0;
    if let NumericValue::Unknown = left { unresolved_flavor = 1; };
    if let NumericValue::Unknown = right { unresolved_flavor = 1; };
    if let NumericValue::Unimplemented = left { unresolved_flavor = 2; };
    if let NumericValue::Unimplemented = right { unresolved_flavor = 2; };
    if let NumericValue::Error(error) = left {
        return NumericValue::Error(error);
    }
    if let NumericValue::Error(error) = right {
        return NumericValue::Error(error);
    }
    let mut numeric_unknown_left_1 = false; if let NumericValue::Unknown = left { numeric_unknown_left_1 = true; }; let mut numeric_unimplemented_left_2 = false; if let NumericValue::Unimplemented = left { numeric_unimplemented_left_2 = true; }; let mut numeric_unknown_right_3 = false; if let NumericValue::Unknown = right { numeric_unknown_right_3 = true; }; let mut numeric_unimplemented_right_4 = false; if let NumericValue::Unimplemented = right { numeric_unimplemented_right_4 = true; };
    let mut condition_flavor_336_4: i32 = unresolved_flavor; if let NumericValue::Unknown = left { if condition_flavor_336_4 < 1 { condition_flavor_336_4 = 1; }; }; if let NumericValue::Unimplemented = left { condition_flavor_336_4 = 2; }; if let NumericValue::Unknown = right { if condition_flavor_336_4 < 1 { condition_flavor_336_4 = 1; }; }; if let NumericValue::Unimplemented = right { condition_flavor_336_4 = 2; }; if (numeric_unknown_left_1 || numeric_unimplemented_left_2) || (numeric_unknown_right_3 || numeric_unimplemented_right_4) {
        return numeric_unresolved(condition_flavor_336_4);
    }
    let mut numeric_null_left_5 = false; if let NumericValue::Null = left { numeric_null_left_5 = true; }; let mut numeric_null_right_6 = false; if let NumericValue::Null = right { numeric_null_right_6 = true; };
    if numeric_null_left_5 || numeric_null_right_6 {
        return NumericValue::Null;
    }
    if let NumericValue::Value(base) = left {
        if let NumericValue::Value(exponent) = right {
            return numeric_power_values(base, exponent, musl);
        }
    }
    numeric_unresolved(unresolved_flavor)
}

pub fn sql__pg_catalog__power__jfdf(left: NumericValue, right: NumericValue, musl: bool) -> NumericValue {
    sql__pg_catalog__numeric_power__n7g8(left, right, musl)
}

pub fn sql__pg_catalog__pow__8fdt(left: NumericValue, right: NumericValue, musl: bool) -> NumericValue {
    sql__pg_catalog__numeric_power__n7g8(left, right, musl)
}

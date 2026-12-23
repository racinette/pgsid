// What the readers of date, time and interval text share: the errors they refuse text with, the codes
// they stop with, and the fields of an interval as they are read.

const DT_STATE_INVALID: u32 = 3452551;
const DT_STATE_FIELD_OVERFLOW: u32 = 3452552;
const DT_STATE_INTERVAL_OVERFLOW: u32 = 3452585;

const DTERR_BAD_FORMAT: i32 = 1;
const DTERR_FIELD_OVERFLOW: i32 = 2;
const DTERR_MD_FIELD_OVERFLOW: i32 = 3;
const DTERR_TZDISP_OVERFLOW: i32 = 5;
const DTERR_BAD_TIMEZONE: i32 = 6;
const DTERR_BAD_ZONE_ABBREV: i32 = 7;
// DecodeDateTime's answer that the text gives only a time.
const DT_ONLY_TIME: i32 = 8;
// The answer depends on what the database, the session or the platform decides.
const DT_UNDECIDED: i32 = 100;
// One of two things the platform or the database decides is to be chosen first.
const DT_PENDING: i32 = 102;

const DTK_DELTA: i32 = 17;

// rint: to the nearest integer, ties to even.
fn dt_rint(value: f64) -> i32 {
    let mut whole = value as i32;
    let rest = value - (whole as f64);
    if rest > 0.5f64 || (rest == 0.5f64 && whole % 2 != 0) {
        whole = whole + 1;
    } else if rest < -0.5f64 || (rest == -0.5f64 && whole % 2 != 0) {
        whole = whole - 1;
    };
    whole
}

// The interval fields of struct pg_itm_in, with the code that stopped reading them.
#[derive(Clone, Copy)]
struct DtItm {
    error: i32,
    dtype: i32,
    year: i32,
    mon: i32,
    mday: i32,
    usec: i64,
}

fn dt_make_itm(error: i32, dtype: i32, year: i32, mon: i32, mday: i32, usec: i64) -> DtItm {
    DtItm {
        error: error,
        dtype: dtype,
        year: year,
        mon: mon,
        mday: mday,
        usec: usec,
    }
}

// An interval of nothing, as a reader starts it.
fn dt_itm_empty(error: i32) -> DtItm {
    dt_make_itm(error, DTK_DELTA, 0, 0, 0, 0i64)
}

fn dt_itm_failed(itm: DtItm, error: i32) -> DtItm {
    dt_make_itm(error, itm.dtype, itm.year, itm.mon, itm.mday, itm.usec)
}

fn dt_itm_usec(itm: DtItm, usec: i64) -> DtItm {
    dt_make_itm(itm.error, itm.dtype, itm.year, itm.mon, itm.mday, usec)
}

fn dt_add_fits(left: i64, right: i64) -> bool {
    (right <= 0i64 || left <= 9223372036854775807i64 - right)
        && (right >= 0i64 || left >= (-9223372036854775807i64 - 1i64) - right)
}

// int64_multiply_add for a positive multiplier.
fn dt_multiply_add(itm: DtItm, value: i64, multiplier: i64) -> DtItm {
    if value > 9223372036854775807i64 / multiplier
        || value < (-9223372036854775807i64 - 1i64) / multiplier
    {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    let product = value * multiplier;
    if dt_add_fits(itm.usec, product) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_itm_usec(itm, itm.usec + product)
}

// AdjustFractMicroseconds: the fraction times the scale, truncated, then rounded off by the half
// microsecond left over. The product stays below ten to the eleventh.
fn dt_adjust_fract_micros(itm: DtItm, fraction: f64, scale: f64) -> DtItm {
    if fraction == 0.0f64 {
        return itm;
    };
    let scaled = fraction * scale;
    let high = (scaled / 1000000.0f64) as i32;
    let rest = scaled - (high as f64) * 1000000.0f64;
    let low = rest as i32;
    let left = rest - (low as f64);
    let mut usec = (high as i64) * 1000000i64 + (low as i64);
    if left > 0.5f64 {
        usec = usec + 1i64;
    } else if left < -0.5f64 {
        usec = usec - 1i64;
    };
    if dt_add_fits(itm.usec, usec) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_itm_usec(itm, itm.usec + usec)
}

fn dt_int_fits(value: i64) -> bool {
    value >= -2147483648i64 && value <= 2147483647i64
}

// AdjustFractDays: whole days of the fraction to the days, the rest to the microseconds.
fn dt_adjust_fract_days(itm: DtItm, fraction: f64, scale: i32) -> DtItm {
    if fraction == 0.0f64 {
        return itm;
    };
    let scaled = fraction * (scale as f64);
    let extra = scaled as i32;
    let days = (itm.mday as i64) + (extra as i64);
    if dt_int_fits(days) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_adjust_fract_micros(
        dt_make_itm(itm.error, itm.dtype, itm.year, itm.mon, days as i32, itm.usec),
        scaled - (extra as f64),
        86400000000.0f64,
    )
}

// AdjustFractYears: the fraction in months, rounded to even.
fn dt_adjust_fract_years(itm: DtItm, fraction: f64, scale: i32) -> DtItm {
    let extra = dt_rint(fraction * (scale as f64) * 12.0f64);
    let months = (itm.mon as i64) + (extra as i64);
    if dt_int_fits(months) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_make_itm(itm.error, itm.dtype, itm.year, months as i32, itm.mday, itm.usec)
}

fn dt_adjust_micros(itm: DtItm, value: i64, fraction: f64, scale: i64, float_scale: f64) -> DtItm {
    let whole = dt_multiply_add(itm, value, scale);
    if whole.error != 0 {
        return whole;
    };
    dt_adjust_fract_micros(whole, fraction, float_scale)
}

fn dt_adjust_days(itm: DtItm, value: i64, scale: i32) -> DtItm {
    if dt_int_fits(value) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    let days = value * (scale as i64);
    if dt_int_fits(days) == false || dt_int_fits((itm.mday as i64) + days) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_make_itm(itm.error, itm.dtype, itm.year, itm.mon, ((itm.mday as i64) + days) as i32, itm.usec)
}

fn dt_adjust_months(itm: DtItm, value: i64) -> DtItm {
    if dt_int_fits(value) == false || dt_int_fits((itm.mon as i64) + value) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_make_itm(itm.error, itm.dtype, itm.year, ((itm.mon as i64) + value) as i32, itm.mday, itm.usec)
}

fn dt_adjust_years(itm: DtItm, value: i64, scale: i32) -> DtItm {
    if dt_int_fits(value) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    let years = value * (scale as i64);
    if dt_int_fits(years) == false || dt_int_fits((itm.year as i64) + years) == false {
        return dt_itm_failed(itm, DTERR_FIELD_OVERFLOW);
    };
    dt_make_itm(itm.error, itm.dtype, ((itm.year as i64) + years) as i32, itm.mon, itm.mday, itm.usec)
}

// The interval of the finite fields read from `raw`, or why they were not read.
fn dt_itm_interval(itm: DtItm, raw: &str) -> IntervalValue {
    if itm.error == DT_UNDECIDED {
        return interval_unresolved(1);
    };
    if itm.error == DTERR_FIELD_OVERFLOW {
        return IntervalValue::Error(sql_error_with_text(
            DT_STATE_INTERVAL_OVERFLOW,
            "interval field value out of range: \"",
            raw,
            "\"",
        ));
    };
    if itm.error != 0 {
        return IntervalValue::Error(sql_error_with_text(
            DT_STATE_INVALID,
            "invalid input syntax for type interval: \"",
            raw,
            "\"",
        ));
    };
    let months = (itm.year as i64) * 12i64 + (itm.mon as i64);
    if dt_int_fits(months) == false {
        return IntervalValue::Error(make_sql_error_message(
            DT_STATE_FIELD_OVERFLOW,
            "interval out of range",
        ));
    };
    make_interval_value(months as i32, itm.mday, itm.usec)
}

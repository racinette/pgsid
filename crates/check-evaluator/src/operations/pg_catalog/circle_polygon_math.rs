/*
 * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
 * Developed at SunSoft, a Sun Microsystems, Inc. business.
 * Permission to use, copy, modify, and distribute this
 * software is freely granted, provided that this notice
 * is preserved.
 */

#[derive(Clone, Copy)]
struct CircleAngleReduction {
    head: i64,
    tail: i64,
    quadrant: i32,
}

fn circle_math_high_word(value: f64) -> i32 {
    let mut bits = value.to_bits() as i64;
    if bits < 0i64 {
        bits = bits - -9223372036854775808i64;
    };
    (bits / 4294967296i64) as i32
}

// 2/pi in 24-bit chunks: as many of fdlibm's as a double's exponent reaches.
const CIRCLE_TWO_OVER_PI: &[i32] = &[
    10680707, 7228996, 1387004, 2578385, 16069853, 12639074, 9804092, 4427841, 16666979, 11263675,
    12935607, 2387514, 4345298, 14681673, 3074569, 13734428, 16653803, 1880361, 10960616, 8533493,
    3062596, 8710556, 7349940, 6258241, 3772886, 3769171, 3798172, 8675211, 12450088, 3874808,
    9961438, 366607, 15675153, 9132554, 7151469, 3571407, 2607881, 12013382, 4155038, 6285869,
    7677882, 13102053, 15825725, 473591, 9065106, 15363067, 6271263, 9264392, 5636912, 4652155,
    7056368, 13614112, 10155062, 1944035, 9527646, 15080200, 6658437, 6231200, 6832269, 16767104,
    5075751, 3212806, 1398474, 7579849, 6349435, 12618859,
];

// pi/2 in 24-bit pieces, as the bits of each double.
const CIRCLE_HALF_PI_PIECES: &[i64] = &[
    4609753056584663040i64,
    4500296887714185216i64,
    4393339057296375808i64,
    4285399695318056960i64,
    4174867106174599168i64,
    4069606033725587456i64,
    3955147982449410048i64,
    3848874662444400640i64,
];

// One working cell of the large reduction: a chunk of 24 bits, or a double's bits.
#[derive(Clone, Copy)]
struct CircleReductionCell {
    value: i64,
}

fn circle_index(value: i32) -> usize {
    usize::try_from(value).unwrap_or(0)
}

fn circle_cell(value: f64) -> CircleReductionCell {
    CircleReductionCell {
        value: value.to_bits() as i64,
    }
}

fn circle_cell_float(cell: CircleReductionCell) -> f64 {
    f64::from_bits(cell.value as u64)
}

// scalbn(1.0, exponent) for an exponent whose power of two is a normal double.
fn circle_power_of_two(exponent: i32) -> f64 {
    let biased = (exponent + 1023) as i64;
    f64::from_bits((biased * 4503599627370496i64) as u64)
}

// floor of a non-negative double: below 2^52 rounding to an integer and stepping down where that
// rounded up, and at or above it the double itself, which has no fraction.
fn circle_floor(value: f64) -> f64 {
    if value >= 4503599627370496.0f64 {
        return value;
    };
    let mut rounded = (value + 4503599627370496.0f64) - 4503599627370496.0f64;
    if rounded > value {
        rounded = rounded - 1.0f64;
    };
    rounded
}

// 2^shift for a shift of the 24-bit chunks.
fn circle_chunk_scale(shift: i32) -> i64 {
    let mut scale = 1i64;
    let mut count: i32 = 0;
    while count < shift {
        scale = scale * 2i64;
        count = count + 1;
    }
    scale
}

// fdlibm's __rem_pio2_large as __rem_pio2 calls it for a positive x of 2^20*(pi/2) or more: x
// split into 24-bit chunks, multiplied by the bits of 2/pi it needs, at two-double precision.
fn circle_reduce_large(x: f64) -> CircleAngleReduction {
    let high = circle_math_high_word(x);
    let mantissa = (x.to_bits() as i64) % 4503599627370496i64;
    let mut z = f64::from_bits((mantissa + 4710765210229538816i64) as u64);
    let mut tx: Vec<CircleReductionCell> = Vec::new();
    let mut i: i32 = 0;
    while i < 2 {
        let chunk = (z as i32) as f64;
        tx.push(circle_cell(chunk));
        z = (z - chunk) * 16777216.0f64;
        i = i + 1;
    }
    tx.push(circle_cell(z));
    while circle_cell_float(tx[circle_index(i)]) == 0.0f64 {
        i = i - 1;
    }
    let e0 = high / 1048576 - 1046;
    let jk: i32 = 4;
    let jx = i;
    let mut jv = (e0 - 3) / 24;
    if jv < 0 {
        jv = 0;
    };
    let mut q0 = e0 - 24 * (jv + 1);
    let mut f: Vec<CircleReductionCell> = Vec::new();
    let mut q: Vec<CircleReductionCell> = Vec::new();
    let mut fq: Vec<CircleReductionCell> = Vec::new();
    let mut iq: Vec<CircleReductionCell> = Vec::new();
    i = 0;
    while i < 20 {
        f.push(circle_cell(0.0f64));
        q.push(circle_cell(0.0f64));
        fq.push(circle_cell(0.0f64));
        iq.push(CircleReductionCell { value: 0i64 });
        i = i + 1;
    }
    let mut j = jv - jx;
    i = 0;
    while i <= jx + jk {
        if j >= 0 {
            f[circle_index(i)] = circle_cell(CIRCLE_TWO_OVER_PI[circle_index(j)] as f64);
        };
        i = i + 1;
        j = j + 1;
    }
    i = 0;
    while i <= jk {
        let mut sum = 0.0f64;
        j = 0;
        while j <= jx {
            sum = sum
                + circle_cell_float(tx[circle_index(j)])
                    * circle_cell_float(f[circle_index(jx + i - j)]);
            j = j + 1;
        }
        q[circle_index(i)] = circle_cell(sum);
        i = i + 1;
    }
    let mut jz = jk;
    let mut n: i32 = 0;
    let mut ih: i32 = 0;
    let mut recompute = true;
    while recompute {
        recompute = false;
        i = 0;
        j = jz;
        z = circle_cell_float(q[circle_index(jz)]);
        while j > 0 {
            let carried = ((5.9604644775390625e-08f64 * z) as i32) as f64;
            iq[circle_index(i)] = CircleReductionCell {
                value: ((z - 16777216.0f64 * carried) as i32) as i64,
            };
            z = circle_cell_float(q[circle_index(j - 1)]) + carried;
            i = i + 1;
            j = j - 1;
        }
        z = z * circle_power_of_two(q0);
        z = z - 8.0f64 * circle_floor(z * 0.125f64);
        n = z as i32;
        z = z - (n as f64);
        ih = 0;
        let last = circle_index(jz - 1);
        if q0 > 0 {
            let scale = circle_chunk_scale(24 - q0);
            let chunk = iq[last].value;
            let top = chunk / scale;
            n = n + (top as i32);
            iq[last] = CircleReductionCell {
                value: chunk - top * scale,
            };
            ih = (iq[last].value / circle_chunk_scale(23 - q0)) as i32;
        } else {
            if q0 == 0 {
                ih = (iq[last].value / 8388608i64) as i32;
            } else {
                if z >= 0.5f64 {
                    ih = 2;
                };
            };
        };
        if ih > 0 {
            n = n + 1;
            let mut carry = false;
            i = 0;
            while i < jz {
                let chunk = iq[circle_index(i)].value;
                if carry == false {
                    if chunk != 0i64 {
                        carry = true;
                        iq[circle_index(i)] = CircleReductionCell {
                            value: 16777216i64 - chunk,
                        };
                    };
                } else {
                    iq[circle_index(i)] = CircleReductionCell {
                        value: 16777215i64 - chunk,
                    };
                };
                i = i + 1;
            }
            if q0 == 1 {
                iq[last] = CircleReductionCell {
                    value: iq[last].value % 8388608i64,
                };
            };
            if q0 == 2 {
                iq[last] = CircleReductionCell {
                    value: iq[last].value % 4194304i64,
                };
            };
            if ih == 2 {
                z = 1.0f64 - z;
                if carry {
                    z = z - circle_power_of_two(q0);
                };
            };
        };
        if z == 0.0f64 {
            let mut zeros = true;
            i = jz - 1;
            while i >= jk {
                if iq[circle_index(i)].value != 0i64 {
                    zeros = false;
                };
                i = i - 1;
            }
            if zeros {
                let mut k: i32 = 1;
                while iq[circle_index(jk - k)].value == 0i64 {
                    k = k + 1;
                }
                i = jz + 1;
                while i <= jz + k {
                    f[circle_index(jx + i)] =
                        circle_cell(CIRCLE_TWO_OVER_PI[circle_index(jv + i)] as f64);
                    let mut sum = 0.0f64;
                    j = 0;
                    while j <= jx {
                        sum = sum
                            + circle_cell_float(tx[circle_index(j)])
                                * circle_cell_float(f[circle_index(jx + i - j)]);
                        j = j + 1;
                    }
                    q[circle_index(i)] = circle_cell(sum);
                    i = i + 1;
                }
                jz = jz + k;
                recompute = true;
            };
        };
    }
    if z == 0.0f64 {
        jz = jz - 1;
        q0 = q0 - 24;
        while iq[circle_index(jz)].value == 0i64 {
            jz = jz - 1;
            q0 = q0 - 24;
        }
    } else {
        z = z * circle_power_of_two(0 - q0);
        if z >= 16777216.0f64 {
            let carried = ((5.9604644775390625e-08f64 * z) as i32) as f64;
            iq[circle_index(jz)] = CircleReductionCell {
                value: ((z - 16777216.0f64 * carried) as i32) as i64,
            };
            jz = jz + 1;
            q0 = q0 + 24;
            iq[circle_index(jz)] = CircleReductionCell {
                value: (carried as i32) as i64,
            };
        } else {
            iq[circle_index(jz)] = CircleReductionCell {
                value: (z as i32) as i64,
            };
        };
    };
    let mut scale = circle_power_of_two(q0);
    i = jz;
    while i >= 0 {
        q[circle_index(i)] = circle_cell(scale * ((iq[circle_index(i)].value as i32) as f64));
        scale = scale * 5.9604644775390625e-08f64;
        i = i - 1;
    }
    i = jz;
    while i >= 0 {
        let mut sum = 0.0f64;
        let mut k: i32 = 0;
        while k <= 4 && k <= jz - i {
            sum = sum
                + f64::from_bits(CIRCLE_HALF_PI_PIECES[circle_index(k)] as u64)
                    * circle_cell_float(q[circle_index(i + k)]);
            k = k + 1;
        }
        fq[circle_index(jz - i)] = circle_cell(sum);
        i = i - 1;
    }
    let mut sum = 0.0f64;
    i = jz;
    while i >= 0 {
        sum = sum + circle_cell_float(fq[circle_index(i)]);
        i = i - 1;
    }
    let mut head = sum;
    if ih != 0 {
        head = -sum;
    };
    sum = circle_cell_float(fq[0]) - sum;
    i = 1;
    while i <= jz {
        sum = sum + circle_cell_float(fq[circle_index(i)]);
        i = i + 1;
    }
    let mut tail = sum;
    if ih != 0 {
        tail = -sum;
    };
    CircleAngleReduction {
        head: head.to_bits() as i64,
        tail: tail.to_bits() as i64,
        quadrant: n % 8,
    }
}

fn circle_sine_kernel(x: f64, y: f64, tail: bool) -> f64 {
    let z = x * x;
    let w = z * z;
    let r = 8.33333333332248946124e-03f64
        + z * (-1.98412698298579493134e-04f64 + z * 2.75573137070700676789e-06f64)
        + z * w * (-2.50507602534068634195e-08f64 + z * 1.58969099521155010221e-10f64);
    let v = z * x;
    if tail == false {
        return x + v * (-1.66666666666666324348e-01f64 + z * r);
    };
    x - ((z * (0.5f64 * y - v * r) - y) - v * -1.66666666666666324348e-01f64)
}

fn circle_cosine_kernel(x: f64, y: f64) -> f64 {
    let z = x * x;
    let mut w = z * z;
    let r = z
        * (4.16666666666666019037e-02f64
            + z * (-1.38888888888741095749e-03f64 + z * 2.48015872894767294178e-05f64))
        + w * w
            * (-2.75573143513906633035e-07f64
                + z * (2.08757232129817482790e-09f64 + z * -1.13596475577881948265e-11f64));
    let half = 0.5f64 * z;
    w = 1.0f64 - half;
    w + (((1.0f64 - w) - half) + (z * r - x * y))
}

fn circle_reduce_angle(x: f64) -> CircleAngleReduction {
    let high = circle_math_high_word(x);
    if high >= 1094263291 {
        return circle_reduce_large(x);
    };
    let mut quadrant: i32 = 0;
    if high <= 1074752122 {
        if high % 1048576 != 598523 {
            quadrant = 1;
            if high > 1073928572 {
                quadrant = 2;
            };
        };
    } else {
        if high <= 1075183036 {
            if high != 1074977148 {
                quadrant = 3;
            };
        } else {
            // Like fdlibm, the four-quarter shortcut applies only up to 9pi/4.
            if high <= 1075594811 && high != 1075388923 {
                quadrant = 4;
            };
        };
    };
    if quadrant != 0 {
        let count = quadrant as f64;
        let first = x - count * 1.57079632673412561417f64;
        let head = first - count * 6.07710050650619224932e-11f64;
        let tail = (first - head) - count * 6.07710050650619224932e-11f64;
        return CircleAngleReduction {
            head: head.to_bits() as i64,
            tail: tail.to_bits() as i64,
            quadrant,
        };
    };
    let mut count =
        (x * 6.36619772367581382433e-01f64 + 6755399441055744.0f64) - 6755399441055744.0f64;
    quadrant = count as i32;
    let mut first = x - count * 1.57079632673412561417f64;
    let mut correction = count * 6.07710050650619224932e-11f64;
    if first - correction < -0.7853981633974483f64 {
        quadrant = quadrant - 1;
        count = count - 1.0f64;
        first = x - count * 1.57079632673412561417f64;
        correction = count * 6.07710050650619224932e-11f64;
    } else {
        if first - correction > 0.7853981633974483f64 {
            quadrant = quadrant + 1;
            count = count + 1.0f64;
            first = x - count * 1.57079632673412561417f64;
            correction = count * 6.07710050650619224932e-11f64;
        };
    };
    let mut head = first - correction;
    let exponent = high / 1048576;
    if exponent - circle_math_high_word(head) / 1048576 > 16 {
        let previous = first;
        correction = count * 6.07710050630396597660e-11f64;
        first = previous - correction;
        correction = count * 2.02226624879595063154e-21f64 - ((previous - first) - correction);
        head = first - correction;
        if exponent - circle_math_high_word(head) / 1048576 > 49 {
            let previous = first;
            correction = count * 2.02226624871116645580e-21f64;
            first = previous - correction;
            correction = count * 8.47842766036889956997e-32f64 - ((previous - first) - correction);
            head = first - correction;
        };
    };
    let tail = (first - head) - correction;
    CircleAngleReduction {
        head: head.to_bits() as i64,
        tail: tail.to_bits() as i64,
        quadrant,
    }
}

fn circle_trigonometry(angle: f64, cosine: bool) -> f64 {
    let high = circle_math_high_word(angle);
    if high <= 1072243195 {
        if cosine {
            if high < 1044381696 {
                return 1.0f64;
            };
            return circle_cosine_kernel(angle, 0.0f64);
        };
        if high < 1045430272 {
            return angle;
        };
        return circle_sine_kernel(angle, 0.0f64, false);
    };
    let reduced = circle_reduce_angle(angle);
    let head = f64::from_bits(reduced.head as u64);
    let tail = f64::from_bits(reduced.tail as u64);
    let mut quadrant = reduced.quadrant % 4;
    if cosine {
        quadrant = (quadrant + 1) % 4;
    };
    if quadrant == 0 {
        return circle_sine_kernel(head, tail, true);
    };
    if quadrant == 1 {
        return circle_cosine_kernel(head, tail);
    };
    if quadrant == 2 {
        return -circle_sine_kernel(head, tail, true);
    };
    -circle_cosine_kernel(head, tail)
}

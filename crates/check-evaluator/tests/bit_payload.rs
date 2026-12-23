use pgsid_check_evaluator::pg_catalog::*;
use pgsid_check_evaluator::{
    append_composite_type_field, append_composite_type_node, append_range_bound_profile,
    array_element_from_bit, array_element_to_bit, bit_from_literal, bit_payload_valid, bit_to_text,
    composite_from_coerced_plan, empty_composite_type_plan, empty_range_bound_context,
    make_coerced_range_value, range_unknown_support, ArrayElement, BitPayload, BitValue, BoolValue,
    ByteaValue, CompositePayload, CompositeTypePlan, CompositeValue, Int4Value, Int8Value,
    OidValue, RangePayload, RangeValue, TextValue,
};

const VARBIT: &str = "pg_catalog.varbit";

// The packed form of a run of binary digits, built apart from the evaluator.
fn packed(digits: &str) -> BitPayload {
    let mut bytes = vec![0u8; digits.len().div_ceil(8)];
    for (index, digit) in digits.bytes().enumerate() {
        if digit == b'1' {
            bytes[index / 8] |= 0x80 >> (index % 8);
        }
    }
    BitPayload {
        bytes,
        length: digits.len() as i32,
    }
}

fn value(digits: &str) -> BitValue {
    BitValue::Value(packed(digits))
}

fn parts(value: &BitPayload) -> (Vec<u8>, i32) {
    (value.bytes.clone(), value.length)
}

// A result as its digits, or its error's state and message.
fn shown(result: BitValue) -> Result<String, (u32, String)> {
    match result {
        BitValue::Value(payload) => {
            assert!(bit_payload_valid(&payload), "{:?}", parts(&payload));
            let TextValue::Value(text) = bit_to_text(BitValue::Value(payload.clone())) else {
                panic!("a value has no text");
            };
            assert_eq!(parts(&packed(&text)), parts(&payload));
            Ok(text)
        }
        BitValue::Error(error) => Err((error.state, error.message)),
        _ => panic!("neither a value nor an error"),
    }
}

fn number(result: Int4Value) -> Result<i32, (u32, String)> {
    match result {
        Int4Value::Value(value) => Ok(value),
        Int4Value::Error(error) => Err((error.state, error.message)),
        _ => panic!("neither a value nor an error"),
    }
}

// Every bit string of up to `longest` bits.
fn all(longest: usize) -> Vec<String> {
    let mut out = Vec::new();
    for length in 0..=longest {
        for bits in 0u32..(1 << length) {
            out.push(
                (0..length)
                    .map(|index| {
                        if bits >> (length - 1 - index) & 1 == 1 {
                            '1'
                        } else {
                            '0'
                        }
                    })
                    .collect(),
            );
        }
    }
    out
}

// Bit strings around the byte boundaries a packed form turns on.
fn long() -> Vec<String> {
    let mut out = Vec::new();
    let mut state: u64 = 0x9e3779b97f4a7c15;
    for length in [15, 16, 17, 23, 24, 25, 31, 32, 33, 63, 64, 65, 71, 100] {
        for _ in 0..3 {
            let mut digits = String::new();
            for _ in 0..length {
                state = state
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                digits.push(if state >> 63 == 1 { '1' } else { '0' });
            }
            out.push(digits);
        }
        out.push("1".repeat(length));
        out.push("0".repeat(length));
    }
    out
}

fn samples() -> Vec<String> {
    let mut out = all(9);
    out.extend(long());
    out
}

#[test]
fn only_stored_payloads_are_valid() {
    let payload = |bytes: &[u8], length: i32| BitPayload {
        bytes: bytes.to_vec(),
        length,
    };
    for stored in [
        payload(&[], 0),
        payload(&[0xa0], 3),
        payload(&[0xff], 8),
        payload(&[0xb5, 0x80], 9),
    ] {
        assert!(bit_payload_valid(&stored), "{:?}", parts(&stored));
    }
    for malformed in [
        payload(&[0xbf], 3),
        payload(&[0xa1], 3),
        payload(&[0xb5], 9),
        payload(&[0xa0, 0x00], 3),
        payload(&[0x00], 0),
        payload(&[], 1),
        payload(&[], -1),
        payload(&[], 2147483641),
    ] {
        assert!(!bit_payload_valid(&malformed), "{:?}", parts(&malformed));
    }
}

#[test]
fn text_reads_into_the_packed_form_and_prints_back() {
    for digits in samples() {
        for prefix in ["", "b", "B"] {
            let BitValue::Value(read) = bit_from_literal(&format!("{prefix}{digits}")) else {
                panic!("{digits} was not read");
            };
            assert_eq!(parts(&read), parts(&packed(&digits)), "{digits}");
        }
        assert_eq!(shown(value(&digits)), Ok(digits));
    }
    for (text, digits) in [
        ("x", ""),
        ("X1f", "00011111"),
        ("x1F5", "000111110101"),
        ("xdeadBEEF", "11011110101011011011111011101111"),
    ] {
        assert_eq!(
            shown(bit_from_literal(text)),
            Ok(digits.to_owned()),
            "{text}"
        );
    }
    for (text, message) in [
        ("012", "\"2\" is not a valid binary digit"),
        (" 01", "\" \" is not a valid binary digit"),
        ("x1G", "\"G\" is not a valid hexadecimal digit"),
    ] {
        // 22P02
        assert_eq!(
            shown(bit_from_literal(text)),
            Err((3484946, message.to_owned())),
            "{text}"
        );
    }
}

// The server measures the text before it reads a digit.
#[test]
fn a_text_past_the_longest_bit_string_is_refused_before_its_digits_are_read() {
    let longer = format!("x{}g", "0".repeat(536870910));
    let refused = Err((
        8584704,
        "bit string length exceeds the maximum allowed (2147483640)".to_owned(),
    ));
    assert_eq!(shown(bit_from_literal(&longer)), refused);
}

#[test]
fn bytes_and_a_count_make_a_bit_string() {
    for digits in samples() {
        let made = packed(&digits);
        assert_eq!(
            shown(bit_from_bytes(made.bytes, i64::from(made.length))),
            Ok(digits)
        );
    }
    assert_eq!(shown(bit_from_bytes(vec![0xff], 3)), Ok("111".to_owned()));
    let state = |bytes, count| shown(bit_from_bytes(bytes, count)).map_err(|(state, _)| state);
    let code = |text| Err(u32::from_str_radix(text, 36).unwrap());
    assert_eq!(state(vec![], 1), code("08P01"));
    assert_eq!(state(vec![0, 0], 8), code("22P03"));
    assert_eq!(state(vec![], -1), code("22P03"));
    assert_eq!(state(vec![], 2147483641), code("54000"));
}

#[test]
fn an_element_holds_the_payload_of_its_bit_value() {
    for digits in ["", "101", "101101011"] {
        let element = array_element_from_bit(value(digits));
        let ArrayElement::Bit(held) = element.clone() else {
            panic!("{digits} did not become a bit element");
        };
        assert_eq!(parts(&held), parts(&packed(digits)));
        let BitValue::Value(restored) = array_element_to_bit(element) else {
            panic!("{digits} did not come back");
        };
        assert_eq!(parts(&restored), parts(&packed(digits)));
    }
}

#[test]
fn comparison_follows_the_digits() {
    let values = all(6).into_iter().chain(long()).collect::<Vec<_>>();
    for left in &values {
        for right in &values {
            // memcmp over the bytes both fill, then the shorter first.
            let (a, b) = (packed(left), packed(right));
            let shared = a.bytes.len().min(b.bytes.len());
            let expected = a.bytes[..shared]
                .cmp(&b.bytes[..shared])
                .then(left.len().cmp(&right.len())) as i32;
            let compared = number(sql__pg_catalog__bitcmp__2r1v(
                value(left),
                value(right),
                true,
                true,
            ))
            .unwrap();
            assert_eq!(compared.signum(), expected, "{left} {right}");
            assert_eq!(
                sql__pg_catalog__biteq__320u(value(left), value(right)) == BoolValue::Value(true),
                left == right
            );
            assert_eq!(
                sql__pg_catalog__varbitlt__xsv2(value(left), value(right))
                    == BoolValue::Value(true),
                expected < 0
            );
        }
    }
    // The first differing byte's difference, as memcmp of the padded bytes gives.
    assert_eq!(
        number(sql__pg_catalog__bitcmp__2r1v(
            value("1"),
            value("011"),
            true,
            false
        )),
        Ok(0x80 - 0x60)
    );
    assert_eq!(
        number(sql__pg_catalog__bitcmp__2r1v(
            value("01"),
            value("010"),
            true,
            false
        )),
        Ok(-1)
    );
}

#[test]
fn bitwise_operators_follow_the_digits() {
    let values = all(6).into_iter().chain(long()).collect::<Vec<_>>();
    for left in &values {
        let inverted: String = left
            .chars()
            .map(|digit| if digit == '1' { '0' } else { '1' })
            .collect();
        assert_eq!(
            shown(sql__pg_catalog__bitnot__xgta(value(left))),
            Ok(inverted)
        );
        assert_eq!(
            sql__pg_catalog__bit_count__fri1(value(left))
                == Int8Value::Value(left.chars().filter(|digit| *digit == '1').count() as i64),
            true
        );
        for right in &values {
            let combine = |pick: fn(bool, bool) -> bool| -> String {
                left.chars()
                    .zip(right.chars())
                    .map(|(a, b)| if pick(a == '1', b == '1') { '1' } else { '0' })
                    .collect()
            };
            let and = shown(sql__pg_catalog__bitand__mal6(value(left), value(right)));
            let or = shown(sql__pg_catalog__bitor__es93(value(left), value(right)));
            let xor = shown(sql__pg_catalog__bitxor__al74(value(left), value(right)));
            if left.len() == right.len() {
                assert_eq!(and, Ok(combine(|a, b| a && b)));
                assert_eq!(or, Ok(combine(|a, b| a || b)));
                assert_eq!(xor, Ok(combine(|a, b| a != b)));
            } else {
                // 22026
                let refusal = |word: &str| {
                    Err((
                        3452622,
                        format!("cannot {word} bit strings of different sizes"),
                    ))
                };
                assert_eq!(and, refusal("AND"));
                assert_eq!(or, refusal("OR"));
                assert_eq!(xor, refusal("XOR"));
            }
        }
    }
}

#[test]
fn shifts_keep_the_length_and_fill_with_zeros() {
    for digits in samples() {
        let length = digits.len() as i64;
        for distance in [
            -2147483648i64,
            -2147483647,
            -101,
            -66,
            -17,
            -9,
            -8,
            -7,
            -1,
            0,
            1,
            2,
            7,
            8,
            9,
            15,
            16,
            17,
            33,
            64,
            99,
            100,
            2147483647,
        ] {
            let moved = |towards_left: bool| -> String {
                (0..length)
                    .map(|index| {
                        let from = if towards_left {
                            index + distance
                        } else {
                            index - distance
                        };
                        if from >= 0 && from < length {
                            digits.as_bytes()[from as usize] as char
                        } else {
                            '0'
                        }
                    })
                    .collect()
            };
            assert_eq!(
                shown(sql__pg_catalog__bitshiftleft__qf9d(
                    value(&digits),
                    Int4Value::Value(distance as i32)
                )),
                Ok(moved(true)),
                "{digits} << {distance}"
            );
            assert_eq!(
                shown(sql__pg_catalog__bitshiftright__hgyn(
                    value(&digits),
                    Int4Value::Value(distance as i32)
                )),
                Ok(moved(false)),
                "{digits} >> {distance}"
            );
        }
    }
}

#[test]
fn concatenation_substring_overlay_and_position_follow_the_digits() {
    let values = all(5).into_iter().chain(long()).collect::<Vec<_>>();
    for left in &values {
        for right in &values {
            assert_eq!(
                shown(sql__pg_catalog__bitcat__t5mn(value(left), value(right))),
                Ok(format!("{left}{right}"))
            );
            let found = if left.is_empty() || right.len() > left.len() {
                0
            } else {
                left.find(right.as_str()).map_or(0, |at| at as i32 + 1)
            };
            assert_eq!(
                number(sql__pg_catalog__position__93b9(value(left), value(right))),
                Ok(found),
                "{right} in {left}"
            );
        }
    }
    for digits in all(7).into_iter().chain(long()) {
        let length = digits.len() as i64;
        for start in [
            -2147483648i64,
            -3,
            0,
            1,
            2,
            3,
            8,
            9,
            10,
            17,
            64,
            65,
            101,
            2147483647,
        ] {
            let from = start.max(1);
            let rest = if from > length {
                ""
            } else {
                &digits[from as usize - 1..]
            };
            assert_eq!(
                shown(sql__pg_catalog__substring__dfdi(
                    value(&digits),
                    Int4Value::Value(start as i32)
                )),
                Ok(rest.to_owned()),
                "{digits} from {start}"
            );
            for count in [-1i64, 0, 1, 2, 7, 8, 9, 16, 33, 200, 2147483647] {
                let taken = sql__pg_catalog__substring__pr1e(
                    value(&digits),
                    Int4Value::Value(start as i32),
                    Int4Value::Value(count as i32),
                );
                if count < 0 {
                    // 22011
                    assert_eq!(
                        shown(taken),
                        Err((3452581, "negative substring length not allowed".to_owned()))
                    );
                    continue;
                }
                let end = if start + count > 2147483647 {
                    length + 1
                } else {
                    (start + count).min(length + 1)
                };
                let expected = if from > length || end <= from {
                    ""
                } else {
                    &digits[from as usize - 1..end as usize - 1]
                };
                assert_eq!(
                    shown(taken),
                    Ok(expected.to_owned()),
                    "{digits} from {start} for {count}"
                );
            }
        }
    }
    for digits in all(5).into_iter().chain(long()) {
        for patch in ["", "1", "010", "111111111"] {
            for start in [1usize, 2, 4, 9, 18] {
                for count in [0usize, 1, 3, 9] {
                    let head = &digits[..(start - 1).min(digits.len())];
                    let tail = &digits[(start - 1 + count).min(digits.len())..];
                    assert_eq!(
                        shown(sql__pg_catalog__overlay__moi0(
                            value(&digits),
                            value(patch),
                            Int4Value::Value(start as i32),
                            Int4Value::Value(count as i32),
                        )),
                        Ok(format!("{head}{patch}{tail}")),
                        "{digits} overlay {patch} from {start} for {count}"
                    );
                }
                let tail = &digits[(start - 1 + patch.len()).min(digits.len())..];
                let head = &digits[..(start - 1).min(digits.len())];
                assert_eq!(
                    shown(sql__pg_catalog__overlay__dac4(
                        value(&digits),
                        value(patch),
                        Int4Value::Value(start as i32),
                    )),
                    Ok(format!("{head}{patch}{tail}"))
                );
            }
        }
    }
}

#[test]
fn single_bits_are_read_and_replaced() {
    for digits in samples() {
        let length = digits.len() as i32;
        for position in [-1, 0, 1, 7, 8, 9, 16, 64, 99, 100] {
            // 2202E
            let refusal = Err((
                3452630,
                format!(
                    "bit index {position} out of valid range (0..{})",
                    length - 1
                ),
            ));
            let read = number(sql__pg_catalog__get_bit__ygqy(
                value(&digits),
                Int4Value::Value(position),
            ));
            if position < 0 || position >= length {
                assert_eq!(read, refusal.clone());
            } else {
                assert_eq!(
                    read,
                    Ok((digits.as_bytes()[position as usize] - b'0') as i32)
                );
            }
            for bit in [0, 1] {
                let written = shown(sql__pg_catalog__set_bit__2mfa(
                    value(&digits),
                    Int4Value::Value(position),
                    Int4Value::Value(bit),
                ));
                if position < 0 || position >= length {
                    assert_eq!(written, refusal.clone().map(|_| String::new()));
                } else {
                    let mut expected = digits.clone().into_bytes();
                    expected[position as usize] = b'0' + bit as u8;
                    assert_eq!(written, Ok(String::from_utf8(expected).unwrap()));
                }
            }
        }
    }
}

#[test]
fn length_coercion_pads_truncates_or_refuses() {
    for digits in samples() {
        let current = digits.len();
        for width in [1usize, 2, 7, 8, 9, 16, 17, 64, 65, 130] {
            let mut resized = digits.clone();
            resized.truncate(width);
            while resized.len() < width {
                resized.push('0');
            }
            assert_eq!(
                shown(sql__pg_catalog__bit__eqck(
                    value(&digits),
                    Int4Value::Value(width as i32),
                    BoolValue::Value(true)
                )),
                Ok(resized),
                "{digits} to bit({width})"
            );
            let mut shortened = digits.clone();
            shortened.truncate(width);
            assert_eq!(
                shown(sql__pg_catalog__varbit__7ap7(
                    value(&digits),
                    Int4Value::Value(width as i32),
                    BoolValue::Value(true)
                )),
                Ok(shortened),
                "{digits} to varbit({width})"
            );
            let assigned = shown(sql__pg_catalog__bit__eqck(
                value(&digits),
                Int4Value::Value(width as i32),
                BoolValue::Value(false),
            ));
            if current == width {
                assert_eq!(assigned, Ok(digits.clone()));
            } else {
                // 22026
                assert_eq!(
                    assigned,
                    Err((
                        3452622,
                        format!("bit string length {current} does not match type bit({width})")
                    ))
                );
            }
            let assigned = shown(sql__pg_catalog__varbit__7ap7(
                value(&digits),
                Int4Value::Value(width as i32),
                BoolValue::Value(false),
            ));
            if current <= width {
                assert_eq!(assigned, Ok(digits.clone()));
            } else {
                // 22001
                assert_eq!(
                    assigned,
                    Err((
                        3452545,
                        format!("bit string too long for type bit varying({width})")
                    ))
                );
            }
        }
    }
}

#[test]
fn integers_convert_through_their_twos_complement_bits() {
    let digits_of = |input: i64, width: usize| -> String {
        (0..width)
            .map(|index| {
                let place = width - 1 - index;
                let set = if place >= 64 {
                    input < 0
                } else {
                    input >> place & 1 == 1
                };
                if set {
                    '1'
                } else {
                    '0'
                }
            })
            .collect()
    };
    let numbers = [
        0i64,
        1,
        -1,
        5,
        -6,
        255,
        256,
        -129,
        2147483647,
        -2147483648,
        4294967295,
        9223372036854775807,
        -9223372036854775808,
        0x0123456789abcdef,
    ];
    for input in numbers {
        for width in [1usize, 2, 7, 8, 9, 31, 32, 33, 63, 64, 65, 71, 72, 73, 200] {
            let encoded =
                sql__pg_catalog__bit__1ahy(Int8Value::Value(input), Int4Value::Value(width as i32));
            assert_eq!(
                shown(encoded.clone()),
                Ok(digits_of(input, width)),
                "{input} {width}"
            );
            let decoded = sql__pg_catalog__int8__09r6(encoded);
            if width > 64 {
                let Int8Value::Error(error) = decoded else {
                    panic!("{width} bits became a bigint");
                };
                assert_eq!(
                    (error.state, error.message.as_str()),
                    (3452547, "bigint out of range")
                );
            } else {
                let expected = if width == 64 {
                    input
                } else {
                    input & (((1u64 << width) - 1) as i64)
                };
                assert!(decoded == Int8Value::Value(expected), "{input} {width}");
            }
            if input >= -2147483648 && input <= 2147483647 {
                let narrow = sql__pg_catalog__bit__m5gi(
                    Int4Value::Value(input as i32),
                    Int4Value::Value(width as i32),
                );
                assert_eq!(shown(narrow.clone()), Ok(digits_of(input, width)));
                let decoded = number(sql__pg_catalog__int4__lp2l(narrow));
                if width > 32 {
                    assert_eq!(decoded, Err((3452547, "integer out of range".to_owned())));
                } else {
                    let expected = if width == 32 {
                        input as i32
                    } else {
                        (input & (((1u64 << width) - 1) as i64)) as i32
                    };
                    assert_eq!(decoded, Ok(expected), "{input} {width}");
                }
            }
        }
    }
}

#[test]
fn the_binary_form_is_the_count_and_the_payload_bytes() {
    for digits in samples() {
        let payload = packed(&digits);
        let mut wire = (payload.length as u32).to_be_bytes().to_vec();
        wire.extend(&payload.bytes);
        let ByteaValue::Value(sent) = sql__pg_catalog__varbit_send__yt0j(value(&digits)) else {
            panic!("{digits} was not sent");
        };
        assert_eq!(sent, wire, "{digits}");
        let ByteaValue::Value(sent) = sql__pg_catalog__bit_send__1fyo(value(&digits)) else {
            panic!("{digits} was not sent");
        };
        assert_eq!(sent, wire, "{digits}");
        // Bits past the count are cleared as they arrive.
        let mut padded = wire.clone();
        if payload.length % 8 != 0 {
            *padded.last_mut().unwrap() |= 0xff >> (payload.length % 8);
        }
        for message in [wire, padded] {
            let received = sql__pg_catalog__varbit_recv__ulp5(
                ByteaValue::Value(message),
                OidValue::Null,
                Int4Value::Value(-1),
                true,
            );
            assert_eq!(shown(received), Ok(digits.clone()));
        }
    }
    assert!(
        sql__pg_catalog__bit_send__1fyo(value("101")) == ByteaValue::Value(vec![0, 0, 0, 3, 0xa0])
    );
    assert!(
        sql__pg_catalog__varbit_send__yt0j(value("101101011"))
            == ByteaValue::Value(vec![0, 0, 0, 9, 0xb5, 0x80])
    );
}

// Payloads PostgreSQL never stores.
fn malformed() -> Vec<BitPayload> {
    vec![
        BitPayload {
            bytes: vec![0xbf],
            length: 3,
        },
        BitPayload {
            bytes: vec![0xb5],
            length: 9,
        },
        BitPayload {
            bytes: vec![0xa0, 0],
            length: 3,
        },
        BitPayload {
            bytes: vec![],
            length: -1,
        },
    ]
}

fn range(lower: BitPayload) -> RangeValue {
    make_coerced_range_value(RangePayload {
        type_name: "public.flagrange".to_owned(),
        element_type: VARBIT.to_owned(),
        element_kind: 14,
        enum_labels: String::new(),
        enum_count: -1,
        bound_profile: empty_range_bound_context(),
        support: range_unknown_support(),
        empty: false,
        lower_inclusive: true,
        upper_inclusive: false,
        bounds: vec![ArrayElement::Bit(lower), ArrayElement::Null],
    })
}

fn plan() -> CompositeTypePlan {
    let profile = append_range_bound_profile(
        empty_range_bound_context(),
        VARBIT,
        14,
        0,
        false,
        "",
        0,
        "",
        -1,
    );
    let row = append_composite_type_node(
        empty_composite_type_plan(),
        "public.flagged",
        44,
        "",
        0,
        empty_range_bound_context(),
    );
    append_composite_type_field(
        append_composite_type_node(row, VARBIT, 14, "", 0, profile),
        0,
        1,
    )
}

fn composite(field: BitPayload) -> CompositeValue {
    composite_from_coerced_plan(
        CompositeValue::Value(CompositePayload {
            type_name: "public.flagged".to_owned(),
            fields: vec![ArrayElement::Bit(field)],
        }),
        plan(),
    )
}

#[test]
fn a_range_refuses_a_malformed_bit_bound() {
    for payload in malformed() {
        let seen = parts(&payload);
        assert!(
            matches!(range(payload), RangeValue::Unimplemented),
            "{seen:?}"
        );
    }
    for digits in ["", "101", "101101011"] {
        assert!(
            matches!(range(packed(digits)), RangeValue::Value(_)),
            "{digits}"
        );
    }
}

#[test]
fn a_composite_refuses_a_malformed_bit_field() {
    for payload in malformed() {
        let seen = parts(&payload);
        assert!(
            matches!(composite(payload), CompositeValue::Unimplemented),
            "{seen:?}"
        );
    }
    for digits in ["", "101", "101101011"] {
        let CompositeValue::Value(payload) = composite(packed(digits)) else {
            panic!("{digits} was refused");
        };
        let ArrayElement::Bit(field) = &payload.fields[0] else {
            panic!("{digits} did not stay a bit string");
        };
        assert_eq!(parts(field), parts(&packed(digits)));
    }
}

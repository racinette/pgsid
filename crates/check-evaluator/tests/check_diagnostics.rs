use pgsid_check_evaluator::{
    check_requirement_filter, check_requirement_for_outcome, check_requirement_merge,
    check_requirement_message, check_requirement_waits, BoolValue, CheckOutcome, TextValue,
};

#[test]
fn requirement_masks_preserve_independent_causes_and_opaque_inputs() {
    assert_eq!(check_requirement_merge(1, 16), 17);
    assert_eq!(check_requirement_merge(16, 32), 48);
    assert_eq!(check_requirement_merge(16, 16), 16);
    assert_eq!(check_requirement_merge(511, 256), 511);
    assert_eq!(check_requirement_merge(511, 512), 1023);
    assert_eq!(check_requirement_merge(1023, 1024), 2047);
    for invalid in [-1, -2, i32::MIN, 2048, i32::MAX] {
        assert_eq!(check_requirement_merge(invalid, 16), -1);
        assert_eq!(check_requirement_merge(16, invalid), -1);
        assert!(matches!(check_requirement_message(invalid), TextValue::Unknown));
    }
}

#[test]
fn known_results_clear_requirements_but_partial_arrays_retain_them() {
    for outcome in [CheckOutcome::True, CheckOutcome::False, CheckOutcome::Null] {
        assert_eq!(check_requirement_for_outcome(outcome, 16), 0);
    }
    assert_eq!(check_requirement_for_outcome(CheckOutcome::Unknown, 16), 16);
    assert_eq!(check_requirement_filter(BoolValue::Value(false), 16, false), 0);
    assert_eq!(check_requirement_filter(BoolValue::Value(false), 16, true), 16);
    assert_eq!(check_requirement_filter(BoolValue::Unknown, 0, false), -1);
}

#[test]
fn requirement_messages_distinguish_missing_implementation_from_execution_context() {
    for (code, expected) in [
        (1, "xpathPowerOfTenBits"),
        (2, "cyclic XML traversal"),
        (4, "not implemented"),
        (8, "xpathRecursionLimit"),
        (16, "extraFloatDigits"),
        (32, "notation ordering"),
        (64, "serverEncoding: UTF8"),
        (128, "original XML storage"),
        (256, "namespace mapping values"),
        (512, "longest string or array"),
        (1024, "mathLibrary: musl"),
    ] {
        let TextValue::Value(message) = check_requirement_message(code) else {
            panic!("missing diagnostic for {code}");
        };
        assert!(message.contains(expected), "{code}: {message}");
    }
    let TextValue::Value(message) = check_requirement_message(17) else { panic!("missing combined diagnostic") };
    assert!(message.contains("extraFloatDigits") && message.contains("xpathPowerOfTenBits"));
    assert!(matches!(check_requirement_message(0), TextValue::Unknown));
}

#[test]
fn requirement_waits_name_only_the_declarable_settings() {
    let waits = |code: i32| -> Vec<String> {
        check_requirement_waits(code)
            .into_iter()
            .map(|wait| match wait {
                TextValue::Value(name) => name,
                _ => panic!("a wait without a name for {code}"),
            })
            .collect()
    };
    assert_eq!(waits(1), ["sql.codegen.checks.xpathPowerOfTenBits"]);
    assert_eq!(waits(8), ["sql.codegen.checks.xpathRecursionLimit"]);
    assert_eq!(waits(16), ["sql.codegen.checks.extraFloatDigits"]);
    assert_eq!(waits(64), ["sql.codegen.checks.serverEncoding"]);
    assert_eq!(waits(1024), ["sql.codegen.checks.mathLibrary"]);
    for code in [2, 4, 32, 128, 256, 512] {
        assert!(waits(code).is_empty(), "{code}");
    }
    assert_eq!(
        waits(2047),
        [
            "sql.codegen.checks.xpathPowerOfTenBits",
            "sql.codegen.checks.xpathRecursionLimit",
            "sql.codegen.checks.extraFloatDigits",
            "sql.codegen.checks.serverEncoding",
            "sql.codegen.checks.mathLibrary",
        ]
    );
    for invalid in [-1, 0, 2048] {
        assert!(waits(invalid).is_empty(), "{invalid}");
    }
    for bit in 0..11 {
        let code = 1 << bit;
        let TextValue::Value(message) = check_requirement_message(code) else { panic!("missing diagnostic for {code}") };
        for wait in waits(code) {
            assert!(message.contains(&wait), "{code}: {message}");
        }
    }
}

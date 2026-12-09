const XPATH_NUMBER_MATH_LIBRARY: i32 = 13;

fn xpath_number_rounded(work: NumericWork, scale: i32) -> NumericWork {
    let digits: Vec<char> = work.digits.chars().collect();
    let wanted = work.weight+scale+1;
    let mut mode: i32 = 1;
    if wanted > 0 {
        let index = usize::try_from(wanted).unwrap_or(0);
        if index < digits.len() && digits[index] == '5' {
            let mut cursor = index+1; let mut tie = true;
            while cursor < digits.len() { if digits[cursor] != '0' { tie = false; }; cursor += 1; }
            if tie && numeric_wire_decimal_digit(digits[index-1])%2 == 0 { mode = 0; };
        };
    };
    numeric_work_rounded(work,scale,mode)
}

fn xpath_number_nearest_integer(value: f64) -> i32 {
    if value >= 0.0f64 { return (value+0.5f64) as i32; };
    (value-0.5f64) as i32
}

fn xpath_number_format_decimal(number: f64, exact: NumericWork, places: i32) -> String {
    let mut scale = 15-places;
    if places > 0 { scale = scale-1; };
    let rounded = xpath_number_rounded(exact,scale);
    let mut output = String::new();
    if number < 0.0f64 { output.push('-'); };
    let minimum = numeric_work_min_scale(rounded.clone());
    let result = NumericWork { valid: true, special: 1, sign: 1, weight: rounded.weight, scale: minimum, digits: rounded.digits };
    let text = numeric_work_text(result); output.push_str(text.as_str()); output
}

// libxml2's xmlXPathFormatNumber (identical across v2.9.5 through v2.15+/master): uses (int)log10
// for regular notation in [1e-5, 1e9], which can differ across math libraries within a few ULPs of
// a nonzero integer logarithm.
fn xpath_number_string_value(bits: i64, musl: bool) -> XPathValue {
    let number = f64::from_bits(bits as u64);
    if number != number { return xpath_value_string("NaN".to_owned()); };
    let infinity = 1.0f64/0.0f64;
    if number == infinity { return xpath_value_string("Infinity".to_owned()); };
    if number == -infinity { return xpath_value_string("-Infinity".to_owned()); };
    if number == 0.0f64 { return xpath_value_string("0".to_owned()); };
    if number > -2147483648.0f64 && number < 2147483647.0f64 {
        let integer = number as i32;
        if number == integer as f64 { return xpath_value_string(text_signed_number(integer as i64)); };
    };
    let absolute = number.abs();
    let exact = float_exact_decimal(absolute);
    let scientific = absolute > 1000000000.0f64 || absolute < 0.00001f64;
    if scientific {
        let scale = 14-exact.weight;
        let rounded = xpath_number_rounded(exact,scale);
        let mut output = String::new();
        if number < 0.0f64 { output.push('-'); };
        let digits: Vec<char> = rounded.digits.as_str().chars().collect();
        if digits.len() > 0 { output.push(digits[0]); };
        if digits.len() > 1 {
            output.push('.'); let mut position: usize = 1;
            while position < digits.len() { output.push(digits[position]); position += 1; }
        };
        output.push('e');
        let mut exponent = rounded.weight;
        if exponent >= 0 { output.push('+'); } else { output.push('-'); exponent = 0-exponent; };
        if exponent < 10 { output.push('0'); };
        let text = text_number(exponent,10); output.push_str(text.as_str());
        return xpath_value_string(output);
    };
    let log_value = musl_log10(absolute);
    let places = log_value as i32;
    let primary = xpath_number_format_decimal(number,exact.clone(),places);
    if musl == false && numeric_var_near_integer(log_value,0.0000000000001f64) {
        let nearest = xpath_number_nearest_integer(log_value);
        if nearest != 0 {
            let mut alternate = nearest;
            if places == nearest {
                if nearest > 0 { alternate = nearest-1; } else { alternate = nearest+1; };
            };
            let other = xpath_number_format_decimal(number,exact,alternate);
            if other != primary { return xpath_value_empty(XPATH_KIND_STRING,XPATH_NUMBER_MATH_LIBRARY); };
        };
    };
    xpath_value_string(primary)
}

fn xpath_number_string(bits: i64) -> String {
    let value = xpath_number_string_value(bits,true); value.text
}

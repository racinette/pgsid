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

#[derive(Clone, PartialEq, Eq)]
pub enum Int2Value {
    Unknown,
    Unimplemented,
    Null,
    Value(i32),
    Error(SqlError),
}

pub fn make_int2_value(value: i32) -> Int2Value {
    let unresolved_flavor: i32 = 0;
    if value < -32768 || value > 32767 {
        return int2_unresolved(unresolved_flavor);
    }
    Int2Value::Value(value)
}

#[derive(Clone, PartialEq, Eq)]
pub enum Int4Value {
    Unknown,
    Unimplemented,
    Null,
    Value(i32),
    Error(SqlError),
}

#[derive(Clone, PartialEq, Eq)]
pub enum Int8Value {
    Unknown,
    Unimplemented,
    Null,
    Value(i64),
    Error(SqlError),
}

const TIMESTAMP_FIELD_OVERFLOW: u32 = 3452552;

fn timestamp_microseconds_valid(value: i64) -> bool {
    value == -9223372036854775808i64
        || value == 9223372036854775807i64
        || (value >= -211813488000000000i64 && value < 9223371331200000000i64)
}

#[derive(Clone, PartialEq, Eq)]
pub enum TimestampValue {
    Unknown,
    Unimplemented,
    Null,
    Value(i64),
    Error(SqlError),
}

pub fn make_timestamp_value(value: i64) -> TimestampValue {
    if timestamp_microseconds_valid(value) == false {
        return TimestampValue::Error(make_sql_error_message(
            TIMESTAMP_FIELD_OVERFLOW,
            "timestamp out of range",
        ));
    }
    TimestampValue::Value(value)
}

pub fn make_stored_timestamp_value(value: i64) -> TimestampValue {
    if value >= -211814092800000000i64 && value <= 9223371331200000000i64 {
        return TimestampValue::Value(value);
    };
    make_timestamp_value(value)
}

#[derive(Clone, PartialEq, Eq)]
pub enum TimestamptzValue {
    Unknown,
    Unimplemented,
    Null,
    Value(i64),
    Error(SqlError),
}

pub fn make_timestamptz_value(value: i64) -> TimestamptzValue {
    if timestamp_microseconds_valid(value) == false {
        return TimestamptzValue::Error(make_sql_error_message(
            TIMESTAMP_FIELD_OVERFLOW,
            "timestamp out of range",
        ));
    }
    TimestamptzValue::Value(value)
}

pub fn make_stored_timestamptz_value(value: i64) -> TimestamptzValue {
    if value == 9223371331200000000i64 {
        return TimestamptzValue::Value(value);
    };
    make_timestamptz_value(value)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct EnumPayload {
    pub ordinal: i32,
    pub label_oid: i64,
}

#[derive(Clone, PartialEq, Eq)]
pub enum EnumValue {
    Unknown,
    Unimplemented,
    Null,
    Value(EnumPayload),
    Error(SqlError),
}

pub fn make_enum_value(value: i32) -> EnumValue {
    EnumValue::Value(EnumPayload {
        ordinal: value,
        label_oid: 0i64,
    })
}

#[derive(Clone, PartialEq, Eq)]
pub enum DateValue {
    Unknown,
    Unimplemented,
    Null,
    Value(i32),
    Error(SqlError),
}

pub fn make_date_value(value: i32) -> DateValue {
    if value != -2147483647 - 1 && value != 2147483647 {
        if value < -2451545 || value >= 2145031949 {
            return DateValue::Error(make_sql_error_message(
                DATE_FIELD_OVERFLOW,
                "date out of range",
            ));
        }
    }
    DateValue::Value(value)
}

pub fn make_stored_date_value(value: i32) -> DateValue {
    if value >= -2451552 && value < -2451545 {
        return DateValue::Value(value);
    };
    make_date_value(value)
}

#[derive(Clone, PartialEq, Eq)]
pub enum TextValue {
    Unknown,
    Unimplemented,
    Null,
    Value(String),
    Error(SqlError),
    NonNull,
}

#[derive(Clone)]
pub struct XmlKnowledge {
    pub document: BoolValue,
    pub content: BoolValue,
}

#[derive(Clone)]
pub enum XmlValue {
    Unknown,
    Unimplemented,
    Null,
    Value(String),
    RenderedText(String),
    Error(SqlError),
    NonNull(XmlKnowledge),
}

pub fn make_xml_value(source: &str) -> XmlValue {
    let unresolved_flavor: i32 = 0;
    let characters: Vec<char> = source.chars().collect();
    let mut index: usize = 0;
    while index < characters.len() {
        if characters[index] == '\0' {
            return xml_unresolved(unresolved_flavor);
        };
        index += 1;
    }
    XmlValue::Value(source.to_owned())
}

pub fn xml_from_rendered_text(input: TextValue) -> XmlValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input { return XmlValue::Error(error); };
    if let TextValue::Null = input { return XmlValue::Null; };
    if let TextValue::Value(value) = input {
        let checked = make_xml_value(value.as_str());
        if let XmlValue::Value(source) = checked { return XmlValue::RenderedText(source); };
    };
    xml_unresolved(unresolved_flavor)
}

pub fn make_xml_knowledge(document: BoolValue, content: BoolValue) -> XmlValue {
    let mut unresolved_flavor: i32 = 0;
    if let BoolValue::Unknown = document { unresolved_flavor = 1; };
    if let BoolValue::Unknown = content { unresolved_flavor = 1; };
    if let BoolValue::Unimplemented = document { unresolved_flavor = 2; };
    if let BoolValue::Unimplemented = content { unresolved_flavor = 2; };
    let mut valid_document = document == BoolValue::Unknown || document == BoolValue::Unimplemented;
    let mut valid_content = content == BoolValue::Unknown || content == BoolValue::Unimplemented;
    if let BoolValue::Value(_) = document { valid_document = true; };
    if let BoolValue::Value(_) = content { valid_content = true; };
    if valid_document == false || valid_content == false { return xml_unresolved(unresolved_flavor); };
    if document == BoolValue::Value(true) && content == BoolValue::Value(false) { return xml_unresolved(unresolved_flavor); };
    let mut actual_document = document.clone();
    let mut actual_content = content.clone();
    if document == BoolValue::Value(true) { actual_content = BoolValue::Value(true); };
    if content == BoolValue::Value(false) { actual_document = BoolValue::Value(false); };
    XmlValue::NonNull(XmlKnowledge { document: actual_document, content: actual_content })
}

pub fn make_int4_value(value: i32) -> Int4Value {
    Int4Value::Value(value)
}

pub fn make_int8_value(value: i64) -> Int8Value {
    Int8Value::Value(value)
}

pub fn make_text_value(value: &str) -> TextValue {
    TextValue::Value(value.to_owned())
}

pub fn bool_null() -> BoolValue {
    BoolValue::Null
}

pub fn make_bool_value(value: bool) -> BoolValue {
    BoolValue::Value(value)
}

#[derive(Clone, PartialEq, Eq)]
pub enum CheckOutcome {
    True,
    False,
    Null,
    Unknown,
    Unimplemented,
    Error(SqlError),
}

// An error the server raises: its SQLSTATE, and the message the server gives with it; empty where
// the error came from elsewhere with its SQLSTATE alone, which then reads as that SQLSTATE's.
#[derive(Clone, PartialEq, Eq)]
pub struct SqlError {
    pub state: u32,
    pub message: String,
}

#[derive(Clone, PartialEq, Eq)]
pub enum OptionalSqlError {
    None,
    Error(SqlError),
}

pub fn make_sql_error(state: u32) -> SqlError {
    SqlError { state: state, message: String::new() }
}

// The error a raising site gives: its SQLSTATE and the message the server's report there prints.
pub fn make_sql_error_message(state: u32, message: &str) -> SqlError {
    SqlError { state: state, message: message.to_owned() }
}

pub fn make_sql_error_owned(state: u32, message: String) -> SqlError {
    SqlError { state: state, message: message }
}

pub fn sql_error_invalid_input(type_name: &str, value: &str) -> SqlError {
    let mut message = "invalid input syntax for type ".to_owned();
    message.push_str(type_name);
    message.push_str(": \"");
    message.push_str(value);
    message.push('"');
    SqlError { state: SQL_ERROR_INVALID_TEXT_REPRESENTATION, message: message }
}

#[derive(Clone, PartialEq, Eq)]
pub struct SqlErrorDescription {
    pub message: String,
}

const SQL_ERROR_NUMERIC_OUT_OF_RANGE: u32 = 3452547;

const SQL_ERROR_NOT_NULL_VIOLATION: u32 = 3505682;

const SQL_ERROR_CHECK_VIOLATION: u32 = 3505720;

const SQL_ERROR_DATATYPE_MISMATCH: u32 = 6822148;

const SQL_ERROR_CARDINALITY_VIOLATION: u32 = 3405888;

const SQL_ERROR_NULL_VALUE_NOT_ALLOWED: u32 = 3452548;

const SQL_ERROR_INVALID_DATETIME_FORMAT: u32 = 3452551;

const SQL_ERROR_DATETIME_FIELD_OVERFLOW: u32 = 3452552;

const SQL_ERROR_TIMEZONE_DISPLACEMENT: u32 = 3452553;

const SQL_ERROR_INVALID_USE_OF_ESCAPE: u32 = 3452556;

const SQL_ERROR_ZERO_LENGTH_CHARACTER_STRING: u32 = 3452559;

const SQL_ERROR_INVALID_XML_DOCUMENT: u32 = 3452566;

const SQL_ERROR_NOT_XML_DOCUMENT: u32 = 3452565;

const SQL_ERROR_INVALID_XML_CONTENT: u32 = 3452567;

const SQL_ERROR_INVALID_XML_COMMENT: u32 = 3452572;

const SQL_ERROR_INVALID_XML_PROCESSING_INSTRUCTION: u32 = 3452573;

const SQL_ERROR_DIVISION_BY_ZERO: u32 = 3452582;

const SQL_ERROR_INVALID_FRAME_SIZE: u32 = 3452583;

const SQL_ERROR_SUBSTRING: u32 = 3452581;

const SQL_ERROR_INVALID_REGEX: u32 = 3452591;

const SQL_ERROR_INVALID_LOGARITHM: u32 = 3452594;

const SQL_ERROR_INVALID_POWER: u32 = 3452595;

const SQL_ERROR_INVALID_WIDTH_BUCKET: u32 = 3452596;

const SQL_ERROR_INVALID_PARAMETER: u32 = 3452619;

const SQL_ERROR_INVALID_ESCAPE: u32 = 3452621;

const SQL_ERROR_INVALID_TEXT_REPRESENTATION: u32 = 3484946;

const SQL_ERROR_UNDEFINED_OBJECT: u32 = 6820852;

const SQL_ERROR_SYNTAX: u32 = 6819553;

const SQL_ERROR_STRING_LENGTH_MISMATCH: u32 = 3452622;

const SQL_ERROR_STRING_RIGHT_TRUNCATION: u32 = 3452545;

const SQL_ERROR_ARRAY_SUBSCRIPT: u32 = 3452630;

const SQL_ERROR_FEATURE_NOT_SUPPORTED: u32 = 466560;

const SQL_ERROR_PROGRAM_LIMIT: u32 = 8584704;

const SQL_ERROR_INTERNAL: u32 = 56966976;

const SQL_ERROR_OBJECT_NOT_READY: u32 = 8631360;

const SQL_ERROR_JSON_DATETIME: u32 = 3452653;

const SQL_ERROR_JSON_NON_NUMERIC: u32 = 3452658;

const SQL_ERROR_JSON_SUBSCRIPT: u32 = 3452655;

const SQL_ERROR_JSON_ARRAY: u32 = 3452661;

const SQL_ERROR_JSON_MEMBER: u32 = 3452662;

const SQL_ERROR_JSON_NUMBER: u32 = 3452663;

const SQL_ERROR_JSON_OBJECT: u32 = 3452664;

const SQL_ERROR_JSON_SINGLETON: u32 = 3452660;

pub fn sql_error_message(error: SqlError) -> SqlErrorDescription {
    if error.message.as_str() != "" { return SqlErrorDescription { message: error.message }; }
    if error.state == SQL_ERROR_DATATYPE_MISMATCH { return SqlErrorDescription { message: "could not convert row type".to_owned() }; }
    if error.state == SQL_ERROR_ZERO_LENGTH_CHARACTER_STRING {
        return SqlErrorDescription { message: "zero-length character string".to_owned() };
    }
    if error.state == SQL_ERROR_INVALID_XML_PROCESSING_INSTRUCTION { return SqlErrorDescription { message: "invalid XML processing instruction".to_owned() }; }
    if error.state == SQL_ERROR_NOT_XML_DOCUMENT { return SqlErrorDescription { message: "not an XML document".to_owned() }; }
    if error.state == SQL_ERROR_INVALID_XML_DOCUMENT {
        return SqlErrorDescription { message: "invalid XML document".to_owned() };
    }
    if error.state == SQL_ERROR_INVALID_XML_CONTENT {
        return SqlErrorDescription { message: "invalid XML content".to_owned() };
    }
    if error.state == SQL_ERROR_INVALID_XML_COMMENT {
        return SqlErrorDescription { message: "invalid XML comment".to_owned() };
    }
    if error.state == SQL_ERROR_CARDINALITY_VIOLATION {
        return SqlErrorDescription {
            message: "cardinality violation".to_owned(),
        };
    }
    if error.state == SQL_ERROR_NOT_NULL_VIOLATION {
        return SqlErrorDescription {
            message: "not-null constraint violation".to_owned(),
        };
    }
    if error.state == SQL_ERROR_CHECK_VIOLATION {
        return SqlErrorDescription {
            message: "check constraint violation".to_owned(),
        };
    }
    if error.state == SQL_ERROR_OBJECT_NOT_READY {
        return SqlErrorDescription {
            message: "object not in prerequisite state".to_owned(),
        };
    }
    if error.state == SQL_ERROR_NULL_VALUE_NOT_ALLOWED {
        return SqlErrorDescription {
            message: "null value not allowed".to_owned(),
        };
    }
    if error.state == SQL_ERROR_JSON_DATETIME {
        return SqlErrorDescription {
            message: "invalid argument for SQL/JSON datetime function".to_owned(),
        };
    }
    if error.state == SQL_ERROR_JSON_NON_NUMERIC {
        return SqlErrorDescription {
            message: "non-numeric SQL/JSON item".to_owned(),
        };
    }
    if error.state == SQL_ERROR_JSON_SUBSCRIPT {
        return SqlErrorDescription {
            message: "invalid SQL/JSON subscript".to_owned(),
        };
    }
    if error.state == SQL_ERROR_JSON_ARRAY {
        return SqlErrorDescription {
            message: "SQL/JSON array not found".to_owned(),
        };
    }
    if error.state == SQL_ERROR_JSON_MEMBER {
        return SqlErrorDescription {
            message: "SQL/JSON member not found".to_owned(),
        };
    }
    if error.state == SQL_ERROR_JSON_NUMBER {
        return SqlErrorDescription {
            message: "SQL/JSON number not found".to_owned(),
        };
    }
    if error.state == SQL_ERROR_JSON_OBJECT {
        return SqlErrorDescription {
            message: "SQL/JSON object not found".to_owned(),
        };
    }
    if error.state == SQL_ERROR_JSON_SINGLETON {
        return SqlErrorDescription {
            message: "singleton SQL/JSON item required".to_owned(),
        };
    }
    if error.state == SQL_ERROR_SYNTAX {
        return SqlErrorDescription {
            message: "syntax error".to_owned(),
        };
    }
    if error.state == SQL_ERROR_UNDEFINED_OBJECT {
        return SqlErrorDescription {
            message: "undefined object".to_owned(),
        };
    }
    if error.state == SQL_ERROR_FEATURE_NOT_SUPPORTED {
        return SqlErrorDescription {
            message: "feature not supported".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INVALID_FRAME_SIZE {
        return SqlErrorDescription {
            message: "invalid preceding or following size".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INVALID_ESCAPE {
        return SqlErrorDescription {
            message: "invalid escape sequence".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INVALID_USE_OF_ESCAPE {
        return SqlErrorDescription {
            message: "invalid use of escape character".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INTERNAL {
        return SqlErrorDescription {
            message: "internal error".to_owned(),
        };
    }
    if error.state == SQL_ERROR_SUBSTRING {
        return SqlErrorDescription {
            message: "substring error".to_owned(),
        };
    }
    if error.state == SQL_ERROR_ARRAY_SUBSCRIPT {
        return SqlErrorDescription {
            message: "array subscript error".to_owned(),
        };
    }
    if error.state == SQL_ERROR_PROGRAM_LIMIT {
        return SqlErrorDescription {
            message: "program limit exceeded".to_owned(),
        };
    }
    if error.state == SQL_ERROR_STRING_RIGHT_TRUNCATION {
        return SqlErrorDescription {
            message: "string data right truncation".to_owned(),
        };
    }
    if error.state == SQL_ERROR_STRING_LENGTH_MISMATCH {
        return SqlErrorDescription {
            message: "string data length mismatch".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INVALID_TEXT_REPRESENTATION {
        return SqlErrorDescription {
            message: "invalid text representation".to_owned(),
        };
    }
    if error.state == SQL_ERROR_NUMERIC_OUT_OF_RANGE {
        return SqlErrorDescription {
            message: "numeric value out of range".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INVALID_DATETIME_FORMAT {
        return SqlErrorDescription {
            message: "invalid date/time format".to_owned(),
        };
    }
    if error.state == SQL_ERROR_DATETIME_FIELD_OVERFLOW {
        return SqlErrorDescription {
            message: "date/time field value out of range".to_owned(),
        };
    }
    if error.state == SQL_ERROR_TIMEZONE_DISPLACEMENT {
        return SqlErrorDescription {
            message: "time zone displacement out of range".to_owned(),
        };
    }
    if error.state == SQL_ERROR_DIVISION_BY_ZERO {
        return SqlErrorDescription {
            message: "division by zero".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INVALID_LOGARITHM {
        return SqlErrorDescription {
            message: "invalid argument for logarithm".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INVALID_POWER {
        return SqlErrorDescription {
            message: "invalid argument for power function".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INVALID_WIDTH_BUCKET {
        return SqlErrorDescription {
            message: "invalid argument for width_bucket function".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INVALID_REGEX {
        return SqlErrorDescription {
            message: "invalid regular expression".to_owned(),
        };
    }
    if error.state == SQL_ERROR_INVALID_PARAMETER {
        return SqlErrorDescription {
            message: "invalid parameter value".to_owned(),
        };
    }
    SqlErrorDescription {
        message: "SQL evaluation failed".to_owned(),
    }
}

#[derive(Clone, PartialEq, Eq)]
pub enum BoolValue {
    Unknown,
    Unimplemented,
    Null,
    Value(bool),
    Error(SqlError),
}

pub fn check_from_bool(value: BoolValue) -> CheckOutcome {
    let mut unresolved_flavor: i32 = 0;
    if let BoolValue::Unknown = value { unresolved_flavor = 1; };
    if let BoolValue::Unimplemented = value { unresolved_flavor = 2; };
    if let BoolValue::Error(error) = value {
        return CheckOutcome::Error(error);
    }
    let mut condition_flavor_848_4: i32 = unresolved_flavor; if let BoolValue::Unknown = value { if condition_flavor_848_4 < 1 { condition_flavor_848_4 = 1; }; }; if let BoolValue::Unimplemented = value { condition_flavor_848_4 = 2; }; if value == BoolValue::Unknown || value == BoolValue::Unimplemented {
        return check_unresolved(condition_flavor_848_4);
    }
    if value == BoolValue::Null {
        return CheckOutcome::Null;
    }
    if value == BoolValue::Value(false) {
        return CheckOutcome::False;
    }
    CheckOutcome::True
}

pub fn int4_is_null(value: Int4Value) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = value { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = value { unresolved_flavor = 2; };
    if let Int4Value::Error(error) = value {
        return BoolValue::Error(error);
    }
    let mut condition_flavor_869_4: i32 = unresolved_flavor; if let Int4Value::Unknown = value { if condition_flavor_869_4 < 1 { condition_flavor_869_4 = 1; }; }; if let Int4Value::Unimplemented = value { condition_flavor_869_4 = 2; }; if value == Int4Value::Unknown || value == Int4Value::Unimplemented {
        return bool_unresolved(condition_flavor_869_4);
    }
    BoolValue::Value(value == Int4Value::Null)
}

pub fn int8_is_null(value: Int8Value) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let Int8Value::Unknown = value { unresolved_flavor = 1; };
    if let Int8Value::Unimplemented = value { unresolved_flavor = 2; };
    if let Int8Value::Error(error) = value {
        return BoolValue::Error(error);
    }
    let mut condition_flavor_882_4: i32 = unresolved_flavor; if let Int8Value::Unknown = value { if condition_flavor_882_4 < 1 { condition_flavor_882_4 = 1; }; }; if let Int8Value::Unimplemented = value { condition_flavor_882_4 = 2; }; if value == Int8Value::Unknown || value == Int8Value::Unimplemented {
        return bool_unresolved(condition_flavor_882_4);
    }
    BoolValue::Value(value == Int8Value::Null)
}

pub fn bool_is_null(value: BoolValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let BoolValue::Unknown = value { unresolved_flavor = 1; };
    if let BoolValue::Unimplemented = value { unresolved_flavor = 2; };
    if let BoolValue::Error(error) = value {
        return BoolValue::Error(error);
    }
    let mut condition_flavor_908_4: i32 = unresolved_flavor; if let BoolValue::Unknown = value { if condition_flavor_908_4 < 1 { condition_flavor_908_4 = 1; }; }; if let BoolValue::Unimplemented = value { condition_flavor_908_4 = 2; }; if value == BoolValue::Unknown || value == BoolValue::Unimplemented {
        return bool_unresolved(condition_flavor_908_4);
    }
    BoolValue::Value(value == BoolValue::Null)
}

#[derive(Clone)]
pub enum NumericValue {
    Unknown,
    Unimplemented,
    Null,
    Value(NumericVar),
    Error(SqlError),
}

// numeric input: the text's decimal digits packed into NBASE digits at the weight its point and
// exponent give, and the display scale its fractional digits less its exponent give.
pub fn make_numeric_value(value: &str) -> NumericValue {
    let layout = numeric_parts(value);
    if layout.valid == false {
        return numeric_unresolved(0);
    }
    if layout.special == 3 {
        return NumericValue::Value(numeric_var_special(NUMERIC_SIGN_NAN));
    }
    if layout.special == 2 {
        return NumericValue::Value(numeric_var_special(NUMERIC_SIGN_PINF));
    }
    if layout.special == 0 {
        return NumericValue::Value(numeric_var_special(NUMERIC_SIGN_NINF));
    }
    let chars: Vec<char> = value.chars().collect();
    let mut index: usize = 0;
    let mut point = false;
    let mut power = false;
    let mut fractional: i32 = 0;
    let mut exponent: i32 = 0;
    let mut exponent_sign: i32 = 1;
    while index < chars.len() {
        let digit = numeric_digit(chars[index]);
        if digit >= 0 {
            if power {
                exponent = exponent * 10 + digit;
            } else if point {
                fractional = fractional + 1;
            };
        } else if chars[index] == '.' {
            point = true;
        } else if chars[index] == 'e' || chars[index] == 'E' {
            power = true;
        } else if power && chars[index] == '-' {
            exponent_sign = -1;
        };
        index += 1;
    }
    let mut dscale = fractional - exponent * exponent_sign;
    if dscale < 0 {
        dscale = 0;
    }
    let mut digits: Vec<usize> = Vec::new();
    if layout.sign == 0 {
        return NumericValue::Value(NumericVar {
            sign: 1,
            weight: 0,
            dscale: dscale,
            digits: digits,
        });
    }
    let mut weight = layout.weight / 4;
    if layout.weight % 4 < 0 {
        weight = weight - 1;
    }
    let mut leading = weight * 4 + 3 - layout.weight;
    let mut emitted: i32 = 0;
    let mut group: i32 = 0;
    index = layout.first;
    while index < layout.end || emitted % 4 != 0 {
        let mut decimal: i32 = 0;
        if leading > 0 {
            leading = leading - 1;
        } else if index < layout.end {
            decimal = numeric_digit(chars[index]);
            while decimal < 0 {
                index += 1;
                decimal = numeric_digit(chars[index]);
            }
            index += 1;
        };
        group = group * 10 + decimal;
        emitted = emitted + 1;
        if emitted % 4 == 0 {
            digits.push(usize::try_from(group).unwrap_or(0));
            group = 0;
        }
    }
    NumericValue::Value(NumericVar {
        sign: layout.sign,
        weight: weight,
        dscale: dscale,
        digits: digits,
    })
}

#[derive(Clone)]
pub struct JsonPayload {
    pub source: String,
    pub kind: i32,
    pub depth: usize,
}

#[derive(Clone)]
pub enum JsonValue {
    Unknown,
    Unimplemented,
    NonNull,
    Null,
    Value(JsonPayload),
    Error(SqlError),
}

pub fn make_json_value(source: &str) -> JsonValue {
    let unresolved_flavor: i32 = 0;
    let syntax = json_syntax_scan(source);
    if syntax.valid == false {
        return json_unresolved(unresolved_flavor);
    };
    JsonValue::Value(JsonPayload {
        source: source.to_owned(),
        kind: syntax.kind,
        depth: syntax.max_depth,
    })
}

#[derive(Clone, Copy)]
pub struct JsonbNode {
    pub kind: i32,
    pub child: usize,
    pub next: usize,
    pub key_start: usize,
    pub key_end: usize,
    pub text_start: usize,
    pub text_end: usize,
}

#[derive(Clone)]
pub struct JsonbPayload {
    pub characters: Vec<char>,
    pub nodes: Vec<JsonbNode>,
    pub root: usize,
}

// Partial JSONB facts. A shape with nodes is the complete logical tree except for kind 7 holes:
// each hole stands for one nonnull JSON value, and its text holds seven '0'/'1' flags, one per
// possible node kind from null to object. An empty shape records no structure.
#[derive(Clone)]
pub struct JsonbKnowledge {
    pub maximum: i64,
    pub kind: i32,
    pub length: i32,
    pub shape: JsonbPayload,
}

#[derive(Clone)]
pub enum JsonbValue {
    Unknown,
    Unimplemented,
    NonNull(JsonbKnowledge),
    Null,
    Value(JsonbPayload),
    Error(SqlError),
}

pub fn make_jsonb_value(source: &str) -> JsonbValue {
    let unresolved_flavor: i32 = 0;
    let parsed = jsonb_parse_text(TextValue::Value(source.to_owned()), false);
    if let JsonbValue::Error(_) = parsed {
        return jsonb_unresolved(unresolved_flavor);
    };
    parsed
}

pub fn jsonb_from_coerced_value(input: JsonbValue) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbValue::Value(value) = input {
        if jsonb_input_valid(&value) == false {
            return jsonb_unresolved(unresolved_flavor);
        };
        let source = jsonb_render(JsonbValue::Value(value), false, false);
        if let TextValue::Value(text) = source {
            return make_jsonb_value(text.as_str());
        };
        return jsonb_unresolved(unresolved_flavor);
    };
    input
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct NetworkAddress {
    pub family: usize,
    pub prefix: i32,
    pub word0: i32,
    pub word1: i32,
    pub word2: i32,
    pub word3: i32,
    pub word4: i32,
    pub word5: i32,
    pub word6: i32,
    pub word7: i32,
}

#[derive(Clone, PartialEq, Eq)]
pub enum BitValue {
    Unknown,
    Unimplemented,
    Null,
    Value(String),
    Error(SqlError),
}

pub fn make_bit_value(value: &str) -> BitValue {
    let unresolved_flavor: i32 = 0;
    let chars: Vec<char> = value.chars().collect();
    if chars.len() > 2147483640 {
        return bit_unresolved(unresolved_flavor);
    }
    let mut index: usize = 0;
    while index < chars.len() {
        if chars[index] != '0' && chars[index] != '1' {
            return bit_unresolved(unresolved_flavor);
        }
        index += 1;
    }
    BitValue::Value(value.to_owned())
}

#[derive(Clone, PartialEq, Eq)]
pub enum ByteaValue {
    Unknown,
    Unimplemented,
    Null,
    Value(String),
    Error(SqlError),
    Unspecified(i32),
}

pub fn make_bytea_value(value: &str) -> ByteaValue {
    let unresolved_flavor: i32 = 0;
    let chars: Vec<char> = value.chars().collect();
    let mut even = true;
    let mut output = String::new();
    let mut index: usize = 0;
    while index < chars.len() {
        let character = chars[index].to_ascii_lowercase();
        let code = character as u32;
        if (code < 48 || code > 57) && (code < 97 || code > 102) {
            return bytea_unresolved(unresolved_flavor);
        }
        output.push(character);
        even = even == false;
        index += 1;
    }
    if even == false {
        return bytea_unresolved(unresolved_flavor);
    }
    ByteaValue::Value(output)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct MacAddress {
    pub word0: i32,
    pub word1: i32,
    pub word2: i32,
    pub word3: i32,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Uuid {
    pub word0: i32,
    pub word1: i32,
    pub word2: i32,
    pub word3: i32,
    pub word4: i32,
    pub word5: i32,
    pub word6: i32,
    pub word7: i32,
}

pub fn float8_number(bits: i64) -> f64 {
    f64::from_bits(bits as u64)
}

#[derive(Clone, PartialEq, Eq)]
pub enum TimeValue {
    Unknown,
    Unimplemented,
    Null,
    Value(i64),
    Error(SqlError),
}

pub fn make_time_value(time: i64) -> TimeValue {
    let unresolved_flavor: i32 = 0;
    if time < 0i64 || time > 86400000000i64 {
        return time_unresolved(unresolved_flavor);
    }
    TimeValue::Value(time)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct TimetzPayload {
    pub time: i64,
    pub zone: i32,
}

#[derive(Clone, PartialEq, Eq)]
pub enum TimetzValue {
    Unknown,
    Unimplemented,
    Null,
    Value(TimetzPayload),
    Error(SqlError),
}

pub fn make_timetz_value(time: i64, zone: i32) -> TimetzValue {
    let unresolved_flavor: i32 = 0;
    if time < 0i64 || time > 86400000000i64 {
        return timetz_unresolved(unresolved_flavor);
    }
    TimetzValue::Value(TimetzPayload {
        time: time,
        zone: zone,
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct IntervalPayload {
    pub months: i32,
    pub days: i32,
    pub time: i64,
}

#[derive(Clone, PartialEq, Eq)]
pub enum IntervalValue {
    Unknown,
    Unimplemented,
    Null,
    Value(IntervalPayload),
    Error(SqlError),
}

pub fn make_interval_value(months: i32, days: i32, time: i64) -> IntervalValue {
    IntervalValue::Value(IntervalPayload {
        months: months,
        days: days,
        time: time,
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct PointPayload {
    pub x: i64,
    pub y: i64,
    pub wire_known: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct LinePayload {
    pub a: i64,
    pub b: i64,
    pub c: i64,
    pub wire_known: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct LsegPayload {
    pub x1: i64,
    pub y1: i64,
    pub x2: i64,
    pub y2: i64,
    pub wire_known: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct BoxPayload {
    pub high_x: i64,
    pub high_y: i64,
    pub low_x: i64,
    pub low_y: i64,
    pub wire_known: bool,
}

#[derive(Clone, PartialEq, Eq)]
pub enum BoxValue {
    Unknown,
    Unimplemented,
    Null,
    Value(BoxPayload),
    Error(SqlError),
    NonNull,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct CirclePayload {
    pub x: i64,
    pub y: i64,
    pub radius: i64,
    pub wire_known: bool,
}

#[derive(Clone)]
pub struct PathPayload {
    pub closed: bool,
    pub points: Vec<PointPayload>,
}

#[derive(Clone)]
pub enum PathValue {
    Unknown,
    Unimplemented,
    Null,
    Value(PathPayload),
    Error(SqlError),
}

pub fn make_path_value(payload: PathPayload) -> PathValue {
    let unresolved_flavor: i32 = 0;
    if payload.points.len() == 0 {
        return path_unresolved(unresolved_flavor);
    };
    PathValue::Value(payload)
}

#[derive(Clone)]
pub struct PolygonPayload {
    pub points: Vec<PointPayload>,
    pub bounds: BoxValue,
}

#[derive(Clone)]
pub enum PolygonValue {
    Unknown,
    Unimplemented,
    Null,
    Value(PolygonPayload),
    Error(SqlError),
}

fn polygon_coordinate_less(left: i64, right: i64) -> bool {
    let a = float8_number(left);
    let b = float8_number(right);
    if b != b {
        return a == a;
    };
    a < b
}

fn polygon_coordinate_equal(left: i64, right: i64) -> bool {
    let a = float8_number(left);
    let b = float8_number(right);
    a == b || (a != a && b != b)
}

fn polygon_coordinate_known(point: PointPayload, y: bool) -> bool {
    let mut bits = point.x;
    if y {
        bits = point.y;
    };
    let value = float8_number(bits);
    point.wire_known || value == value
}

fn polygon_calculated_bounds(payload: PolygonPayload) -> BoxPayload {
    let first = payload.points[0];
    let mut high_x = first.x;
    let mut high_y = first.y;
    let mut low_x = first.x;
    let mut low_y = first.y;
    let mut high_x_known = polygon_coordinate_known(first, false);
    let mut high_y_known = polygon_coordinate_known(first, true);
    let mut low_x_known = high_x_known;
    let mut low_y_known = high_y_known;
    let mut index: usize = 1;
    while index < payload.points.len() {
        let point = payload.points[index];
        if polygon_coordinate_less(point.x, low_x) {
            low_x = point.x;
            low_x_known = polygon_coordinate_known(point, false);
        };
        if polygon_coordinate_less(high_x, point.x) {
            high_x = point.x;
            high_x_known = polygon_coordinate_known(point, false);
        };
        if polygon_coordinate_less(point.y, low_y) {
            low_y = point.y;
            low_y_known = polygon_coordinate_known(point, true);
        };
        if polygon_coordinate_less(high_y, point.y) {
            high_y = point.y;
            high_y_known = polygon_coordinate_known(point, true);
        };
        index += 1;
    }
    BoxPayload {
        high_x,
        high_y,
        low_x,
        low_y,
        wire_known: high_x_known && high_y_known && low_x_known && low_y_known,
    }
}

fn polygon_bounds_ambiguous(payload: PolygonPayload, bounds: BoxPayload) -> bool {
    if bounds.wire_known == false {
        return true;
    };
    let mut index: usize = 0;
    while index < payload.points.len() {
        let point = payload.points[index];
        if (polygon_coordinate_equal(point.x, bounds.high_x) && point.x != bounds.high_x)
            || (polygon_coordinate_equal(point.x, bounds.low_x) && point.x != bounds.low_x)
            || (polygon_coordinate_equal(point.y, bounds.high_y) && point.y != bounds.high_y)
            || (polygon_coordinate_equal(point.y, bounds.low_y) && point.y != bounds.low_y)
        {
            return true;
        };
        index += 1;
    }
    false
}

pub fn make_polygon_value(payload: PolygonPayload) -> PolygonValue {
    let unresolved_flavor: i32 = 0;
    let maximum_points: i32 = 134217725;
    let fallback: usize = 0;
    let maximum = usize::try_from(maximum_points).unwrap_or(fallback);
    if payload.points.len() == 0 || payload.points.len() > maximum {
        return polygon_unresolved(unresolved_flavor);
    };
    let calculated = polygon_calculated_bounds(payload.clone());
    let mut bounds = payload.bounds.clone();
    if bounds == BoxValue::Unknown || bounds == BoxValue::Unimplemented {
        bounds = BoxValue::NonNull;
        if polygon_bounds_ambiguous(payload.clone(), calculated) == false {
            bounds = BoxValue::Value(calculated);
        };
    };
    if let BoxValue::Value(actual) = bounds {
        if polygon_coordinate_equal(actual.high_x, calculated.high_x) == false
            || polygon_coordinate_equal(actual.high_y, calculated.high_y) == false
            || polygon_coordinate_equal(actual.low_x, calculated.low_x) == false
            || polygon_coordinate_equal(actual.low_y, calculated.low_y) == false
        {
            return polygon_unresolved(unresolved_flavor);
        };
    };
    if bounds == BoxValue::Null {
        return polygon_unresolved(unresolved_flavor);
    };
    if let BoxValue::Error(_) = bounds {
        return polygon_unresolved(unresolved_flavor);
    };
    PolygonValue::Value(PolygonPayload {
        points: payload.points,
        bounds,
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct AclitemPayload {
    pub grantee: i64,
    pub grantor: i64,
    pub privileges: i64,
    pub grant_options: i64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct AclitemCatalogPayload {
    pub privileges: i64,
    pub grant_options: i64,
    pub public_grantee: bool,
    pub invalid_grantor: bool,
}

#[derive(Clone, PartialEq, Eq)]
pub enum AclitemValue {
    Unknown,
    Unimplemented,
    Null,
    Value(AclitemPayload),
    Error(SqlError),
    Catalog(AclitemCatalogPayload),
}

pub fn make_aclitem_value(grantee: i64, grantor: i64, privileges: i64, grant_options: i64) -> AclitemValue {
    let unresolved_flavor: i32 = 0;
    if grantee < 0i64 || grantee > 4294967295i64 || grantor < 0i64 || grantor > 4294967295i64
        || privileges < 0i64 || privileges > 4294967295i64 || grant_options < 0i64 || grant_options > 4294967295i64 {
        return aclitem_unresolved(unresolved_flavor);
    };
    AclitemValue::Value(AclitemPayload { grantee: grantee, grantor: grantor, privileges: privileges, grant_options: grant_options })
}

pub fn make_aclitem_catalog_value(privileges: i64, grant_options: i64, public_grantee: bool, invalid_grantor: bool) -> AclitemValue {
    let unresolved_flavor: i32 = 0;
    if privileges < 0i64 || privileges > 4294967295i64 || grant_options < 0i64 || grant_options > 4294967295i64 { return aclitem_unresolved(unresolved_flavor); };
    if public_grantee && invalid_grantor { return make_aclitem_value(0i64,0i64,privileges,grant_options); };
    AclitemValue::Catalog(AclitemCatalogPayload { privileges, grant_options, public_grantee, invalid_grantor })
}

#[derive(Clone, PartialEq, Eq)]
pub enum InternalCharValue {
    Unknown,
    Unimplemented,
    Null,
    Value(i32),
    Error(SqlError),
}

pub fn make_internal_char_value(units: i32) -> InternalCharValue {
    let unresolved_flavor: i32 = 0;
    if units < 0 || units > 255 {
        return internal_char_unresolved(unresolved_flavor);
    };
    InternalCharValue::Value(units)
}

#[derive(Clone, PartialEq, Eq)]
pub enum OidValue {
    Unknown,
    Unimplemented,
    Null,
    Value(i64),
    Error(SqlError),
}

pub fn make_oid_value(units: i64) -> OidValue {
    let unresolved_flavor: i32 = 0;
    if units < 0i64 || units > 4294967295i64 {
        return oid_unresolved(unresolved_flavor);
    };
    OidValue::Value(units)
}

#[derive(Clone, PartialEq, Eq)]
pub enum XidValue {
    Unknown,
    Unimplemented,
    Null,
    Value(i64),
    Error(SqlError),
}

pub fn make_xid_value(units: i64) -> XidValue {
    let unresolved_flavor: i32 = 0;
    if units < 0i64 || units > 4294967295i64 {
        return xid_unresolved(unresolved_flavor);
    };
    XidValue::Value(units)
}

#[derive(Clone, PartialEq, Eq)]
pub enum CidValue {
    Unknown,
    Unimplemented,
    Null,
    Value(i64),
    Error(SqlError),
}

pub fn make_cid_value(units: i64) -> CidValue {
    let unresolved_flavor: i32 = 0;
    if units < 0i64 || units > 4294967295i64 {
        return cid_unresolved(unresolved_flavor);
    };
    CidValue::Value(units)
}

#[derive(Clone, Copy)]
pub struct SnapshotXid {
    pub bits: i64,
}

#[derive(Clone)]
pub struct SnapshotPayload {
    pub xmin: i64,
    pub xmax: i64,
    pub xip: Vec<SnapshotXid>,
}

#[derive(Clone)]
pub enum SnapshotValue {
    Unknown,
    Unimplemented,
    Null,
    Value(SnapshotPayload),
    Error(SqlError),
}

pub fn snapshot_xid_order(left: i64, right: i64) -> i32 {
    if left < 0i64 && right >= 0i64 {
        return 1;
    };
    if left >= 0i64 && right < 0i64 {
        return -1;
    };
    if left < right {
        return -1;
    };
    if left > right {
        return 1;
    };
    0
}

pub fn snapshot_count_fits(count: usize) -> bool {
    count <= 134217724
}

pub fn make_snapshot_value(payload: SnapshotPayload) -> SnapshotValue {
    let unresolved_flavor: i32 = 0;
    if snapshot_count_fits(payload.xip.len()) == false {
        return snapshot_unresolved(unresolved_flavor);
    };
    if payload.xmin % 4294967296i64 == 0i64
        || payload.xmax % 4294967296i64 == 0i64
        || snapshot_xid_order(payload.xmin, payload.xmax) > 0
    {
        return snapshot_unresolved(unresolved_flavor);
    };
    let mut index: usize = 0;
    let mut previous = 0i64;
    while index < payload.xip.len() {
        let bits = payload.xip[index].bits;
        if snapshot_xid_order(bits, payload.xmin) < 0
            || snapshot_xid_order(bits, payload.xmax) > 0
            || snapshot_xid_order(bits, previous) <= 0
        {
            return snapshot_unresolved(unresolved_flavor);
        };
        previous = bits;
        index += 1;
    }
    SnapshotValue::Value(payload)
}

#[derive(Clone, PartialEq, Eq)]
pub enum TidValue {
    Unknown,
    Unimplemented,
    Null,
    Value(i64),
    Error(SqlError),
}

pub fn make_tid_value(units: i64) -> TidValue {
    let unresolved_flavor: i32 = 0;
    if units < 0i64 || units > 281474976710655i64 {
        return tid_unresolved(unresolved_flavor);
    };
    TidValue::Value(units)
}

pub fn jsonpath_from_coerced_value(input: JsonpathValue) -> JsonpathValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonpathValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonpathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonpathValue::StoredText(text) = input {
        let characters: Vec<char> = text.chars().collect();
        if characters.len() == 0 {
            return jsonpath_unresolved(unresolved_flavor);
        };
        let mut index: usize = 0;
        while index < characters.len() {
            if characters[index] == '\0' {
                return jsonpath_unresolved(unresolved_flavor);
            };
            index += 1;
        }
        return JsonpathValue::StoredText(text);
    };
    if let JsonpathValue::Value(value) = input {
        if value.root == 0 || value.root >= value.nodes.len() {
            return jsonpath_unresolved(unresolved_flavor);
        };
        let mut index: usize = 0;
        while index < value.characters.len() {
            if value.characters[index] == '\0' {
                return jsonpath_unresolved(unresolved_flavor);
            };
            index += 1;
        }
        let mut visited: Vec<usize> = Vec::new();
        visited.push(0);
        index = 1;
        while index < value.nodes.len() {
            if jsonpath_payload_node_valid(&value, index) == false {
                return jsonpath_unresolved(unresolved_flavor);
            };
            visited.push(0);
            index += 1;
        }
        let mut pending: Vec<JsonpathBoundaryVisit> = Vec::new();
        pending.push(JsonpathBoundaryVisit {
            node: value.root,
            filters: 0,
            subscript: false,
            accessor: false,
            list: false,
        });
        let mut depth: usize = 1;
        while depth > 0 {
            depth = depth - 1;
            let visit = pending[depth];
            if visited[visit.node] != 0 {
                return jsonpath_unresolved(unresolved_flavor);
            };
            visited[visit.node] = 1;
            let node = value.nodes[visit.node];
            if (node.kind == JSONPATH_NODE_SUBSCRIPT) != visit.list {
                return jsonpath_unresolved(unresolved_flavor);
            };
            if visit.list == false && jsonpath_accessor_kind(node.kind) != visit.accessor {
                return jsonpath_unresolved(unresolved_flavor);
            };
            if node.kind == JSONPATH_NODE_CURRENT && visit.filters == 0 {
                return jsonpath_unresolved(unresolved_flavor);
            };
            if node.kind == JSONPATH_NODE_LAST && visit.subscript == false {
                return jsonpath_unresolved(unresolved_flavor);
            };
            let mut child: usize = 0;
            while child < 3 {
                let mut next = node.next;
                let mut filters = visit.filters;
                let mut subscript = visit.subscript;
                let mut accessor = true;
                let mut list = node.kind == JSONPATH_NODE_SUBSCRIPT;
                if child == 1 {
                    next = node.left;
                    accessor = false;
                    list = node.kind == JSONPATH_NODE_INDEX;
                    if node.kind == JSONPATH_NODE_FILTER {
                        filters += 1;
                    };
                    if node.kind == JSONPATH_NODE_INDEX || node.kind == JSONPATH_NODE_SUBSCRIPT {
                        subscript = true;
                    };
                };
                if child == 2 {
                    next = node.right;
                    accessor = false;
                    list = false;
                    if node.kind == JSONPATH_NODE_SUBSCRIPT {
                        subscript = true;
                    };
                };
                if next > 0 {
                    let task = JsonpathBoundaryVisit {
                        node: next,
                        filters: filters,
                        subscript: subscript,
                        accessor: accessor,
                        list: list,
                    };
                    if depth < pending.len() {
                        pending[depth] = task;
                    } else {
                        pending.push(task);
                    };
                    depth += 1;
                };
                child += 1;
            }
        }
        return JsonpathValue::Value(value);
    };
    input
}

#[derive(Clone, Copy)]
pub struct TsvectorPosition {
    pub position: i32,
    pub weight: i32,
}

#[derive(Clone)]
pub struct TsvectorLexeme {
    pub text: String,
    pub positions: Vec<TsvectorPosition>,
}

#[derive(Clone)]
pub struct TsvectorPayload {
    pub lexemes: Vec<TsvectorLexeme>,
    pub native_bytes: i32,
}

#[derive(Clone)]
pub enum TsvectorValue {
    Unknown,
    Unimplemented,
    Null,
    Value(TsvectorPayload),
    Error(SqlError),
}

pub fn tsvector_lexeme_bytes(input: &str) -> i32 {
    let chars: Vec<char> = input.chars().collect();
    let mut bytes: i32 = 0;
    let mut index: usize = 0;
    while index < chars.len() {
        let point = chars[index] as i32;
        let mut width: i32 = 1;
        if point == 0 { return -1; };
        if point >= 65536 { width = 4; }
        else if point >= 2048 { width = 3; }
        else if point >= 128 { width = 2; };
        if bytes > 2147483647 - width { return -1; };
        bytes = bytes + width;
        index += 1;
    }
    bytes
}

pub fn tsvector_lexeme_order(left: &str, right: &str) -> i32 {
    let a: Vec<char> = left.chars().collect();
    let b: Vec<char> = right.chars().collect();
    let mut index: usize = 0;
    while index < a.len() && index < b.len() {
        if (a[index] as i32) < (b[index] as i32) { return -1; };
        if (a[index] as i32) > (b[index] as i32) { return 1; };
        index += 1;
    }
    if a.len() < b.len() { return -1; };
    if a.len() > b.len() { return 1; };
    0
}

pub fn tsvector_canonical_bytes(input: &TsvectorPayload) -> i32 {
    if input.lexemes.len() > 1048575 { return -1; };
    let mut bytes: i32 = 0;
    let mut index: usize = 0;
    while index < input.lexemes.len() {
        let width = tsvector_lexeme_bytes(input.lexemes[index].text.as_str());
        if width < 0 || width > 2047 { return -1; };
        bytes = bytes + width;
        let count = input.lexemes[index].positions.len();
        if count > 256 { return -1; };
        if count > 0 {
            if bytes % 2 != 0 { bytes = bytes + 1; };
            bytes = bytes + 2 + (count as i32) * 2;
        };
        if bytes > 1048575 { return -1; };
        index += 1;
    }
    8 + (input.lexemes.len() as i32) * 4 + bytes
}

pub fn make_tsvector_value(input: TsvectorPayload) -> TsvectorValue {
    let unresolved_flavor: i32 = 0;
    if input.native_bytes > 1073741823 { return tsvector_unresolved(unresolved_flavor); };
    if tsvector_canonical_bytes(&input) < 0 { return tsvector_unresolved(unresolved_flavor); };
    if input.native_bytes != -1 && input.native_bytes < 8 + (input.lexemes.len() as i32) * 4 {
        return tsvector_unresolved(unresolved_flavor);
    };
    let mut index: usize = 0;
    while index < input.lexemes.len() {
        let text = input.lexemes[index].text.as_str();
        if text == "" { return tsvector_unresolved(unresolved_flavor); };
        if index > 0 && tsvector_lexeme_order(input.lexemes[index - 1].text.as_str(),text) > 0 {
            return tsvector_unresolved(unresolved_flavor);
        };
        let mut position: usize = 0;
        let mut previous: i32 = -1;
        while position < input.lexemes[index].positions.len() {
            let value = input.lexemes[index].positions[position];
            if value.position < 0 || value.position < previous || value.position > 16383 || value.weight < 0 || value.weight > 3 {
                return tsvector_unresolved(unresolved_flavor);
            };
            previous = value.position;
            position += 1;
        }
        index += 1;
    }
    TsvectorValue::Value(input)
}

#[derive(Clone)]
pub struct TsqueryNode {
    pub kind: i32,
    pub text: String,
    pub weight: i32,
    pub prefix: bool,
    pub distance: i32,
    pub left: usize,
    pub right: usize,
}

#[derive(Clone)]
pub struct TsqueryPayload {
    pub nodes: Vec<TsqueryNode>,
    pub root: usize,
    pub native_bytes: i32,
}

#[derive(Clone)]
pub enum TsqueryValue {
    Unknown,
    Unimplemented,
    Null,
    Value(TsqueryPayload),
    Error(SqlError),
}

pub fn make_tsquery_value(input: TsqueryPayload) -> TsqueryValue {
    let unresolved_flavor: i32 = 0;
    if input.nodes.len() > 89478484 { return tsquery_unresolved(unresolved_flavor); };
    if input.native_bytes < -1 || input.native_bytes > 1073741823 { return tsquery_unresolved(unresolved_flavor); };
    let count = input.nodes.len() as i32;
    if input.native_bytes != -1 && (input.native_bytes as i64) < 8i64 + (count as i64) * 12i64 { return tsquery_unresolved(unresolved_flavor); };
    if input.nodes.len() == 0 {
        if input.root != 0 { return tsquery_unresolved(unresolved_flavor); };
        return TsqueryValue::Value(input);
    };
    if input.root != input.nodes.len() - 1 { return tsquery_unresolved(unresolved_flavor); };
    let mut stack: Vec<usize> = Vec::new();
    let mut depth: usize = 0;
    let mut index: usize = 0;
    while index < input.nodes.len() {
        let node = input.nodes[index].clone();
        if node.kind < 0 || node.kind > 4 { return tsquery_unresolved(unresolved_flavor); };
        if node.kind == 0 {
            let width = tsvector_lexeme_bytes(node.text.as_str());
            if width < 0 || width > 2047 { return tsquery_unresolved(unresolved_flavor); };
            if node.weight < 0 || node.weight > 15 || node.distance != 0 || node.left != 0 || node.right != 0 { return tsquery_unresolved(unresolved_flavor); };
        } else {
            if node.text != "" || node.weight != 0 || node.prefix { return tsquery_unresolved(unresolved_flavor); };
            if node.kind != 4 && node.distance != 0 { return tsquery_unresolved(unresolved_flavor); };
            if node.kind == 4 && (node.distance < -32768 || node.distance > 32767) { return tsquery_unresolved(unresolved_flavor); };
            if node.kind == 1 {
                if depth < 1 || node.left != stack[depth - 1] || node.right != 0 { return tsquery_unresolved(unresolved_flavor); };
                depth = depth - 1;
            } else {
                if depth < 2 || node.left != stack[depth - 2] || node.right != stack[depth - 1] { return tsquery_unresolved(unresolved_flavor); };
                depth = depth - 2;
            };
        };
        if depth < stack.len() { stack[depth] = index; } else { stack.push(index); };
        depth += 1;
        index += 1;
    }
    if depth != 1 { return tsquery_unresolved(unresolved_flavor); };
    TsqueryValue::Value(input)
}

// Flavors: 1 Unknown (needs database context), 2 Unimplemented.

pub fn aclitem_unresolved(flavor: i32) -> AclitemValue {
    if flavor == 1 { return AclitemValue::Unknown; };
    AclitemValue::Unimplemented
}

pub fn array_unresolved(flavor: i32) -> ArrayValue {
    if flavor == 1 { return ArrayValue::Unknown; };
    ArrayValue::Unimplemented
}

pub fn bit_unresolved(flavor: i32) -> BitValue {
    if flavor == 1 { return BitValue::Unknown; };
    BitValue::Unimplemented
}

pub fn bool_unresolved(flavor: i32) -> BoolValue {
    if flavor == 1 { return BoolValue::Unknown; };
    BoolValue::Unimplemented
}

pub fn bytea_unresolved(flavor: i32) -> ByteaValue {
    if flavor == 1 { return ByteaValue::Unknown; };
    ByteaValue::Unimplemented
}

pub fn cid_unresolved(flavor: i32) -> CidValue {
    if flavor == 1 { return CidValue::Unknown; };
    CidValue::Unimplemented
}

pub fn composite_unresolved(flavor: i32) -> CompositeValue {
    if flavor == 1 { return CompositeValue::Unknown; };
    CompositeValue::Unimplemented
}

pub fn int2_unresolved(flavor: i32) -> Int2Value {
    if flavor == 1 { return Int2Value::Unknown; };
    Int2Value::Unimplemented
}

pub fn int4_unresolved(flavor: i32) -> Int4Value {
    if flavor == 1 { return Int4Value::Unknown; };
    Int4Value::Unimplemented
}

pub fn internal_char_unresolved(flavor: i32) -> InternalCharValue {
    if flavor == 1 { return InternalCharValue::Unknown; };
    InternalCharValue::Unimplemented
}

pub fn jsonb_unresolved(flavor: i32) -> JsonbValue {
    if flavor == 1 { return JsonbValue::Unknown; };
    JsonbValue::Unimplemented
}

pub fn jsonpath_unresolved(flavor: i32) -> JsonpathValue {
    if flavor == 1 { return JsonpathValue::Unknown; };
    JsonpathValue::Unimplemented
}

pub fn json_unresolved(flavor: i32) -> JsonValue {
    if flavor == 1 { return JsonValue::Unknown; };
    JsonValue::Unimplemented
}

pub fn multirange_unresolved(flavor: i32) -> MultirangeValue {
    if flavor == 1 { return MultirangeValue::Unknown; };
    MultirangeValue::Unimplemented
}

pub fn numeric_unresolved(flavor: i32) -> NumericValue {
    if flavor == 1 { return NumericValue::Unknown; };
    NumericValue::Unimplemented
}

pub fn oid_unresolved(flavor: i32) -> OidValue {
    if flavor == 1 { return OidValue::Unknown; };
    OidValue::Unimplemented
}

pub fn path_unresolved(flavor: i32) -> PathValue {
    if flavor == 1 { return PathValue::Unknown; };
    PathValue::Unimplemented
}

pub fn polygon_unresolved(flavor: i32) -> PolygonValue {
    if flavor == 1 { return PolygonValue::Unknown; };
    PolygonValue::Unimplemented
}

pub fn range_unresolved(flavor: i32) -> RangeValue {
    if flavor == 1 { return RangeValue::Unknown; };
    RangeValue::Unimplemented
}

pub fn snapshot_unresolved(flavor: i32) -> SnapshotValue {
    if flavor == 1 { return SnapshotValue::Unknown; };
    SnapshotValue::Unimplemented
}

pub fn text_unresolved(flavor: i32) -> TextValue {
    if flavor == 1 { return TextValue::Unknown; };
    TextValue::Unimplemented
}

pub fn tid_unresolved(flavor: i32) -> TidValue {
    if flavor == 1 { return TidValue::Unknown; };
    TidValue::Unimplemented
}

pub fn timetz_unresolved(flavor: i32) -> TimetzValue {
    if flavor == 1 { return TimetzValue::Unknown; };
    TimetzValue::Unimplemented
}

pub fn time_unresolved(flavor: i32) -> TimeValue {
    if flavor == 1 { return TimeValue::Unknown; };
    TimeValue::Unimplemented
}

pub fn tsquery_unresolved(flavor: i32) -> TsqueryValue {
    if flavor == 1 { return TsqueryValue::Unknown; };
    TsqueryValue::Unimplemented
}

pub fn tsvector_unresolved(flavor: i32) -> TsvectorValue {
    if flavor == 1 { return TsvectorValue::Unknown; };
    TsvectorValue::Unimplemented
}

pub fn xid_unresolved(flavor: i32) -> XidValue {
    if flavor == 1 { return XidValue::Unknown; };
    XidValue::Unimplemented
}

pub fn xml_unresolved(flavor: i32) -> XmlValue {
    if flavor == 1 { return XmlValue::Unknown; };
    XmlValue::Unimplemented
}

pub fn array_element_unresolved(flavor: i32) -> ArrayElement {
    if flavor == 1 { return ArrayElement::Unknown; };
    ArrayElement::Unimplemented
}

pub fn check_unresolved(flavor: i32) -> CheckOutcome {
    if flavor == 1 { return CheckOutcome::Unknown; };
    CheckOutcome::Unimplemented
}

// A deferral guarded by a declared-context fact needs the database, unless an input it reached was
// already Unimplemented.
pub fn resolution_context(flavor: i32) -> i32 {
    if flavor == 2 { return 2; };
    1
}

#[derive(Clone, Copy)]
pub struct NumericLayout {
    pub valid: bool,
    pub special: i32,
    pub sign: i32,
    pub weight: i32,
    pub first: usize,
    pub end: usize,
}

fn invalid_numeric_parts() -> NumericLayout {
    NumericLayout {
        valid: false,
        special: 1,
        sign: 0,
        weight: 0,
        first: 0,
        end: 0,
    }
}

pub fn numeric_space(value: char) -> bool {
    value == ' '
        || value == '\t'
        || value == '\n'
        || value == '\r'
        || value == '\x0b'
        || value == '\x0c'
}

fn numeric_digit(value: char) -> i32 {
    if value == '0' {
        return 0;
    }
    if value == '1' {
        return 1;
    }
    if value == '2' {
        return 2;
    }
    if value == '3' {
        return 3;
    }
    if value == '4' {
        return 4;
    }
    if value == '5' {
        return 5;
    }
    if value == '6' {
        return 6;
    }
    if value == '7' {
        return 7;
    }
    if value == '8' {
        return 8;
    }
    if value == '9' {
        return 9;
    }
    -1
}

pub fn numeric_parts(value: &str) -> NumericLayout {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() > 1000000 {
        return invalid_numeric_parts();
    }
    let mut begin: usize = 0;
    let mut end = chars.len();
    while begin < end && numeric_space(chars[begin]) {
        begin += 1;
    }
    while end > begin && numeric_space(chars[end - 1]) {
        end = end - 1;
    }
    if begin == end {
        return invalid_numeric_parts();
    }
    let mut index = begin;
    let mut sign: i32 = 1;
    if chars[index] == '-' {
        sign = -1;
        index += 1;
    } else if chars[index] == '+' {
        index += 1;
    }
    if index == end {
        return invalid_numeric_parts();
    }
    if end - begin == 3
        && chars[begin].to_ascii_lowercase() == 'n'
        && chars[begin + 1].to_ascii_lowercase() == 'a'
        && chars[begin + 2].to_ascii_lowercase() == 'n'
    {
        return NumericLayout {
            valid: true,
            special: 3,
            sign: 0,
            weight: 0,
            first: 0,
            end: 0,
        };
    }
    if (end - index == 3 || end - index == 8)
        && chars[index].to_ascii_lowercase() == 'i'
        && chars[index + 1].to_ascii_lowercase() == 'n'
        && chars[index + 2].to_ascii_lowercase() == 'f'
    {
        if end - index == 8
            && (chars[index + 3].to_ascii_lowercase() != 'i'
                || chars[index + 4].to_ascii_lowercase() != 'n'
                || chars[index + 5].to_ascii_lowercase() != 'i'
                || chars[index + 6].to_ascii_lowercase() != 't'
                || chars[index + 7].to_ascii_lowercase() != 'y')
        {
            return invalid_numeric_parts();
        }
        let mut special: i32 = 2;
        if sign < 0 {
            special = 0;
        }
        return NumericLayout {
            valid: true,
            special: special,
            sign: 0,
            weight: 0,
            first: 0,
            end: 0,
        };
    }
    let mut point = false;
    let mut digits: i32 = 0;
    let mut before: i32 = 0;
    let mut fractional: i32 = 0;
    let mut first = end;
    let mut last: usize = 0;
    let mut leading: i32 = 0;
    while index < end {
        let digit = numeric_digit(chars[index]);
        if digit >= 0 {
            if first == end && digit == 0 {
                leading = leading + 1;
            }
            if digit != 0 {
                if first == end {
                    first = index;
                }
                last = index + 1;
            }
            digits = digits + 1;
            if point {
                fractional = fractional + 1;
            } else {
                before = before + 1;
            }
            index += 1;
        } else if chars[index] == '.' {
            if point {
                return invalid_numeric_parts();
            }
            point = true;
            index += 1;
            if index < end && chars[index] == '_' {
                return invalid_numeric_parts();
            }
        } else if chars[index] == '_' {
            if index == begin
                || numeric_digit(chars[index - 1]) < 0
                || index + 1 == end
                || numeric_digit(chars[index + 1]) < 0
            {
                return invalid_numeric_parts();
            }
            index += 1;
        } else {
            break;
        };
    }
    if digits == 0 {
        return invalid_numeric_parts();
    }
    let mut exponent: i32 = 0;
    if index < end && (chars[index] == 'e' || chars[index] == 'E') {
        index += 1;
        let mut negative = false;
        if index < end && chars[index] == '-' {
            negative = true;
            index += 1;
        } else if index < end && chars[index] == '+' {
            index += 1;
        }
        let start = index;
        if index == end || numeric_digit(chars[index]) < 0 {
            return invalid_numeric_parts();
        }
        while index < end {
            let digit = numeric_digit(chars[index]);
            if digit >= 0 {
                if exponent > 107374182 || (exponent == 107374182 && digit > 3) {
                    return invalid_numeric_parts();
                }
                exponent = exponent * 10 + digit;
                index += 1;
            } else if chars[index] == '_' {
                if index == start
                    || numeric_digit(chars[index - 1]) < 0
                    || index + 1 == end
                    || numeric_digit(chars[index + 1]) < 0
                {
                    return invalid_numeric_parts();
                }
                index += 1;
            } else {
                break;
            };
        }
        if negative {
            exponent = 0 - exponent;
        }
    }
    if index != end || fractional - exponent > 16383 {
        return invalid_numeric_parts();
    }
    let weight = before - leading - 1 + exponent;
    if first == end {
        return NumericLayout {
            valid: true,
            special: 1,
            sign: 0,
            weight: 0,
            first: 0,
            end: 0,
        };
    }
    if weight > 131071 || weight < -131072 {
        return invalid_numeric_parts();
    }
    NumericLayout {
        valid: true,
        special: 1,
        sign: sign,
        weight: weight,
        first: first,
        end: last,
    }
}

// NumericVar sign values for the special numerics, which carry no digits.
pub const NUMERIC_SIGN_PINF: i32 = 2;

pub const NUMERIC_SIGN_NINF: i32 = 4;

pub const NUMERIC_SIGN_NAN: i32 = 3;

// PostgreSQL's NumericVar, the form numeric values take between operations: base-NBASE
// digits, most significant first, the weight of the first digit, the display scale, and a sign
// of 1 or -1, or one of the special signs. A zero has no digits.
#[derive(Clone)]
pub struct NumericVar {
    pub sign: i32,
    pub weight: i32,
    pub dscale: i32,
    pub digits: Vec<usize>,
}

pub fn numeric_var_special(sign: i32) -> NumericVar {
    let digits: Vec<usize> = Vec::new();
    NumericVar {
        sign: sign,
        weight: 0,
        dscale: 0,
        digits: digits,
    }
}

// PostgreSQL's get_str_from_var: the integer digits without leading zeros, then dscale
// fractional digits.
pub fn numeric_text(value: &NumericVar) -> String {
    if value.sign == NUMERIC_SIGN_NAN {
        return "NaN".to_owned();
    }
    if value.sign == NUMERIC_SIGN_PINF {
        return "Infinity".to_owned();
    }
    if value.sign == NUMERIC_SIGN_NINF {
        return "-Infinity".to_owned();
    }
    let mut output = String::new();
    if value.sign < 0 {
        output.push('-');
    }
    let count = value.digits.len() as i32;
    if value.weight < 0 {
        output.push('0');
    } else {
        let mut d: i32 = 0;
        while d <= value.weight {
            let mut dig: i32 = 0;
            if d < count {
                dig = value.digits[usize::try_from(d).unwrap_or(0)] as i32;
            }
            let mut putit = d > 0;
            let mut place: i32 = 1000;
            while place > 1 {
                let d1 = dig / place;
                dig = dig - d1 * place;
                if d1 > 0 {
                    putit = true;
                }
                if putit {
                    output.push(char::from_u32((d1 + 48) as u32).unwrap_or('0'));
                }
                place = place / 10;
            }
            output.push(char::from_u32((dig + 48) as u32).unwrap_or('0'));
            d = d + 1;
        }
    };
    if value.dscale > 0 {
        output.push('.');
        let mut written: i32 = 0;
        let mut d = value.weight + 1;
        while written < value.dscale {
            let mut dig: i32 = 0;
            if d >= 0 && d < count {
                dig = value.digits[usize::try_from(d).unwrap_or(0)] as i32;
            }
            let mut place: i32 = 1000;
            while place > 0 && written < value.dscale {
                let d1 = dig / place;
                dig = dig - d1 * place;
                output.push(char::from_u32((d1 + 48) as u32).unwrap_or('0'));
                written = written + 1;
                place = place / 10;
            }
            d = d + 1;
        }
    }
    output
}

// Exact integer arithmetic on base-10000 digit vectors, most significant digit first. Each
// function computes a result with exactly one correct value, so every correct implementation
// returns the same digits: these bodies are the reference and run natively, while translated
// targets call their language runtime's own big-integer arithmetic instead.

// left * right, in left.len() + right.len() digits.
pub fn digits_product(left: Vec<usize>, right: Vec<usize>) -> Vec<usize> {
    let mut slots: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    while index < left.len() + right.len() {
        slots.push(0);
        index += 1;
    }
    // A row adds one digit product of less than 10^8 to each column, so twenty rows stay
    // below the 32-bit maximum together with a normalised digit and its incoming carry.
    let mut rows: i32 = 0;
    let mut row = left.len();
    while row > 0 {
        row = row - 1;
        let factor = left[row] as i32;
        if factor != 0 {
            if rows == 20 {
                let mut carry: i32 = 0;
                let mut column = slots.len();
                while column > 0 {
                    column = column - 1;
                    let mut digit = (slots[column] as i32) + carry;
                    carry = digit / 10000;
                    digit = digit - carry * 10000;
                    slots[column] = usize::try_from(digit).unwrap_or(0);
                }
                rows = 0;
            }
            rows = rows + 1;
            let mut position: usize = 0;
            while position < right.len() {
                let at = row + position + 1;
                let sum = (slots[at] as i32) + factor * (right[position] as i32);
                slots[at] = usize::try_from(sum).unwrap_or(0);
                position += 1;
            }
        }
    }
    let mut carry: i32 = 0;
    let mut column = slots.len();
    while column > 0 {
        column = column - 1;
        let mut digit = (slots[column] as i32) + carry;
        carry = digit / 10000;
        digit = digit - carry * 10000;
        slots[column] = usize::try_from(digit).unwrap_or(0);
    }
    slots
}

// floor(dividend / divisor) in dividend.len() digits, by Knuth's algorithm D. A zero divisor
// has no quotient; callers never pass one.
pub fn digits_quotient(dividend: Vec<usize>, divisor: Vec<usize>) -> Vec<usize> {
    let count = dividend.len();
    let mut quotient: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    while index < count {
        quotient.push(0);
        index += 1;
    }
    let mut first: usize = 0;
    while first < divisor.len() && divisor[first] == 0 {
        first += 1;
    }
    let length = divisor.len() - first;
    if length == 0 || length > count {
        return quotient;
    }
    if length == 1 {
        let single = divisor[first] as i32;
        let mut carry: i32 = 0;
        index = 0;
        while index < count {
            let value = carry * 10000 + (dividend[index] as i32);
            let digit = value / single;
            quotient[index] = usize::try_from(digit).unwrap_or(0);
            carry = value - digit * single;
            index += 1;
        }
        return quotient;
    }
    // A spare leading digit takes the carry from scaling, so that the first divisor digit is
    // at least half the base and each estimated quotient digit is at most one too large.
    let mut work: Vec<usize> = Vec::new();
    work.push(0);
    index = 0;
    while index < count {
        work.push(dividend[index]);
        index += 1;
    }
    let mut scaled: Vec<usize> = Vec::new();
    scaled.push(0);
    index = first;
    while index < divisor.len() {
        scaled.push(divisor[index]);
        index += 1;
    }
    if (scaled[1] as i32) < 5000 {
        let factor = 10000 / ((scaled[1] as i32) + 1);
        let mut carry: i32 = 0;
        let mut position = scaled.len();
        while position > 1 {
            position = position - 1;
            carry = carry + (scaled[position] as i32) * factor;
            scaled[position] = usize::try_from(carry % 10000).unwrap_or(0);
            carry = carry / 10000;
        }
        carry = 0;
        position = work.len();
        while position > 0 {
            position = position - 1;
            carry = carry + (work[position] as i32) * factor;
            work[position] = usize::try_from(carry % 10000).unwrap_or(0);
            carry = carry / 10000;
        }
    }
    let leading = scaled[1] as i32;
    let second = scaled[2] as i32;
    let steps = count - length + 1;
    let mut j: usize = 0;
    while j < steps {
        let pair = (work[j] as i32) * 10000 + (work[j + 1] as i32);
        let mut estimate: i32 = 0;
        if pair != 0 {
            if (work[j] as i32) == leading {
                estimate = 9999;
            } else {
                estimate = pair / leading;
            };
            while second * estimate > (pair - estimate * leading) * 10000 + (work[j + 2] as i32) {
                estimate = estimate - 1;
            }
            if estimate > 0 {
                let mut borrow: i32 = 0;
                let mut position = length + 1;
                while position > 0 {
                    position = position - 1;
                    let value =
                        (work[j + position] as i32) - borrow - (scaled[position] as i32) * estimate;
                    borrow = (9999 - value) / 10000;
                    work[j + position] = usize::try_from(value + borrow * 10000).unwrap_or(0);
                }
                if borrow != 0 {
                    estimate = estimate - 1;
                    let mut carry: i32 = 0;
                    position = length + 1;
                    while position > 0 {
                        position = position - 1;
                        carry = carry + (work[j + position] as i32) + (scaled[position] as i32);
                        if carry >= 10000 {
                            work[j + position] = usize::try_from(carry - 10000).unwrap_or(0);
                            carry = 1;
                        } else {
                            work[j + position] = usize::try_from(carry).unwrap_or(0);
                            carry = 0;
                        };
                    }
                }
            }
        }
        quotient[j + length - 1] = usize::try_from(estimate).unwrap_or(0);
        j += 1;
    }
    quotient
}

pub fn network_address_word(address: NetworkAddress, index: usize) -> i32 {
    if index == 0 {
        return address.word0;
    }
    if index == 1 {
        return address.word1;
    }
    if index == 2 {
        return address.word2;
    }
    if index == 3 {
        return address.word3;
    }
    if index == 4 {
        return address.word4;
    }
    if index == 5 {
        return address.word5;
    }
    if index == 6 {
        return address.word6;
    }
    address.word7
}

pub fn network_cidr_host_bits_zero(address: NetworkAddress) -> bool {
    let mut remaining = address.prefix;
    let mut word_index: usize = 0;
    let mut word_count: usize = 8;
    if address.family == 4 {
        word_count = 2;
    } else if address.family != 6 {
        return false;
    };
    if remaining < 0 || remaining > (word_count as i32) * 16 {
        return false;
    };
    while word_index < word_count {
        let mut bits = remaining;
        if bits > 16 {
            bits = 16;
        };
        remaining = remaining - bits;
        let mut divisor: i32 = 1;
        let mut padding = 16 - bits;
        while padding > 0 {
            divisor = divisor * 2;
            padding = padding - 1;
        };
        if network_address_word(address, word_index) % divisor != 0 {
            return false;
        };
        word_index += 1;
    };
    true
}

#[derive(Clone)]
struct JsonSyntaxSource {
    characters: Vec<char>,
}

#[derive(Clone, Copy)]
struct JsonSyntaxToken {
    kind: i32,
    end: usize,
}

#[derive(Clone, Copy)]
struct JsonSyntaxFrame {
    state: i32,
}

#[derive(Clone, Copy)]
pub struct JsonSyntaxLayout {
    pub valid: bool,
    pub kind: i32,
    pub max_depth: usize,
}

const JSON_SYNTAX_INVALID: i32 = 12;

const JSON_SYNTAX_END: i32 = 0;

const JSON_SYNTAX_STRING: i32 = 1;

const JSON_SYNTAX_NUMBER: i32 = 2;

const JSON_SYNTAX_TRUE: i32 = 3;

const JSON_SYNTAX_FALSE: i32 = 4;

const JSON_SYNTAX_NULL: i32 = 5;

const JSON_SYNTAX_OBJECT_START: i32 = 6;

const JSON_SYNTAX_OBJECT_END: i32 = 7;

const JSON_SYNTAX_ARRAY_START: i32 = 8;

const JSON_SYNTAX_ARRAY_END: i32 = 9;

const JSON_SYNTAX_COLON: i32 = 10;

const JSON_SYNTAX_COMMA: i32 = 11;

const JSON_SYNTAX_ROOT_VALUE: i32 = 0;

const JSON_SYNTAX_ROOT_END: i32 = 1;

const JSON_SYNTAX_ARRAY_FIRST: i32 = 2;

const JSON_SYNTAX_ARRAY_NEXT: i32 = 3;

const JSON_SYNTAX_ARRAY_VALUE: i32 = 4;

const JSON_SYNTAX_OBJECT_FIRST: i32 = 5;

const JSON_SYNTAX_OBJECT_COLON: i32 = 6;

const JSON_SYNTAX_OBJECT_VALUE: i32 = 7;

const JSON_SYNTAX_OBJECT_NEXT: i32 = 8;

const JSON_SYNTAX_OBJECT_KEY: i32 = 9;

fn json_syntax_space(character: char) -> bool {
    character == ' ' || character == '\t' || character == '\n' || character == '\r'
}

fn json_syntax_digit(character: char) -> bool {
    let code = character as i32;
    code >= 48 && code <= 57
}

fn json_syntax_alphanumeric(character: char) -> bool {
    let code = character as i32;
    json_syntax_digit(character)
        || (code >= 65 && code <= 90)
        || (code >= 97 && code <= 122)
        || code >= 128
        || character == '_'
}

fn json_syntax_hex(character: char) -> bool {
    let code = character as i32;
    (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102)
}

fn json_syntax_bad_token(end: usize) -> JsonSyntaxToken {
    JsonSyntaxToken {
        kind: JSON_SYNTAX_INVALID,
        end: end,
    }
}

fn json_syntax_read_string(source: &JsonSyntaxSource, begin: usize) -> JsonSyntaxToken {
    let mut position = begin + 1;
    while position < source.characters.len() {
        let character = source.characters[position];
        position += 1;
        if character == '"' {
            return JsonSyntaxToken {
                kind: JSON_SYNTAX_STRING,
                end: position,
            };
        };
        let code = character as i32;
        if code < 32 {
            return json_syntax_bad_token(position);
        };
        if character == '\\' {
            if position >= source.characters.len() {
                return json_syntax_bad_token(position);
            };
            let escape = source.characters[position];
            position += 1;
            if escape == 'u' {
                let mut digit: usize = 0;
                while digit < 4 {
                    if position >= source.characters.len()
                        || json_syntax_hex(source.characters[position]) == false
                    {
                        return json_syntax_bad_token(position);
                    };
                    position += 1;
                    digit += 1;
                }
            } else if escape != '"'
                && escape != '\\'
                && escape != '/'
                && escape != 'b'
                && escape != 'f'
                && escape != 'n'
                && escape != 'r'
                && escape != 't'
            {
                return json_syntax_bad_token(position);
            };
        };
    }
    json_syntax_bad_token(position)
}

fn json_syntax_read_number(source: &JsonSyntaxSource, begin: usize) -> JsonSyntaxToken {
    let mut position = begin;
    if source.characters[position] == '-' {
        position += 1;
    };
    if position >= source.characters.len()
        || json_syntax_digit(source.characters[position]) == false
    {
        return json_syntax_bad_token(position);
    };
    if source.characters[position] == '0' {
        position += 1;
    } else {
        while position < source.characters.len() && json_syntax_digit(source.characters[position]) {
            position += 1;
        }
    };
    if position < source.characters.len() && source.characters[position] == '.' {
        position += 1;
        let first = position;
        while position < source.characters.len() && json_syntax_digit(source.characters[position]) {
            position += 1;
        }
        if position == first {
            return json_syntax_bad_token(position);
        };
    };
    if position < source.characters.len()
        && (source.characters[position] == 'e' || source.characters[position] == 'E')
    {
        position += 1;
        if position < source.characters.len()
            && (source.characters[position] == '+' || source.characters[position] == '-')
        {
            position += 1;
        };
        let first = position;
        while position < source.characters.len() && json_syntax_digit(source.characters[position]) {
            position += 1;
        }
        if position == first {
            return json_syntax_bad_token(position);
        };
    };
    if position < source.characters.len() && json_syntax_alphanumeric(source.characters[position]) {
        return json_syntax_bad_token(position);
    };
    JsonSyntaxToken {
        kind: JSON_SYNTAX_NUMBER,
        end: position,
    }
}

fn json_syntax_keyword(
    source: &JsonSyntaxSource,
    begin: usize,
    word: &str,
    kind: i32,
) -> JsonSyntaxToken {
    let expected: Vec<char> = word.chars().collect();
    let mut index: usize = 0;
    let mut position = begin;
    while index < expected.len() {
        if position >= source.characters.len() || source.characters[position] != expected[index] {
            return json_syntax_bad_token(position);
        };
        position += 1;
        index += 1;
    }
    if position < source.characters.len() && json_syntax_alphanumeric(source.characters[position]) {
        return json_syntax_bad_token(position);
    };
    JsonSyntaxToken {
        kind: kind,
        end: position,
    }
}

fn json_syntax_read_token(source: &JsonSyntaxSource, begin: usize) -> JsonSyntaxToken {
    let mut position = begin;
    while position < source.characters.len() && json_syntax_space(source.characters[position]) {
        position += 1;
    }
    if position == source.characters.len() {
        return JsonSyntaxToken {
            kind: JSON_SYNTAX_END,
            end: position,
        };
    };
    let character = source.characters[position];
    if character == '"' {
        return json_syntax_read_string(source, position);
    };
    if character == '-' || json_syntax_digit(character) {
        return json_syntax_read_number(source, position);
    };
    if character == 't' {
        return json_syntax_keyword(source, position, "true", JSON_SYNTAX_TRUE);
    };
    if character == 'f' {
        return json_syntax_keyword(source, position, "false", JSON_SYNTAX_FALSE);
    };
    if character == 'n' {
        return json_syntax_keyword(source, position, "null", JSON_SYNTAX_NULL);
    };
    let mut kind = JSON_SYNTAX_INVALID;
    if character == '{' {
        kind = JSON_SYNTAX_OBJECT_START;
    } else if character == '}' {
        kind = JSON_SYNTAX_OBJECT_END;
    } else if character == '[' {
        kind = JSON_SYNTAX_ARRAY_START;
    } else if character == ']' {
        kind = JSON_SYNTAX_ARRAY_END;
    } else if character == ':' {
        kind = JSON_SYNTAX_COLON;
    } else if character == ',' {
        kind = JSON_SYNTAX_COMMA;
    };
    JsonSyntaxToken {
        kind: kind,
        end: position + 1,
    }
}

fn json_syntax_root_kind(token: i32) -> i32 {
    if token == JSON_SYNTAX_NULL {
        return 0;
    };
    if token == JSON_SYNTAX_FALSE {
        return 1;
    };
    if token == JSON_SYNTAX_TRUE {
        return 2;
    };
    if token == JSON_SYNTAX_NUMBER {
        return 3;
    };
    if token == JSON_SYNTAX_STRING {
        return 4;
    };
    if token == JSON_SYNTAX_ARRAY_START {
        return 5;
    };
    if token == JSON_SYNTAX_OBJECT_START {
        return 6;
    };
    -1
}

fn json_syntax_invalid_layout(depth: usize) -> JsonSyntaxLayout {
    JsonSyntaxLayout {
        valid: false,
        kind: -1,
        max_depth: depth,
    }
}

#[derive(Clone, Copy)]
struct JsonSyntaxTransition {
    state: i32,
    action: i32,
}

const JSON_SYNTAX_REJECT: i32 = 7;

const JSON_SYNTAX_CONTINUE: i32 = 0;

const JSON_SYNTAX_FINISH: i32 = 1;

const JSON_SYNTAX_CLOSE: i32 = 2;

const JSON_SYNTAX_KEY: i32 = 3;

const JSON_SYNTAX_VALUE: i32 = 4;

const JSON_SYNTAX_OPEN_ARRAY: i32 = 5;

const JSON_SYNTAX_OPEN_OBJECT: i32 = 6;

fn json_syntax_step(state: i32, token: i32) -> JsonSyntaxTransition {
    let mut next = state;
    let mut action = JSON_SYNTAX_REJECT;
    if state == JSON_SYNTAX_ROOT_END {
        if token == JSON_SYNTAX_END {
            action = JSON_SYNTAX_FINISH;
        };
    } else if state == JSON_SYNTAX_ARRAY_NEXT || state == JSON_SYNTAX_OBJECT_NEXT {
        let mut close = JSON_SYNTAX_ARRAY_END;
        let mut continuation = JSON_SYNTAX_ARRAY_VALUE;
        if state == JSON_SYNTAX_OBJECT_NEXT {
            close = JSON_SYNTAX_OBJECT_END;
            continuation = JSON_SYNTAX_OBJECT_KEY;
        };
        if token == close {
            action = JSON_SYNTAX_CLOSE;
        } else if token == JSON_SYNTAX_COMMA {
            next = continuation;
            action = JSON_SYNTAX_CONTINUE;
        };
    } else if state == JSON_SYNTAX_OBJECT_COLON {
        if token == JSON_SYNTAX_COLON {
            next = JSON_SYNTAX_OBJECT_VALUE;
            action = JSON_SYNTAX_CONTINUE;
        };
    } else if state == JSON_SYNTAX_OBJECT_FIRST || state == JSON_SYNTAX_OBJECT_KEY {
        if state == JSON_SYNTAX_OBJECT_FIRST && token == JSON_SYNTAX_OBJECT_END {
            action = JSON_SYNTAX_CLOSE;
        } else if token == JSON_SYNTAX_STRING {
            next = JSON_SYNTAX_OBJECT_COLON;
            action = JSON_SYNTAX_KEY;
        };
    } else if state == JSON_SYNTAX_ARRAY_FIRST && token == JSON_SYNTAX_ARRAY_END {
        action = JSON_SYNTAX_CLOSE;
    } else if json_syntax_root_kind(token) >= 0 {
        action = JSON_SYNTAX_VALUE;
        if token == JSON_SYNTAX_ARRAY_START {
            action = JSON_SYNTAX_OPEN_ARRAY;
        } else if token == JSON_SYNTAX_OBJECT_START {
            action = JSON_SYNTAX_OPEN_OBJECT;
        };
        next = JSON_SYNTAX_ARRAY_NEXT;
        if state == JSON_SYNTAX_ROOT_VALUE {
            next = JSON_SYNTAX_ROOT_END;
        } else if state == JSON_SYNTAX_OBJECT_VALUE {
            next = JSON_SYNTAX_OBJECT_NEXT;
        };
    };
    JsonSyntaxTransition {
        state: next,
        action: action,
    }
}

pub fn json_syntax_scan(value: &str) -> JsonSyntaxLayout {
    let source = JsonSyntaxSource {
        characters: value.chars().collect(),
    };
    let mut frames: Vec<JsonSyntaxFrame> = Vec::new();
    frames.push(JsonSyntaxFrame {
        state: JSON_SYNTAX_ROOT_VALUE,
    });
    let mut depth: usize = 1;
    let mut maximum: usize = 0;
    let mut position: usize = 0;
    let mut root_kind: i32 = -1;
    while depth > 0 {
        let token = json_syntax_read_token(&source, position);
        if token.kind == JSON_SYNTAX_INVALID {
            return json_syntax_invalid_layout(maximum);
        };
        let frame = depth - 1;
        let state = frames[frame].state;
        let transition = json_syntax_step(state, token.kind);
        if transition.action == JSON_SYNTAX_REJECT {
            return json_syntax_invalid_layout(maximum);
        };
        if transition.action == JSON_SYNTAX_FINISH {
            return JsonSyntaxLayout {
                valid: true,
                kind: root_kind,
                max_depth: maximum,
            };
        };
        if transition.action == JSON_SYNTAX_CLOSE {
            depth = depth - 1;
        } else {
            frames[frame] = JsonSyntaxFrame {
                state: transition.state,
            };
            if state == JSON_SYNTAX_ROOT_VALUE {
                root_kind = json_syntax_root_kind(token.kind);
            };
            if transition.action == JSON_SYNTAX_OPEN_ARRAY
                || transition.action == JSON_SYNTAX_OPEN_OBJECT
            {
                let mut child = JSON_SYNTAX_ARRAY_FIRST;
                if transition.action == JSON_SYNTAX_OPEN_OBJECT {
                    child = JSON_SYNTAX_OBJECT_FIRST;
                };
                if depth > maximum {
                    maximum = depth;
                };
                if depth < frames.len() {
                    frames[depth] = JsonSyntaxFrame { state: child };
                } else {
                    frames.push(JsonSyntaxFrame { state: child });
                };
                depth += 1;
            };
        };
        position = token.end;
    }
    json_syntax_invalid_layout(maximum)
}

#[derive(Clone, Copy)]
struct JsonReadToken {
    start: usize,
    end: usize,
    kind: i32,
    syntax: i32,
}

const JSON_READ_END: i32 = 0;

const JSON_READ_QUOTE: i32 = 1;

const JSON_READ_ATOM: i32 = 2;

const JSON_READ_OBJECT_OPEN: i32 = 3;

const JSON_READ_OBJECT_CLOSE: i32 = 4;

const JSON_READ_ARRAY_OPEN: i32 = 5;

const JSON_READ_ARRAY_CLOSE: i32 = 6;

const JSON_READ_COLON: i32 = 7;

const JSON_READ_COMMA: i32 = 8;

const JSON_READ_ZERO: u32 = 3484949;

const JSON_READ_INVALID_TEXT: u32 = 3484946;

fn json_read_next_token(source: &JsonSyntaxSource, begin: usize) -> JsonReadToken {
    let mut start = begin;
    while start < source.characters.len() && json_syntax_space(source.characters[start]) {
        start += 1;
    }
    let token = json_syntax_read_token(source, start);
    let mut kind = JSON_READ_ATOM;
    if token.kind == JSON_SYNTAX_STRING {
        kind = JSON_READ_QUOTE;
    } else if token.kind == JSON_SYNTAX_OBJECT_START {
        kind = JSON_READ_OBJECT_OPEN;
    } else if token.kind == JSON_SYNTAX_OBJECT_END {
        kind = JSON_READ_OBJECT_CLOSE;
    } else if token.kind == JSON_SYNTAX_ARRAY_START {
        kind = JSON_READ_ARRAY_OPEN;
    } else if token.kind == JSON_SYNTAX_ARRAY_END {
        kind = JSON_READ_ARRAY_CLOSE;
    } else if token.kind == JSON_SYNTAX_COLON {
        kind = JSON_READ_COLON;
    } else if token.kind == JSON_SYNTAX_COMMA {
        kind = JSON_READ_COMMA;
    } else if token.kind == JSON_SYNTAX_END {
        kind = JSON_READ_END;
    };
    JsonReadToken {
        start: start,
        end: token.end,
        kind: kind,
        syntax: token.kind,
    }
}

fn json_read_hex(character: char) -> i32 {
    let code = character as i32;
    if code >= 48 && code <= 57 {
        return code - 48;
    };
    if code >= 65 && code <= 70 {
        return code - 55;
    };
    code - 87
}

fn json_read_decode_string_context(
    source: &JsonSyntaxSource,
    token: JsonReadToken,
    utf8: bool,
) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let mut position = token.start + 1;
    let mut high: i32 = -1;
    let mut output = String::new();
    while position < source.characters.len() {
        let character = source.characters[position];
        position += 1;
        if character == '"' {
            if high >= 0 {
                return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
            };
            return TextValue::Value(output);
        };
        if (character as i32) < 32 {
            return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
        };
        if character == '\\' {
            if position == source.characters.len() {
                return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
            };
            let escape = source.characters[position];
            position += 1;
            if escape == 'u' {
                let mut code: i32 = 0;
                let mut digit: usize = 0;
                while digit < 4 {
                    if position == source.characters.len()
                        || json_syntax_hex(source.characters[position]) == false
                    {
                        return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                    };
                    code = code * 16 + json_read_hex(source.characters[position]);
                    position += 1;
                    digit += 1;
                }
                if code >= 55296 && code <= 56319 {
                    if high >= 0 {
                        return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                    };
                    high = code;
                } else {
                    if code >= 56320 && code <= 57343 {
                        if high < 0 {
                            return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                        };
                        code = 65536 + (high - 55296) * 1024 + code - 56320;
                        high = -1;
                    };
                    if high >= 0 {
                        return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                    };
                    if code == 0 {
                        return TextValue::Error(make_sql_error_message(JSON_READ_ZERO, "unsupported Unicode escape sequence"));
                    };
                    if code > 127 && utf8 == false {
                        return text_unresolved(resolution_context(unresolved_flavor));
                    };
                    output.push(char::from_u32(code as u32).unwrap_or(' '));
                };
            } else {
                if high >= 0 {
                    return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                };
                let mut decoded = escape;
                if escape == 'b' {
                    decoded = '\u{0008}';
                } else if escape == 'f' {
                    decoded = '\u{000c}';
                } else if escape == 'n' {
                    decoded = '\n';
                } else if escape == 'r' {
                    decoded = '\r';
                } else if escape == 't' {
                    decoded = '\t';
                } else if escape != '"' && escape != '\\' && escape != '/' {
                    return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
                };
                output.push(decoded);
            };
        } else {
            if high >= 0 {
                return TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
            };
            output.push(character);
        };
    }
    TextValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"))
}

#[derive(Clone, Copy)]
struct JsonbFrame {
    state: i32,
    node: usize,
    tail: usize,
    key_start: usize,
    key_end: usize,
}

#[derive(Clone)]
struct JsonbCharacters {
    characters: Vec<char>,
}

const JSONB_NUMERIC_RANGE: u32 = 3452547;

fn jsonb_node_link(node: JsonbNode, next: usize) -> JsonbNode {
    JsonbNode {
        kind: node.kind,
        child: node.child,
        next: next,
        key_start: node.key_start,
        key_end: node.key_end,
        text_start: node.text_start,
        text_end: node.text_end,
    }
}

fn jsonb_node_child(node: JsonbNode, child: usize) -> JsonbNode {
    JsonbNode {
        kind: node.kind,
        child: child,
        next: node.next,
        key_start: node.key_start,
        key_end: node.key_end,
        text_start: node.text_start,
        text_end: node.text_end,
    }
}

fn jsonb_scalar_ready(source: &JsonSyntaxSource, token: JsonReadToken, utf8: bool) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    let following = json_read_next_token(source, token.end);
    if following.start < source.characters.len() && source.characters[following.start] == '"' {
        let decoded = json_read_decode_string_context(source, following, utf8);
        if let TextValue::Error(error) = decoded {
            return BoolValue::Error(error);
        };
        let mut condition_flavor_49_8: i32 = unresolved_flavor; if let TextValue::Unknown = decoded { if condition_flavor_49_8 < 1 { condition_flavor_49_8 = 1; }; }; if let TextValue::Unimplemented = decoded { condition_flavor_49_8 = 2; }; if (decoded == TextValue::Unknown || decoded == TextValue::Unimplemented) || decoded == TextValue::NonNull {
            return bool_unresolved(condition_flavor_49_8);
        };
    };
    if following.syntax == JSON_SYNTAX_INVALID {
        return BoolValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
    };
    BoolValue::Value(true)
}

fn jsonb_number_text(source: &JsonSyntaxSource, token: JsonReadToken, utf8: bool) -> TextValue {
    let unresolved_flavor: i32 = 0;
    let ready = jsonb_scalar_ready(source, token, utf8);
    if let BoolValue::Error(error) = ready {
        return TextValue::Error(error);
    };
    let mut condition_flavor_65_4: i32 = unresolved_flavor; if let BoolValue::Unknown = ready { if condition_flavor_65_4 < 1 { condition_flavor_65_4 = 1; }; }; if let BoolValue::Unimplemented = ready { condition_flavor_65_4 = 2; }; if ready == BoolValue::Unknown || ready == BoolValue::Unimplemented {
        return text_unresolved(condition_flavor_65_4);
    };
    let mut position = token.start;
    let negative = source.characters[position] == '-';
    if negative {
        position += 1;
    };
    let mut digits: Vec<char> = Vec::new();
    let mut before: i32 = 0;
    let mut point = false;
    let mut first: i32 = -1;
    while position < token.end
        && source.characters[position] != 'e'
        && source.characters[position] != 'E'
    {
        let character = source.characters[position];
        if character == '.' {
            point = true;
        } else {
            if first < 0 && character != '0' {
                first = digits.len() as i32;
            };
            digits.push(character);
            if point == false {
                before = before + 1;
            };
        };
        position += 1;
    }
    let mut exponent: i32 = 0;
    if position < token.end {
        position += 1;
        let mut sign: i32 = 1;
        if source.characters[position] == '-' {
            sign = -1;
            position += 1;
        } else if source.characters[position] == '+' {
            position += 1;
        };
        while position < token.end {
            let digit = source.characters[position] as i32 - 48;
            if exponent > 107374182 || (exponent == 107374182 && digit > 3) {
                return TextValue::Error(make_sql_error_message(JSONB_NUMERIC_RANGE, "value overflows numeric format"));
            };
            exponent = exponent * 10 + digit;
            position += 1;
        }
        exponent = exponent * sign;
    };
    let count = digits.len() as i32;
    let mut scale = (count - before) as i64 - exponent as i64;
    if scale < 0i64 {
        scale = 0i64;
    };
    let boundary = before as i64 + exponent as i64;
    let weight = boundary - first as i64 - 1i64;
    if scale > 16383i64 || (first >= 0 && weight > 131071i64) {
        return TextValue::Error(make_sql_error_message(JSONB_NUMERIC_RANGE, "value overflows numeric format"));
    };
    let mut output = String::new();
    if first >= 0 && negative {
        output.push('-');
    };
    let mut place: i64 = 0i64;
    if first >= 0 && weight > 0i64 {
        place = weight;
    };
    while place >= 0i64 {
        let index = boundary - place - 1i64;
        let mut digit = '0';
        if first >= 0 && index >= 0i64 && index < count as i64 {
            digit = digits[usize::try_from(index as i32).unwrap_or(0)];
        };
        output.push(digit);
        place = place - 1i64;
    }
    if scale > 0i64 {
        output.push('.');
    };
    let mut fraction: i64 = 0i64;
    while fraction < scale {
        let index = boundary + fraction;
        let mut digit = '0';
        if first >= 0 && index >= 0i64 && index < count as i64 {
            digit = digits[usize::try_from(index as i32).unwrap_or(0)];
        };
        output.push(digit);
        fraction = fraction + 1i64;
    }
    let numeric = numeric_parts(output.as_str());
    if numeric.valid == false {
        return TextValue::Error(make_sql_error_message(JSONB_NUMERIC_RANGE, "value overflows numeric format"));
    };
    TextValue::Value(output)
}

fn jsonb_key_compare(source: &JsonbCharacters, left: JsonbNode, right: JsonbNode) -> i32 {
    let a = left.key_end - left.key_start;
    let b = right.key_end - right.key_start;
    if a < b {
        return -1;
    };
    if a > b {
        return 1;
    };
    let mut offset: usize = 0;
    while offset < a {
        let x = source.characters[left.key_start + offset] as i32;
        let y = source.characters[right.key_start + offset] as i32;
        if x < y {
            return -1;
        };
        if x > y {
            return 1;
        };
        offset += 1;
    }
    0
}

fn jsonb_normalize_objects(input: JsonbPayload) -> JsonbPayload {
    let source = JsonbCharacters {
        characters: input.characters,
    };
    let mut nodes = input.nodes;
    let mut index: usize = 1;
    while index < nodes.len() {
        let parent = nodes[index];
        if parent.kind == 6 {
            let mut entries: Vec<usize> = Vec::new();
            let mut scratch: Vec<usize> = Vec::new();
            let mut child = parent.child;
            while child > 0 {
                entries.push(child);
                scratch.push(0);
                child = nodes[child].next;
            }
            let mut width: usize = 1;
            while width < entries.len() {
                let mut begin: usize = 0;
                while begin < entries.len() {
                    let mut middle = begin + width;
                    if middle > entries.len() {
                        middle = entries.len();
                    };
                    let mut end = middle + width;
                    if end > entries.len() {
                        end = entries.len();
                    };
                    let mut a = begin;
                    let mut b = middle;
                    let mut out = begin;
                    while out < end {
                        let mut take_left = b == end;
                        if a < middle && b < end {
                            let comparison =
                                jsonb_key_compare(&source, nodes[entries[a]], nodes[entries[b]]);
                            take_left =
                                comparison < 0 || (comparison == 0 && entries[a] > entries[b]);
                        };
                        if a < middle && take_left {
                            scratch[out] = entries[a];
                            a += 1;
                        } else {
                            scratch[out] = entries[b];
                            b += 1;
                        };
                        out += 1;
                    }
                    begin = end;
                }
                let mut out: usize = 0;
                while out < entries.len() {
                    entries[out] = scratch[out];
                    out += 1;
                }
                width = width + width;
            }
            let mut first: usize = 0;
            let mut last: usize = 0;
            let mut out: usize = 0;
            while out < entries.len() {
                let current = entries[out];
                if last == 0 || jsonb_key_compare(&source, nodes[last], nodes[current]) != 0 {
                    if last == 0 {
                        first = current;
                    } else {
                        nodes[last] = jsonb_node_link(nodes[last], current);
                    };
                    last = current;
                };
                out += 1;
            }
            if last > 0 {
                nodes[last] = jsonb_node_link(nodes[last], 0);
            };
            nodes[index] = jsonb_node_child(parent, first);
        };
        index += 1;
    }
    JsonbPayload {
        characters: source.characters,
        nodes: nodes,
        root: input.root,
    }
}

fn jsonb_parse_text_context(input: TextValue, admission: bool, utf8: bool) -> JsonbValue {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TextValue::Error(error) = input {
        return JsonbValue::Error(error);
    };
    if let TextValue::Null = input {
        return JsonbValue::Null;
    };
    if let TextValue::Value(value) = input {
        let source = JsonSyntaxSource {
            characters: value.chars().collect(),
        };
        let mut characters: Vec<char> = Vec::new();
        let mut nodes: Vec<JsonbNode> = Vec::new();
        nodes.push(JsonbNode {
            kind: -1,
            child: 0,
            next: 0,
            key_start: 0,
            key_end: 0,
            text_start: 0,
            text_end: 0,
        });
        let mut frames: Vec<JsonbFrame> = Vec::new();
        frames.push(JsonbFrame {
            state: JSON_SYNTAX_ROOT_VALUE,
            node: 0,
            tail: 0,
            key_start: 0,
            key_end: 0,
        });
        let mut depth: usize = 1;
        let mut position: usize = 0;
        let mut root: usize = 0;
        while depth > 0 {
            let token = json_read_next_token(&source, position);
            let mut decoded = TextValue::Null;
            if token.start < source.characters.len() && source.characters[token.start] == '"' {
                decoded = json_read_decode_string_context(&source, token, utf8);
                if let TextValue::Error(error) = decoded {
                    return JsonbValue::Error(error);
                };
                let mut condition_flavor_317_16: i32 = unresolved_flavor; if let TextValue::Unknown = decoded { if condition_flavor_317_16 < 1 { condition_flavor_317_16 = 1; }; }; if let TextValue::Unimplemented = decoded { condition_flavor_317_16 = 2; }; if (decoded == TextValue::Unknown || decoded == TextValue::Unimplemented) || decoded == TextValue::NonNull {
                    return jsonb_unresolved(condition_flavor_317_16);
                };
            };
            if token.syntax == JSON_SYNTAX_INVALID {
                return JsonbValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
            };
            let frame = frames[depth - 1];
            if admission && frame.state == JSON_SYNTAX_OBJECT_VALUE {
                let mut low: i64 = 0i64;
                let mut high: i64 = 0i64;
                let mut key = frame.key_start;
                while key < frame.key_end {
                    low = low + 1i64;
                    high = high + 1i64;
                    if characters[key] as i32 > 127 {
                        high = high + 3i64;
                    };
                    key += 1;
                }
                let decision = jsonb_string_storage_decision(low, high);
                if let BoolValue::Error(error) = decision {
                    return JsonbValue::Error(error);
                };
                let mut condition_flavor_341_16: i32 = unresolved_flavor; if let BoolValue::Unknown = decision { if condition_flavor_341_16 < 1 { condition_flavor_341_16 = 1; }; }; if let BoolValue::Unimplemented = decision { condition_flavor_341_16 = 2; }; if decision == BoolValue::Unknown || decision == BoolValue::Unimplemented {
                    return jsonb_unresolved(condition_flavor_341_16);
                };
            };
            let transition = json_syntax_step(frame.state, token.syntax);
            if transition.action == JSON_SYNTAX_REJECT {
                return JsonbValue::Error(make_sql_error_message(JSON_READ_INVALID_TEXT, "invalid input syntax for type json"));
            };
            if transition.action == JSON_SYNTAX_FINISH {
                let payload = JsonbPayload {
                    characters: characters,
                    nodes: nodes,
                    root: root,
                };
                let normalized = jsonb_normalize_objects(payload);
                if admission {
                    let decision = jsonb_storage_admission(&normalized);
                    if let BoolValue::Error(error) = decision {
                        return JsonbValue::Error(error);
                    };
                    let mut condition_flavor_361_20: i32 = unresolved_flavor; if let BoolValue::Unknown = decision { if condition_flavor_361_20 < 1 { condition_flavor_361_20 = 1; }; }; if let BoolValue::Unimplemented = decision { condition_flavor_361_20 = 2; }; if decision == BoolValue::Unknown || decision == BoolValue::Unimplemented {
                        return jsonb_unresolved(condition_flavor_361_20);
                    };
                };
                return JsonbValue::Value(normalized);
            };
            let mut key_start = frame.key_start;
            let mut key_end = frame.key_end;
            let mut tail = frame.tail;
            if transition.action == JSON_SYNTAX_CLOSE {
                depth = depth - 1;
            } else {
                if transition.action == JSON_SYNTAX_KEY {
                    key_start = characters.len();
                    if let TextValue::Value(key) = decoded {
                        let content: Vec<char> = key.chars().collect();
                        let mut i: usize = 0;
                        while i < content.len() {
                            characters.push(content[i]);
                            i += 1;
                        }
                    };
                    key_end = characters.len();
                } else if transition.action == JSON_SYNTAX_VALUE
                    || transition.action == JSON_SYNTAX_OPEN_ARRAY
                    || transition.action == JSON_SYNTAX_OPEN_OBJECT
                {
                    if token.syntax == JSON_SYNTAX_NUMBER {
                        decoded = jsonb_number_text(&source, token, utf8);
                        if let TextValue::Error(error) = decoded {
                            return JsonbValue::Error(error);
                        };
                        let mut condition_flavor_393_24: i32 = unresolved_flavor; if let TextValue::Unknown = decoded { if condition_flavor_393_24 < 1 { condition_flavor_393_24 = 1; }; }; if let TextValue::Unimplemented = decoded { condition_flavor_393_24 = 2; }; if (decoded == TextValue::Unknown || decoded == TextValue::Unimplemented) || decoded == TextValue::NonNull {
                            return jsonb_unresolved(condition_flavor_393_24);
                        };
                    };
                    if admission && token.kind == JSON_READ_QUOTE {
                        let ready = jsonb_scalar_ready(&source, token, utf8);
                        if let BoolValue::Error(error) = ready {
                            return JsonbValue::Error(error);
                        };
                        let mut condition_flavor_402_24: i32 = unresolved_flavor; if let BoolValue::Unknown = ready { if condition_flavor_402_24 < 1 { condition_flavor_402_24 = 1; }; }; if let BoolValue::Unimplemented = ready { condition_flavor_402_24 = 2; }; if ready == BoolValue::Unknown || ready == BoolValue::Unimplemented {
                            return jsonb_unresolved(condition_flavor_402_24);
                        };
                        let size_text = decoded.clone();
                        if let TextValue::Value(text) = size_text {
                            let content: Vec<char> = text.chars().collect();
                            let mut low: i64 = 0i64;
                            let mut high: i64 = 0i64;
                            let mut position: usize = 0;
                            while position < content.len() {
                                low = low + 1i64;
                                high = high + 1i64;
                                if content[position] as i32 > 127 {
                                    high = high + 3i64;
                                };
                                position += 1;
                            }
                            let decision = jsonb_string_storage_decision(low, high);
                            if let BoolValue::Error(error) = decision {
                                return JsonbValue::Error(error);
                            };
                            let mut condition_flavor_423_28: i32 = unresolved_flavor; if let BoolValue::Unknown = decision { if condition_flavor_423_28 < 1 { condition_flavor_423_28 = 1; }; }; if let BoolValue::Unimplemented = decision { condition_flavor_423_28 = 2; }; if decision == BoolValue::Unknown || decision == BoolValue::Unimplemented {
                                return jsonb_unresolved(condition_flavor_423_28);
                            };
                        };
                    };
                    let text_start = characters.len();
                    if let TextValue::Value(text) = decoded {
                        let content: Vec<char> = text.chars().collect();
                        let mut i: usize = 0;
                        while i < content.len() {
                            characters.push(content[i]);
                            i += 1;
                        }
                    };
                    let current = nodes.len();
                    nodes.push(JsonbNode {
                        kind: json_syntax_root_kind(token.syntax),
                        child: 0,
                        next: 0,
                        key_start: key_start,
                        key_end: key_end,
                        text_start: text_start,
                        text_end: characters.len(),
                    });
                    if frame.node == 0 {
                        root = current;
                    } else if tail == 0 {
                        nodes[frame.node] = jsonb_node_child(nodes[frame.node], current);
                    } else {
                        nodes[tail] = jsonb_node_link(nodes[tail], current);
                    };
                    tail = current;
                };
                frames[depth - 1] = JsonbFrame {
                    state: transition.state,
                    node: frame.node,
                    tail: tail,
                    key_start: key_start,
                    key_end: key_end,
                };
                if transition.action == JSON_SYNTAX_OPEN_ARRAY
                    || transition.action == JSON_SYNTAX_OPEN_OBJECT
                {
                    let mut state = JSON_SYNTAX_ARRAY_FIRST;
                    if transition.action == JSON_SYNTAX_OPEN_OBJECT {
                        state = JSON_SYNTAX_OBJECT_FIRST;
                    };
                    let child = JsonbFrame {
                        state: state,
                        node: tail,
                        tail: 0,
                        key_start: 0,
                        key_end: 0,
                    };
                    if depth < frames.len() {
                        frames[depth] = child;
                    } else {
                        frames.push(child);
                    };
                    depth += 1;
                };
            };
            position = token.end;
        }
    };
    jsonb_unresolved(unresolved_flavor)
}

fn jsonb_quote(source: &JsonbPayload, begin: usize, end: usize) -> String {
    let mut output = String::new();
    output.push('"');
    let hex: Vec<char> = "0123456789abcdef".chars().collect();
    let mut position = begin;
    while position < end {
        let character = source.characters[position];
        let code = character as i32;
        if character == '"' {
            output.push_str("\\\"");
        } else if character == '\\' {
            output.push_str("\\\\");
        } else if character == '\u{0008}' {
            output.push_str("\\b");
        } else if character == '\u{000c}' {
            output.push_str("\\f");
        } else if character == '\n' {
            output.push_str("\\n");
        } else if character == '\r' {
            output.push_str("\\r");
        } else if character == '\t' {
            output.push_str("\\t");
        } else if code < 32 {
            output.push_str("\\u00");
            output.push(hex[usize::try_from(code / 16).unwrap_or(0)]);
            output.push(hex[usize::try_from(code % 16).unwrap_or(0)]);
        } else {
            output.push(character);
        };
        position += 1;
    }
    output.push('"');
    output
}

#[derive(Clone, Copy)]
struct JsonbOutputFrame {
    node: usize,
    child: usize,
}

fn jsonb_render(input: JsonbValue, require_order: bool, pretty: bool) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbValue::NonNull(_maximum) = input {
        if pretty {
            return text_unresolved(unresolved_flavor);
        };
        return TextValue::NonNull;
    };
    if let JsonbValue::Error(error) = input {
        return TextValue::Error(error);
    };
    if let JsonbValue::Null = input {
        return TextValue::Null;
    };
    if let JsonbValue::Value(value) = input {
        let mut output = String::new();
        let mut frames: Vec<JsonbOutputFrame> = Vec::new();
        let mut depth: usize = 0;
        let mut current = value.root;
        let mut visiting = true;
        while visiting || depth > 0 {
            if visiting {
                let node = value.nodes[current];
                if node.kind == 0 {
                    output.push_str("null");
                } else if node.kind == 1 {
                    output.push_str("false");
                } else if node.kind == 2 {
                    output.push_str("true");
                } else if node.kind == 3 {
                    let mut position = node.text_start;
                    while position < node.text_end {
                        output.push(value.characters[position]);
                        position += 1;
                    }
                } else if node.kind == 4 {
                    let quoted = jsonb_quote(&value, node.text_start, node.text_end);
                    output.push_str(quoted.as_str());
                } else {
                    if node.kind == 6 && require_order {
                        let mut member = node.child;
                        let mut nonempty: usize = 0;
                        let mut unicode = false;
                        while member > 0 {
                            let entry = value.nodes[member];
                            if entry.key_end > entry.key_start {
                                nonempty += 1;
                            };
                            let mut position = entry.key_start;
                            while position < entry.key_end {
                                if value.characters[position] as i32 > 127 {
                                    unicode = true;
                                };
                                position += 1;
                            }
                            member = entry.next;
                        }
                        // Keys sort by their bytes in the server encoding, which the output does not know.
                        if unicode && nonempty > 1 {
                            return text_unresolved(resolution_context(unresolved_flavor));
                        };
                    };
                    if node.kind == 5 {
                        output.push('[');
                    } else {
                        output.push('{');
                    };
                    let frame = JsonbOutputFrame {
                        node: current,
                        child: node.child,
                    };
                    if depth < frames.len() {
                        frames[depth] = frame;
                    } else {
                        frames.push(frame);
                    };
                    depth += 1;
                };
                visiting = false;
            } else {
                let frame = frames[depth - 1];
                let node = value.nodes[frame.node];
                if frame.child == 0 {
                    if pretty {
                        output.push('\n');
                        let mut level: usize = 0;
                        while level + 1 < depth {
                            output.push_str("    ");
                            level += 1;
                        }
                    };
                    if node.kind == 5 {
                        output.push(']');
                    } else {
                        output.push('}');
                    };
                    depth = depth - 1;
                } else {
                    let child = value.nodes[frame.child];
                    if frame.child != node.child {
                        if pretty {
                            output.push(',');
                        } else {
                            output.push_str(", ");
                        };
                    };
                    if pretty {
                        output.push('\n');
                        let mut level: usize = 0;
                        while level < depth {
                            output.push_str("    ");
                            level += 1;
                        }
                    };
                    if node.kind == 6 {
                        let key = jsonb_quote(&value, child.key_start, child.key_end);
                        output.push_str(key.as_str());
                        output.push_str(": ");
                    };
                    frames[depth - 1] = JsonbOutputFrame {
                        node: frame.node,
                        child: child.next,
                    };
                    current = frame.child;
                    visiting = true;
                };
            };
        }
        return TextValue::Value(output);
    };
    text_unresolved(unresolved_flavor)
}

pub fn jsonb_to_text(input: JsonbValue) -> TextValue {
    jsonb_render(input, true, false)
}

#[derive(Clone, Copy)]
struct JsonbInputVisit {
    node: usize,
    parent: i32,
}

fn jsonb_input_span(source: &JsonbPayload, begin: usize, end: usize) -> bool {
    if end < begin || end > source.characters.len() {
        return false;
    };
    let mut position = begin;
    while position < end {
        if source.characters[position] == '\u{0000}' {
            return false;
        };
        position += 1;
    }
    true
}

fn jsonb_input_valid(source: &JsonbPayload) -> bool {
    let mut seen: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    while index < source.nodes.len() {
        seen.push(0);
        index += 1;
    }
    let mut pending: Vec<JsonbInputVisit> = Vec::new();
    pending.push(JsonbInputVisit {
        node: source.root,
        parent: -1,
    });
    let mut depth: usize = 1;
    while depth > 0 {
        depth = depth - 1;
        let visit = pending[depth];
        if visit.node == 0 || visit.node >= source.nodes.len() {
            return false;
        };
        if seen[visit.node] != 0 {
            return false;
        };
        seen[visit.node] = 1;
        let node = source.nodes[visit.node];
        if node.kind < 0 || node.kind > 6 {
            return false;
        };
        if jsonb_input_span(source, node.text_start, node.text_end) == false {
            return false;
        };
        if visit.parent == 6 && jsonb_input_span(source, node.key_start, node.key_end) == false {
            return false;
        };
        if node.kind < 5 && node.child != 0 {
            return false;
        };
        if node.kind == 3 {
            let mut number = String::new();
            let mut position = node.text_start;
            while position < node.text_end {
                number.push(source.characters[position]);
                position += 1;
            }
            let syntax = json_syntax_scan(number.as_str());
            if syntax.valid == false || syntax.kind != 3 {
                return false;
            };
        };
        if visit.parent >= 0 && node.next > 0 {
            let sibling = JsonbInputVisit {
                node: node.next,
                parent: visit.parent,
            };
            if depth < pending.len() {
                pending[depth] = sibling;
            } else {
                pending.push(sibling);
            };
            depth += 1;
        };
        if node.kind >= 5 && node.child > 0 {
            let child = JsonbInputVisit {
                node: node.child,
                parent: node.kind,
            };
            if depth < pending.len() {
                pending[depth] = child;
            } else {
                pending.push(child);
            };
            depth += 1;
        };
    }
    true
}

pub fn jsonb_from_text(input: TextValue) -> JsonbValue {
    jsonb_parse_text(input, true)
}

pub fn jsonb_from_text_context(input: TextValue, utf8: bool) -> JsonbValue {
    jsonb_parse_text_context(input, true, utf8)
}

fn jsonb_parse_text(input: TextValue, admission: bool) -> JsonbValue {
    jsonb_parse_text_context(input, admission, false)
}

#[derive(Clone, Copy)]
struct JsonbStorageSize {
    low: i64,
    high: i64,
    reachable: bool,
}

const JSONB_STORAGE_LIMIT: i64 = 268435455i64;

const JSONB_STORAGE_ERROR: u32 = 8584704;

fn jsonb_storage_bounds(low: i64, high: i64) -> JsonbStorageSize {
    let ceiling = JSONB_STORAGE_LIMIT + 4i64;
    let mut a = low;
    let mut b = high;
    if a > ceiling {
        a = ceiling;
    };
    if b > ceiling {
        b = ceiling;
    };
    JsonbStorageSize {
        low: a,
        high: b,
        reachable: true,
    }
}

fn jsonb_storage_decision_kind(size: JsonbStorageSize, is_object: bool) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    if size.low > JSONB_STORAGE_LIMIT {
        if is_object {
            return BoolValue::Error(make_sql_error_message(
                JSONB_STORAGE_ERROR,
                "total size of jsonb object elements exceeds the maximum of 268435455 bytes",
            ));
        };
        return BoolValue::Error(make_sql_error_message(
            JSONB_STORAGE_ERROR,
            "total size of jsonb array elements exceeds the maximum of 268435455 bytes",
        ));
    };
    // Sizes that straddle the limit differ by how the server's encoding widens the text.
    if size.high > JSONB_STORAGE_LIMIT {
        return bool_unresolved(resolution_context(unresolved_flavor));
    };
    BoolValue::Value(true)
}

fn jsonb_storage_decision(size: JsonbStorageSize) -> BoolValue {
    jsonb_storage_decision_kind(size, false)
}

// A key or a string value meets the limit alone, as it is read, before a container holds it.
fn jsonb_string_storage_decision(low: i64, high: i64) -> BoolValue {
    let decision = jsonb_storage_decision(jsonb_storage_bounds(low, high));
    if let BoolValue::Error(_) = decision {
        return BoolValue::Error(make_sql_error_message(
            JSONB_STORAGE_ERROR,
            "string too long to represent as jsonb string",
        ));
    };
    decision
}

fn jsonb_storage_aligned(value: i64) -> i64 {
    ((value + 3i64) / 4i64) * 4i64
}

fn jsonb_storage_append(
    current: JsonbStorageSize,
    child: JsonbStorageSize,
    align: bool,
    ordered: bool,
) -> JsonbStorageSize {
    if align {
        if ordered {
            return jsonb_storage_bounds(
                jsonb_storage_aligned(current.low) + child.low,
                jsonb_storage_aligned(current.high) + child.high,
            );
        };
        return jsonb_storage_bounds(current.low + child.low, current.high + child.high + 3i64);
    };
    jsonb_storage_bounds(current.low + child.low, current.high + child.high)
}

fn jsonb_storage_padding(current: JsonbStorageSize, ordered: bool) -> JsonbStorageSize {
    if ordered && current.low == current.high {
        let padding = jsonb_storage_aligned(current.low) - current.low;
        return jsonb_storage_bounds(padding, padding);
    };
    jsonb_storage_bounds(0i64, 3i64)
}

#[derive(Clone)]
struct JsonbStorageCharacters {
    non_ascii: Vec<usize>,
    utf8_extra: Vec<usize>,
}

fn jsonb_storage_unicode_before(source: &JsonbStorageCharacters, end: usize) -> usize {
    let mut low: usize = 0;
    let mut high = source.non_ascii.len();
    while low < high {
        let distance = (high - low) as i32;
        let middle = low + usize::try_from(distance / 2).unwrap_or(0);
        if source.non_ascii[middle] < end {
            low = middle + 1;
        } else {
            high = middle;
        };
    }
    low
}

fn jsonb_storage_span(
    source: &JsonbStorageCharacters,
    begin: usize,
    end: usize,
    utf8: bool,
) -> JsonbStorageSize {
    let length = (end - begin) as i32;
    let first = jsonb_storage_unicode_before(source, begin);
    let last = jsonb_storage_unicode_before(source, end);
    let unicode = (last - first) as i32;
    let low = length as i64;
    if utf8 {
        let extra = source.utf8_extra[last] - source.utf8_extra[first];
        let bytes = low + (extra as i32) as i64;
        return jsonb_storage_bounds(bytes, bytes);
    };
    jsonb_storage_bounds(low, low + (unicode as i64) * 3i64)
}

fn jsonb_storage_group(weight: i32) -> i32 {
    let mut group = weight / 4;
    if weight < 0 && weight % 4 != 0 {
        group = group - 1;
    };
    group
}

fn jsonb_storage_numeric(source: &JsonbPayload, node: JsonbNode) -> JsonbStorageSize {
    let mut number = String::new();
    let mut position = node.text_start;
    let mut fractional = false;
    let mut scale: i32 = 0;
    while position < node.text_end {
        let character = source.characters[position];
        number.push(character);
        if fractional {
            scale = scale + 1;
        };
        if character == '.' {
            fractional = true;
        };
        position += 1;
    }
    let layout = numeric_parts(number.as_str());
    let mut first: i32 = 0;
    let mut groups: i32 = 0;
    if layout.sign != 0 {
        first = jsonb_storage_group(layout.weight);
        let mut significant: i32 = 0;
        position = layout.first;
        while position < layout.end {
            if source.characters[node.text_start + position] != '.' {
                significant = significant + 1;
            };
            position += 1;
        }
        let last = jsonb_storage_group(layout.weight - significant + 1);
        groups = first - last + 1;
    };
    let mut header: i64 = 8i64;
    if scale <= 63 && first >= -64 && first <= 63 {
        header = 6i64;
    };
    let size = header + (groups as i64) * 2i64;
    jsonb_storage_bounds(size, size)
}

fn jsonb_storage_character_index(source: &JsonbPayload) -> JsonbStorageCharacters {
    let mut non_ascii: Vec<usize> = Vec::new();
    let mut utf8_extra: Vec<usize> = Vec::new();
    let mut total_extra: usize = 0;
    utf8_extra.push(0);
    let mut position: usize = 0;
    while position < source.characters.len() {
        if source.characters[position] as i32 > 127 {
            non_ascii.push(position);
            let character = source.characters[position] as i32;
            total_extra += 1;
            if character >= 2048 {
                total_extra += 1;
            };
            if character >= 65536 {
                total_extra += 1;
            };
            utf8_extra.push(total_extra);
        };
        position += 1;
    }
    JsonbStorageCharacters {
        non_ascii: non_ascii,
        utf8_extra: utf8_extra,
    }
}

fn jsonb_storage_extents(
    source: &JsonbPayload,
    characters: &JsonbStorageCharacters,
    utf8: bool,
) -> Vec<JsonbStorageSize> {
    let mut sizes: Vec<JsonbStorageSize> = Vec::new();
    let mut index: usize = 0;
    while index < source.nodes.len() {
        sizes.push(JsonbStorageSize {
            low: 0i64,
            high: 0i64,
            reachable: false,
        });
        index += 1;
    }
    sizes[source.root] = jsonb_storage_bounds(0i64, 0i64);
    index = 1;
    while index < source.nodes.len() {
        if sizes[index].reachable {
            let mut child = source.nodes[index].child;
            while child > 0 {
                sizes[child] = jsonb_storage_bounds(0i64, 0i64);
                child = source.nodes[child].next;
            }
        };
        index += 1;
    }
    let mut uncertain = false;
    index = source.nodes.len();
    while index > 1 {
        index = index - 1;
        if sizes[index].reachable {
            let node = source.nodes[index];
            let mut size = jsonb_storage_bounds(0i64, 0i64);
            if node.kind == 3 {
                if node.text_start == node.text_end {
                    size = jsonb_storage_bounds(6i64, 16i64);
                } else {
                    size = jsonb_storage_numeric(source, node);
                };
            } else if node.kind == 4 {
                size = jsonb_storage_span(characters, node.text_start, node.text_end, utf8);
            } else if node.kind >= 5 {
                let mut count: i64 = 0i64;
                let mut keys = jsonb_storage_bounds(0i64, 0i64);
                let mut nonempty: usize = 0;
                let mut unicode = false;
                let mut child = node.child;
                while child > 0 {
                    count = count + 1i64;
                    if node.kind == 6 {
                        let entry = source.nodes[child];
                        let key =
                            jsonb_storage_span(characters, entry.key_start, entry.key_end, utf8);
                        if key.high != key.low {
                            unicode = true;
                        };
                        if entry.key_end > entry.key_start {
                            nonempty += 1;
                        };
                        keys = jsonb_storage_append(keys, key, false, true);
                    };
                    child = source.nodes[child].next;
                }
                let ordered = utf8 || unicode == false || nonempty <= 1;
                let mut entries: i64 = 4i64;
                if node.kind == 6 {
                    entries = 8i64;
                };
                let header = 4i64 + count * entries;
                size =
                    jsonb_storage_append(jsonb_storage_bounds(header, header), keys, false, true);
                child = node.child;
                while child > 0 {
                    let entry = source.nodes[child];
                    let child_size = sizes[child];
                    let align = entry.kind == 3 || entry.kind >= 5;
                    if entry.kind >= 5 {
                        let padding = jsonb_storage_padding(size, ordered);
                        let total = jsonb_storage_bounds(
                            child_size.low + padding.low,
                            child_size.high + padding.high,
                        );
                        let decision = jsonb_storage_decision(total);
                        if let BoolValue::Error(_) = decision {
                            sizes[source.root] = jsonb_storage_bounds(
                                JSONB_STORAGE_LIMIT + 1i64,
                                JSONB_STORAGE_LIMIT + 1i64,
                            );
                            return sizes;
                        };
                        if decision == BoolValue::Unknown || decision == BoolValue::Unimplemented {
                            uncertain = true;
                        };
                    };
                    size = jsonb_storage_append(size, child_size, align, ordered);
                    child = entry.next;
                }
                let decision = jsonb_storage_decision(size);
                if let BoolValue::Error(_) = decision {
                    sizes[source.root] = jsonb_storage_bounds(
                        JSONB_STORAGE_LIMIT + 1i64,
                        JSONB_STORAGE_LIMIT + 1i64,
                    );
                    return sizes;
                };
                if decision == BoolValue::Unknown || decision == BoolValue::Unimplemented {
                    uncertain = true;
                };
            };
            sizes[index] = size;
        };
    }
    let mut root = sizes[source.root];
    if source.nodes[source.root].kind < 5 {
        root = jsonb_storage_append(jsonb_storage_bounds(8i64, 8i64), root, false, true);
    };
    if uncertain && root.high <= JSONB_STORAGE_LIMIT {
        root = jsonb_storage_bounds(root.low, JSONB_STORAGE_LIMIT + 1i64);
    };
    sizes[source.root] = root;
    sizes
}

fn jsonb_storage_layout(source: &JsonbPayload) -> JsonbStorageSize {
    let characters = jsonb_storage_character_index(source);
    let sizes = jsonb_storage_extents(source, &characters, false);
    sizes[source.root]
}

pub fn jsonb_storage_admission(source: &JsonbPayload) -> BoolValue {
    let is_object = source.root < source.nodes.len() && source.nodes[source.root].kind == 6;
    jsonb_storage_decision_kind(jsonb_storage_layout(source), is_object)
}

pub const JSONPATH_NODE_ROOT: i32 = 1;

pub const JSONPATH_NODE_CURRENT: i32 = 2;

pub const JSONPATH_NODE_LAST: i32 = 3;

pub const JSONPATH_NODE_STRING: i32 = 4;

pub const JSONPATH_NODE_NUMBER: i32 = 5;

pub const JSONPATH_NODE_KEY: i32 = 10;

pub const JSONPATH_NODE_INDEX: i32 = 13;

pub const JSONPATH_NODE_SUBSCRIPT: i32 = 14;

pub const JSONPATH_NODE_DESCENDANT: i32 = 15;

pub const JSONPATH_NODE_FILTER: i32 = 16;

pub const JSONPATH_NODE_PLUS: i32 = 20;

pub const JSONPATH_NODE_MINUS: i32 = 21;

pub const JSONPATH_NODE_ADD: i32 = 22;

pub const JSONPATH_NODE_STARTS: i32 = 35;

pub const JSONPATH_NODE_REGEX: i32 = 36;

pub const JSONPATH_NODE_METHOD: i32 = 100;

#[derive(Clone, Copy)]
pub struct JsonpathNode {
    pub kind: i32,
    pub next: usize,
    pub left: usize,
    pub right: usize,
    pub text_start: usize,
    pub text_end: usize,
    pub first: i32,
    pub last: i32,
    pub flags: i32,
}

#[derive(Clone)]
pub struct JsonpathPayload {
    pub characters: Vec<char>,
    pub nodes: Vec<JsonpathNode>,
    pub root: usize,
    pub lax: bool,
}

#[derive(Clone)]
pub enum JsonpathValue {
    Unknown,
    Unimplemented,
    Null,
    Value(JsonpathPayload),
    StoredText(String),
    Error(SqlError),
}

fn jsonpath_accessor_kind(kind: i32) -> bool {
    (kind >= JSONPATH_NODE_KEY && kind <= JSONPATH_NODE_INDEX)
        || kind == JSONPATH_NODE_DESCENDANT
        || kind == JSONPATH_NODE_FILTER
        || kind >= JSONPATH_NODE_METHOD
}

fn jsonpath_method_arity(kind: i32) -> i32 {
    if kind == 102
        || kind == 108
        || kind == 111
        || kind == 114
        || kind == 116
        || kind == 123
        || kind == 129
        || kind == 115
        || kind == 122
        || kind == 104
        || kind == 125
        || kind == 118
        || kind == 121
    {
        return 0;
    };
    if kind == 128 {
        return 1;
    };
    if kind == 109 || kind == 126 || kind == 130 || kind == 132 {
        return 2;
    };
    if kind == 124 {
        return 3;
    };
    -1
}

fn jsonpath_payload_node_valid(value: &JsonpathPayload, index: usize) -> bool {
    let node = value.nodes[index];
    if node.next >= value.nodes.len()
        || node.left >= value.nodes.len()
        || node.right >= value.nodes.len()
        || node.text_start > node.text_end
        || node.text_end > value.characters.len()
    {
        return false;
    };
    let kind = node.kind;
    if kind < JSONPATH_NODE_ROOT || (kind > JSONPATH_NODE_REGEX && kind < JSONPATH_NODE_METHOD) {
        return false;
    };
    if kind == JSONPATH_NODE_NUMBER {
        let mut text = String::new();
        let mut position = node.text_start;
        let mut negative = false;
        if position < node.text_end && value.characters[position] == '-' {
            negative = true;
            text.push('-');
            position += 1;
        };
        let begin = position;
        let mut point = false;
        let mut nonzero = false;
        let mut fraction: usize = 0;
        while position < node.text_end {
            let character = value.characters[position];
            if character == '.' {
                if point || position == begin || position + 1 == node.text_end {
                    return false;
                };
                point = true;
            } else if character as i32 >= 48 && character as i32 <= 57 {
                if character != '0' {
                    nonzero = true;
                };
                if point {
                    fraction += 1;
                };
                if position == begin
                    && character == '0'
                    && position + 1 < node.text_end
                    && value.characters[position + 1] != '.'
                {
                    return false;
                };
            } else {
                return false;
            };
            text.push(character);
            position += 1;
        }
        if begin == node.text_end || (negative && nonzero == false) || fraction > 16383 {
            return false;
        };
        let parts = numeric_parts(text.as_str());
        if parts.valid == false || parts.special != 1 || parts.weight > 131072 {
            return false;
        };
    };
    if kind == JSONPATH_NODE_REGEX {
        return node.left > 0
            && node.right == 0
            && node.flags >= 0
            && node.flags <= 31
            && ((node.flags / 8) % 2 == 0 || node.flags >= 16);
    };
    if kind >= JSONPATH_NODE_METHOD {
        let arity = jsonpath_method_arity(kind);
        if arity < 0 {
            return false;
        };
        if arity == 0 {
            return node.left == 0 && node.right == 0;
        };
        if arity < 3 && node.right != 0 {
            return false;
        };
        if node.left == 0 {
            return node.right == 0;
        };
        let left = value.nodes[node.left];
        let mut argument_kind = JSONPATH_NODE_NUMBER;
        if arity == 1 {
            argument_kind = JSONPATH_NODE_STRING;
        };
        if left.kind != argument_kind || left.next != 0 {
            return false;
        };
        if node.right > 0 {
            let right = value.nodes[node.right];
            if right.kind != JSONPATH_NODE_NUMBER || right.next != 0 {
                return false;
            };
        };
        return true;
    };
    if kind >= JSONPATH_NODE_ADD && kind <= JSONPATH_NODE_STARTS {
        return node.left > 0 && node.right > 0;
    };
    if kind == JSONPATH_NODE_SUBSCRIPT {
        return node.left > 0;
    };
    if kind == JSONPATH_NODE_INDEX || (kind >= JSONPATH_NODE_FILTER && kind <= JSONPATH_NODE_MINUS)
    {
        if (kind == JSONPATH_NODE_PLUS || kind == JSONPATH_NODE_MINUS) && node.left > 0 {
            let child = value.nodes[node.left];
            if child.kind == JSONPATH_NODE_NUMBER && child.next == 0 {
                return false;
            };
        };
        return node.left > 0 && node.right == 0;
    };
    if kind == JSONPATH_NODE_DESCENDANT && (node.first < -1 || node.last < -1) {
        return false;
    };
    node.left == 0 && node.right == 0
}

#[derive(Clone, Copy)]
struct JsonpathBoundaryVisit {
    node: usize,
    filters: usize,
    subscript: bool,
    accessor: bool,
    list: bool,
}

#[derive(Clone)]
pub enum ArrayElement {
    Unknown,
    Unimplemented,
    Null,
    Error(SqlError),
    Int2(i32),
    Int4(i32),
    Int8(i64),
    Timestamp(i64),
    Timestamptz(i64),
    Enum(EnumPayload),
    Date(i32),
    Text(String),
    Bool(bool),
    Numeric(String),
    Json(JsonPayload),
    JsonNonNull,
    Jsonb(JsonbPayload),
    JsonbNonNull(JsonbKnowledge),
    Network(NetworkAddress),
    Bit(String),
    Bytea(String),
    Macaddr(MacAddress),
    Macaddr8(MacAddress),
    Uuid(Uuid),
    Float4(i32),
    Float8(i64),
    Time(i64),
    Timetz(TimetzPayload),
    Interval(IntervalPayload),
    Point(PointPayload),
    Line(LinePayload),
    Lseg(LsegPayload),
    Box(BoxPayload),
    Path(PathPayload),
    Polygon(PolygonPayload),
    Circle(CirclePayload),
    Money(i64),
    InternalChar(i32),
    Oid(i64),
    Xid(i64),
    Cid(i64),
    Snapshot(SnapshotPayload),
    Xid8(i64),
    PgLsn(i64),
    Tid(i64),
    Jsonpath(JsonpathPayload),
    JsonpathStoredText(String),
    Array(ArrayPayload),
    Float4UnspecifiedNan,
    Float8UnspecifiedNan,
    ByteaUnspecified(i32),
    BoxNonNull,
    Range(RangePayload),
    Multirange(MultirangePayload),
    Composite(CompositePayload),
    Xml(String),
    XmlRenderedText(String),
    XmlNonNull(XmlKnowledge),
    TextNonNull,
    Aclitem(AclitemPayload),
    Tsvector(TsvectorPayload),
    Tsquery(TsqueryPayload),
    AclitemCatalog(AclitemCatalogPayload),
}

pub fn array_element_family(input: ArrayElement) -> i32 {
    if let ArrayElement::JsonbNonNull(_maximum) = input {
        return 12;
    };
    if let ArrayElement::JsonNonNull = input {
        return 11;
    };
    if let ArrayElement::AclitemCatalog(_) = input { return 46; };
    if let ArrayElement::Tsquery(_) = input { return 48; };
    if let ArrayElement::Tsvector(_) = input { return 47; };
    if let ArrayElement::Aclitem(_) = input { return 46; };
    if let ArrayElement::TextNonNull = input { return 8; };
    if let ArrayElement::XmlNonNull(_) = input { return 45; };
    if let ArrayElement::Xml(_) = input { return 45; };
    if let ArrayElement::XmlRenderedText(_) = input { return 45; };
    if let ArrayElement::Composite(_) = input { return 44; };
    if let ArrayElement::Multirange(_) = input {
        return 43;
    };
    if let ArrayElement::Range(_) = input {
        return 42;
    };
    if let ArrayElement::Array(_) = input {
        return 41;
    };
    if let ArrayElement::Int2(_) = input {
        return 1;
    };
    if let ArrayElement::Int4(_) = input {
        return 2;
    };
    if let ArrayElement::Int8(_) = input {
        return 3;
    };
    if let ArrayElement::Timestamp(_) = input {
        return 4;
    };
    if let ArrayElement::Timestamptz(_) = input {
        return 5;
    };
    if let ArrayElement::Enum(_) = input {
        return 6;
    };
    if let ArrayElement::Date(_) = input {
        return 7;
    };
    if let ArrayElement::Text(_) = input {
        return 8;
    };
    if let ArrayElement::Bool(_) = input {
        return 9;
    };
    if let ArrayElement::Numeric(_) = input {
        return 10;
    };
    if let ArrayElement::Json(_) = input {
        return 11;
    };
    if let ArrayElement::Jsonb(_) = input {
        return 12;
    };
    if let ArrayElement::Network(_) = input {
        return 13;
    };
    if let ArrayElement::Bit(_) = input {
        return 14;
    };
    if let ArrayElement::Bytea(_) = input {
        return 15;
    };
    if let ArrayElement::Macaddr(_) = input {
        return 16;
    };
    if let ArrayElement::Macaddr8(_) = input {
        return 17;
    };
    if let ArrayElement::Uuid(_) = input {
        return 18;
    };
    if let ArrayElement::Float4(_) = input {
        return 19;
    };
    if let ArrayElement::Float8(_) = input {
        return 20;
    };
    if let ArrayElement::Time(_) = input {
        return 21;
    };
    if let ArrayElement::Timetz(_) = input {
        return 22;
    };
    if let ArrayElement::Interval(_) = input {
        return 23;
    };
    if let ArrayElement::Point(_) = input {
        return 24;
    };
    if let ArrayElement::Line(_) = input {
        return 25;
    };
    if let ArrayElement::Lseg(_) = input {
        return 26;
    };
    if let ArrayElement::Box(_) = input {
        return 27;
    };
    if let ArrayElement::Path(_) = input {
        return 28;
    };
    if let ArrayElement::Polygon(_) = input {
        return 29;
    };
    if let ArrayElement::Circle(_) = input {
        return 30;
    };
    if let ArrayElement::Money(_) = input {
        return 31;
    };
    if let ArrayElement::InternalChar(_) = input {
        return 32;
    };
    if let ArrayElement::Oid(_) = input {
        return 33;
    };
    if let ArrayElement::Xid(_) = input {
        return 34;
    };
    if let ArrayElement::Cid(_) = input {
        return 35;
    };
    if let ArrayElement::Snapshot(_) = input {
        return 36;
    };
    if let ArrayElement::Xid8(_) = input {
        return 37;
    };
    if let ArrayElement::PgLsn(_) = input {
        return 38;
    };
    if let ArrayElement::Tid(_) = input {
        return 39;
    };
    if let ArrayElement::JsonpathStoredText(_) = input {
        return 40;
    };
    if let ArrayElement::Jsonpath(_) = input {
        return 40;
    };
    if let ArrayElement::Float4UnspecifiedNan = input {
        return 19;
    };
    if let ArrayElement::Float8UnspecifiedNan = input {
        return 20;
    };
    if let ArrayElement::ByteaUnspecified(_) = input {
        return 15;
    };
    if let ArrayElement::BoxNonNull = input {
        return 27;
    };
    0
}

pub fn array_element_from_array(input: ArrayValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let ArrayValue::Null = input {
        return ArrayElement::Null;
    };
    if let ArrayValue::Value(value) = input {
        return ArrayElement::Array(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_int8(input: Int8Value) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let Int8Value::Unknown = input { unresolved_flavor = 1; };
    if let Int8Value::Unimplemented = input { unresolved_flavor = 2; };
    if let Int8Value::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let Int8Value::Null = input {
        return ArrayElement::Null;
    };
    if let Int8Value::Value(value) = input {
        return ArrayElement::Int8(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_timestamp(input: TimestampValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let TimestampValue::Unknown = input { unresolved_flavor = 1; };
    if let TimestampValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TimestampValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let TimestampValue::Null = input {
        return ArrayElement::Null;
    };
    if let TimestampValue::Value(value) = input {
        return ArrayElement::Timestamp(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_timestamptz(input: TimestamptzValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let TimestamptzValue::Unknown = input { unresolved_flavor = 1; };
    if let TimestamptzValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TimestamptzValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let TimestamptzValue::Null = input {
        return ArrayElement::Null;
    };
    if let TimestamptzValue::Value(value) = input {
        return ArrayElement::Timestamptz(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_enum(input: EnumValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let EnumValue::Unknown = input { unresolved_flavor = 1; };
    if let EnumValue::Unimplemented = input { unresolved_flavor = 2; };
    if let EnumValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let EnumValue::Null = input {
        return ArrayElement::Null;
    };
    if let EnumValue::Value(value) = input {
        return ArrayElement::Enum(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_date(input: DateValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let DateValue::Unknown = input { unresolved_flavor = 1; };
    if let DateValue::Unimplemented = input { unresolved_flavor = 2; };
    if let DateValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let DateValue::Null = input {
        return ArrayElement::Null;
    };
    if let DateValue::Value(value) = input {
        return ArrayElement::Date(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_text(input: TextValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    if input == TextValue::NonNull { return ArrayElement::TextNonNull; };
    if let TextValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let TextValue::Null = input {
        return ArrayElement::Null;
    };
    if let TextValue::Value(value) = input {
        return ArrayElement::Text(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_numeric(input: NumericValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let NumericValue::Unknown = input { unresolved_flavor = 1; };
    if let NumericValue::Unimplemented = input { unresolved_flavor = 2; };
    if let NumericValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let NumericValue::Null = input {
        return ArrayElement::Null;
    };
    if let NumericValue::Value(value) = input {
        return ArrayElement::Numeric(numeric_text(&value));
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_jsonb(input: JsonbValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let JsonbValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonbValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonbValue::NonNull(maximum) = input {
        return ArrayElement::JsonbNonNull(maximum);
    };
    if let JsonbValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let JsonbValue::Null = input {
        return ArrayElement::Null;
    };
    if let JsonbValue::Value(value) = input {
        return ArrayElement::Jsonb(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_interval(input: IntervalValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let IntervalValue::Unknown = input { unresolved_flavor = 1; };
    if let IntervalValue::Unimplemented = input { unresolved_flavor = 2; };
    if let IntervalValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let IntervalValue::Null = input {
        return ArrayElement::Null;
    };
    if let IntervalValue::Value(value) = input {
        return ArrayElement::Interval(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_path(input: PathValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let PathValue::Unknown = input { unresolved_flavor = 1; };
    if let PathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PathValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let PathValue::Null = input {
        return ArrayElement::Null;
    };
    if let PathValue::Value(value) = input {
        return ArrayElement::Path(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_polygon(input: PolygonValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let PolygonValue::Unknown = input { unresolved_flavor = 1; };
    if let PolygonValue::Unimplemented = input { unresolved_flavor = 2; };
    if let PolygonValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let PolygonValue::Null = input {
        return ArrayElement::Null;
    };
    if let PolygonValue::Value(value) = input {
        return ArrayElement::Polygon(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_xid(input: XidValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let XidValue::Unknown = input { unresolved_flavor = 1; };
    if let XidValue::Unimplemented = input { unresolved_flavor = 2; };
    if let XidValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let XidValue::Null = input {
        return ArrayElement::Null;
    };
    if let XidValue::Value(value) = input {
        return ArrayElement::Xid(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_cid(input: CidValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let CidValue::Unknown = input { unresolved_flavor = 1; };
    if let CidValue::Unimplemented = input { unresolved_flavor = 2; };
    if let CidValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let CidValue::Null = input {
        return ArrayElement::Null;
    };
    if let CidValue::Value(value) = input {
        return ArrayElement::Cid(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_snapshot(input: SnapshotValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let SnapshotValue::Unknown = input { unresolved_flavor = 1; };
    if let SnapshotValue::Unimplemented = input { unresolved_flavor = 2; };
    if let SnapshotValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let SnapshotValue::Null = input {
        return ArrayElement::Null;
    };
    if let SnapshotValue::Value(value) = input {
        return ArrayElement::Snapshot(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_jsonpath(input: JsonpathValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let JsonpathValue::Unknown = input { unresolved_flavor = 1; };
    if let JsonpathValue::Unimplemented = input { unresolved_flavor = 2; };
    if let JsonpathValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let JsonpathValue::Null = input {
        return ArrayElement::Null;
    };
    if let JsonpathValue::StoredText(value) = input {
        return ArrayElement::JsonpathStoredText(value);
    };
    if let JsonpathValue::Value(value) = input {
        return ArrayElement::Jsonpath(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_range(input: RangeValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let RangeValue::Unknown = input { unresolved_flavor = 1; };
    if let RangeValue::Unimplemented = input { unresolved_flavor = 2; };
    if let RangeValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let RangeValue::Null = input {
        return ArrayElement::Null;
    };
    if let RangeValue::Value(value) = input {
        return ArrayElement::Range(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_to_range(input: ArrayElement) -> RangeValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayElement::Error(error) = input {
        return RangeValue::Error(error);
    };
    if let ArrayElement::Null = input {
        return RangeValue::Null;
    };
    if let ArrayElement::Range(value) = input {
        return make_coerced_range_value(value);
    };
    range_unresolved(unresolved_flavor)
}

pub fn array_element_from_multirange(input: MultirangeValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let MultirangeValue::Unknown = input { unresolved_flavor = 1; };
    if let MultirangeValue::Unimplemented = input { unresolved_flavor = 2; };
    if let MultirangeValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let MultirangeValue::Null = input {
        return ArrayElement::Null;
    };
    if let MultirangeValue::Value(value) = input {
        return ArrayElement::Multirange(value);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_xml(input: XmlValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let XmlValue::Unknown = input { unresolved_flavor = 1; };
    if let XmlValue::NonNull(_) = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let XmlValue::Unimplemented = input { unresolved_flavor = 2; };
    if let XmlValue::NonNull(knowledge) = input {
        let checked = make_xml_knowledge(knowledge.document,knowledge.content);
        if let XmlValue::NonNull(actual) = checked { return ArrayElement::XmlNonNull(actual); };
        return array_element_unresolved(unresolved_flavor);
    };
    if let XmlValue::Error(error) = input { return ArrayElement::Error(error); };
    if let XmlValue::Null = input { return ArrayElement::Null; };
    if let XmlValue::Value(value) = input { return ArrayElement::Xml(value); };
    if let XmlValue::RenderedText(value) = input { return ArrayElement::XmlRenderedText(value); };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_aclitem(input: AclitemValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let AclitemValue::Unknown = input { unresolved_flavor = 1; };
    if let AclitemValue::Unimplemented = input { unresolved_flavor = 2; };
    if let AclitemValue::Catalog(value) = input { return ArrayElement::AclitemCatalog(value); };
    if let AclitemValue::Error(error) = input { return ArrayElement::Error(error); };
    if input == AclitemValue::Null { return ArrayElement::Null; };
    if let AclitemValue::Value(value) = input { return ArrayElement::Aclitem(value); };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_tsvector(input: TsvectorValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let TsvectorValue::Unknown = input { unresolved_flavor = 1; };
    if let TsvectorValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TsvectorValue::Error(error) = input { return ArrayElement::Error(error); };
    if let TsvectorValue::Null = input { return ArrayElement::Null; };
    if let TsvectorValue::Value(value) = input { return ArrayElement::Tsvector(value); };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_from_tsquery(input: TsqueryValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let TsqueryValue::Unknown = input { unresolved_flavor = 1; };
    if let TsqueryValue::Unimplemented = input { unresolved_flavor = 2; };
    if let TsqueryValue::Error(error) = input { return ArrayElement::Error(error); };
    if let TsqueryValue::Null = input { return ArrayElement::Null; };
    if let TsqueryValue::Value(value) = input { return ArrayElement::Tsquery(value); };
    array_element_unresolved(unresolved_flavor)
}

#[derive(Clone)]
pub struct CompositePayload {
    pub type_name: String,
    pub fields: Vec<ArrayElement>,
}

#[derive(Clone)]
pub enum CompositeValue {
    Unknown,
    Unimplemented,
    Null,
    Error(SqlError),
    Value(CompositePayload),
}

pub fn make_composite_value(input: CompositePayload) -> CompositeValue {
    let unresolved_flavor: i32 = 0;
    let identity: Vec<char> = input.type_name.chars().collect();
    if identity.len() == 0 || input.fields.len() > 2147483647 { return composite_unresolved(unresolved_flavor); };
    let mut index: usize = 0;
    while index < identity.len() {
        if identity[index] == '\0' { return composite_unresolved(unresolved_flavor); };
        index += 1;
    }
    let mut fields = input.fields;
    index = 0;
    while index < fields.len() {
        let source = fields[index].clone();
        let checked = array_coerced_owned_element(source.clone());
        if let ArrayElement::Error(error) = checked { return CompositeValue::Error(error); };
        let mut checked_unresolved = false;
        if let ArrayElement::Unknown = checked { checked_unresolved = true; };
        if let ArrayElement::Unimplemented = checked { checked_unresolved = true; };
        if checked_unresolved {
            let family = array_element_family(source);
            if family >= 41 && family <= 44 { return composite_unresolved(unresolved_flavor); };
        };
        fields[index] = checked;
        index += 1;
    }
    CompositeValue::Value(CompositePayload { type_name: input.type_name, fields: fields })
}

pub fn make_composite_fields(type_name: &str) -> CompositeValue {
    let fields: Vec<ArrayElement> = Vec::new();
    make_composite_value(CompositePayload { type_name: type_name.to_owned(), fields: fields })
}

pub fn append_composite_field(input: CompositeValue, field: ArrayElement) -> CompositeValue {
    if let CompositeValue::Value(value) = input {
        let mut fields = value.fields;
        fields.push(field);
        return make_composite_value(CompositePayload { type_name: value.type_name, fields: fields });
    };
    input
}

pub fn array_element_from_composite(input: CompositeValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let CompositeValue::Unknown = input { unresolved_flavor = 1; };
    if let CompositeValue::Unimplemented = input { unresolved_flavor = 2; };
    if let CompositeValue::Error(error) = input { return ArrayElement::Error(error); };
    if let CompositeValue::Null = input { return ArrayElement::Null; };
    if let CompositeValue::Value(value) = input { return ArrayElement::Composite(value); };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_element_to_composite(input: ArrayElement) -> CompositeValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayElement::Error(error) = input { return CompositeValue::Error(error); };
    if let ArrayElement::Null = input { return CompositeValue::Null; };
    if let ArrayElement::Composite(value) = input { return CompositeValue::Value(value); };
    composite_unresolved(unresolved_flavor)
}

#[derive(Clone)]
pub struct CompositeTypeNode {
    pub type_name: String,
    pub kind: i32,
    pub element_type: String,
    pub child: usize,
    pub fields: Vec<usize>,
    pub bound_profile: RangeBoundContext,
}

#[derive(Clone)]
pub struct CompositeTypeContext { pub nodes: Vec<CompositeTypeNode> }

#[derive(Clone)]
pub enum CompositeTypePlan { Value(CompositeTypeContext) }

fn composite_type_context_valid(context: &CompositeTypeContext) -> bool {
    let mut index: usize = 0;
    while index < context.nodes.len() {
        let node = context.nodes[index].clone();
        if node.type_name.as_str() == "" || node.kind < 0 || node.kind > 48 {return false;};
        if node.kind == 41 && (node.element_type.as_str() == "" || node.child >= context.nodes.len()) {return false;};
        if node.kind > 0 && node.kind < 41 || node.kind == 42 || node.kind == 43 || node.kind >= 45 {
            let profile = node.bound_profile;
            if profile.nodes.len() == 0 || range_bound_profile_valid(&profile) == false {return false;};
            if profile.nodes[0].kind != node.kind {return false;};
        };
        let mut field: usize = 0;
        while field < node.fields.len() {
            if node.kind != 44 || node.fields[field] >= context.nodes.len() {return false;};
            field += 1;
        }
        index += 1;
    }
    context.nodes.len() > 0
}

fn composite_prepare_cell(input: ArrayElement, context: &CompositeTypeContext, index: usize) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayElement::Null = input {return input;};
    if let ArrayElement::Unknown = input {return input;}; if let ArrayElement::Unimplemented = input {return input;};
    if let ArrayElement::Error(_) = input {return input;};
    if index >= context.nodes.len() {return array_element_unresolved(unresolved_flavor);};
    let node = context.nodes[index].clone();
    if array_element_family(input.clone()) != node.kind {return array_element_unresolved(unresolved_flavor);};
    if let ArrayElement::Composite(payload) = input {
        if node.kind != 44 || payload.type_name != node.type_name || payload.fields.len() != node.fields.len() {return array_element_unresolved(unresolved_flavor);};
        let mut fields: Vec<ArrayElement> = Vec::new();
        let mut position: usize = 0;
        while position < payload.fields.len() {
            let original = payload.fields[position].clone();
            let checked = composite_prepare_cell(original.clone(),context,node.fields[position]);
            if let ArrayElement::Error(error) = checked {return ArrayElement::Error(error);};
            let mut condition_flavor_273_12: i32 = unresolved_flavor; if let ArrayElement::Unknown = checked { if condition_flavor_273_12 < 1 { condition_flavor_273_12 = 1; }; }; if let ArrayElement::Unknown = checked {
                let mut partial = false;
                if let ArrayElement::Unknown = original {partial=true;}; if let ArrayElement::Unimplemented = original {partial=true;};
                if partial == false {return array_element_unresolved(condition_flavor_273_12);};
            }; let mut condition_flavor_277_15: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = checked { condition_flavor_277_15 = 2; }; if let ArrayElement::Unimplemented = checked {
                let mut partial = false;
                if let ArrayElement::Unknown = original {partial=true;};
                if partial == false {return array_element_unresolved(condition_flavor_277_15);};
            };
            fields.push(checked);
            position += 1;
        }
        return array_element_from_composite(make_composite_value(CompositePayload {type_name:payload.type_name,fields:fields}));
    };
    if let ArrayElement::Array(payload) = input {
        if node.kind != 41 || payload.element_type != node.element_type || payload.element_kind != context.nodes[node.child].kind {return array_element_unresolved(unresolved_flavor);};
        let mut elements: Vec<ArrayElement> = Vec::new();
        let mut position: usize = 0;
        while position < payload.elements.len() {
            let original = payload.elements[position].clone();
            let checked = composite_prepare_cell(original.clone(),context,node.child);
            let mut condition_flavor_294_12: i32 = unresolved_flavor; if let ArrayElement::Unknown = checked { if condition_flavor_294_12 < 1 { condition_flavor_294_12 = 1; }; }; if let ArrayElement::Unknown = checked {
                let mut partial = false;
                if let ArrayElement::Unknown = original {partial=true;}; if let ArrayElement::Unimplemented = original {partial=true;};
                if partial == false {return array_element_unresolved(condition_flavor_294_12);};
            }; let mut condition_flavor_298_15: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = checked { condition_flavor_298_15 = 2; }; if let ArrayElement::Unimplemented = checked {
                let mut partial = false;
                if let ArrayElement::Unknown = original {partial=true;};
                if partial == false {return array_element_unresolved(condition_flavor_298_15);};
            };
            elements.push(checked);
            position += 1;
        }
        return array_element_from_array(make_array_value(ArrayPayload {null_bitmap:payload.null_bitmap,element_type:payload.element_type,
            element_kind:payload.element_kind,dimensions:payload.dimensions,elements:elements}));
    };
    let profile = node.bound_profile;
    range_prepare_profiled_bound(input,&profile)
}

pub(crate) fn composite_prepare_scalar_cell(checked: ArrayElement) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = checked { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = checked { unresolved_flavor = 2; };
    if let ArrayElement::Tsquery(payload) = checked {
        return array_element_from_tsquery(make_tsquery_value(payload));
    };
    if let ArrayElement::Tsvector(payload) = checked {
        return array_element_from_tsvector(make_tsvector_value(payload));
    };
    if let ArrayElement::Enum(payload) = checked {
        return array_element_from_enum(make_enum_value(payload.ordinal));
    };
    if let ArrayElement::Date(value) = checked {
        return array_element_from_date(make_stored_date_value(value));
    };
    if let ArrayElement::Timestamp(value) = checked {
        return array_element_from_timestamp(make_stored_timestamp_value(value));
    };
    if let ArrayElement::Timestamptz(value) = checked {
        return array_element_from_timestamptz(make_stored_timestamptz_value(value));
    };
    if let ArrayElement::Xid(value) = checked {
        return array_element_from_xid(make_xid_value(value));
    };
    if let ArrayElement::Cid(value) = checked {
        return array_element_from_cid(make_cid_value(value));
    };
    if let ArrayElement::Interval(payload) = checked {
        return array_element_from_interval(make_interval_value(
            payload.months,
            payload.days,
            payload.time,
        ));
    };
    if let ArrayElement::Text(text) = checked {
        let characters: Vec<char> = text.chars().collect();
        let mut position: usize = 0;
        while position < characters.len() {
            if characters[position] == '\0' {
                return array_element_unresolved(unresolved_flavor);
            };
            position += 1;
        }
        return ArrayElement::Text(text);
    };
    if let ArrayElement::ByteaUnspecified(length) = checked {
        if length < 0 {
            return array_element_unresolved(unresolved_flavor);
        };
    };
    if let ArrayElement::Numeric(text) = checked {
        return array_element_from_numeric(make_numeric_value(text.as_str()));
    };
    if let ArrayElement::Json(payload) = checked {
        let value = make_json_value(payload.source.as_str());
        if let JsonValue::Value(actual) = value {
            if actual.kind == payload.kind && actual.depth == payload.depth {
                return ArrayElement::Json(actual);
            };
        };
        return array_element_unresolved(unresolved_flavor);
    };
    if let ArrayElement::Jsonb(payload) = checked {
        return array_element_from_jsonb(jsonb_from_coerced_value(JsonbValue::Value(payload)));
    };
    if let ArrayElement::XmlNonNull(value) = checked { return array_element_from_xml(make_xml_knowledge(value.document,value.content)); };
    if let ArrayElement::Xml(value) = checked { return array_element_from_xml(make_xml_value(value.as_str())); };
    if let ArrayElement::XmlRenderedText(value) = checked { return array_element_from_xml(xml_from_rendered_text(TextValue::Value(value))); };
    if let ArrayElement::Jsonpath(payload) = checked {
        return array_element_from_jsonpath(jsonpath_from_coerced_value(JsonpathValue::Value(
            payload,
        )));
    };
    if let ArrayElement::JsonpathStoredText(text) = checked {
        return array_element_from_jsonpath(jsonpath_from_coerced_value(
            JsonpathValue::StoredText(text),
        ));
    };
    if let ArrayElement::Snapshot(payload) = checked {
        return array_element_from_snapshot(make_snapshot_value(payload));
    };
    if let ArrayElement::Path(payload) = checked {
        return array_element_from_path(make_path_value(payload));
    };
    if let ArrayElement::Polygon(payload) = checked {
        return array_element_from_polygon(make_polygon_value(payload));
    };
    checked
}

pub fn composite_from_coerced_plan(input: CompositeValue, plan: CompositeTypePlan) -> CompositeValue {
    let mut unresolved_flavor: i32 = 0;
    if let CompositeValue::Unknown = input { unresolved_flavor = 1; };
    if let CompositeValue::Unimplemented = input { unresolved_flavor = 2; };
    if let CompositeValue::Value(payload) = input {
        if let CompositeTypePlan::Value(context) = plan {
            if composite_type_context_valid(&context) == false {return composite_unresolved(unresolved_flavor);};
            if context.nodes[0].kind != 44 {return composite_unresolved(unresolved_flavor);};
            return array_element_to_composite(composite_prepare_cell(ArrayElement::Composite(payload),&context,0));
        };
        return composite_unresolved(unresolved_flavor);
    };
    input
}

#[derive(Clone, Copy)]
pub struct RangeSupport {
    pub comparison: i32,
    pub canonical: i32,
}

pub const RANGE_COMPARISON_OID_VECTOR: i32 = 441;

pub fn make_range_support(comparison: i32, canonical: i32) -> RangeSupport {
    RangeSupport {
        comparison,
        canonical,
    }
}

pub fn range_unknown_support() -> RangeSupport {
    RangeSupport {
        comparison: 0,
        canonical: 0,
    }
}

pub fn range_builtin_support(type_name: &str, element_type: &str, kind: i32) -> RangeSupport {
    if type_name == "pg_catalog.int4range" && element_type == "pg_catalog.int4" && kind == 2 {
        return RangeSupport {
            comparison: 2,
            canonical: 2,
        };
    };
    if type_name == "pg_catalog.int8range" && element_type == "pg_catalog.int8" && kind == 3 {
        return RangeSupport {
            comparison: 3,
            canonical: 3,
        };
    };
    if type_name == "pg_catalog.daterange" && element_type == "pg_catalog.date" && kind == 7 {
        return RangeSupport {
            comparison: 7,
            canonical: 7,
        };
    };
    if type_name == "pg_catalog.numrange" && element_type == "pg_catalog.\"numeric\"" && kind == 10
    {
        return RangeSupport {
            comparison: 10,
            canonical: 1,
        };
    };
    if type_name == "pg_catalog.tsrange" && element_type == "pg_catalog.\"timestamp\"" && kind == 4
    {
        return RangeSupport {
            comparison: 4,
            canonical: 1,
        };
    };
    if type_name == "pg_catalog.tstzrange" && element_type == "pg_catalog.timestamptz" && kind == 5
    {
        return RangeSupport {
            comparison: 5,
            canonical: 1,
        };
    };
    range_unknown_support()
}

pub fn range_support_equal(left: RangeSupport, right: RangeSupport) -> bool {
    left.comparison == right.comparison && left.canonical == right.canonical
}

pub fn range_support_valid(input: RangeSupport, kind: i32) -> bool {
    let comparison = input.comparison == 0
        || (kind == 41 && input.comparison == RANGE_COMPARISON_OID_VECTOR)
        || (kind == 12 && input.comparison == 120)
        || (kind == 48 && input.comparison == 148)
        || (kind == 13 && range_support_is_cidr(input))
        || (kind == 33 && range_oid_alias_mode(input, "") > 0)
        || (kind == 8 && (input.comparison == 108 || input.comparison == 200 || input.comparison == 208))
        || (input.comparison == kind
            && (kind == 2
                || kind == 3
                || kind == 4
                || kind == 5
                || kind == 6
                || kind == 7
                || kind == 8
                || kind == 10
                || kind == 1
                || kind == 9
                || kind == 12
                || kind == 13
                || kind == 14
                || kind == 15
                || kind == 16
                || kind == 17
                || kind == 18
                || kind == 19
                || kind == 20
                || kind == 21
                || kind == 22
                || kind == 23
                || kind == 31
                || kind == 32
                || kind == 33
                || kind == 37
                || kind == 38
                || kind == 39
                || kind == 41
                || kind == 42
                || kind == 43
                || kind == 44
                || kind == 47
                || kind == 48));
    let canonical = input.canonical == 0
        || input.canonical == 1
        || (input.canonical == kind && (kind == 2 || kind == 3 || kind == 7));
    comparison && canonical
}

pub fn range_support_is_cidr(input: RangeSupport) -> bool {
    input.comparison == 100 || input.comparison == 113
}

pub fn range_oid_alias_mode(input: RangeSupport, element_type: &str) -> i32 {
    if input.comparison >= 331 && input.comparison <= 336 { return input.comparison - 330; };
    if input.comparison >= 301 && input.comparison <= 306 { return input.comparison - 300; };
    if element_type == "pg_catalog.regoper" { return 2; };
    if element_type == "pg_catalog.regoperator" { return 4; };
    if element_type == "pg_catalog.regprocedure" { return 3; };
    if element_type == "pg_catalog.regtype" { return 5; };
    if element_type == "pg_catalog.regclass" || element_type == "pg_catalog.regcollation"
        || element_type == "pg_catalog.regconfig" || element_type == "pg_catalog.regdictionary"
        || element_type == "pg_catalog.regproc" { return 1; };
    if element_type == "pg_catalog.regnamespace" || element_type == "pg_catalog.regrole" { return 6; };
    0
}

#[derive(Clone)]
pub struct RangeBoundField {
    pub type_name: String,
    pub child: usize,
    pub comparison_available: bool,
}

#[derive(Clone)]
pub struct RangeBoundProfile {
    pub type_name: String,
    pub kind: i32,
    pub comparison: i32,
    pub canonical: i32,
    pub missing_comparison: bool,
    pub element_type: String,
    pub child: usize,
    pub enum_labels: String,
    pub enum_count: i32,
    pub fields: Vec<RangeBoundField>,
}

#[derive(Clone)]
pub struct RangeBoundContext {
    pub nodes: Vec<RangeBoundProfile>,
}

pub fn empty_range_bound_context() -> RangeBoundContext {
    let nodes: Vec<RangeBoundProfile> = Vec::new();
    RangeBoundContext {nodes}
}

#[derive(Clone)]
pub struct RangePayload {
    pub type_name: String,
    pub element_type: String,
    pub element_kind: i32,
    pub enum_labels: String,
    pub enum_count: i32,
    pub bound_profile: RangeBoundContext,
    pub support: RangeSupport,
    pub empty: bool,
    pub lower_inclusive: bool,
    pub upper_inclusive: bool,
    pub bounds: Vec<ArrayElement>,
}

#[derive(Clone)]
pub enum RangeValue {
    Unknown,
    Unimplemented,
    Null,
    Error(SqlError),
    Value(RangePayload),
}

fn range_payload_with_support(input: RangePayload, support: RangeSupport) -> RangePayload {
    RangePayload {
        type_name: input.type_name,
        element_type: input.element_type,
        element_kind: input.element_kind,
        enum_labels: input.enum_labels,
        enum_count: input.enum_count,
        bound_profile: input.bound_profile,
        support,
        empty: input.empty,
        lower_inclusive: input.lower_inclusive,
        upper_inclusive: input.upper_inclusive,
        bounds: input.bounds,
    }
}

fn range_payload_with_definition(input: RangePayload, labels: &str, count: i32) -> RangePayload {
    RangePayload {
        type_name: input.type_name,
        element_type: input.element_type,
        element_kind: input.element_kind,
        enum_labels: labels.to_owned(),
        enum_count: count,
        bound_profile: input.bound_profile,
        support: input.support,
        empty: input.empty,
        lower_inclusive: input.lower_inclusive,
        upper_inclusive: input.upper_inclusive,
        bounds: input.bounds,
    }
}

pub fn range_enum_definition_valid(labels: &str, count: i32) -> bool {
    if count < 0 { return count == -1 && labels == ""; };
    if count == 0 { return labels == ""; };
    let characters: Vec<char> = labels.chars().collect();
    let mut seen: i32 = 0;
    let mut start: usize = 0;
    let mut position: usize = 0;
    while position <= characters.len() {
        if position == characters.len() || characters[position] == '\0' {
            let mut earlier: usize = 0;
            while earlier < start {
                let mut end = earlier;
                while end < characters.len() && characters[end] != '\0' { end += 1; }
                if end - earlier == position - start {
                    let mut offset: usize = 0;
                    let mut equal = true;
                    while offset < position - start {
                        if characters[earlier + offset] != characters[start + offset] { equal = false; };
                        offset += 1;
                    }
                    if equal { return false; };
                };
                earlier = end + 1;
            }
            if seen >= count { return false; };
            seen = seen + 1;
            start = position + 1;
        };
        position += 1;
    }
    seen == count
}

pub fn range_enum_bound_valid(input: ArrayElement, count: i32) -> bool {
    if let ArrayElement::Enum(payload) = input {
        return count >= 0 && payload.ordinal >= 0 && payload.ordinal < count
            && payload.label_oid >= 0i64 && payload.label_oid <= 4294967295i64;
    };
    true
}

pub fn range_bound_profile_valid(profile: &RangeBoundContext) -> bool {
    let mut index: usize = 0;
    while index < profile.nodes.len() {
        let node = profile.nodes[index].clone();
        if node.type_name.as_str() == "" || node.kind < 0 || node.kind > 48 {
            return false;
        };
        if node.kind >= 41 && node.kind <= 43 {
            if node.element_type.as_str() == ""
                || node.child <= index
                || node.child >= profile.nodes.len()
                || (node.comparison != 0 && node.comparison != node.kind
                    && (node.kind != 41 || node.comparison != RANGE_COMPARISON_OID_VECTOR))
            {
                return false;
            };
            if node.comparison == RANGE_COMPARISON_OID_VECTOR
                && (node.type_name.as_str() != "pg_catalog.oidvector"
                    || node.element_type.as_str() != "pg_catalog.oid"
                    || profile.nodes[node.child].kind != 33)
            {
                return false;
            };
            if node.kind == 43
                && (profile.nodes[node.child].kind != 42
                    || node.element_type != profile.nodes[node.child].type_name)
            {
                return false;
            };
            if node.kind == 42 {
                let child = profile.nodes[node.child].clone();
                if range_support_valid(
                    make_range_support(child.comparison, node.canonical),
                    child.kind,
                ) == false
                {
                    return false;
                };
            };
        } else {
            if node.child != 0 || node.element_type.as_str() != "" {
                return false;
            };
            if node.missing_comparison {
                if node.comparison != 0 {
                    return false;
                };
            } else if range_support_valid(make_range_support(node.comparison, 1), node.kind)
                == false
            {
                return false;
            };
        };
        if node.fields.len() > 2147483647 || (node.kind != 44 && node.fields.len() != 0) {
            return false;
        };
        let mut field: usize = 0;
        while field < node.fields.len() {
            let entry = node.fields[field].clone();
            if entry.type_name.as_str() == ""
                || entry.child <= index
                || entry.child >= profile.nodes.len()
            {
                return false;
            };
            field += 1;
        }
        if node.missing_comparison && node.comparison != 0 {
            return false;
        };
        if node.kind != 42 && node.canonical != 1 {
            return false;
        };
        if node.kind == 6 {
            if range_enum_definition_valid(node.enum_labels.as_str(), node.enum_count) == false {
                return false;
            };
        } else if node.enum_labels.as_str() != "" || node.enum_count != -1 {
            return false;
        };
        index += 1;
    }
    true
}

fn range_payload_with_bound_profile(input: RangePayload, profile: RangeBoundContext) -> RangePayload {
    RangePayload {
        type_name: input.type_name,
        element_type: input.element_type,
        element_kind: input.element_kind,
        enum_labels: input.enum_labels,
        enum_count: input.enum_count,
        bound_profile: profile,
        support: input.support,
        empty: input.empty,
        lower_inclusive: input.lower_inclusive,
        upper_inclusive: input.upper_inclusive,
        bounds: input.bounds,
    }
}

pub fn range_bound_context_branch(profile: &RangeBoundContext, start: usize) -> RangeBoundContext {
    if start >= profile.nodes.len() || range_bound_profile_valid(profile) == false {
        return empty_range_bound_context();
    };
    if profile.nodes[start].kind < 41 || profile.nodes[start].kind >= 45 {
        return empty_range_bound_context();
    };
    let mut indices: Vec<usize> = Vec::new();
    let mut index: usize = 0;
    while index < profile.nodes.len() {
        indices.push(profile.nodes.len());
        index += 1;
    }
    indices[start] = 0;
    index = start;
    let mut count: usize = 0;
    while index < profile.nodes.len() {
        if indices[index] < profile.nodes.len() {
            indices[index] = count;
            count += 1;
            let node = profile.nodes[index].clone();
            if node.kind >= 41 && node.kind <= 43 {
                indices[node.child] = 0;
            };
            let mut field: usize = 0;
            while field < node.fields.len() {
                indices[node.fields[field].child] = 0;
                field += 1;
            }
        };
        index += 1;
    }
    let mut nodes: Vec<RangeBoundProfile> = Vec::new();
    index = start;
    while index < profile.nodes.len() {
        if indices[index] < profile.nodes.len() {
            let node = profile.nodes[index].clone();
            let mut child: usize = 0;
            if node.kind >= 41 && node.kind <= 43 {
                child = indices[node.child];
            };
            let mut fields: Vec<RangeBoundField> = Vec::new();
            let mut field: usize = 0;
            while field < node.fields.len() {
                let entry = node.fields[field].clone();
                fields.push(RangeBoundField {
                    type_name: entry.type_name,
                    child: indices[entry.child],
                    comparison_available: entry.comparison_available,
                });
                field += 1;
            }
            nodes.push(RangeBoundProfile {
                type_name: node.type_name,
                kind: node.kind,
                comparison: node.comparison,
                canonical: node.canonical,
                missing_comparison: node.missing_comparison,
                element_type: node.element_type,
                child,
                enum_labels: node.enum_labels,
                enum_count: node.enum_count,
                fields,
            });
        };
        index += 1;
    }
    RangeBoundContext { nodes }
}

fn range_profiled_value_at(
    input: ArrayElement,
    profile: &RangeBoundContext,
    index: usize,
) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayElement::Null = input {
        return input;
    };
    if let ArrayElement::Unknown = input {
        return input;
    }; if let ArrayElement::Unimplemented = input {
        return input;
    };
    if let ArrayElement::Error(_) = input {
        return input;
    };
    if index >= profile.nodes.len() {
        return array_element_unresolved(unresolved_flavor);
    };
    let node = profile.nodes[index].clone();
    if array_element_family(input.clone()) != node.kind {
        return array_element_unresolved(unresolved_flavor);
    };
    if let ArrayElement::Composite(payload) = input {
        if node.kind != 44
            || payload.type_name != node.type_name
            || payload.fields.len() != node.fields.len()
        {
            return array_element_unresolved(unresolved_flavor);
        };
        let mut fields: Vec<ArrayElement> = Vec::new();
        let mut position: usize = 0;
        while position < payload.fields.len() {
            let original = payload.fields[position].clone();
            let checked =
                range_profiled_value_at(original.clone(), profile, node.fields[position].child);
            if let ArrayElement::Error(error) = checked {
                return ArrayElement::Error(error);
            };
            let mut condition_flavor_626_12: i32 = unresolved_flavor; if let ArrayElement::Unknown = checked { if condition_flavor_626_12 < 1 { condition_flavor_626_12 = 1; }; }; if let ArrayElement::Unknown = checked {
                let mut partial = false;
                if let ArrayElement::Unknown = original {
                    partial = true;
                }; if let ArrayElement::Unimplemented = original {
                    partial = true;
                };
                if partial == false {
                    return array_element_unresolved(condition_flavor_626_12);
                };
            }; let mut condition_flavor_636_15: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = checked { condition_flavor_636_15 = 2; }; if let ArrayElement::Unimplemented = checked {
                let mut partial = false;
                if let ArrayElement::Unknown = original {
                    partial = true;
                };
                if partial == false {
                    return array_element_unresolved(condition_flavor_636_15);
                };
            };
            fields.push(checked);
            position += 1;
        }
        return array_element_from_composite(make_composite_value(CompositePayload {
            type_name: payload.type_name,
            fields,
        }));
    };
    if let ArrayElement::Array(payload) = input {
        if payload.element_type != node.element_type
            || payload.element_kind != profile.nodes[node.child].kind
        {
            return array_element_unresolved(unresolved_flavor);
        };
        let mut elements: Vec<ArrayElement> = Vec::new();
        let mut position: usize = 0;
        while position < payload.elements.len() {
            let original = payload.elements[position].clone();
            let prepared = range_profiled_value_at(original.clone(), profile, node.child);
            let mut condition_flavor_664_12: i32 = unresolved_flavor; if let ArrayElement::Unknown = prepared { if condition_flavor_664_12 < 1 { condition_flavor_664_12 = 1; }; }; if let ArrayElement::Unknown = prepared {
                let mut partial = false;
                if let ArrayElement::Unknown = original {
                    partial = true;
                }; if let ArrayElement::Unimplemented = original {
                    partial = true;
                };
                if partial == false {
                    return array_element_unresolved(condition_flavor_664_12);
                };
            }; let mut condition_flavor_674_15: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = prepared { condition_flavor_674_15 = 2; }; if let ArrayElement::Unimplemented = prepared {
                let mut partial = false;
                if let ArrayElement::Unknown = original {
                    partial = true;
                };
                if partial == false {
                    return array_element_unresolved(condition_flavor_674_15);
                };
            };
            elements.push(prepared);
            position += 1;
        }
        return array_element_from_array(make_array_value(ArrayPayload {
            null_bitmap: payload.null_bitmap,
            element_type: payload.element_type,
            element_kind: payload.element_kind,
            dimensions: payload.dimensions,
            elements,
        }));
    };
    if let ArrayElement::Range(payload) = input {
        let child = profile.nodes[node.child].clone();
        if payload.type_name != node.type_name
            || payload.element_type != node.element_type
            || payload.element_kind != child.kind
        {
            return array_element_unresolved(unresolved_flavor);
        };
        let mut labels = String::new();
        let mut count = -1;
        if child.kind == 6 {
            labels = child.enum_labels;
            count = child.enum_count;
        };
        let context = range_bound_context_branch(profile, node.child);
        let value = make_coerced_range_value(RangePayload {
            type_name: payload.type_name,
            element_type: payload.element_type,
            element_kind: payload.element_kind,
            enum_labels: labels,
            enum_count: count,
            bound_profile: context,
            support: make_range_support(child.comparison, node.canonical),
            empty: payload.empty,
            lower_inclusive: payload.lower_inclusive,
            upper_inclusive: payload.upper_inclusive,
            bounds: payload.bounds,
        });
        return array_element_from_range(value);
    };
    if let ArrayElement::Multirange(payload) = input {
        let member = profile.nodes[node.child].clone();
        let child = profile.nodes[member.child].clone();
        if payload.type_name != node.type_name
            || payload.range_type != node.element_type
            || payload.element_type != member.element_type
            || payload.element_kind != child.kind
        {
            return array_element_unresolved(unresolved_flavor);
        };
        let mut ranges: Vec<RangeValue> = Vec::new();
        let mut position: usize = 0;
        while position < payload.ranges.len() {
            let original = array_element_from_range(payload.ranges[position].clone());
            let prepared = range_profiled_value_at(original, profile, node.child);
            ranges.push(array_element_to_range(prepared));
            position += 1;
        }
        return array_element_from_multirange(multirange_from_profiled_ranges(
            payload.type_name.as_str(),
            payload.range_type.as_str(),
            payload.element_type.as_str(),
            payload.element_kind,
            ranges,
            make_range_support(child.comparison, member.canonical),
        ));
    };
    if range_bound_value_valid(input.clone(), node.type_name.as_str() == "pg_catalog.cidr")
        && range_enum_bound_valid(input.clone(), node.enum_count)
    {
        return composite_prepare_scalar_cell(input);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn range_prepare_profiled_bound(input: ArrayElement, profile: &RangeBoundContext) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    if range_bound_profile_valid(profile) == false { return array_element_unresolved(unresolved_flavor); };
    let mut nested = false;
    let mut index:usize = 0;
    while index < profile.nodes.len() {
        if profile.nodes[index].kind >= 42 {nested = true;};
        index += 1;
    }
    let mut prepared = input;
    if nested == false {
        if let ArrayElement::Array(payload) = prepared {
            prepared = array_element_from_array(make_array_value(payload));
        };
    };
    range_profiled_value_at(prepared,profile,0)
}

fn range_bound_word_valid(value: i32) -> bool {
    value >= 0 && value <= 65535
}

fn range_bound_value_valid(input: ArrayElement, cidr: bool) -> bool {
    if let ArrayElement::Tsquery(value) = input {
        let checked = make_tsquery_value(value);
        if let TsqueryValue::Value(_) = checked { return true; };
        return false;
    };
    if let ArrayElement::Tsvector(value) = input {
        let checked = make_tsvector_value(value);
        if let TsvectorValue::Value(_) = checked { return true; };
        return false;
    };
    if let ArrayElement::AclitemCatalog(value) = input { return make_aclitem_catalog_value(value.privileges,value.grant_options,value.public_grantee,value.invalid_grantor) != AclitemValue::Unknown && make_aclitem_catalog_value(value.privileges,value.grant_options,value.public_grantee,value.invalid_grantor) != AclitemValue::Unimplemented; };
    if let ArrayElement::Aclitem(value) = input { return make_aclitem_value(value.grantee,value.grantor,value.privileges,value.grant_options) != AclitemValue::Unknown && make_aclitem_value(value.grantee,value.grantor,value.privileges,value.grant_options) != AclitemValue::Unimplemented; };
    if let ArrayElement::Int2(value) = input {
        return make_int2_value(value) != Int2Value::Unknown && make_int2_value(value) != Int2Value::Unimplemented;
    };
    if let ArrayElement::Bit(value) = input {
        return make_bit_value(value.as_str()) != BitValue::Unknown && make_bit_value(value.as_str()) != BitValue::Unimplemented;
    };
    if let ArrayElement::Bytea(value) = input {
        let parsed = make_bytea_value(value.as_str());
        if let ByteaValue::Value(canonical) = parsed {
            return canonical == value;
        };
        return false;
    };
    if let ArrayElement::Time(value) = input {
        return make_time_value(value) != TimeValue::Unknown && make_time_value(value) != TimeValue::Unimplemented;
    };
    if let ArrayElement::Timetz(value) = input {
        return make_timetz_value(value.time, value.zone) != TimetzValue::Unknown && make_timetz_value(value.time, value.zone) != TimetzValue::Unimplemented;
    };
    if let ArrayElement::InternalChar(value) = input {
        return make_internal_char_value(value) != InternalCharValue::Unknown && make_internal_char_value(value) != InternalCharValue::Unimplemented;
    };
    if let ArrayElement::Oid(value) = input {
        return make_oid_value(value) != OidValue::Unknown && make_oid_value(value) != OidValue::Unimplemented;
    };
    if let ArrayElement::Tid(value) = input {
        return make_tid_value(value) != TidValue::Unknown && make_tid_value(value) != TidValue::Unimplemented;
    };
    if let ArrayElement::Network(value) = input {
        if value.family != 4 && value.family != 6 {
            return false;
        };
        if value.prefix < 0 || value.prefix > 128 {
            return false;
        };
        if value.family == 4 {
            if value.prefix > 32 || value.word2 != 0 || value.word3 != 0
                || value.word4 != 0 || value.word5 != 0 || value.word6 != 0 || value.word7 != 0 {
                return false;
            };
        };
        return (cidr == false || network_cidr_host_bits_zero(value))
            && range_bound_word_valid(value.word0) && range_bound_word_valid(value.word1)
            && range_bound_word_valid(value.word2) && range_bound_word_valid(value.word3)
            && range_bound_word_valid(value.word4) && range_bound_word_valid(value.word5)
            && range_bound_word_valid(value.word6) && range_bound_word_valid(value.word7);
    };
    if let ArrayElement::Macaddr(value) = input {
        return value.word3 == 0 && range_bound_word_valid(value.word0)
            && range_bound_word_valid(value.word1) && range_bound_word_valid(value.word2);
    };
    if let ArrayElement::Macaddr8(value) = input {
        return range_bound_word_valid(value.word0) && range_bound_word_valid(value.word1)
            && range_bound_word_valid(value.word2) && range_bound_word_valid(value.word3);
    };
    if let ArrayElement::Uuid(value) = input {
        return range_bound_word_valid(value.word0) && range_bound_word_valid(value.word1)
            && range_bound_word_valid(value.word2) && range_bound_word_valid(value.word3)
            && range_bound_word_valid(value.word4) && range_bound_word_valid(value.word5)
            && range_bound_word_valid(value.word6) && range_bound_word_valid(value.word7);
    };
    true
}

pub fn make_coerced_range_value(input: RangePayload) -> RangeValue {
    let unresolved_flavor: i32 = 0;
    let mut value = input;
    if value.element_kind != 6 {
        value = range_payload_with_definition(value, "", -1);
    };
    if range_enum_definition_valid(value.enum_labels.as_str(), value.enum_count) == false {
        return range_unresolved(unresolved_flavor);
    };
    if value.element_kind < 41 || value.element_kind >= 45 {
        let empty_profile = empty_range_bound_context();
        value = range_payload_with_bound_profile(value, empty_profile);
    };
    let bound_profile = value.bound_profile.clone();
    if range_bound_profile_valid(&bound_profile) == false { return range_unresolved(unresolved_flavor); };
    if value.bound_profile.nodes.len() > 0 && value.bound_profile.nodes[0].kind != value.element_kind { return range_unresolved(unresolved_flavor); };
    let mut support = value.support;
    if value.type_name.as_str() == "" || value.element_type.as_str() == "" || value.element_kind < 1
    {
        return range_unresolved(unresolved_flavor);
    };
    if range_support_equal(support, range_unknown_support()) {
        support = range_builtin_support(
            value.type_name.as_str(),
            value.element_type.as_str(),
            value.element_kind,
        );
    };
    if range_support_valid(support, value.element_kind) == false {
        return range_unresolved(unresolved_flavor);
    };
    let expected = range_builtin_support(
        value.type_name.as_str(),
        value.element_type.as_str(),
        value.element_kind,
    );
    if range_support_equal(expected, range_unknown_support()) == false
        && range_support_equal(support, expected) == false
    {
        return range_unresolved(unresolved_flavor);
    };
    if value.empty {
        if value.bounds.len() != 0 || value.lower_inclusive || value.upper_inclusive {
            return range_unresolved(unresolved_flavor);
        };
        return RangeValue::Value(range_payload_with_support(value, support));
    };
    if value.bounds.len() != 2 {
        return range_unresolved(unresolved_flavor);
    };
    let mut index: usize = 0;
    while index < value.bounds.len() {
        let bound = value.bounds[index].clone();
        if let ArrayElement::Error(error) = bound {
            return RangeValue::Error(error);
        };
        let kind = array_element_family(bound.clone());
        if kind != 0 && kind != value.element_kind {
            return range_unresolved(unresolved_flavor);
        };
        if range_bound_value_valid(bound.clone(), range_support_is_cidr(support) || value.element_type.as_str() == "pg_catalog.cidr") == false {
            return range_unresolved(unresolved_flavor);
        };
        if range_enum_bound_valid(bound.clone(), value.enum_count) == false {
            return range_unresolved(unresolved_flavor);
        };
        if let ArrayElement::Null = bound {
            if (index == 0 && value.lower_inclusive) || (index == 1 && value.upper_inclusive) {
                return range_unresolved(unresolved_flavor);
            };
        };
        if value.element_kind >= 41 && value.element_kind <= 44 && kind != 0 {
            let normalized = range_prepare_profiled_bound(bound.clone(), &bound_profile);
            if let ArrayElement::Error(error) = normalized { return RangeValue::Error(error); };
            let mut condition_flavor_934_12: i32 = unresolved_flavor; if let ArrayElement::Unknown = normalized { if condition_flavor_934_12 < 1 { condition_flavor_934_12 = 1; }; }; if let ArrayElement::Unknown = normalized { return range_unresolved(condition_flavor_934_12); }; let mut condition_flavor_934_103: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = normalized { condition_flavor_934_103 = 2; }; if let ArrayElement::Unimplemented = normalized { return range_unresolved(condition_flavor_934_103); };
            value.bounds[index] = normalized;
        };
        if let ArrayElement::Jsonb(payload) = bound {
            let normalized = jsonb_from_coerced_value(JsonbValue::Value(payload));
            let mut normalized_flavor: i32 = unresolved_flavor;
            if let JsonbValue::Unknown = normalized { if normalized_flavor < 1 { normalized_flavor = 1; }; };
            if let JsonbValue::Unimplemented = normalized { normalized_flavor = 2; };
            let mut known = false;
            if let JsonbValue::Value(payload) = normalized {
                value.bounds[index] = ArrayElement::Jsonb(payload);
                known = true;
            };
            if known == false {
                return range_unresolved(normalized_flavor);
            };
        };
        index += 1;
    }
    RangeValue::Value(range_payload_with_support(value, support))
}

pub fn range_require_type(
    input: RangeValue,
    type_name: &str,
    element_type: &str,
    element_kind: i32,
) -> RangeValue {
    let mut unresolved_flavor: i32 = 0;
    if let RangeValue::Unknown = input { unresolved_flavor = 1; };
    if let RangeValue::Unimplemented = input { unresolved_flavor = 2; };
    if let RangeValue::Value(value) = input {
        if value.type_name.as_str() != type_name
            || value.element_type.as_str() != element_type
            || value.element_kind != element_kind
        {
            return range_unresolved(unresolved_flavor);
        };
        let expected = range_builtin_support(type_name, element_type, element_kind);
        if range_support_equal(expected, range_unknown_support()) == false
            && range_support_equal(value.support, expected) == false
        {
            return range_unresolved(unresolved_flavor);
        };
        return RangeValue::Value(value);
    };
    input
}

pub fn range_require_support(input: RangeValue, expected: RangeSupport) -> RangeValue {
    let mut unresolved_flavor: i32 = 0;
    if let RangeValue::Unknown = input { unresolved_flavor = 1; };
    if let RangeValue::Unimplemented = input { unresolved_flavor = 2; };
    if let RangeValue::Value(value) = input {
        if range_support_equal(value.support, expected) == false {
            return range_unresolved(unresolved_flavor);
        };
        return RangeValue::Value(value);
    };
    input
}

#[derive(Clone)]
pub struct MultirangePayload {
    pub type_name: String,
    pub range_type: String,
    pub element_type: String,
    pub element_kind: i32,
    pub support: RangeSupport,
    pub ranges: Vec<RangeValue>,
}

#[derive(Clone)]
pub enum MultirangeValue {
    Unknown,
    Unimplemented,
    Null,
    Error(SqlError),
    Value(MultirangePayload),
}

fn multirange_component(
    input: &MultirangePayload,
    position: usize,
    support: RangeSupport,
) -> RangeValue {
    let unresolved_flavor: i32 = 0;
    let mut span = input.ranges[position].clone();
    if let RangeValue::Value(payload) = span {
        span = make_coerced_range_value(payload);
    };
    let typed = range_require_type(
        span,
        input.range_type.as_str(),
        input.element_type.as_str(),
        input.element_kind,
    );
    let supported = range_require_support(typed, support);
    if let RangeValue::Error(error) = supported {
        return RangeValue::Error(error);
    };
    let mut member_flavor: i32 = unresolved_flavor;
    if let RangeValue::Unknown = supported { member_flavor = 1; };
    if let RangeValue::Value(payload) = supported {
        if payload.empty {
            return range_unresolved(unresolved_flavor);
        };
        return RangeValue::Value(payload);
    };
    range_unresolved(member_flavor)
}

pub fn make_coerced_multirange_value(input: MultirangePayload) -> MultirangeValue {
    let unresolved_flavor: i32 = 0;
    let payload = input;
    let mut support = payload.support;
    if payload.type_name.as_str() == ""
        || payload.range_type.as_str() == ""
        || payload.element_type.as_str() == ""
        || payload.element_kind < 1
    {
        return multirange_unresolved(unresolved_flavor);
    };
    let expected = range_builtin_support(
        payload.range_type.as_str(),
        payload.element_type.as_str(),
        payload.element_kind,
    );
    if range_support_equal(support, range_unknown_support()) {
        support = expected;
    };
    if range_support_valid(support, payload.element_kind) == false {
        return multirange_unresolved(unresolved_flavor);
    };
    if range_support_equal(expected, range_unknown_support()) == false
        && range_support_equal(support, expected) == false
    {
        return multirange_unresolved(unresolved_flavor);
    };
    let mut ranges: Vec<RangeValue> = Vec::new();
    let mut index: usize = 0;
    while index < payload.ranges.len() {
        let member = multirange_component(&payload, index, support);
        if let RangeValue::Error(error) = member {
            return MultirangeValue::Error(error);
        };
        let mut member_flavor: i32 = unresolved_flavor;
        if let RangeValue::Unknown = member { if member_flavor < 1 { member_flavor = 1; }; };
        if let RangeValue::Unimplemented = member { member_flavor = 2; };
        let mut known = false;
        if let RangeValue::Value(span) = member {
            ranges.push(RangeValue::Value(span));
            known = true;
        };
        if known == false {
            return multirange_unresolved(member_flavor);
        };
        index += 1;
    }
    MultirangeValue::Value(MultirangePayload {
        type_name: payload.type_name,
        range_type: payload.range_type,
        element_type: payload.element_type,
        element_kind: payload.element_kind,
        support,
        ranges,
    })
}

pub fn multirange_from_profiled_ranges(
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    ranges: Vec<RangeValue>,
    support: RangeSupport,
) -> MultirangeValue {
    make_coerced_multirange_value(MultirangePayload {
        type_name: type_name.to_owned(),
        range_type: range_type.to_owned(),
        element_type: element_type.to_owned(),
        element_kind,
        support,
        ranges,
    })
}

#[derive(Clone, Copy)]
pub struct ArrayDimension {
    pub lower: i32,
    pub length: i32,
}

#[derive(Clone)]
pub struct ArrayPayload {
    pub null_bitmap: BoolValue,
    pub element_type: String,
    pub element_kind: i32,
    pub dimensions: Vec<ArrayDimension>,
    pub elements: Vec<ArrayElement>,
}

#[derive(Clone)]
pub enum ArrayValue {
    Unknown,
    Unimplemented,
    Null,
    Error(SqlError),
    Value(ArrayPayload),
}

#[derive(Clone)]
pub enum ArrayArguments {
    Unknown,
    Unimplemented,
    Error(SqlError),
    Value(ArrayPayload),
}

pub(crate) fn array_value_validity(input: BoolValue, unknown_valid: bool) -> CheckOutcome {
    let mut unresolved_flavor: i32 = 0;
    if let BoolValue::Unknown = input { unresolved_flavor = 1; };
    if let BoolValue::Unimplemented = input { unresolved_flavor = 2; };
    if let BoolValue::Error(error) = input {
        return CheckOutcome::Error(error);
    };
    let mut condition_flavor_54_4: i32 = unresolved_flavor; if let BoolValue::Unknown = input { if condition_flavor_54_4 < 1 { condition_flavor_54_4 = 1; }; }; if let BoolValue::Unimplemented = input { condition_flavor_54_4 = 2; }; if (input == BoolValue::Unknown || input == BoolValue::Unimplemented) && unknown_valid == false {
        return check_unresolved(condition_flavor_54_4);
    };
    CheckOutcome::True
}

pub(crate) fn array_validity_finish(left: CheckOutcome, right: CheckOutcome) -> CheckOutcome {
    if left == CheckOutcome::Unknown && right == CheckOutcome::Unimplemented {
        return right;
    };
    if left == CheckOutcome::Unknown || left == CheckOutcome::Unimplemented {
        return left;
    };
    if let CheckOutcome::Error(_) = left {
        return left;
    };
    right
}

// Stopped validity replaces the result, except that a result the evaluator cannot produce
// outranks a validity that only waits on a database fact.
pub(crate) fn array_validity_result(validity: CheckOutcome, result: CheckOutcome) -> CheckOutcome {
    if validity == CheckOutcome::Unknown && result == CheckOutcome::Unimplemented {
        return result;
    };
    if case_guard_stops(validity.clone()) {
        return validity;
    };
    result
}

fn array_coerced_owned_element(element: ArrayElement) -> ArrayElement {
    if let ArrayElement::Tsquery(value) = element { return array_element_from_tsquery(make_tsquery_value(value)); };
    if let ArrayElement::Tsvector(value) = element { return array_element_from_tsvector(make_tsvector_value(value)); };
    if let ArrayElement::AclitemCatalog(value) = element { return array_element_from_aclitem(make_aclitem_catalog_value(value.privileges,value.grant_options,value.public_grantee,value.invalid_grantor)); };
    if let ArrayElement::Aclitem(value) = element { return array_element_from_aclitem(make_aclitem_value(value.grantee,value.grantor,value.privileges,value.grant_options)); };
    if let ArrayElement::XmlNonNull(value) = element { return array_element_from_xml(make_xml_knowledge(value.document,value.content)); };
    if let ArrayElement::Xml(value) = element { return array_element_from_xml(make_xml_value(value.as_str())); };
    if let ArrayElement::XmlRenderedText(value) = element { return array_element_from_xml(xml_from_rendered_text(TextValue::Value(value))); };
    if let ArrayElement::Composite(payload) = element {
        return array_element_from_composite(make_composite_value(payload));
    };
    if let ArrayElement::Array(nested) = element {
        return array_element_from_array(make_array_value(nested));
    };
    if let ArrayElement::Range(payload) = element {
        return array_element_from_range(make_coerced_range_value(payload));
    };
    if let ArrayElement::Multirange(payload) = element {
        return array_element_from_multirange(make_coerced_multirange_value(payload));
    };
    element
}

pub fn make_array_value(input: ArrayPayload) -> ArrayValue {
    let unresolved_flavor: i32 = 0;
    let mut elements = input.elements;
    let mut position: usize = 0;
    while position < elements.len() {
        let checked = array_coerced_owned_element(elements[position].clone());
        if let ArrayElement::Error(error) = checked {
            return ArrayValue::Error(error);
        };
        let mut condition_flavor_374_8: i32 = unresolved_flavor; if let ArrayElement::Unknown = checked { if condition_flavor_374_8 < 1 { condition_flavor_374_8 = 1; }; }; if let ArrayElement::Unknown = checked {
            let family = array_element_family(elements[position].clone());
            if (family >= 41 && family <= 44) || family == 46 || family == 47 || family == 48 {
                return array_unresolved(condition_flavor_374_8);
            };
        }; let mut condition_flavor_379_11: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = checked { condition_flavor_379_11 = 2; }; if let ArrayElement::Unimplemented = checked {
            let family = array_element_family(elements[position].clone());
            if (family >= 41 && family <= 44) || family == 46 || family == 47 || family == 48 {
                return array_unresolved(condition_flavor_379_11);
            };
        };
        elements[position] = checked;
        position += 1;
    }
    let identity: Vec<char> = input.element_type.chars().collect();
    if identity.len() == 0 || input.element_kind < 1 || input.element_kind > 48 {
        return array_unresolved(unresolved_flavor);
    };
    position = 0;
    while position < identity.len() {
        if identity[position] == '\0' {
            return array_unresolved(unresolved_flavor);
        };
        position += 1;
    }
    if input.dimensions.len() > 6 {
        return array_unresolved(unresolved_flavor);
    };
    let mut count: i64 = 0i64;
    if input.dimensions.len() > 0 {
        count = 1i64;
    };
    position = 0;
    while position < input.dimensions.len() {
        let dimension = input.dimensions[position];
        if dimension.length < 0 {
            return array_unresolved(unresolved_flavor);
        };
        let length = dimension.length as i64;
        let end = (dimension.lower as i64) + length;
        if end > 2147483648i64 || (length > 0i64 && count > 2147483647i64 / length) {
            return array_unresolved(unresolved_flavor);
        };
        if length == 0i64 && dimension.lower == -2147483647 - 1 {
            return array_unresolved(unresolved_flavor);
        };
        count = count * length;
        position += 1;
    }
    if count != (elements.len() as i32) as i64 {
        return array_unresolved(unresolved_flavor);
    };
    position = 0;
    while position < elements.len() {
        let kind = array_element_family(elements[position].clone());
        if kind != 0 && kind != input.element_kind {
            return array_unresolved(unresolved_flavor);
        };
        position += 1;
    }
    let mut null_bitmap = input.null_bitmap;
    if null_bitmap == BoolValue::Null {
        return array_unresolved(unresolved_flavor);
    };
    if let BoolValue::Error(_) = null_bitmap {
        return array_unresolved(unresolved_flavor);
    };
    position = 0;
    while position < elements.len() {
        let element = elements[position].clone();
        if let ArrayElement::Null = element {
            if null_bitmap == BoolValue::Value(false) {
                return array_unresolved(unresolved_flavor);
            };
            null_bitmap = BoolValue::Value(true);
        };
        position += 1;
    }
    ArrayValue::Value(ArrayPayload {
        element_type: input.element_type,
        element_kind: input.element_kind,
        dimensions: input.dimensions,
        elements: elements,
        null_bitmap: null_bitmap,
    })
}

pub fn make_array_arguments(element_type: &str, element_kind: i32) -> ArrayArguments {
    let dimensions: Vec<ArrayDimension> = Vec::new();
    let elements: Vec<ArrayElement> = Vec::new();
    ArrayArguments::Value(ArrayPayload {
        null_bitmap: BoolValue::Value(false),
        element_type: element_type.to_owned(),
        element_kind: element_kind,
        dimensions: dimensions,
        elements: elements,
    })
}

pub fn append_array_dimension(input: ArrayArguments, lower: i32, length: i32) -> ArrayArguments {
    if let ArrayArguments::Value(value) = input {
        let mut dimensions = value.dimensions;
        dimensions.push(ArrayDimension {
            lower: lower,
            length: length,
        });
        return ArrayArguments::Value(ArrayPayload {
            null_bitmap: value.null_bitmap,
            element_type: value.element_type,
            element_kind: value.element_kind,
            dimensions: dimensions,
            elements: value.elements,
        });
    };
    input
}

pub fn append_array_argument(input: ArrayArguments, element: ArrayElement) -> ArrayArguments {
    if let ArrayArguments::Error(_) = input {
        return input;
    };
    if let ArrayElement::Error(error) = element {
        return ArrayArguments::Error(error);
    };
    if let ArrayArguments::Value(value) = input {
        let null_bitmap =
            array_bitmap_union(value.null_bitmap, array_element_bitmap(element.clone()));
        let mut elements = value.elements;
        elements.push(element);
        return ArrayArguments::Value(ArrayPayload {
            null_bitmap: null_bitmap,
            element_type: value.element_type,
            element_kind: value.element_kind,
            dimensions: value.dimensions,
            elements: elements,
        });
    };
    input
}

pub fn finish_array_arguments(input: ArrayArguments) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayArguments::Unknown = input { unresolved_flavor = 1; };
    if let ArrayArguments::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayArguments::Error(error) = input {
        return ArrayValue::Error(error);
    };
    if let ArrayArguments::Value(value) = input {
        return make_array_value(value);
    };
    array_unresolved(unresolved_flavor)
}

pub fn array_bitmap_union(left: BoolValue, right: BoolValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let BoolValue::Unknown = left { unresolved_flavor = 1; };
    if let BoolValue::Unknown = right { unresolved_flavor = 1; };
    if let BoolValue::Unimplemented = left { unresolved_flavor = 2; };
    if let BoolValue::Unimplemented = right { unresolved_flavor = 2; };
    if left == BoolValue::Value(true) || right == BoolValue::Value(true) {
        return BoolValue::Value(true);
    };
    if left == BoolValue::Value(false) && right == BoolValue::Value(false) {
        return BoolValue::Value(false);
    };
    bool_unresolved(unresolved_flavor)
}

pub fn array_element_bitmap(input: ArrayElement) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    let mut condition_flavor_20_4: i32 = unresolved_flavor; if let ArrayElement::Unknown = input { if condition_flavor_20_4 < 1 { condition_flavor_20_4 = 1; }; }; if let ArrayElement::Unknown = input {
        return bool_unresolved(condition_flavor_20_4);
    }; let mut condition_flavor_22_7: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = input { condition_flavor_22_7 = 2; }; if let ArrayElement::Unimplemented = input {
        return bool_unresolved(condition_flavor_22_7);
    };
    if let ArrayElement::Null = input {
        return BoolValue::Value(true);
    };
    if let ArrayElement::Error(error) = input {
        return BoolValue::Error(error);
    };
    BoolValue::Value(false)
}

pub fn text_number(value: i32, base: i32) -> String {
    let digits: Vec<char> = "0123456789abcdef".chars().collect();
    let mut reversed: Vec<char> = Vec::new();
    let mut remaining = value;
    if remaining == 0 {
        reversed.push('0');
    }
    while remaining > 0 {
        let mut digit = remaining % base;
        let mut index: usize = 0;
        while digit > 0 {
            index += 1;
            digit = digit - 1;
        }
        reversed.push(digits[index]);
        remaining = remaining / base;
    }
    let mut output = String::new();
    let mut position = reversed.len();
    while position > 0 {
        position = position - 1;
        output.push(reversed[position]);
    }
    output
}

pub fn text_signed_number(value: i64) -> String {
    let digits: Vec<char> = "0123456789".chars().collect();
    let mut reversed: Vec<char> = Vec::new();
    let mut remaining = value;
    if remaining > 0i64 {
        remaining = 0i64 - remaining;
    }
    if remaining == 0i64 {
        reversed.push('0');
    }
    while remaining < 0i64 {
        let mut digit = 0i64 - (remaining % 10i64);
        let mut index: usize = 0;
        while digit > 0i64 {
            index += 1;
            digit = digit - 1i64;
        }
        reversed.push(digits[index]);
        remaining = remaining / 10i64;
    }
    let mut output = String::new();
    if value < 0i64 {
        output.push('-');
    }
    let mut position = reversed.len();
    while position > 0 {
        position = position - 1;
        output.push(reversed[position]);
    }
    output
}

const DATE_FIELD_OVERFLOW: u32 = 3452552;

pub fn or_finish(left: CheckOutcome, right: CheckOutcome) -> CheckOutcome {
    let mut unresolved_flavor: i32 = 0;
    if let CheckOutcome::Unknown = left { unresolved_flavor = 1; };
    if let CheckOutcome::Unknown = right { unresolved_flavor = 1; };
    if let CheckOutcome::Unimplemented = left { unresolved_flavor = 2; };
    if let CheckOutcome::Unimplemented = right { unresolved_flavor = 2; };
    if let CheckOutcome::Error(error) = left {
        return CheckOutcome::Error(error);
    }
    if let CheckOutcome::Error(error) = right {
        return CheckOutcome::Error(error);
    }
    if left == CheckOutcome::True || right == CheckOutcome::True {
        return CheckOutcome::True;
    }
    let mut condition_flavor_60_4: i32 = unresolved_flavor; if let CheckOutcome::Unknown = left { if condition_flavor_60_4 < 1 { condition_flavor_60_4 = 1; }; }; if let CheckOutcome::Unimplemented = left { condition_flavor_60_4 = 2; }; if let CheckOutcome::Unknown = right { if condition_flavor_60_4 < 1 { condition_flavor_60_4 = 1; }; }; if let CheckOutcome::Unimplemented = right { condition_flavor_60_4 = 2; }; if (left == CheckOutcome::Unknown || left == CheckOutcome::Unimplemented) || (right == CheckOutcome::Unknown || right == CheckOutcome::Unimplemented) {
        return check_unresolved(condition_flavor_60_4);
    }
    if left == CheckOutcome::Null || right == CheckOutcome::Null {
        return CheckOutcome::Null;
    }
    CheckOutcome::False
}

pub fn case_guard_stops(value: CheckOutcome) -> bool {
    if value == CheckOutcome::Unknown || value == CheckOutcome::Unimplemented {
        return true;
    }
    if let CheckOutcome::Error(_) = value {
        return true;
    }
    false
}

pub fn case_guard_takes(value: CheckOutcome) -> bool {
    value == CheckOutcome::True
}

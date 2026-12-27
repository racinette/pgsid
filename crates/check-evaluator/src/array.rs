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

#[derive(Clone)]
pub struct ArrayOutputPayload {
    pub null_bitmap: BoolValue,
    pub state: i32,
    pub error: OptionalSqlError,
    pub dimensions: Vec<ArrayDimension>,
    pub elements: Vec<ArrayElement>,
}

#[derive(Clone)]
pub enum ArrayOutputPlan {
    Value(ArrayOutputPayload),
}

#[doc(hidden)]
pub fn array_value_validity(input: BoolValue, unknown_valid: bool) -> CheckOutcome {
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

#[doc(hidden)]
pub fn array_validity_finish(left: CheckOutcome, right: CheckOutcome) -> CheckOutcome {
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
#[doc(hidden)]
pub fn array_validity_result(validity: CheckOutcome, result: CheckOutcome) -> CheckOutcome {
    if validity == CheckOutcome::Unknown && result == CheckOutcome::Unimplemented {
        return result;
    };
    if case_guard_stops(validity.clone()) {
        return validity;
    };
    result
}

#[doc(hidden)]
pub fn array_validity_unknown(input: CheckOutcome) -> bool {
    input == CheckOutcome::Unknown || input == CheckOutcome::Unimplemented
}

pub(crate) fn array_validity_possible(input: CheckOutcome) -> CheckOutcome {
    let mut unresolved_flavor: i32 = 0;
    if let CheckOutcome::Unknown = input { unresolved_flavor = 1; };
    if let CheckOutcome::Unimplemented = input { unresolved_flavor = 2; };
    let mut condition_flavor_78_4: i32 = unresolved_flavor; if let CheckOutcome::Unknown = input { if condition_flavor_78_4 < 1 { condition_flavor_78_4 = 1; }; }; if let CheckOutcome::Unimplemented = input { condition_flavor_78_4 = 2; }; if input == CheckOutcome::Unknown || input == CheckOutcome::Unimplemented {
        return check_unresolved(condition_flavor_78_4);
    };
    if let CheckOutcome::Error(_) = input {
        return check_unresolved(unresolved_flavor);
    };
    CheckOutcome::True
}

// A branch that would fail matters only when its unresolved guard selects it, so the result
// takes the guard's flavor.
#[doc(hidden)]
pub fn array_validity_possible_under(input: CheckOutcome, guard: CheckOutcome) -> CheckOutcome {
    if let CheckOutcome::Error(_) = input {
        if guard == CheckOutcome::Unknown {
            return check_unresolved(1);
        };
        return check_unresolved(2);
    };
    array_validity_possible(input)
}

#[doc(hidden)]
pub fn array_constructor_from_validity(
    input: ArrayValue,
    validity: CheckOutcome,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let CheckOutcome::Unknown = validity { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let CheckOutcome::Unimplemented = validity { unresolved_flavor = 2; };
    if let CheckOutcome::Error(error) = validity {
        return ArrayValue::Error(error);
    };
    let mut condition_flavor_99_4: i32 = unresolved_flavor; if let CheckOutcome::Unknown = validity { if condition_flavor_99_4 < 1 { condition_flavor_99_4 = 1; }; }; if let CheckOutcome::Unimplemented = validity { condition_flavor_99_4 = 2; }; if validity == CheckOutcome::Unknown || validity == CheckOutcome::Unimplemented {
        return array_unresolved(condition_flavor_99_4);
    };
    input
}

#[doc(hidden)]
pub fn array_cast_validity(
    input: ArrayElement,
    source: &str,
    target: &str,
    always_valid: bool,
) -> CheckOutcome {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayElement::Error(error) = input {
        return CheckOutcome::Error(error);
    };
    if let ArrayElement::Null = input {
        return CheckOutcome::True;
    };
    if always_valid {
        return CheckOutcome::True;
    };
    let mut temporal = false;
    let mut lower_only = false;
    let mut timestamp: i64 = 0i64;
    if source == "pg_catalog.date" && target == "pg_catalog.timestamptz" {
        if let ArrayElement::Date(value) = input {
            if value == -2147483647 - 1 || value == 2147483647 {
                return CheckOutcome::True;
            };
            if value >= 106751983 {
                return CheckOutcome::Error(make_sql_error_message(TIMESTAMP_FIELD_OVERFLOW, "date out of range for timestamp"));
            };
            timestamp = (value as i64) * 86400000000i64;
            temporal = true;
        };
    };
    if source == "pg_catalog.\"timestamp\"" && target == "pg_catalog.timestamptz" {
        if let ArrayElement::Timestamp(value) = input {
            timestamp = value;
            temporal = true;
        };
    };
    if source == "pg_catalog.timestamptz"
        && (target == "pg_catalog.\"timestamp\"" || target == "pg_catalog.date")
    {
        if let ArrayElement::Timestamptz(value) = input {
            timestamp = value;
            temporal = true;
            lower_only = target == "pg_catalog.date";
        };
    };
    if temporal {
        if timestamp == -9223372036854775808i64 || timestamp == 9223372036854775807i64 {
            return CheckOutcome::True;
        };
        // A signed 32-bit offset covers every timezone-table offset in seconds.
        if timestamp >= -211813488000000000i64 + 2147483648000000i64
            && (lower_only || timestamp < 9223371331200000000i64 - 2147483648000000i64)
        {
            return CheckOutcome::True;
        };
        // Near the range limits, whether the cast overflows depends on the session zone's offset.
        return check_unresolved(resolution_context(unresolved_flavor));
    };
    check_unresolved(unresolved_flavor)
}

#[doc(hidden)]
pub fn append_array_cast_conversion(
    input: ArrayOutputPayload,
    element: ArrayElement,
    validity: CheckOutcome,
) -> ArrayOutputPayload {
    if let ArrayElement::Unknown = element {
        if let CheckOutcome::Error(error) = validity {
            return append_array_conversion(input, ArrayElement::Error(error), true);
        };
        return append_array_conversion(input, element, validity == CheckOutcome::True);
    }; if let ArrayElement::Unimplemented = element {
        if let CheckOutcome::Error(error) = validity {
            return append_array_conversion(input, ArrayElement::Error(error), true);
        };
        return append_array_conversion(input, element, validity == CheckOutcome::True);
    };
    append_array_conversion(input, element, true)
}

// An unresolved payload records whether a database-dependent element (-3) or an unimplemented
// one (-1) stopped it.
#[doc(hidden)]
pub fn array_output_flavor(state: i32, flavor: i32) -> i32 {
    if state == -1 || flavor == 2 {
        return 2;
    };
    if state == -3 {
        return 1;
    };
    flavor
}

#[doc(hidden)]
pub fn make_array_conversion() -> ArrayOutputPayload {
    let dimensions: Vec<ArrayDimension> = Vec::new();
    let elements: Vec<ArrayElement> = Vec::new();
    ArrayOutputPayload {
        null_bitmap: BoolValue::Value(false),
        state: 1,
        error: OptionalSqlError::None,
        dimensions: dimensions,
        elements: elements,
    }
}

#[doc(hidden)]
pub fn append_array_conversion(
    input: ArrayOutputPayload,
    element: ArrayElement,
    unknown_valid: bool,
) -> ArrayOutputPayload {
    let mut state = input.state;
    let mut error = input.error;
    if state == 1 && unknown_valid == false {
        if let ArrayElement::Unknown = element {
            state = -3;
        }; if let ArrayElement::Unimplemented = element {
            state = -1;
        };
    };
    if state == -3 && unknown_valid == false {
        if let ArrayElement::Unimplemented = element {
            state = -1;
        };
    };
    let mut elements = input.elements;
    let mut null_bitmap = input.null_bitmap;
    if state == 1 {
        let checked = element.clone();
        if let ArrayElement::Error(value) = checked {
            state = -2;
            error = OptionalSqlError::Error(value);
        };
    };
    if state == 1 {
        null_bitmap = array_bitmap_union(null_bitmap, array_element_bitmap(element.clone()));
        elements.push(element);
    };
    ArrayOutputPayload {
        null_bitmap: null_bitmap,
        state: state,
        error: error,
        dimensions: input.dimensions,
        elements: elements,
    }
}

#[doc(hidden)]
pub fn array_conversion_arguments(
    input: ArrayOutputPayload,
    element_type: &str,
    element_kind: i32,
) -> ArrayArguments {
    let unresolved_flavor: i32 = 0;
    // Elements convert in order, so one whose reading is unresolved could have failed before the
    // one that did. A name's reading cannot fail.
    if input.state == -2 {
        let mut earlier_flavor: i32 = 0;
        if element_type != "pg_catalog.name" {
            let mut index: usize = 0;
            while index < input.elements.len() {
                let earlier = input.elements[index].clone();
                if let ArrayElement::Unknown = earlier {
                    if earlier_flavor < 1 {
                        earlier_flavor = 1;
                    };
                };
                if let ArrayElement::Unimplemented = earlier {
                    earlier_flavor = 2;
                };
                index += 1;
            }
        };
        if earlier_flavor > 0 {
            return array_arguments_unresolved(earlier_flavor);
        };
        let pending_error = input.error;
        if let OptionalSqlError::Error(error) = pending_error {
            return ArrayArguments::Error(error);
        };
        return array_arguments_unresolved(unresolved_flavor);
    };
    if input.state != 1 {
        return array_arguments_unresolved(array_output_flavor(input.state, unresolved_flavor));
    };
    ArrayArguments::Value(ArrayPayload {
        null_bitmap: input.null_bitmap,
        element_type: element_type.to_owned(),
        element_kind: element_kind,
        dimensions: input.dimensions,
        elements: input.elements,
    })
}

pub fn prepare_array_output(input: ArrayValue) -> ArrayOutputPayload {
    if let ArrayValue::Value(value) = input {
        return ArrayOutputPayload {
            null_bitmap: value.null_bitmap,
            state: 1,
            error: OptionalSqlError::None,
            dimensions: value.dimensions,
            elements: value.elements,
        };
    };
    let mut state = -1;
    let mut error = OptionalSqlError::None;
    if let ArrayValue::Unknown = input {
        state = -3;
    };
    if let ArrayValue::Null = input {
        state = 0;
    };
    if let ArrayValue::Error(value) = input {
        state = -2;
        error = OptionalSqlError::Error(value);
    };
    let dimensions: Vec<ArrayDimension> = Vec::new();
    let elements: Vec<ArrayElement> = Vec::new();
    ArrayOutputPayload {
        null_bitmap: BoolValue::Unknown,
        state: state,
        error: error,
        dimensions: dimensions,
        elements: elements,
    }
}

#[doc(hidden)]
pub fn array_output_has_element(input: &ArrayOutputPayload, index: Int4Value) -> bool {
    if let Int4Value::Value(offset) = index {
        let position = usize::try_from(offset).unwrap_or(input.elements.len());
        return input.state == 1 && offset >= 0 && position < input.elements.len();
    };
    false
}

#[doc(hidden)]
pub fn array_output_element_at(
    input: &ArrayOutputPayload,
    index: Int4Value,
) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = index { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = index { unresolved_flavor = 2; };
    if let Int4Value::Value(offset) = index {
        let position = usize::try_from(offset).unwrap_or(input.elements.len());
        if offset >= 0 && position < input.elements.len() {
            return input.elements[position].clone();
        };
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_unknown() -> ArrayValue { ArrayValue::Unknown }

pub fn array_null() -> ArrayValue {
    ArrayValue::Null
}

pub fn array_is_null(input: ArrayValue) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return BoolValue::Error(error);
    };
    let mut condition_flavor_321_4: i32 = unresolved_flavor; if let ArrayValue::Unknown = input { if condition_flavor_321_4 < 1 { condition_flavor_321_4 = 1; }; }; if let ArrayValue::Unknown = input {
        return bool_unresolved(condition_flavor_321_4);
    }; let mut condition_flavor_323_7: i32 = unresolved_flavor; if let ArrayValue::Unimplemented = input { condition_flavor_323_7 = 2; }; if let ArrayValue::Unimplemented = input {
        return bool_unresolved(condition_flavor_323_7);
    };
    if let ArrayValue::Null = input {
        return BoolValue::Value(true);
    };
    BoolValue::Value(false)
}

pub fn array_from_case_guard(input: CheckOutcome) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let CheckOutcome::Unknown = input { unresolved_flavor = 1; };
    if let CheckOutcome::Unimplemented = input { unresolved_flavor = 2; };
    if let CheckOutcome::Error(error) = input {
        return ArrayValue::Error(error);
    };
    array_unresolved(unresolved_flavor)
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

// Takes plain values because adapters call it before every cell is complete. Public adapters
// reject what fails this, so only internal payloads reach the same structure checks when an array
// value is made.
pub fn array_dimensions_valid(dimensions: Vec<ArrayDimension>, cells: usize) -> bool {
    if dimensions.len() > 6 {
        return false;
    };
    let mut count: i64 = 0i64;
    if dimensions.len() > 0 {
        count = 1i64;
    };
    let mut position: usize = 0;
    while position < dimensions.len() {
        let dimension = dimensions[position];
        if dimension.length < 0 {
            return false;
        };
        let length = dimension.length as i64;
        let end = (dimension.lower as i64) + length;
        if end > 2147483648i64 || (length > 0i64 && count > 2147483647i64 / length) {
            return false;
        };
        if length == 0i64 && dimension.lower == -2147483647 - 1 {
            return false;
        };
        count = count * length;
        position += 1;
    }
    count == (cells as i32) as i64
}

const ARRAY_PARTS_MISMATCH: u32 = 3452619;

// The refusal of dimensions and an element count an array is built from, or true where they make
// one. The size and the bounds are refused as the server refuses them, a count that is not the
// product of the lengths as a program's fault, which the server has no error for.
pub fn array_parts_refusal(dimensions: Vec<ArrayDimension>, cells: i32) -> BoolValue {
    if dimensions.len() > 6 {
        return BoolValue::Error(sql_error_with_i64(
            SQL_ERROR_PROGRAM_LIMIT,
            "number of array dimensions (",
            (dimensions.len() as i32) as i64,
            ") exceeds the maximum allowed (6)",
        ));
    };
    let mut count: i64 = 0i64;
    if dimensions.len() > 0 {
        count = 1i64;
    };
    let mut position: usize = 0;
    while position < dimensions.len() {
        let dimension = dimensions[position];
        let length = dimension.length as i64;
        if length < 0i64 || (length > 0i64 && count > 2147483647i64 / length) {
            return array_size_refusal();
        };
        count = count * length;
        position += 1;
    }
    if count > 134217727i64 {
        return array_size_refusal();
    };
    position = 0;
    while position < dimensions.len() {
        let dimension = dimensions[position];
        let lower = dimension.lower as i64;
        if lower + (dimension.length as i64) > 2147483647i64 {
            return BoolValue::Error(sql_error_with_i64(
                SQL_ERROR_PROGRAM_LIMIT,
                "array lower bound is too large: ",
                lower,
                "",
            ));
        };
        position += 1;
    }
    if count != cells as i64 {
        return BoolValue::Error(make_sql_error_message(
            ARRAY_PARTS_MISMATCH,
            "the number of array elements is not the product of the lengths of its dimensions",
        ));
    };
    BoolValue::Value(true)
}

fn array_size_refusal() -> BoolValue {
    BoolValue::Error(make_sql_error_message(
        SQL_ERROR_PROGRAM_LIMIT,
        "array size exceeds the maximum allowed (134217727)",
    ))
}

// The refusal of a nested list whose sub-lists differ in length, as `ARRAY[...]` refuses one.
pub fn array_nesting_refusal() -> BoolValue {
    BoolValue::Error(make_sql_error_message(
        SQL_ERROR_ARRAY_SUBSCRIPT,
        "multidimensional arrays must have array expressions with matching dimensions",
    ))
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

pub fn array_from_coerced_value(
    input: ArrayValue,
    element_type: &str,
    element_kind: i32,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Value(value) = input {
        if value.element_type != element_type || value.element_kind != element_kind {
            return array_unresolved(unresolved_flavor);
        };
        return make_array_value(value);
    };
    input
}

pub fn catalog_vector_from_coerced(input: ArrayValue, oid: bool) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Value(value) = input {
        let mut identity = "pg_catalog.int2".to_owned();
        let mut kind: i32 = 1;
        if oid { identity = "pg_catalog.oid".to_owned(); kind = 33; };
        if value.element_type != identity || value.element_kind != kind { return array_unresolved(unresolved_flavor); };
        return make_array_value(value);
    };
    input
}

fn array_tree_type_at(types: &str, level: usize) -> String {
    let characters: Vec<char> = types.chars().collect();
    let mut current: usize = 0;
    let mut position: usize = 0;
    let mut result = String::new();
    while position < characters.len() {
        let character = characters[position];
        if character == '\0' {
            if current == level {
                return result;
            };
            current += 1;
        } else if current == level {
            result.push(character);
        };
        position += 1;
    }
    result
}

fn array_tree_identity_valid(input: &ArrayPayload, types: &str, kinds: &str, level: usize) -> bool {
    let families: Vec<char> = kinds.chars().collect();
    if level >= families.len() {
        return false;
    };
    let family = families[level] as i32;
    let expected_type = array_tree_type_at(types, level);
    if input.element_type != expected_type || input.element_kind != family {
        return false;
    };
    if family != 41 {
        return level + 1 == families.len();
    };
    if level + 1 >= families.len() {
        return false;
    };
    let mut index: usize = 0;
    while index < input.elements.len() {
        let element = input.elements[index].clone();
        if let ArrayElement::Array(nested) = element {
            if array_tree_identity_valid(&nested, types, kinds, level + 1) == false {
                return false;
            };
        };
        index += 1;
    }
    true
}

pub fn array_from_coerced_tree(input: ArrayValue, types: &str, kinds: &str) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Value(value) = input {
        if array_tree_identity_valid(&value, types, kinds, 0) == false {
            return array_unresolved(unresolved_flavor);
        };
        return make_array_value(value);
    };
    input
}

fn array_range_element_identity(
    input: &ArrayPayload,
    position: usize,
    type_name: &str,
    element_type: &str,
    element_kind: i32,
) -> bool {
    let element = input.elements[position].clone();
    if let ArrayElement::Array(nested) = element {
        return array_range_identity_valid(&nested, type_name, element_type, element_kind);
    };
    if let ArrayElement::Range(payload) = element {
        return payload.type_name.as_str() == type_name
            && payload.element_type.as_str() == element_type
            && payload.element_kind == element_kind;
    };
    true
}

fn array_range_identity_valid(
    input: &ArrayPayload,
    type_name: &str,
    element_type: &str,
    element_kind: i32,
) -> bool {
    let mut position: usize = 0;
    while position < input.elements.len() {
        if array_range_element_identity(input, position, type_name, element_type, element_kind)
            == false
        {
            return false;
        };
        position += 1;
    }
    true
}

pub fn array_from_coerced_range_tree(
    input: ArrayValue,
    types: &str,
    kinds: &str,
    type_name: &str,
    element_type: &str,
    element_kind: i32,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Value(payload) = input {
        if array_tree_identity_valid(&payload, types, kinds, 0) == false
            || array_range_identity_valid(&payload, type_name, element_type, element_kind) == false
        {
            return array_unresolved(unresolved_flavor);
        };
        return make_array_value(payload);
    };
    input
}

fn array_multirange_element_identity(
    input: &ArrayPayload,
    position: usize,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
) -> bool {
    let element = input.elements[position].clone();
    if let ArrayElement::Array(nested) = element {
        return array_multirange_identity_valid(
            &nested,
            type_name,
            range_type,
            element_type,
            element_kind,
        );
    };
    if let ArrayElement::Multirange(payload) = element {
        if payload.type_name.as_str() != type_name
            || payload.range_type.as_str() != range_type
            || payload.element_type.as_str() != element_type
            || payload.element_kind != element_kind
        {
            return false;
        };
        let mut member: usize = 0;
        while member < payload.ranges.len() {
            let span = payload.ranges[member].clone();
            if let RangeValue::Value(value) = span {
                if value.type_name.as_str() != range_type
                    || value.element_type.as_str() != element_type
                    || value.element_kind != element_kind
                {
                    return false;
                };
            };
            member += 1;
        }
    };
    true
}

fn array_multirange_identity_valid(
    input: &ArrayPayload,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
) -> bool {
    let mut position: usize = 0;
    while position < input.elements.len() {
        if array_multirange_element_identity(
            input,
            position,
            type_name,
            range_type,
            element_type,
            element_kind,
        ) == false
        {
            return false;
        };
        position += 1;
    }
    true
}

pub fn array_from_coerced_multirange_tree(
    input: ArrayValue,
    types: &str,
    kinds: &str,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Value(payload) = input {
        if array_tree_identity_valid(&payload, types, kinds, 0) == false
            || array_multirange_identity_valid(
                &payload,
                type_name,
                range_type,
                element_type,
                element_kind,
            ) == false
        {
            return array_unresolved(unresolved_flavor);
        };
        return make_array_value(payload);
    };
    input
}

fn array_element_with_typed_range_profile(
    input: ArrayElement,
    multirange_type: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    comparison: i32,
    canonical: i32,
    labels: &str,
    count: i32,
    bound_profile: &RangeBoundContext,
) -> ArrayElement {
    if let ArrayElement::Array(nested) = input {
        let converted = array_with_typed_range_profile(
            ArrayValue::Value(nested),
            multirange_type,
            range_type,
            element_type,
            element_kind,
            comparison,
            canonical,
            labels,
            count,
            bound_profile,
        );
        return array_element_from_array(converted);
    };
    if let ArrayElement::Range(span) = input {
        if bound_profile.nodes.len()>0 {
            return array_element_from_range(range_from_coerced_typed_profile(RangeValue::Value(span),
                range_type,element_type,element_kind,comparison,canonical,range_bound_context_snapshot(bound_profile)));
        };
        if count >= 0 {
            return array_element_from_range(range_from_coerced_defined_profile(RangeValue::Value(span), range_type, element_type, element_kind, comparison, canonical, labels, count));
        };
        let converted = range_from_coerced_profile(
            RangeValue::Value(span),
            range_type,
            element_type,
            element_kind,
            comparison,
            canonical,
        );
        return array_element_from_range(converted);
    };
    if let ArrayElement::Multirange(spans) = input {
        if bound_profile.nodes.len()>0 {
            return array_element_from_multirange(multirange_from_coerced_typed_profile(MultirangeValue::Value(spans),
                multirange_type,range_type,element_type,element_kind,comparison,canonical,range_bound_context_snapshot(bound_profile)));
        };
        if count >= 0 {
            return array_element_from_multirange(multirange_from_coerced_defined_profile(MultirangeValue::Value(spans), multirange_type, range_type, element_type, element_kind, comparison, canonical, labels, count));
        };
        let converted = multirange_from_coerced_profile(
            MultirangeValue::Value(spans),
            multirange_type,
            range_type,
            element_type,
            element_kind,
            comparison,
            canonical,
        );
        return array_element_from_multirange(converted);
    };
    input
}

fn array_with_typed_range_profile(
    input: ArrayValue,
    multirange_type: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    comparison: i32,
    canonical: i32,
    labels: &str,
    count: i32,
    bound_profile: &RangeBoundContext,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Value(payload) = input {
        let mut elements = payload.elements;
        let mut position: usize = 0;
        while position < elements.len() {
            let element = elements[position].clone();
            let mut convert = true;
            if let ArrayElement::Unknown = element {
                convert = false;
            }; if let ArrayElement::Unimplemented = element {
                convert = false;
            };
            if convert {
                let converted = array_element_with_typed_range_profile(
                    element,
                    multirange_type,
                    range_type,
                    element_type,
                    element_kind,
                    comparison,
                    canonical,
                    labels,
                    count,
            bound_profile,
                );
                if let ArrayElement::Error(error) = converted {
                    return ArrayValue::Error(error);
                };
                let mut condition_flavor_819_16: i32 = unresolved_flavor; if let ArrayElement::Unknown = converted { if condition_flavor_819_16 < 1 { condition_flavor_819_16 = 1; }; }; if let ArrayElement::Unknown = converted {
                    return array_unresolved(condition_flavor_819_16);
                }; let mut condition_flavor_821_19: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = converted { condition_flavor_821_19 = 2; }; if let ArrayElement::Unimplemented = converted {
                    return array_unresolved(condition_flavor_821_19);
                };
                elements[position] = converted;
            };
            position += 1;
        }
        return make_array_value(ArrayPayload {
            null_bitmap: payload.null_bitmap,
            element_type: payload.element_type,
            element_kind: payload.element_kind,
            dimensions: payload.dimensions,
            elements,
        });
    };
    input
}

fn array_with_range_profile(input: ArrayValue, multirange_type: &str, range_type: &str,
    element_type: &str, element_kind: i32, comparison: i32, canonical: i32,
    labels: &str, count: i32) -> ArrayValue {
    let profile=empty_range_bound_context();
    array_with_typed_range_profile(input,multirange_type,range_type,element_type,element_kind,
        comparison,canonical,labels,count,&profile)
}

pub fn array_from_coerced_range_profile_tree(
    input: ArrayValue,
    types: &str,
    kinds: &str,
    type_name: &str,
    element_type: &str,
    element_kind: i32,
    comparison: i32,
    canonical: i32,
) -> ArrayValue {
    array_from_coerced_range_defined_profile_tree(input, types, kinds, type_name, element_type, element_kind, comparison, canonical, "", -1)
}

pub fn array_from_coerced_range_defined_profile_tree(
    input: ArrayValue,
    types: &str,
    kinds: &str,
    type_name: &str,
    element_type: &str,
    element_kind: i32,
    comparison: i32,
    canonical: i32,
    labels: &str,
    count: i32,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Value(payload) = input {
        if array_tree_identity_valid(&payload, types, kinds, 0) == false
            || array_range_identity_valid(&payload, type_name, element_type, element_kind) == false
        {
            return array_unresolved(unresolved_flavor);
        };
        return array_with_range_profile(
            ArrayValue::Value(payload),
            "",
            type_name,
            element_type,
            element_kind,
            comparison,
            canonical,
            labels,
            count,
        );
    };
    input
}

pub fn array_from_coerced_multirange_profile_tree(
    input: ArrayValue,
    types: &str,
    kinds: &str,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    comparison: i32,
    canonical: i32,
) -> ArrayValue {
    array_from_coerced_multirange_defined_profile_tree(input, types, kinds, type_name, range_type, element_type, element_kind, comparison, canonical, "", -1)
}

pub fn array_from_coerced_multirange_defined_profile_tree(
    input: ArrayValue,
    types: &str,
    kinds: &str,
    type_name: &str,
    range_type: &str,
    element_type: &str,
    element_kind: i32,
    comparison: i32,
    canonical: i32,
    labels: &str,
    count: i32,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Value(payload) = input {
        if array_tree_identity_valid(&payload, types, kinds, 0) == false
            || array_multirange_identity_valid(
                &payload,
                type_name,
                range_type,
                element_type,
                element_kind,
            ) == false
        {
            return array_unresolved(unresolved_flavor);
        };
        return array_with_range_profile(
            ArrayValue::Value(payload),
            type_name,
            range_type,
            element_type,
            element_kind,
            comparison,
            canonical,
            labels,
            count,
        );
    };
    input
}

pub fn array_from_coerced_range_typed_profile_tree(input: ArrayValue, types: &str,
    kinds: &str, type_name: &str, element_type: &str, element_kind: i32,
    comparison: i32, canonical: i32, bound_profile: RangeBoundContext) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Value(payload)=input {
        if array_tree_identity_valid(&payload,types,kinds,0)==false
            || array_range_identity_valid(&payload,type_name,element_type,element_kind)==false {
            return array_unresolved(unresolved_flavor);
        };
        return array_with_typed_range_profile(ArrayValue::Value(payload),"",type_name,element_type,
            element_kind,comparison,canonical,"",-1,&bound_profile);
    };
    input
}

pub fn array_from_coerced_multirange_typed_profile_tree(input: ArrayValue, types: &str,
    kinds: &str, type_name: &str, range_type: &str, element_type: &str, element_kind: i32,
    comparison: i32, canonical: i32, bound_profile: RangeBoundContext) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Value(payload)=input {
        if array_tree_identity_valid(&payload,types,kinds,0)==false
            || array_multirange_identity_valid(&payload,type_name,range_type,element_type,element_kind)==false {
            return array_unresolved(unresolved_flavor);
        };
        return array_with_typed_range_profile(ArrayValue::Value(payload),type_name,range_type,element_type,
            element_kind,comparison,canonical,"",-1,&bound_profile);
    };
    input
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

pub fn array_flat_element(input: ArrayValue, offset: Int4Value) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unknown = offset { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = offset { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let Int4Value::Error(error) = offset {
        return ArrayElement::Error(error);
    };
    if let ArrayValue::Null = input {
        return ArrayElement::Null;
    };
    if let Int4Value::Null = offset {
        return ArrayElement::Null;
    };
    if let ArrayValue::Value(value) = input {
        if let Int4Value::Value(index) = offset {
            if index < 0 {
                return ArrayElement::Null;
            };
            let position = usize::try_from(index).unwrap_or(0);
            if position >= value.elements.len() {
                return ArrayElement::Null;
            };
            return value.elements[position].clone();
        };
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn finish_array_constructor(input: ArrayArguments) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayArguments::Unknown = input { unresolved_flavor = 1; };
    if let ArrayArguments::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayArguments::Error(error) = input {
        return ArrayValue::Error(error);
    };
    if let ArrayArguments::Value(value) = input {
        let mut dimensions: Vec<ArrayDimension> = Vec::new();
        if value.elements.len() > 0 {
            dimensions.push(ArrayDimension {
                lower: 1,
                length: value.elements.len() as i32,
            });
        };
        return make_array_value(ArrayPayload {
            null_bitmap: value.null_bitmap,
            element_type: value.element_type,
            element_kind: value.element_kind,
            dimensions: dimensions,
            elements: value.elements,
        });
    };
    array_unresolved(unresolved_flavor)
}

#[derive(Clone)]
pub struct ArrayChildrenPayload {
    pub element_type: String,
    pub element_kind: i32,
    pub arrays: Vec<ArrayValue>,
}

#[derive(Clone)]
pub enum ArrayChildrenArguments {
    Unknown,
    Unimplemented,
    Error(SqlError),
    Value(ArrayChildrenPayload),
}

pub fn make_array_children(element_type: &str, element_kind: i32) -> ArrayChildrenArguments {
    let arrays: Vec<ArrayValue> = Vec::new();
    ArrayChildrenArguments::Value(ArrayChildrenPayload {
        element_type: element_type.to_owned(),
        element_kind: element_kind,
        arrays: arrays,
    })
}

pub fn append_array_child(
    input: ArrayChildrenArguments,
    child: ArrayValue,
) -> ArrayChildrenArguments {
    if let ArrayChildrenArguments::Error(_) = input {
        return input;
    };
    if let ArrayValue::Error(error) = child {
        return ArrayChildrenArguments::Error(error);
    };
    if let ArrayChildrenArguments::Value(value) = input {
        let mut arrays = value.arrays;
        arrays.push(child);
        return ArrayChildrenArguments::Value(ArrayChildrenPayload {
            element_type: value.element_type,
            element_kind: value.element_kind,
            arrays: arrays,
        });
    };
    input
}

pub fn finish_array_children(input: ArrayChildrenArguments) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayChildrenArguments::Unknown = input { unresolved_flavor = 1; };
    if let ArrayChildrenArguments::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayChildrenArguments::Error(error) = input {
        return ArrayValue::Error(error);
    };
    if let ArrayChildrenArguments::Value(value) = input {
        let mut position: usize = 0;
        while position < value.arrays.len() {
            let child = value.arrays[position].clone();
            let mut condition_flavor_1169_12: i32 = unresolved_flavor; if let ArrayValue::Unknown = child { if condition_flavor_1169_12 < 1 { condition_flavor_1169_12 = 1; }; }; if let ArrayValue::Unknown = child {
                return array_unresolved(condition_flavor_1169_12);
            }; let mut condition_flavor_1171_15: i32 = unresolved_flavor; if let ArrayValue::Unimplemented = child { condition_flavor_1171_15 = 2; }; if let ArrayValue::Unimplemented = child {
                return array_unresolved(condition_flavor_1171_15);
            };
            position += 1;
        }
        let mut dimensions: Vec<ArrayDimension> = Vec::new();
        let mut elements: Vec<ArrayElement> = Vec::new();
        let mut empty = false;
        let mut null_bitmap = BoolValue::Value(false);
        position = 0;
        while position < value.arrays.len() {
            let child = value.arrays[position].clone();
            if let ArrayValue::Null = child {
                empty = true;
            };
            if let ArrayValue::Value(array) = child {
                if array.element_type != value.element_type
                    || array.element_kind != value.element_kind
                {
                    return ArrayValue::Error(make_sql_error_message(ARRAY_CONSTRUCTOR_TYPE_MISMATCH, "cannot merge incompatible arrays"));
                };
                if array.dimensions.len() == 0 {
                    empty = true;
                } else {
                    null_bitmap = array_bitmap_union(null_bitmap, array.null_bitmap);
                    if dimensions.len() == 0 {
                        if array.dimensions.len() >= 6 {
                            return ArrayValue::Error(make_sql_error_message(
                                SQL_ERROR_PROGRAM_LIMIT,
                                "number of array dimensions (7) exceeds the maximum allowed (6)",
                            ));
                        };
                        dimensions.push(ArrayDimension {
                            lower: 1,
                            length: value.arrays.len() as i32,
                        });
                        let mut index: usize = 0;
                        while index < array.dimensions.len() {
                            dimensions.push(array.dimensions[index]);
                            index += 1;
                        }
                    } else {
                        if dimensions.len() != array.dimensions.len() + 1 {
                            return ArrayValue::Error(make_sql_error_message(
                                SQL_ERROR_ARRAY_SUBSCRIPT,
                                "multidimensional arrays must have array expressions with matching dimensions",
                            ));
                        };
                        let mut index: usize = 0;
                        while index < array.dimensions.len() {
                            let expected = dimensions[index + 1];
                            let actual = array.dimensions[index];
                            if expected.lower != actual.lower || expected.length != actual.length {
                                return ArrayValue::Error(make_sql_error_message(
                                    SQL_ERROR_ARRAY_SUBSCRIPT,
                                    "multidimensional arrays must have array expressions with matching dimensions",
                                ));
                            };
                            index += 1;
                        }
                    };
                    if (elements.len() as i32) as i64 + (array.elements.len() as i32) as i64
                        > 2147483647i64
                    {
                        return ArrayValue::Error(make_sql_error_message(
                            SQL_ERROR_PROGRAM_LIMIT,
                            "array size exceeds the maximum allowed (134217727)",
                        ));
                    };
                    let mut index: usize = 0;
                    while index < array.elements.len() {
                        elements.push(array.elements[index].clone());
                        index += 1;
                    }
                };
            };
            position += 1;
        }
        if empty && dimensions.len() > 0 {
            return ArrayValue::Error(make_sql_error_message(
                SQL_ERROR_ARRAY_SUBSCRIPT,
                "multidimensional arrays must have array expressions with matching dimensions",
            ));
        };
        let mut axis: usize = 0;
        while axis < dimensions.len() {
            let dimension = dimensions[axis];
            if (dimension.lower as i64) + (dimension.length as i64) > 2147483647i64 {
                return ArrayValue::Error(sql_error_with_i64(
                    SQL_ERROR_PROGRAM_LIMIT,
                    "array lower bound is too large: ",
                    dimension.lower as i64,
                    "",
                ));
            };
            axis += 1;
        }
        return make_array_value(ArrayPayload {
            null_bitmap: null_bitmap,
            element_type: value.element_type,
            element_kind: value.element_kind,
            dimensions: dimensions,
            elements: elements,
        });
    };
    array_unresolved(unresolved_flavor)
}

const ARRAY_CONSTRUCTOR_TYPE_MISMATCH: u32 = 6822148;

#[derive(Clone)]
struct ArrayTextSource {
    characters: Vec<char>,
}

#[derive(Clone)]
pub struct ArrayTextPayload {
    pub state: i32,
    pub dimensions: Vec<ArrayDimension>,
    pub events: Vec<ArrayTextEvent>,
}

#[derive(Clone)]
pub enum ArrayTextPlan {
    Unknown,
    Unimplemented,
    Null,
    Value(ArrayTextPayload),
}

#[derive(Clone)]
pub enum ArrayTextEvent {
    Text(String),
    Null,
    Unknown,
    Unimplemented,
    Error(SqlError),
}

#[derive(Clone)]
struct ArrayTextToken {
    next: usize,
    kind: i32,
    text: String,
}

#[derive(Clone, Copy)]
struct ArrayTextBound {
    next: usize,
    value: i64,
    found: bool,
    overflow: bool,
}

const ARRAY_TEXT_INVALID: u32 = 3484946;

fn array_text_space(ch: char) -> bool {
    ch == ' ' || ch == '\t' || ch == '\n' || ch == '\r' || ch == '\x0b' || ch == '\x0c'
}

fn array_text_digit(ch: char) -> bool {
    let code = ch as i32;
    code >= 48 && code <= 57
}

fn array_text_skip_space(source: &ArrayTextSource, start: usize) -> usize {
    let mut position = start;
    while position < source.characters.len() && array_text_space(source.characters[position]) {
        position += 1;
    }
    position
}

fn array_text_read_bound(source: &ArrayTextSource, start: usize) -> ArrayTextBound {
    let mut position = start;
    let mut negative = false;
    if position < source.characters.len()
        && (source.characters[position] == '-' || source.characters[position] == '+')
    {
        negative = source.characters[position] == '-';
        position += 1;
    };
    let digits = position;
    let mut value: i64 = 0i64;
    let mut overflow = false;
    while position < source.characters.len() && array_text_digit(source.characters[position]) {
        if value > 2147483648i64 {
            overflow = true;
        } else {
            value = value * 10i64 + ((source.characters[position] as i32 - 48) as i64);
        };
        position += 1;
    }
    if negative {
        value = 0i64 - value;
    };
    if value < -2147483648i64 || value > 2147483647i64 {
        overflow = true;
    };
    if position == digits {
        return ArrayTextBound {
            next: start,
            value: 0i64,
            found: false,
            overflow: false,
        };
    };
    ArrayTextBound {
        next: position,
        value: value,
        found: true,
        overflow: overflow,
    }
}

fn array_text_read_token(
    source: &ArrayTextSource,
    start: usize,
    delimiter: char,
) -> ArrayTextToken {
    let mut position = array_text_skip_space(source, start);
    if position >= source.characters.len() {
        return ArrayTextToken {
            next: position,
            kind: 0,
            text: String::new(),
        };
    };
    let first = source.characters[position];
    if first == '{' {
        return ArrayTextToken {
            next: position + 1,
            kind: 1,
            text: String::new(),
        };
    };
    if first == '}' {
        return ArrayTextToken {
            next: position + 1,
            kind: 2,
            text: String::new(),
        };
    };
    if first == delimiter {
        return ArrayTextToken {
            next: position + 1,
            kind: 3,
            text: String::new(),
        };
    };
    let quoted = first == '"';
    if quoted {
        position += 1;
    };
    let mut characters: Vec<char> = Vec::new();
    let mut retained: usize = 0;
    let mut escaped = false;
    let mut finished = false;
    while position < source.characters.len() && finished == false {
        let ch = source.characters[position];
        if ch == '\\' {
            position += 1;
            if position >= source.characters.len() {
                return ArrayTextToken {
                    next: position,
                    kind: 0,
                    text: String::new(),
                };
            };
            characters.push(source.characters[position]);
            retained = characters.len();
            escaped = true;
            position += 1;
        } else if quoted && ch == '"' {
            position = array_text_skip_space(source, position + 1);
            if position >= source.characters.len() {
                return ArrayTextToken {
                    next: position,
                    kind: 0,
                    text: String::new(),
                };
            };
            let following = source.characters[position];
            if following != delimiter && following != '}' && following != '{' {
                return ArrayTextToken {
                    next: position,
                    kind: 0,
                    text: String::new(),
                };
            };
            retained = characters.len();
            finished = true;
        } else if quoted == false && (ch == delimiter || ch == '}') {
            finished = true;
        } else if quoted == false && (ch == '"' || ch == '{') {
            return ArrayTextToken {
                next: position,
                kind: 0,
                text: String::new(),
            };
        } else {
            characters.push(ch);
            if array_text_space(ch) == false {
                retained = characters.len();
            };
            position += 1;
        };
    }
    if finished == false {
        return ArrayTextToken {
            next: position,
            kind: 0,
            text: String::new(),
        };
    };
    let mut text = String::new();
    let mut index: usize = 0;
    while index < retained {
        text.push(characters[index]);
        index += 1;
    }
    let mut null_token = false;
    if quoted == false && escaped == false && retained == 4 {
        null_token = (characters[0] == 'N' || characters[0] == 'n')
            && (characters[1] == 'U' || characters[1] == 'u')
            && (characters[2] == 'L' || characters[2] == 'l')
            && (characters[3] == 'L' || characters[3] == 'l');
    };
    if null_token {
        return ArrayTextToken {
            next: position,
            kind: 5,
            text: text,
        };
    };
    ArrayTextToken {
        next: position,
        kind: 4,
        text: text,
    }
}

fn array_text_failure(
    dimensions: Vec<ArrayDimension>,
    input: Vec<ArrayTextEvent>,
    error: SqlError,
) -> ArrayTextPlan {
    let mut events = input;
    events.push(ArrayTextEvent::Error(error));
    ArrayTextPlan::Value(ArrayTextPayload {
        state: 1,
        dimensions: dimensions,
        events: events,
    })
}

fn array_text_ok(dimensions: Vec<ArrayDimension>, events: Vec<ArrayTextEvent>) -> ArrayTextPlan {
    ArrayTextPlan::Value(ArrayTextPayload {
        state: 1,
        dimensions: dimensions,
        events: events,
    })
}

fn array_text_malformed(
    dimensions: Vec<ArrayDimension>,
    events: Vec<ArrayTextEvent>,
    raw: &str,
) -> ArrayTextPlan {
    array_text_failure(
        dimensions,
        events,
        sql_error_with_text(ARRAY_TEXT_INVALID, "malformed array literal: \"", raw, "\""),
    )
}

pub fn parse_array_text(input: TextValue, delimiter: char, nulls: i32) -> ArrayTextPlan {
    let mut unresolved_flavor: i32 = 0;
    if let TextValue::Unknown = input { unresolved_flavor = 1; };
    if let TextValue::NonNull = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let TextValue::Unimplemented = input { unresolved_flavor = 2; };
    let mut condition_flavor_1515_4: i32 = unresolved_flavor; if let TextValue::Unknown = input { if condition_flavor_1515_4 < 1 { condition_flavor_1515_4 = 1; }; }; if let TextValue::Unimplemented = input { condition_flavor_1515_4 = 2; }; if (input == TextValue::Unknown || input == TextValue::Unimplemented) || input == TextValue::NonNull {
        return array_text_plan_unresolved(condition_flavor_1515_4);
    };
    if let TextValue::Null = input {
        return ArrayTextPlan::Null;
    };
    let mut dimensions: Vec<ArrayDimension> = Vec::new();
    let mut events: Vec<ArrayTextEvent> = Vec::new();
    if let TextValue::Error(error) = input {
        return array_text_failure(dimensions, events, error);
    };
    if let TextValue::Value(value) = input {
        let characters: Vec<char> = value.chars().collect();
        let source = ArrayTextSource {
            characters: characters,
        };
        let mut index: usize = 0;
        let mut levels: Vec<ArrayDimension> = Vec::new();
        while index < 6 {
            dimensions.push(ArrayDimension {
                lower: 1,
                length: -1,
            });
            levels.push(ArrayDimension {
                lower: 1,
                length: 0,
            });
            index += 1;
        }
        let mut position = array_text_skip_space(&source, 0);
        let mut rank: usize = 0;
        while position < source.characters.len() && source.characters[position] == '[' {
            if rank >= 6 {
                return array_text_failure(dimensions, events, make_sql_error_message(SQL_ERROR_PROGRAM_LIMIT, "number of array dimensions exceeds the maximum allowed (6)"));
            };
            let first = array_text_read_bound(&source, position + 1);
            if first.overflow {
                return array_text_failure(dimensions, events, make_sql_error_message(SQL_ERROR_PROGRAM_LIMIT, "array bound is out of integer range"));
            };
            if first.found == false {
                return array_text_malformed(dimensions, events, value.as_str());
            };
            position = first.next;
            let mut lower: i64 = 1i64;
            let mut upper = first.value;
            if position < source.characters.len() && source.characters[position] == ':' {
                lower = first.value;
                let last = array_text_read_bound(&source, position + 1);
                if last.overflow {
                    return array_text_failure(dimensions, events, make_sql_error_message(SQL_ERROR_PROGRAM_LIMIT, "array bound is out of integer range"));
                };
                if last.found == false {
                    return array_text_malformed(dimensions, events, value.as_str());
                };
                upper = last.value;
                position = last.next;
            };
            if position >= source.characters.len() || source.characters[position] != ']' {
                return array_text_malformed(dimensions, events, value.as_str());
            };
            if upper < lower {
                return array_text_failure(dimensions, events, make_sql_error_message(SQL_ERROR_ARRAY_SUBSCRIPT, "upper bound cannot be less than lower bound"));
            };
            let length = upper - lower + 1i64;
            if upper == 2147483647i64 {
                return array_text_failure(dimensions, events, make_sql_error_message(SQL_ERROR_PROGRAM_LIMIT, "array upper bound is too large: 2147483647"));
            };
            if length > 2147483647i64 {
                return array_text_failure(dimensions, events, make_sql_error_message(SQL_ERROR_PROGRAM_LIMIT, "array size exceeds the maximum allowed (134217727)"));
            };
            dimensions[rank] = ArrayDimension {
                lower: lower as i32,
                length: length as i32,
            };
            rank += 1;
            position = array_text_skip_space(&source, position + 1);
        }
        let mut frozen = rank > 0;
        if frozen {
            if position >= source.characters.len() || source.characters[position] != '=' {
                return array_text_malformed(dimensions, events, value.as_str());
            };
            position = array_text_skip_space(&source, position + 1);
        };
        if position >= source.characters.len() || source.characters[position] != '{' {
            return array_text_malformed(dimensions, events, value.as_str());
        };
        let mut nesting: usize = 0;
        let mut count: usize = 0;
        let mut expect_delimiter = false;
        let mut completed = false;
        while completed == false {
            let token = array_text_read_token(&source, position, delimiter);
            position = token.next;
            let kind = token.kind;
            if kind == 0 {
                return array_text_malformed(dimensions, events, value.as_str());
            };
            if kind == 1 {
                if expect_delimiter {
                    return array_text_malformed(dimensions, events, value.as_str());
                };
                if nesting >= 6 {
                    return array_text_failure(dimensions, events, make_sql_error_message(SQL_ERROR_PROGRAM_LIMIT, "number of array dimensions exceeds the maximum allowed (6)"));
                };
                levels[nesting] = ArrayDimension {
                    lower: 1,
                    length: 0,
                };
                nesting += 1;
                if nesting > rank {
                    if frozen {
                        return array_text_malformed(dimensions, events, value.as_str());
                    };
                    rank = nesting;
                };
            };
            if kind == 2 {
                let level = levels[nesting - 1];
                if level.length > 0 && expect_delimiter == false {
                    return array_text_malformed(dimensions, events, value.as_str());
                };
                nesting = nesting - 1;
                if nesting > 0 {
                    let outer = levels[nesting - 1];
                    levels[nesting - 1] = ArrayDimension {
                        lower: 1,
                        length: outer.length + 1,
                    };
                };
                let dimension = dimensions[nesting];
                if dimension.length < 0 {
                    dimensions[nesting] = ArrayDimension {
                        lower: dimension.lower,
                        length: level.length,
                    };
                } else if dimension.length != level.length {
                    return array_text_malformed(dimensions, events, value.as_str());
                };
                expect_delimiter = true;
                completed = nesting == 0;
            };
            if kind == 3 {
                if expect_delimiter == false {
                    return array_text_malformed(dimensions, events, value.as_str());
                };
                expect_delimiter = false;
            };
            let mut element = false;
            if kind == 4 {
                let text = token.text.clone();
                if expect_delimiter {
                    return array_text_malformed(dimensions, events, value.as_str());
                };
                events.push(ArrayTextEvent::Text(text));
                element = true;
            };
            if kind == 5 {
                let text = token.text;
                if expect_delimiter {
                    return array_text_malformed(dimensions, events, value.as_str());
                };
                if nulls == 1 {
                    events.push(ArrayTextEvent::Null);
                } else if nulls == 0 {
                    events.push(ArrayTextEvent::Text(text));
                } else {
                    events.push(ArrayTextEvent::Unknown);
                    return array_text_ok(dimensions, events);
                };
                element = true;
            };
            if element {
                count += 1;
                frozen = true;
                if nesting != rank {
                    return array_text_malformed(dimensions, events, value.as_str());
                };
                let level = levels[nesting - 1];
                levels[nesting - 1] = ArrayDimension {
                    lower: 1,
                    length: level.length + 1,
                };
                expect_delimiter = true;
            };
        }
        position = array_text_skip_space(&source, position);
        if position != source.characters.len() {
            return array_text_malformed(dimensions, events, value.as_str());
        };
        let mut result_dimensions: Vec<ArrayDimension> = Vec::new();
        if count > 0 {
            index = 0;
            while index < rank {
                result_dimensions.push(dimensions[index]);
                index += 1;
            }
        };
        return array_text_ok(result_dimensions, events);
    };
    array_text_plan_unresolved(unresolved_flavor)
}

pub(crate) fn array_text_event_count(input: &ArrayTextPayload) -> Int4Value {
    Int4Value::Value(input.events.len() as i32)
}

#[doc(hidden)]
pub fn array_text_event_at(input: &ArrayTextPayload, index: Int4Value) -> TextValue {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = index { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = index { unresolved_flavor = 2; };
    if let Int4Value::Error(error) = index {
        return TextValue::Error(error);
    };
    if let Int4Value::Value(position) = index {
        if position < 0 {
            return text_unresolved(unresolved_flavor);
        };
        let offset = usize::try_from(position).unwrap_or(0);
        if offset >= input.events.len() {
            return text_unresolved(unresolved_flavor);
        };
        let event = input.events[offset].clone();
        if let ArrayTextEvent::Text(text) = event {
            return TextValue::Value(text);
        };
        if let ArrayTextEvent::Null = event {
            return TextValue::Null;
        };
        if let ArrayTextEvent::Error(error) = event {
            return TextValue::Error(error);
        };
        if let ArrayTextEvent::Unknown = event {
            return text_unresolved(resolution_context(unresolved_flavor));
        };
    };
    text_unresolved(unresolved_flavor)
}

pub fn finish_array_text(plan: ArrayTextPlan, converted: ArrayArguments) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayTextPlan::Unknown = plan { unresolved_flavor = 1; };
    if let ArrayArguments::Unknown = converted { unresolved_flavor = 1; };
    if let ArrayTextPlan::Unimplemented = plan { unresolved_flavor = 2; };
    if let ArrayArguments::Unimplemented = converted { unresolved_flavor = 2; };
    if let ArrayArguments::Error(error) = converted {
        return ArrayValue::Error(error);
    };
    if let ArrayTextPlan::Null = plan {
        return ArrayValue::Null;
    };
    // The text after an unresolved element is read only once that element has read.
    if let ArrayArguments::Unknown = converted {
        return array_unresolved(unresolved_flavor);
    };
    if let ArrayArguments::Unimplemented = converted {
        return array_unresolved(unresolved_flavor);
    };
    if let ArrayTextPlan::Value(payload) = plan {
        let mut index: usize = 0;
        while index < payload.events.len() {
            let event = payload.events[index].clone();
            if let ArrayTextEvent::Error(error) = event {
                return ArrayValue::Error(error);
            };
            // The dimensions of a text whose reading array_nulls decides are not told either.
            if let ArrayTextEvent::Unknown = event {
                return array_unresolved(1);
            };
            index += 1;
        }
        if let ArrayArguments::Value(value) = converted {
            index = 0;
            while index < value.elements.len() {
                let element = value.elements[index].clone();
                let mut condition_flavor_1774_16: i32 = unresolved_flavor; if let ArrayElement::Unknown = element { if condition_flavor_1774_16 < 1 { condition_flavor_1774_16 = 1; }; }; if let ArrayElement::Unknown = element {
                    if value.element_type != "pg_catalog.name" {
                        return array_unresolved(condition_flavor_1774_16);
                    };
                }; let mut condition_flavor_1778_19: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = element { condition_flavor_1778_19 = 2; }; if let ArrayElement::Unimplemented = element {
                    if value.element_type != "pg_catalog.name" {
                        return array_unresolved(condition_flavor_1778_19);
                    };
                };
                index += 1;
            }
            return make_array_value(ArrayPayload {
                null_bitmap: value.null_bitmap,
                element_type: value.element_type,
                element_kind: value.element_kind,
                dimensions: payload.dimensions,
                elements: value.elements,
            });
        };
    };
    array_unresolved(unresolved_flavor)
}

pub fn prepare_array_text(input: TextValue, box_delimiter: bool, nulls: i32) -> ArrayTextPayload {
    let mut delimiter = ',';
    if box_delimiter {
        delimiter = ';';
    };
    prepare_delimited_array_text(input, delimiter, nulls)
}

pub fn prepare_delimited_array_text(input: TextValue, delimiter: char, nulls: i32) -> ArrayTextPayload {
    let plan = parse_array_text(input, delimiter, nulls);
    if let ArrayTextPlan::Value(payload) = plan {
        return payload;
    };
    // An unresolved plan keeps whether database state (-3) or an implementation gap (-1) stopped it.
    let mut state: i32 = -1;
    if let ArrayTextPlan::Unknown = plan {
        state = -3;
    };
    if let ArrayTextPlan::Null = plan {
        state = 0;
    };
    let dimensions: Vec<ArrayDimension> = Vec::new();
    let events: Vec<ArrayTextEvent> = Vec::new();
    ArrayTextPayload {
        state: state,
        dimensions: dimensions,
        events: events,
    }
}

#[doc(hidden)]
pub fn array_text_has_event(input: &ArrayTextPayload, index: Int4Value) -> bool {
    if input.state != 1 {
        return false;
    };
    if let Int4Value::Value(position) = index {
        return position >= 0 && ((position as i64) < ((input.events.len() as i32) as i64));
    };
    false
}

pub fn array_text_event_needs_input(input: &ArrayTextPayload, index: Int4Value) -> bool {
    if let Int4Value::Value(position) = index {
        if position >= 0 && (position as i64) < ((input.events.len() as i32) as i64) {
            let event = input.events[usize::try_from(position).unwrap_or(0)].clone();
            if let ArrayTextEvent::Error(_) = event {
                return false;
            };
            return true;
        };
    };
    false
}

pub fn array_text_next_index(input: Int4Value) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Value(value) = input {
        if value < 2147483647 {
            return Int4Value::Value(value + 1);
        };
    };
    int4_unresolved(unresolved_flavor)
}

pub fn finish_prepared_array_text(
    input: ArrayTextPayload,
    converted: ArrayArguments,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayArguments::Unknown = converted { unresolved_flavor = 1; };
    if let ArrayArguments::Unimplemented = converted { unresolved_flavor = 2; };
    if input.state == 0 {
        return ArrayValue::Null;
    };
    if input.state != 1 {
        return array_unresolved(array_output_flavor(input.state, unresolved_flavor));
    };
    finish_array_text(ArrayTextPlan::Value(input), converted)
}

#[derive(Clone, Copy)]
pub struct ArraySubscriptBound {
    pub provided: bool,
    pub state: i32,
    pub value: i32,
}

#[derive(Clone)]
pub struct ArraySubscriptPayload {
    pub upper: Vec<ArraySubscriptBound>,
    pub lower: Vec<ArraySubscriptBound>,
}

#[derive(Clone)]
pub enum ArraySubscripts {
    Error(SqlError),
    Value(ArraySubscriptPayload),
}

pub fn make_array_subscripts() -> ArraySubscripts {
    let upper: Vec<ArraySubscriptBound> = Vec::new();
    let lower: Vec<ArraySubscriptBound> = Vec::new();
    ArraySubscripts::Value(ArraySubscriptPayload {
        upper: upper,
        lower: lower,
    })
}

pub fn append_array_subscript(
    input: ArraySubscripts,
    index: Int4Value,
    is_lower: bool,
    provided: bool,
) -> ArraySubscripts {
    if let ArraySubscripts::Error(_) = input {
        return input;
    };
    if let Int4Value::Error(error) = index {
        return ArraySubscripts::Error(error);
    };
    if let ArraySubscripts::Value(payload) = input {
        let mut state = -1;
        let mut value: i32 = 0;
        if let Int4Value::Unimplemented = index {
            state = -2;
        };
        if let Int4Value::Null = index {
            state = 0;
        };
        if let Int4Value::Value(number) = index {
            state = 1;
            value = number;
        };
        let bound = ArraySubscriptBound {
            provided: provided,
            state: state,
            value: value,
        };
        let mut upper = payload.upper;
        let mut lower = payload.lower;
        if is_lower {
            lower.push(bound);
        } else {
            upper.push(bound);
        };
        return ArraySubscripts::Value(ArraySubscriptPayload {
            upper: upper,
            lower: lower,
        });
    };
    input
}

pub fn array_subscript_continues(input: ArrayValue) -> bool {
    if let ArrayValue::Value(_) = input {
        return true;
    };
    false
}

pub fn array_subscript_initial(input: ArrayValue) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let ArrayValue::Null = input {
        return ArrayElement::Null;
    };
    array_element_unresolved(unresolved_flavor)
}

fn array_subscript_state(input: &ArraySubscriptPayload) -> i32 {
    let mut state: i32 = 1;
    let mut position: usize = 0;
    while position < input.upper.len() + input.lower.len() {
        let mut bound = ArraySubscriptBound {
            provided: false,
            state: 1,
            value: 0,
        };
        if position < input.upper.len() {
            bound = input.upper[position];
        } else {
            bound = input.lower[position - input.upper.len()];
        };
        if bound.provided {
            if bound.state == -2 {
                state = -2;
            };
            if bound.state == -1 && state != -2 {
                state = -1;
            };
            if bound.state == 0 && state > 0 {
                state = 0;
            };
        };
        position += 1;
    }
    state
}

pub fn array_fetch_subscript(input: ArrayValue, indices: ArraySubscripts) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Error(error) = input {
        return ArrayElement::Error(error);
    };
    if let ArrayValue::Null = input {
        return ArrayElement::Null;
    };
    let mut condition_flavor_1997_4: i32 = unresolved_flavor; if let ArrayValue::Unknown = input { if condition_flavor_1997_4 < 1 { condition_flavor_1997_4 = 1; }; }; if let ArrayValue::Unknown = input {
        return array_element_unresolved(condition_flavor_1997_4);
    }; let mut condition_flavor_1999_7: i32 = unresolved_flavor; if let ArrayValue::Unimplemented = input { condition_flavor_1999_7 = 2; }; if let ArrayValue::Unimplemented = input {
        return array_element_unresolved(condition_flavor_1999_7);
    };
    if let ArraySubscripts::Error(error) = indices {
        return ArrayElement::Error(error);
    };
    if let ArraySubscripts::Value(bounds) = indices {
        let state = array_subscript_state(&bounds);
        if state < 0 {
            let mut bound_flavor: i32 = 1;
            if state == -2 { bound_flavor = 2; };
            return array_element_unresolved(bound_flavor);
        };
        if state == 0 {
            return ArrayElement::Null;
        };
        if let ArrayValue::Value(payload) = input {
            if bounds.upper.len() != payload.dimensions.len()
                || bounds.upper.len() == 0
                || bounds.lower.len() != 0
            {
                return ArrayElement::Null;
            };
            let mut offset: i64 = 0i64;
            let mut depth: usize = 0;
            while depth < payload.dimensions.len() {
                let dimension = payload.dimensions[depth];
                let index = bounds.upper[depth];
                if index.provided == false {
                    return array_element_unresolved(unresolved_flavor);
                };
                if (dimension.lower as i64) + (dimension.length as i64) > 2147483647i64 {
                    return ArrayElement::Null;
                };
                let relative = (index.value as i64) - (dimension.lower as i64);
                if relative < 0i64 || relative >= dimension.length as i64 {
                    return ArrayElement::Null;
                };
                offset = offset * (dimension.length as i64) + relative;
                depth += 1;
            }
            let position = usize::try_from(offset as i32).unwrap_or(payload.elements.len());
            if position < payload.elements.len() {
                return payload.elements[position].clone();
            };
        };
    };
    array_element_unresolved(unresolved_flavor)
}

#[derive(Clone, Copy)]
struct ArraySliceAxis {
    start: i32,
    length: i32,
    position: i32,
}

fn array_empty_like(input: &ArrayPayload) -> ArrayValue {
    let identity = input.element_type.as_str();
    let dimensions: Vec<ArrayDimension> = Vec::new();
    let elements: Vec<ArrayElement> = Vec::new();
    make_array_value(ArrayPayload {
        null_bitmap: BoolValue::Value(false),
        element_type: identity.to_owned(),
        element_kind: input.element_kind,
        dimensions: dimensions,
        elements: elements,
    })
}

pub fn array_slice_subscript(input: ArrayValue, indices: ArraySubscripts) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayValue::Error(_) = input {
        return input;
    };
    if let ArrayValue::Null = input {
        return input;
    };
    if let ArrayValue::Unknown = input {
        return input;
    }; if let ArrayValue::Unimplemented = input {
        return input;
    };
    if let ArraySubscripts::Error(error) = indices {
        return ArrayValue::Error(error);
    };
    if let ArraySubscripts::Value(bounds) = indices {
        let state = array_subscript_state(&bounds);
        if state < 0 {
            let mut bound_flavor: i32 = 1;
            if state == -2 { bound_flavor = 2; };
            return array_unresolved(bound_flavor);
        };
        if state == 0 {
            return ArrayValue::Null;
        };
        if let ArrayValue::Value(payload) = input {
            if bounds.upper.len() != bounds.lower.len() || bounds.upper.len() == 0 {
                return array_unresolved(unresolved_flavor);
            };
            if bounds.upper.len() > payload.dimensions.len() || payload.dimensions.len() == 0 {
                return array_empty_like(&payload);
            };
            let mut axes: Vec<ArraySliceAxis> = Vec::new();
            let mut dimensions: Vec<ArrayDimension> = Vec::new();
            let mut depth: usize = 0;
            let mut count: i32 = 1;
            while depth < payload.dimensions.len() {
                let dimension = payload.dimensions[depth];
                let mut low = dimension.lower as i64;
                let mut high = low + (dimension.length as i64) - 1i64;
                if depth < bounds.upper.len() {
                    let first = bounds.lower[depth];
                    let last = bounds.upper[depth];
                    if first.provided && (first.value as i64) > low {
                        low = first.value as i64;
                    };
                    if last.provided
                        && (dimension.lower as i64) + (dimension.length as i64) <= 2147483647i64
                        && (last.value as i64) < high
                    {
                        high = last.value as i64;
                    };
                };
                if low > high {
                    return array_empty_like(&payload);
                };
                let length = (high - low + 1i64) as i32;
                let start = (low - (dimension.lower as i64)) as i32;
                axes.push(ArraySliceAxis {
                    start: start,
                    length: length,
                    position: 0,
                });
                dimensions.push(ArrayDimension {
                    lower: 1,
                    length: length,
                });
                count = count * length;
                depth += 1;
            }
            let mut elements: Vec<ArrayElement> = Vec::new();
            let mut position: i32 = 0;
            while position < count {
                let mut offset: i64 = 0i64;
                depth = 0;
                while depth < axes.len() {
                    let axis = axes[depth];
                    offset = offset * (payload.dimensions[depth].length as i64)
                        + ((axis.start + axis.position) as i64);
                    depth += 1;
                }
                let index = usize::try_from(offset as i32).unwrap_or(payload.elements.len());
                if index >= payload.elements.len() {
                    return array_unresolved(unresolved_flavor);
                };
                elements.push(payload.elements[index].clone());
                position = position + 1;
                depth = axes.len();
                while depth > 0 {
                    depth = depth - 1;
                    let axis = axes[depth];
                    let next = axis.position + 1;
                    if next < axis.length {
                        axes[depth] = ArraySliceAxis {
                            start: axis.start,
                            length: axis.length,
                            position: next,
                        };
                        break;
                    };
                    axes[depth] = ArraySliceAxis {
                        start: axis.start,
                        length: axis.length,
                        position: 0,
                    };
                }
            }
            return make_array_value(ArrayPayload {
                null_bitmap: payload.null_bitmap,
                element_type: payload.element_type,
                element_kind: payload.element_kind,
                dimensions: dimensions,
                elements: elements,
            });
        };
    };
    array_unresolved(unresolved_flavor)
}

const ARRAY_COMPARISON_UNDEFINED: u32 = 6822435;
const ARRAY_COMPARISON_TYPE_MISMATCH: u32 = 6822148;

#[derive(Clone)]
pub struct ArrayComparisonPayload {
    pub left: Vec<ArrayElement>,
    pub right: Vec<ArrayElement>,
    pub limit: usize,
    pub state: i32,
    pub error: OptionalSqlError,
    pub tail: i32,
    pub value: i32,
    // For an unresolved payload: 1 when only database state stopped it, 2 otherwise.
    pub flavor: i32,
}

#[derive(Clone)]
pub enum ArrayComparisonPlan {
    Value(ArrayComparisonPayload),
}

pub(crate) fn array_comparison_unresolved(flavor: i32, value: i32) -> ArrayComparisonPayload {
    let left: Vec<ArrayElement> = Vec::new();
    let right: Vec<ArrayElement> = Vec::new();
    ArrayComparisonPayload {
        left: left,
        right: right,
        limit: 0,
        state: -1,
        error: OptionalSqlError::None,
        tail: 0,
        value: value,
        flavor: flavor,
    }
}

#[doc(hidden)]
pub fn array_comparison_flavor(input: &ArrayComparisonPayload, flavor: i32) -> i32 {
    if flavor == 2 || input.flavor == 2 {
        return 2;
    };
    if input.flavor == 1 {
        return 1;
    };
    flavor
}

fn array_comparison_state(state: i32, value: i32) -> ArrayComparisonPayload {
    let left: Vec<ArrayElement> = Vec::new();
    let right: Vec<ArrayElement> = Vec::new();
    ArrayComparisonPayload {
        left: left,
        right: right,
        limit: 0,
        state: state,
        error: OptionalSqlError::None,
        tail: 0,
        value: value,
        flavor: 2,
    }
}

fn array_comparison_error(error: SqlError, value: i32) -> ArrayComparisonPayload {
    let left: Vec<ArrayElement> = Vec::new();
    let right: Vec<ArrayElement> = Vec::new();
    ArrayComparisonPayload {
        left: left,
        right: right,
        limit: 0,
        state: -2,
        error: OptionalSqlError::Error(error),
        tail: 0,
        value: value,
        flavor: 2,
    }
}

fn array_shape_order(left: &ArrayPayload, right: &ArrayPayload) -> i32 {
    if left.elements.len() < right.elements.len() {
        return -1;
    };
    if left.elements.len() > right.elements.len() {
        return 1;
    };
    if left.dimensions.len() < right.dimensions.len() {
        return -1;
    };
    if left.dimensions.len() > right.dimensions.len() {
        return 1;
    };
    let mut position: usize = 0;
    while position < left.dimensions.len() {
        if left.dimensions[position].length < right.dimensions[position].length {
            return -1;
        };
        if left.dimensions[position].length > right.dimensions[position].length {
            return 1;
        };
        position += 1;
    }
    position = 0;
    while position < left.dimensions.len() {
        if left.dimensions[position].lower < right.dimensions[position].lower {
            return -1;
        };
        if left.dimensions[position].lower > right.dimensions[position].lower {
            return 1;
        };
        position += 1;
    }
    0
}

pub fn prepare_array_comparison(
    left: ArrayValue,
    right: ArrayValue,
    equality: bool,
    available: bool,
) -> ArrayComparisonPayload {
    if let ArrayValue::Error(error) = left {
        return array_comparison_error(error, 0);
    };
    if let ArrayValue::Error(error) = right {
        return array_comparison_error(error, 0);
    };
    let mut deferred_flavor: i32 = 0;
    if let ArrayValue::Unknown = left { deferred_flavor = 1; };
    if let ArrayValue::Unknown = right { deferred_flavor = 1; };
    if let ArrayValue::Unimplemented = left { deferred_flavor = 2; };
    if let ArrayValue::Unimplemented = right { deferred_flavor = 2; };
    if deferred_flavor > 0 {
        return array_comparison_unresolved(deferred_flavor, 0);
    };
    if let ArrayValue::Null = left {
        return array_comparison_state(0, 0);
    };
    if let ArrayValue::Null = right {
        return array_comparison_state(0, 0);
    };
    if let ArrayValue::Value(a) = left {
        if let ArrayValue::Value(b) = right {
            if a.element_type != b.element_type || a.element_kind != b.element_kind {
                return array_comparison_error(
                    make_sql_error_message(
                        ARRAY_COMPARISON_TYPE_MISMATCH,
                        "cannot compare arrays of different element types",
                    ),
                    0,
                );
            };
            let tail = array_shape_order(&a, &b);
            if equality && tail != 0 {
                return array_comparison_state(2, 1);
            };
            if available == false {
                let formatted = sql_error_format_type(a.element_type.as_str());
                if equality {
                    return array_comparison_error(
                        sql_error_with_text(
                            ARRAY_COMPARISON_UNDEFINED,
                            "could not identify an equality operator for type ",
                            formatted.as_str(),
                            "",
                        ),
                        0,
                    );
                };
                return array_comparison_error(
                    sql_error_with_text(
                        ARRAY_COMPARISON_UNDEFINED,
                        "could not identify a comparison function for type ",
                        formatted.as_str(),
                        "",
                    ),
                    0,
                );
            };
            let mut limit = a.elements.len();
            if b.elements.len() < limit {
                limit = b.elements.len();
            };
            return ArrayComparisonPayload {
                left: a.elements,
                right: b.elements,
                limit: limit,
                state: 1,
                error: OptionalSqlError::None,
                tail: tail,
                value: 0,
                flavor: 2,
            };
        };
    };
    array_comparison_state(-1, 0)
}

#[doc(hidden)]
pub fn array_comparison_initial(input: &ArrayComparisonPayload) -> Int4Value {
    let unresolved_flavor: i32 = 0;
    if input.state == -2 {
        let pending_error = input.error.clone();
        if let OptionalSqlError::Error(error) = pending_error {
            return Int4Value::Error(error);
        };
        return int4_unresolved(array_comparison_flavor(input, unresolved_flavor));
    };
    if input.state == -1 {
        return int4_unresolved(array_comparison_flavor(input, unresolved_flavor));
    };
    if input.state == 0 {
        return Int4Value::Null;
    };
    Int4Value::Value(input.value)
}

#[doc(hidden)]
pub fn array_comparison_continues(
    input: &ArrayComparisonPayload,
    index: Int4Value,
    result: Int4Value,
) -> bool {
    if let Int4Value::Value(comparison) = result {
        if let Int4Value::Value(offset) = index {
            return input.state == 1
                && comparison == 0
                && offset >= 0
                && (offset as i64) < ((input.limit as i32) as i64);
        };
    };
    false
}

#[doc(hidden)]
pub fn array_comparison_element_at(
    input: &ArrayComparisonPayload,
    index: Int4Value,
    right: bool,
) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = index { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = index { unresolved_flavor = 2; };
    if let Int4Value::Value(offset) = index {
        let position = usize::try_from(offset).unwrap_or(input.limit);
        if offset >= 0 && position < input.limit {
            if right {
                return input.right[position].clone();
            };
            return input.left[position].clone();
        };
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_comparison_pair(left: ArrayElement, right: ArrayElement, equality: bool) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = left { unresolved_flavor = 1; };
    if let ArrayElement::Unknown = right { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = left { unresolved_flavor = 2; };
    if let ArrayElement::Unimplemented = right { unresolved_flavor = 2; };
    if let ArrayElement::Error(error) = left {
        return Int4Value::Error(error);
    };
    if let ArrayElement::Error(error) = right {
        return Int4Value::Error(error);
    };
    let mut condition_flavor_2380_4: i32 = unresolved_flavor; if let ArrayElement::Unknown = left { if condition_flavor_2380_4 < 1 { condition_flavor_2380_4 = 1; }; }; if let ArrayElement::Unknown = left {
        return int4_unresolved(condition_flavor_2380_4);
    }; let mut condition_flavor_2382_7: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = left { condition_flavor_2382_7 = 2; }; if let ArrayElement::Unimplemented = left {
        return int4_unresolved(condition_flavor_2382_7);
    };
    let mut condition_flavor_2385_4: i32 = unresolved_flavor; if let ArrayElement::Unknown = right { if condition_flavor_2385_4 < 1 { condition_flavor_2385_4 = 1; }; }; if let ArrayElement::Unknown = right {
        return int4_unresolved(condition_flavor_2385_4);
    }; let mut condition_flavor_2387_7: i32 = unresolved_flavor; if let ArrayElement::Unimplemented = right { condition_flavor_2387_7 = 2; }; if let ArrayElement::Unimplemented = right {
        return int4_unresolved(condition_flavor_2387_7);
    };
    let mut left_null = false;
    let mut right_null = false;
    if let ArrayElement::Null = left {
        left_null = true;
    };
    if let ArrayElement::Null = right {
        right_null = true;
    };
    if left_null && right_null {
        return Int4Value::Value(0);
    };
    if left_null {
        return Int4Value::Value(1);
    };
    if right_null {
        if equality {
            return Int4Value::Value(1);
        };
        return Int4Value::Value(-1);
    };
    Int4Value::Null
}

pub fn array_pair_requires_scalar(input: Int4Value) -> bool {
    if let Int4Value::Null = input {
        return true;
    };
    false
}

pub fn array_equality_step(input: BoolValue) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let BoolValue::Unknown = input { unresolved_flavor = 1; };
    if let BoolValue::Unimplemented = input { unresolved_flavor = 2; };
    if let BoolValue::Error(error) = input {
        return Int4Value::Error(error);
    };
    let mut condition_flavor_2427_4: i32 = unresolved_flavor; if let BoolValue::Unknown = input { if condition_flavor_2427_4 < 1 { condition_flavor_2427_4 = 1; }; }; if let BoolValue::Unimplemented = input { condition_flavor_2427_4 = 2; }; if input == BoolValue::Unknown || input == BoolValue::Unimplemented {
        return int4_unresolved(condition_flavor_2427_4);
    };
    if let BoolValue::Value(value) = input {
        if value {
            return Int4Value::Value(0);
        };
    };
    Int4Value::Value(1)
}

pub fn array_order_step(input: Int4Value) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Value(value) = input {
        if value < 0 {
            return Int4Value::Value(-1);
        };
        if value > 0 {
            return Int4Value::Value(1);
        };
        return Int4Value::Value(0);
    };
    if let Int4Value::Null = input {
        return int4_unresolved(unresolved_flavor);
    };
    input
}

// Equal elements order as equal; otherwise the order waits on whatever deferred the comparator,
// whose flavor the caller passes.
pub fn array_order_from_equality(input: BoolValue, deferred_flavor: i32) -> Int4Value {
    let mut unresolved_flavor: i32 = deferred_flavor;
    if let BoolValue::Unknown = input { if unresolved_flavor < 1 { unresolved_flavor = 1; }; };
    if let BoolValue::Unimplemented = input { unresolved_flavor = 2; };
    if let BoolValue::Error(error) = input {
        return Int4Value::Error(error);
    };
    if let BoolValue::Value(value) = input {
        if value {
            return Int4Value::Value(0);
        };
    };
    int4_unresolved(unresolved_flavor)
}

#[doc(hidden)]
pub fn finish_array_comparison(
    input: &ArrayComparisonPayload,
    result: Int4Value,
) -> Int4Value {
    if input.state == 1 {
        if let Int4Value::Value(value) = result {
            if value == 0 {
                return Int4Value::Value(input.tail);
            };
        };
    };
    result
}

pub fn prepare_array_membership(
    left: ArrayValue,
    right: ArrayValue,
    reverse: bool,
    available: bool,
) -> ArrayComparisonPayload {
    let payload = prepare_array_comparison(left, right, false, available);
    if payload.state == 1 && reverse {
        return ArrayComparisonPayload {
            left: payload.right,
            right: payload.left,
            limit: payload.limit,
            state: payload.state,
            error: payload.error,
            tail: payload.tail,
            value: payload.value,
            flavor: payload.flavor,
        };
    };
    payload
}

pub fn array_membership_initial(input: &ArrayComparisonPayload, all: bool) -> BoolValue {
    let unresolved_flavor: i32 = 0;
    if input.state == -2 {
        let pending_error = input.error.clone();
        if let OptionalSqlError::Error(error) = pending_error {
            return BoolValue::Error(error);
        };
        return bool_unresolved(array_comparison_flavor(input, unresolved_flavor));
    };
    if input.state == -1 {
        return bool_unresolved(array_comparison_flavor(input, unresolved_flavor));
    };
    if input.state == 0 {
        return BoolValue::Null;
    };
    BoolValue::Value(all)
}

pub fn array_membership_continues(
    input: &ArrayComparisonPayload,
    index: Int4Value,
    result: BoolValue,
    all: bool,
) -> bool {
    if input.state != 1 {
        return false;
    };
    let outcome = check_from_bool(result);
    if all && and_stops(outcome.clone()) {
        return false;
    };
    if all == false && or_stops(outcome) {
        return false;
    };
    if let Int4Value::Value(offset) = index {
        return offset >= 0 && (offset as i64) < ((input.left.len() as i32) as i64);
    };
    false
}

pub fn array_membership_element_at(
    input: &ArrayComparisonPayload,
    index: Int4Value,
    right: bool,
) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = index { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = index { unresolved_flavor = 2; };
    if let Int4Value::Value(offset) = index {
        if right {
            let position = usize::try_from(offset).unwrap_or(input.right.len());
            if offset >= 0 && position < input.right.len() {
                return input.right[position].clone();
            };
        } else {
            let position = usize::try_from(offset).unwrap_or(input.left.len());
            if offset >= 0 && position < input.left.len() {
                return input.left[position].clone();
            };
        };
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_membership_match_initial(
    input: &ArrayComparisonPayload,
    index: Int4Value,
) -> BoolValue {
    let source = array_membership_element_at(input, index, false);
    if let ArrayElement::Error(error) = source {
        return BoolValue::Error(error);
    };
    BoolValue::Value(false)
}

pub fn array_membership_scan_continues(
    input: &ArrayComparisonPayload,
    source_index: Int4Value,
    index: Int4Value,
    matched: BoolValue,
) -> bool {
    if or_stops(check_from_bool(matched)) {
        return false;
    };
    let source = array_membership_element_at(input, source_index, false);
    if let ArrayElement::Null = source {
        return false;
    };
    if let Int4Value::Value(offset) = index {
        return offset >= 0 && (offset as i64) < ((input.right.len() as i32) as i64);
    };
    false
}

pub fn array_membership_pair(left: ArrayElement, right: ArrayElement) -> Int4Value {
    if let ArrayElement::Null = left {
        return Int4Value::Value(1);
    };
    if let ArrayElement::Null = right {
        return Int4Value::Value(1);
    };
    array_comparison_pair(left, right, true)
}

pub fn array_membership_match_step(matched: BoolValue, comparison: Int4Value) -> BoolValue {
    let mut value = BoolValue::Unknown;
    if let Int4Value::Unimplemented = comparison {
        value = BoolValue::Unimplemented;
    };
    if let Int4Value::Value(result) = comparison {
        value = BoolValue::Value(result == 0);
    };
    if let Int4Value::Error(error) = comparison {
        value = BoolValue::Error(error);
    };
    bool_from_check(or_finish(check_from_bool(matched), check_from_bool(value)))
}

pub fn array_membership_finish_step(result: BoolValue, matched: BoolValue, all: bool) -> BoolValue {
    if all {
        return bool_from_check(and_finish(
            check_from_bool(result),
            check_from_bool(matched),
        ));
    };
    bool_from_check(or_finish(check_from_bool(result), check_from_bool(matched)))
}

pub fn array_coercion_deferred(input: ArrayElement) -> ArrayElement {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayElement::Unknown = input { unresolved_flavor = 1; };
    if let ArrayElement::Unimplemented = input { unresolved_flavor = 2; };
    if let ArrayElement::Null = input {
        return ArrayElement::Null;
    };
    if let ArrayElement::Error(error) = input {
        return ArrayElement::Error(error);
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn finish_array_coercion(
    input: ArrayOutputPayload,
    converted: ArrayArguments,
    binary: bool,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayArguments::Unknown = converted { unresolved_flavor = 1; };
    if let ArrayArguments::Unimplemented = converted { unresolved_flavor = 2; };
    if input.state == -2 {
        let pending_error = input.error;
        if let OptionalSqlError::Error(error) = pending_error {
            return ArrayValue::Error(error);
        };
        return array_unresolved(array_output_flavor(input.state, unresolved_flavor));
    };
    if input.state == -1 || input.state == -3 {
        return array_unresolved(array_output_flavor(input.state, unresolved_flavor));
    };
    if input.state == 0 {
        return ArrayValue::Null;
    };
    if let ArrayArguments::Error(error) = converted {
        return ArrayValue::Error(error);
    };
    if let ArrayArguments::Value(value) = converted {
        if value.elements.len() != input.elements.len() {
            return array_unresolved(unresolved_flavor);
        };
        let mut null_bitmap = value.null_bitmap;
        let mut dimensions: Vec<ArrayDimension> = Vec::new();
        if binary || value.elements.len() > 0 {
            let mut position: usize = 0;
            while position < input.dimensions.len() {
                dimensions.push(input.dimensions[position]);
                position += 1;
            }
        };
        if binary {
            null_bitmap = input.null_bitmap;
        };
        return make_array_value(ArrayPayload {
            null_bitmap: null_bitmap,
            element_type: value.element_type,
            element_kind: value.element_kind,
            dimensions: dimensions,
            elements: value.elements,
        });
    };
    array_unresolved(unresolved_flavor)
}

const ARRAY_SEARCH_MULTIDIMENSIONAL: u32 = 466560;
const ARRAY_SEARCH_NULL_START: u32 = 3452548;

const ARRAY_BUCKET_MULTIDIMENSIONAL: u32 = 3452630;
const ARRAY_BUCKET_NULL_ELEMENT: u32 = 3452548;

// A byte of an element's stored form.
#[derive(Clone, Copy)]
struct ArrayStorageByte {
    value: i64,
}

// The stored bytes of an array's elements, each padded to the alignment.
#[derive(Clone)]
struct ArrayStorageImage {
    bytes: Vec<ArrayStorageByte>,
}

// The elements a search reads, or with a flavor what stops them being known.
#[derive(Clone)]
struct ArrayStorageReads {
    elements: Vec<ArrayElement>,
    flavor: i32,
}

fn array_storage_low_word(value: i64) -> i64 {
    let low = value % 4294967296i64;
    if low < 0i64 {
        return low + 4294967296i64;
    };
    low
}

fn array_storage_high_word(value: i64) -> i64 {
    (value - array_storage_low_word(value)) / 4294967296i64
}

fn array_storage_signed_word(word: i64) -> i64 {
    if word >= 2147483648i64 {
        return word - 4294967296i64;
    };
    word
}

// The byte at `index` of a 32-bit word stored in the server's byte order: 2 is big-endian, any
// other little-endian.
fn array_storage_word_byte(word: i64, index: i32, byte_order: i32) -> ArrayStorageByte {
    let mut place: i32 = index;
    if byte_order == 2 {
        place = 3 - index;
    };
    let mut rest = word;
    while place > 0 {
        rest = rest / 256i64;
        place = place - 1;
    }
    ArrayStorageByte { value: rest % 256i64 }
}

fn array_storage_read_word(image: &ArrayStorageImage, from: usize, byte_order: i32) -> i64 {
    let mut word: i64 = 0i64;
    let mut index: i32 = 0;
    while index < 4 {
        let mut place: i32 = 3 - index;
        if byte_order == 2 {
            place = index;
        };
        let at = from + usize::try_from(place).unwrap_or(0);
        word = word * 256i64 + image.bytes[at].value;
        index = index + 1;
    }
    word
}

// The bytes a fixed-length element is stored as: a time with a time zone's int64 time then int32
// zone, in the server's byte order, and a MAC address's six bytes. None for another kind.
fn array_element_storage(element: ArrayElement, byte_order: i32) -> Vec<ArrayStorageByte> {
    let mut bytes: Vec<ArrayStorageByte> = Vec::new();
    if let ArrayElement::Timetz(value) = element {
        let mut first = array_storage_low_word(value.time);
        let mut second = array_storage_low_word(array_storage_high_word(value.time));
        if byte_order == 2 {
            first = second;
            second = array_storage_low_word(value.time);
        };
        let zone = array_storage_low_word(value.zone as i64);
        let mut index: i32 = 0;
        while index < 4 {
            bytes.push(array_storage_word_byte(first, index, byte_order));
            index = index + 1;
        }
        index = 0;
        while index < 4 {
            bytes.push(array_storage_word_byte(second, index, byte_order));
            index = index + 1;
        }
        index = 0;
        while index < 4 {
            bytes.push(array_storage_word_byte(zone, index, byte_order));
            index = index + 1;
        }
    };
    if let ArrayElement::Macaddr(address) = element {
        bytes.push(ArrayStorageByte { value: (address.word0 / 256) as i64 });
        bytes.push(ArrayStorageByte { value: (address.word0 % 256) as i64 });
        bytes.push(ArrayStorageByte { value: (address.word1 / 256) as i64 });
        bytes.push(ArrayStorageByte { value: (address.word1 % 256) as i64 });
        bytes.push(ArrayStorageByte { value: (address.word2 / 256) as i64 });
        bytes.push(ArrayStorageByte { value: (address.word2 % 256) as i64 });
    };
    bytes
}

// The element of the kind given (1 a time with a time zone, 2 a MAC address) whose bytes start at
// `from`, as a fetch of the stored bytes reads it.
fn array_element_from_storage(
    kind: i32,
    image: &ArrayStorageImage,
    from: usize,
    byte_order: i32,
) -> ArrayElement {
    if kind == 1 {
        let first = array_storage_read_word(image, from, byte_order);
        let second = array_storage_read_word(image, from + 4, byte_order);
        let zone = array_storage_signed_word(array_storage_read_word(image, from + 8, byte_order));
        let mut high = second;
        let mut low = first;
        if byte_order == 2 {
            high = first;
            low = second;
        };
        return ArrayElement::Timetz(TimetzPayload {
            time: array_storage_signed_word(high) * 4294967296i64 + low,
            zone: zone as i32,
        });
    };
    ArrayElement::Macaddr(MacAddress {
        word0: (image.bytes[from].value * 256i64 + image.bytes[from + 1].value) as i32,
        word1: (image.bytes[from + 2].value * 256i64 + image.bytes[from + 3].value) as i32,
        word2: (image.bytes[from + 4].value * 256i64 + image.bytes[from + 5].value) as i32,
        word3: 0,
    })
}

// What width_bucket_array_fixed reads at each position of thresholds of the given length and
// alignment: the length's bytes from the position times the length, which is no element's start
// where the alignment pads each element to more. Every way an array is made zeroes that padding.
// None where an element's bytes are not known.
fn array_bucket_stored_reads(
    thresholds: &ArrayStorageReads,
    length: i32,
    alignment: i32,
    byte_order: i32,
) -> Vec<ArrayElement> {
    let mut reads: Vec<ArrayElement> = Vec::new();
    let width = usize::try_from(length).unwrap_or(0);
    let stride = usize::try_from((length + alignment - 1) / alignment * alignment).unwrap_or(0);
    let mut kind: i32 = 0;
    let mut image: Vec<ArrayStorageByte> = Vec::new();
    let mut position: usize = 0;
    while position < thresholds.elements.len() {
        let element = thresholds.elements[position].clone();
        let mut own: i32 = 0;
        if let ArrayElement::Timetz(_value) = element {
            own = 1;
        };
        if let ArrayElement::Macaddr(_address) = element {
            own = 2;
        };
        if own == 0 || (kind != 0 && own != kind) {
            return reads;
        };
        kind = own;
        let bytes = array_element_storage(element, byte_order);
        if bytes.len() != width {
            return reads;
        };
        let mut index: usize = 0;
        while index < stride {
            if index < width {
                image.push(bytes[index]);
            } else {
                image.push(ArrayStorageByte { value: 0i64 });
            };
            index += 1;
        }
        position += 1;
    }
    let stored = ArrayStorageImage { bytes: image };
    position = 0;
    while position < thresholds.elements.len() {
        let from = usize::try_from((position as i32) * length).unwrap_or(0);
        reads.push(array_element_from_storage(kind, &stored, from, byte_order));
        position += 1;
    }
    reads
}

// The thresholds width_bucket_array_fixed reads: the elements themselves where the type's length is
// a multiple of its alignment, otherwise what it reads across them in the server's byte order (2
// big-endian, any other little-endian).
fn array_bucket_thresholds(
    elements: Vec<ArrayElement>,
    length: i32,
    alignment: i32,
    byte_order: i32,
) -> ArrayStorageReads {
    let stored = ArrayStorageReads { elements: elements, flavor: 0 };
    if length <= 0 || length % alignment == 0 {
        return stored;
    };
    let reads = array_bucket_stored_reads(&stored, length, alignment, byte_order);
    if reads.len() != stored.elements.len() {
        let unknown: Vec<ArrayElement> = Vec::new();
        return ArrayStorageReads { elements: unknown, flavor: 2 };
    };
    ArrayStorageReads { elements: reads, flavor: 0 }
}

// The bucket a search finds in one byte order and in the other, where the server's is not told:
// known where the two agree.
#[doc(hidden)]
pub fn array_bucket_orders_agree(little: Int4Value, big: Int4Value) -> Int4Value {
    if little == big {
        return little;
    };
    int4_unresolved(1)
}

#[doc(hidden)]
pub fn prepare_array_bucket(
    needle: ArrayElement,
    input: ArrayValue,
    available: bool,
    length: i32,
    alignment: i32,
    byte_order: i32,
) -> ArrayComparisonPayload {
    if let ArrayElement::Error(error) = needle {
        return array_comparison_error(error, 0);
    };
    if let ArrayValue::Error(error) = input {
        return array_comparison_error(error, 0);
    };
    let mut deferred_flavor: i32 = 0;
    if let ArrayElement::Unknown = needle { deferred_flavor = 1; };
    if let ArrayValue::Unknown = input { deferred_flavor = 1; };
    if let ArrayElement::Unimplemented = needle { deferred_flavor = 2; };
    if let ArrayValue::Unimplemented = input { deferred_flavor = 2; };
    if deferred_flavor > 0 {
        return array_comparison_unresolved(deferred_flavor, 0);
    };
    if let ArrayElement::Null = needle {
        return array_comparison_state(0, 0);
    };
    if let ArrayValue::Null = input {
        return array_comparison_state(0, 0);
    };
    if let ArrayValue::Value(array) = input {
        if array.dimensions.len() > 1 {
            return array_comparison_error(make_sql_error_message(ARRAY_BUCKET_MULTIDIMENSIONAL, "thresholds must be one-dimensional array"), 0);
        };
        let mut known_null = false;
        let mut unknown_null = false;
        let mut null_flavor: i32 = 0;
        let mut position: usize = 0;
        while position < array.elements.len() {
            let cell = array.elements[position].clone();
            if let ArrayElement::Error(error) = cell {
                return array_comparison_error(error, 0);
            };
            if let ArrayElement::Null = cell {
                known_null = true;
            };
            if let ArrayElement::Unknown = cell {
                unknown_null = true;
                if null_flavor < 1 { null_flavor = 1; };
            }; if let ArrayElement::Unimplemented = cell {
                unknown_null = true;
                null_flavor = 2;
            };
            position += 1;
        }
        if known_null {
            return array_comparison_error(make_sql_error_message(ARRAY_BUCKET_NULL_ELEMENT, "thresholds array must not contain NULLs"), 0);
        };
        if unknown_null {
            return array_comparison_unresolved(null_flavor, 0);
        };
        if available == false {
            let formatted = sql_error_format_type(array.element_type.as_str());
            return array_comparison_error(
                sql_error_with_text(
                    ARRAY_COMPARISON_UNDEFINED,
                    "could not identify an equality operator for type ",
                    formatted.as_str(),
                    "",
                ),
                0,
            );
        };
        let mut needles: Vec<ArrayElement> = Vec::new();
        needles.push(needle);
        let thresholds = array_bucket_thresholds(array.elements, length, alignment, byte_order);
        if thresholds.flavor != 0 {
            return array_comparison_unresolved(thresholds.flavor, 0);
        };
        return ArrayComparisonPayload {
            limit: thresholds.elements.len(),
            left: thresholds.elements,
            right: needles,
            state: 1,
            error: OptionalSqlError::None,
            tail: 0,
            value: 0,
            flavor: 2,
        };
    };
    array_comparison_state(-1, 0)
}

#[doc(hidden)]
pub fn array_bucket_limit(input: &ArrayComparisonPayload) -> Int4Value {
    if input.state == 1 {
        return Int4Value::Value(input.limit as i32);
    };
    array_comparison_initial(input)
}

#[doc(hidden)]
pub fn array_bucket_operand(input: &ArrayComparisonPayload) -> ArrayElement {
    let unresolved_flavor: i32 = 0;
    if input.state == 1 && input.right.len() == 1 {
        return input.right[0].clone();
    };
    array_element_unresolved(unresolved_flavor)
}

#[doc(hidden)]
pub fn array_bucket_continues(low: Int4Value, high: Int4Value) -> bool {
    if let Int4Value::Value(left) = low {
        if let Int4Value::Value(right) = high {
            return left >= 0 && left < right;
        };
    };
    false
}

#[doc(hidden)]
pub fn array_bucket_midpoint(low: Int4Value, high: Int4Value) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = low { unresolved_flavor = 1; };
    if let Int4Value::Unknown = high { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = low { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = high { unresolved_flavor = 2; };
    if let Int4Value::Value(left) = low {
        if let Int4Value::Value(right) = high {
            if left >= 0 && left <= right {
                return Int4Value::Value(left + (right - left) / 2);
            };
        };
    };
    int4_unresolved(unresolved_flavor)
}

#[doc(hidden)]
pub fn array_bucket_lower(
    low: Int4Value,
    high: Int4Value,
    compared: Int4Value,
) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = low { unresolved_flavor = 1; };
    if let Int4Value::Unknown = high { unresolved_flavor = 1; };
    if let Int4Value::Unknown = compared { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = low { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = high { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = compared { unresolved_flavor = 2; };
    if let Int4Value::Error(error) = compared {
        return Int4Value::Error(error);
    };
    if let Int4Value::Value(order) = compared {
        if order < 0 {
            return low;
        };
        let position = array_bucket_midpoint(low, high);
        if let Int4Value::Value(midpoint) = position {
            if midpoint < 2147483647 {
                return Int4Value::Value(midpoint + 1);
            };
        };
    };
    int4_unresolved(unresolved_flavor)
}

#[doc(hidden)]
pub fn array_bucket_upper(
    low: Int4Value,
    high: Int4Value,
    compared: Int4Value,
) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = low { unresolved_flavor = 1; };
    if let Int4Value::Unknown = high { unresolved_flavor = 1; };
    if let Int4Value::Unknown = compared { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = low { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = high { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = compared { unresolved_flavor = 2; };
    if let Int4Value::Error(error) = compared {
        return Int4Value::Error(error);
    };
    if let Int4Value::Value(order) = compared {
        if order >= 0 {
            return high;
        };
        return array_bucket_midpoint(low, high);
    };
    int4_unresolved(unresolved_flavor)
}

pub fn prepare_array_search(
    input: ArrayValue,
    needle: ArrayElement,
    start: Int4Value,
    provided: bool,
    available: bool,
) -> ArrayComparisonPayload {
    if let ArrayValue::Error(error) = input {
        return array_comparison_error(error, 0);
    };
    if let ArrayElement::Error(error) = needle {
        return array_comparison_error(error, 0);
    };
    if let Int4Value::Error(error) = start {
        return array_comparison_error(error, 0);
    };
    if let ArrayValue::Null = input {
        return array_comparison_state(0, 0);
    };
    if let ArrayValue::Value(array) = input {
        if array.dimensions.len() > 1 {
            return array_comparison_error(make_sql_error_message(ARRAY_SEARCH_MULTIDIMENSIONAL, "searching for elements in multidimensional arrays is not supported"), 0);
        };
        if array.dimensions.len() == 0 {
            return array_comparison_state(2, 0);
        };
        let mut needle_null = false;
        let mut needle_unknown = false;
        if let ArrayElement::Null = needle {
            needle_null = true;
        };
        let mut needle_flavor: i32 = 0;
        if let ArrayElement::Unknown = needle {
            needle_unknown = true;
            needle_flavor = 1;
        }; if let ArrayElement::Unimplemented = needle {
            needle_unknown = true;
            needle_flavor = 2;
        };
        let mut known_null = false;
        let mut unknown_null = false;
        let mut cell_flavor: i32 = 0;
        let mut position: usize = 0;
        while position < array.elements.len() {
            let element = array.elements[position].clone();
            if let ArrayElement::Null = element {
                known_null = true;
            };
            if let ArrayElement::Unknown = element {
                unknown_null = true;
                if cell_flavor < 1 {
                    cell_flavor = 1;
                };
            }; if let ArrayElement::Unimplemented = element {
                unknown_null = true;
                cell_flavor = 2;
            };
            position += 1;
        }
        let mut search_flavor = needle_flavor;
        if (needle_null || needle_unknown) && cell_flavor > search_flavor {
            search_flavor = cell_flavor;
        };
        if needle_null && known_null == false && unknown_null == false {
            return array_comparison_state(2, 0);
        };
        if provided {
            if start == Int4Value::Unknown {
                return array_comparison_unresolved(1, 0);
            };
            if start == Int4Value::Unimplemented {
                return array_comparison_state(-1, 0);
            };
            if start == Int4Value::Null {
                if known_null == false && (needle_unknown || (needle_null && unknown_null)) {
                    return array_comparison_unresolved(search_flavor, 0);
                };
                return array_comparison_error(make_sql_error_message(ARRAY_SEARCH_NULL_START, "initial position must not be null"), 0);
            };
        };
        if available == false {
            if known_null == false && (needle_unknown || (needle_null && unknown_null)) {
                return array_comparison_unresolved(search_flavor, 0);
            };
            let formatted = sql_error_format_type(array.element_type.as_str());
            return array_comparison_error(
                sql_error_with_text(
                    ARRAY_COMPARISON_UNDEFINED,
                    "could not identify an equality operator for type ",
                    formatted.as_str(),
                    "",
                ),
                0,
            );
        };
        let lower = array.dimensions[0].lower;
        let mut offset: i64 = 0i64;
        if provided {
            if let Int4Value::Value(value) = start {
                offset = (value as i64) - (lower as i64);
                if offset < 0i64 {
                    offset = 0i64;
                };
                if offset > (array.elements.len() as i32) as i64 {
                    offset = (array.elements.len() as i32) as i64;
                };
            };
        };
        let mut needles: Vec<ArrayElement> = Vec::new();
        needles.push(needle);
        return ArrayComparisonPayload {
            limit: array.elements.len(),
            left: array.elements,
            right: needles,
            state: 1,
            error: OptionalSqlError::None,
            tail: lower,
            value: offset as i32,
            flavor: 2,
        };
    };
    let mut deferred_flavor: i32 = 1;
    if let ArrayValue::Unimplemented = input { deferred_flavor = 2; };
    if let ArrayElement::Unimplemented = needle { deferred_flavor = 2; };
    if provided && start == Int4Value::Unimplemented { deferred_flavor = 2; };
    array_comparison_unresolved(deferred_flavor, 0)
}

pub fn array_search_initial(input: &ArrayComparisonPayload) -> Int4Value {
    let unresolved_flavor: i32 = 0;
    if input.state == -2 {
        let pending_error = input.error.clone();
        if let OptionalSqlError::Error(error) = pending_error {
            return Int4Value::Error(error);
        };
        return int4_unresolved(array_comparison_flavor(input, unresolved_flavor));
    };
    if input.state == -1 {
        return int4_unresolved(array_comparison_flavor(input, unresolved_flavor));
    };
    Int4Value::Null
}

pub fn array_search_start(input: &ArrayComparisonPayload) -> Int4Value {
    Int4Value::Value(input.value)
}

pub fn array_search_continues(
    input: &ArrayComparisonPayload,
    index: Int4Value,
    result: Int4Value,
    all: bool,
) -> bool {
    if input.state != 1 {
        return false;
    };
    if let Int4Value::Error(_) = result {
        return false;
    };
    if result == Int4Value::Unknown || result == Int4Value::Unimplemented {
        return false;
    };
    if all == false {
        if let Int4Value::Value(_) = result {
            return false;
        };
    };
    if let Int4Value::Value(offset) = index {
        return offset >= 0 && (offset as i64) < ((input.limit as i32) as i64);
    };
    false
}

pub fn array_search_needle(input: &ArrayComparisonPayload) -> ArrayElement {
    let unresolved_flavor: i32 = 0;
    if input.state == 1 && input.right.len() == 1 {
        return input.right[0].clone();
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_search_result_step(
    input: &ArrayComparisonPayload,
    index: Int4Value,
    compared: Int4Value,
) -> Int4Value {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = index { unresolved_flavor = 1; };
    if let Int4Value::Unknown = compared { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = index { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = compared { unresolved_flavor = 2; };
    if let Int4Value::Error(error) = compared {
        return Int4Value::Error(error);
    };
    let mut condition_flavor_3021_4: i32 = unresolved_flavor; if let Int4Value::Unknown = compared { if condition_flavor_3021_4 < 1 { condition_flavor_3021_4 = 1; }; }; if let Int4Value::Unimplemented = compared { condition_flavor_3021_4 = 2; }; if compared == Int4Value::Unknown || compared == Int4Value::Unimplemented {
        return int4_unresolved(condition_flavor_3021_4);
    };
    if let Int4Value::Value(value) = compared {
        if value != 0 {
            return Int4Value::Null;
        };
        if let Int4Value::Value(offset) = index {
            let position: i64 = (input.tail as i64) + (offset as i64);
            return Int4Value::Value(position as i32);
        };
    };
    int4_unresolved(unresolved_flavor)
}

pub fn array_search_append(input: ArrayArguments, result: Int4Value) -> ArrayArguments {
    if let Int4Value::Value(value) = result {
        return append_array_argument(input, array_element_from_int4(make_int4_value(value)));
    };
    input
}

pub fn finish_array_search_positions(
    input: &ArrayComparisonPayload,
    values: ArrayArguments,
    result: Int4Value,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayArguments::Unknown = values { unresolved_flavor = 1; };
    if let Int4Value::Unknown = result { unresolved_flavor = 1; };
    if let ArrayArguments::Unimplemented = values { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = result { unresolved_flavor = 2; };
    if input.state == 0 {
        return ArrayValue::Null;
    };
    if let Int4Value::Error(error) = result {
        return ArrayValue::Error(error);
    };
    let mut condition_flavor_3059_4: i32 = unresolved_flavor; if let Int4Value::Unknown = result { if condition_flavor_3059_4 < 1 { condition_flavor_3059_4 = 1; }; }; if let Int4Value::Unimplemented = result { condition_flavor_3059_4 = 2; }; if result == Int4Value::Unknown || result == Int4Value::Unimplemented {
        return array_unresolved(condition_flavor_3059_4);
    };
    finish_array_constructor(values)
}

pub fn prepare_array_rewrite(
    input: ArrayValue,
    needle: ArrayElement,
    replacement: ArrayElement,
    remove: bool,
    available: bool,
) -> ArrayComparisonPayload {
    if let ArrayValue::Error(error) = input {
        return array_comparison_error(error, 0);
    };
    if let ArrayElement::Error(error) = needle {
        return array_comparison_error(error, 0);
    };
    if let ArrayElement::Error(error) = replacement {
        return array_comparison_error(error, 0);
    };
    if let ArrayValue::Null = input {
        return array_comparison_state(0, 0);
    };
    if let ArrayValue::Value(array) = input {
        if array.elements.len() == 0 {
            return array_comparison_state(2, 0);
        };
        if remove && array.dimensions.len() > 1 {
            return array_comparison_error(make_sql_error_message(ARRAY_SEARCH_MULTIDIMENSIONAL, "removing elements from multidimensional arrays is not supported"), 0);
        };
        if available == false {
            let formatted = sql_error_format_type(array.element_type.as_str());
            return array_comparison_error(
                sql_error_with_text(
                    ARRAY_COMPARISON_UNDEFINED,
                    "could not identify an equality operator for type ",
                    formatted.as_str(),
                    "",
                ),
                0,
            );
        };
        let mut queries: Vec<ArrayElement> = Vec::new();
        queries.push(needle);
        queries.push(replacement);
        return ArrayComparisonPayload {
            limit: array.elements.len(),
            left: array.elements,
            right: queries,
            state: 1,
            error: OptionalSqlError::None,
            tail: 0,
            value: 0,
            flavor: 2,
        };
    };
    let mut deferred_flavor: i32 = 1;
    if let ArrayValue::Unimplemented = input { deferred_flavor = 2; };
    if let ArrayElement::Unimplemented = needle { deferred_flavor = 2; };
    if let ArrayElement::Unimplemented = replacement { deferred_flavor = 2; };
    array_comparison_unresolved(deferred_flavor, 0)
}

pub fn array_rewrite_needle(input: &ArrayComparisonPayload) -> ArrayElement {
    let unresolved_flavor: i32 = 0;
    if input.state == 1 && input.right.len() == 2 {
        return input.right[0].clone();
    };
    array_element_unresolved(unresolved_flavor)
}

pub fn array_rewrite_continues(
    input: &ArrayComparisonPayload,
    index: Int4Value,
    result: Int4Value,
) -> bool {
    if input.state != 1 {
        return false;
    };
    if let Int4Value::Error(_) = result {
        return false;
    };
    if let Int4Value::Value(offset) = index {
        return offset >= 0 && (offset as i64) < ((input.limit as i32) as i64);
    };
    false
}

pub fn array_rewrite_step(
    input: ArrayArguments,
    plan: &ArrayComparisonPayload,
    index: Int4Value,
    compared: Int4Value,
    remove: bool,
) -> ArrayArguments {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayArguments::Unknown = input { unresolved_flavor = 1; };
    if let Int4Value::Unknown = index { unresolved_flavor = 1; };
    if let Int4Value::Unknown = compared { unresolved_flavor = 1; };
    if let ArrayArguments::Unimplemented = input { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = index { unresolved_flavor = 2; };
    if let Int4Value::Unimplemented = compared { unresolved_flavor = 2; };
    if let ArrayArguments::Error(_) = input {
        return input;
    };
    if let Int4Value::Error(error) = compared {
        return ArrayArguments::Error(error);
    };
    let source = array_membership_element_at(plan, index, false);
    let mut condition_flavor_3156_4: i32 = unresolved_flavor; if let Int4Value::Unknown = compared { if condition_flavor_3156_4 < 1 { condition_flavor_3156_4 = 1; }; }; if let Int4Value::Unimplemented = compared { condition_flavor_3156_4 = 2; }; if compared == Int4Value::Unknown || compared == Int4Value::Unimplemented {
        if remove {
            return array_arguments_unresolved(condition_flavor_3156_4);
        };
        if let ArrayElement::Null = source {
            let replacement = plan.right[1].clone();
            if let ArrayElement::Null = replacement {
                return append_array_argument(input, ArrayElement::Null);
            };
        };
        return append_array_argument(input, array_element_unresolved(condition_flavor_3156_4));
    };
    if let Int4Value::Value(value) = compared {
        if value == 0 {
            if remove {
                return input;
            };
            return append_array_argument(input, plan.right[1].clone());
        };
        return append_array_argument(input, source);
    };
    array_arguments_unresolved(unresolved_flavor)
}

pub fn array_rewrite_changed(
    input: &ArrayComparisonPayload,
    compared: Int4Value,
    remove: bool,
) -> BoolValue {
    let mut unresolved_flavor: i32 = 0;
    if let Int4Value::Unknown = compared { unresolved_flavor = 1; };
    if let Int4Value::Unimplemented = compared { unresolved_flavor = 2; };
    if remove == false && input.right.len() == 2 {
        let needle = input.right[0].clone();
        let replacement = input.right[1].clone();
        if let ArrayElement::Null = needle {
            if let ArrayElement::Null = replacement {
                return BoolValue::Value(false);
            };
        };
    };
    if let Int4Value::Value(value) = compared {
        return BoolValue::Value(value == 0);
    };
    bool_unresolved(unresolved_flavor)
}

pub fn finish_array_rewrite(
    original: ArrayValue,
    plan: &ArrayComparisonPayload,
    values: ArrayArguments,
    remove: bool,
    changed: BoolValue,
) -> ArrayValue {
    let mut unresolved_flavor: i32 = 0;
    if let ArrayValue::Unknown = original { unresolved_flavor = 1; };
    if let ArrayArguments::Unknown = values { unresolved_flavor = 1; };
    if let BoolValue::Unknown = changed { unresolved_flavor = 1; };
    if let ArrayValue::Unimplemented = original { unresolved_flavor = 2; };
    if let ArrayArguments::Unimplemented = values { unresolved_flavor = 2; };
    if let BoolValue::Unimplemented = changed { unresolved_flavor = 2; };
    if plan.state == -2 {
        let pending_error = plan.error.clone();
        if let OptionalSqlError::Error(error) = pending_error {
            return ArrayValue::Error(error);
        };
        return array_unresolved(array_comparison_flavor(plan, unresolved_flavor));
    };
    if plan.state == -1 {
        return array_unresolved(array_comparison_flavor(plan, unresolved_flavor));
    };
    if plan.state == 0 {
        return ArrayValue::Null;
    };
    if plan.state == 2 {
        return original;
    };
    if let ArrayArguments::Error(error) = values {
        return ArrayValue::Error(error);
    };
    if let ArrayValue::Value(source) = original {
        if let ArrayArguments::Value(output) = values {
            // The parser gives the array and the rewritten elements one type, so the server never
            // compares them here; a payload of another type is the evaluator's, which does not
            // compute it.
            if source.element_type != output.element_type
                || source.element_kind != output.element_kind
            {
                return array_unresolved(2);
            };
            let mut dimensions: Vec<ArrayDimension> = Vec::new();
            if remove {
                if output.elements.len() > 0 {
                    dimensions.push(ArrayDimension {
                        lower: source.dimensions[0].lower,
                        length: output.elements.len() as i32,
                    });
                };
            } else {
                let mut position: usize = 0;
                while position < source.dimensions.len() {
                    dimensions.push(source.dimensions[position]);
                    position += 1;
                }
            };
            let mut null_bitmap = output.null_bitmap;
            if changed == BoolValue::Value(false) {
                null_bitmap = source.null_bitmap;
            } else if changed != BoolValue::Value(true) {
                null_bitmap = array_bitmap_choice(null_bitmap, source.null_bitmap);
            };
            return make_array_value(ArrayPayload {
                null_bitmap: null_bitmap,
                element_type: output.element_type,
                element_kind: output.element_kind,
                dimensions: dimensions,
                elements: output.elements,
            });
        };
    };
    array_unresolved(unresolved_flavor)
}

#[derive(Clone)]
pub struct ArraySortPayload {
    pub null_bitmap: BoolValue,
    pub element_type: String,
    pub element_kind: i32,
    pub dimensions: Vec<ArrayDimension>,
    pub elements: Vec<ArrayElement>,
    pub order: Vec<usize>,
    pub buffer: Vec<usize>,
    pub ties: Vec<usize>,
    pub rows: i32,
    pub width: i32,
    pub run: i32,
    pub segment: i32,
    pub left: i32,
    pub right: i32,
    pub output: i32,
    pub phase: i32,
    pub tie: i32,
    pub state: i32,
    pub error: OptionalSqlError,
    pub descending: bool,
    pub nulls_first: bool,
}

#[derive(Clone)]
pub enum ArraySortPlan {
    Value(ArraySortPayload),
}

pub fn prepare_array_hash(
    input: ArrayValue,
    seed: Int8Value,
    available: bool,
) -> ArrayComparisonPayload {
    if let ArrayValue::Error(error) = input {
        return array_comparison_error(error, 1);
    };
    if let Int8Value::Error(error) = seed {
        return array_comparison_error(error, 1);
    };
    let mut deferred_flavor: i32 = 0;
    if let ArrayValue::Unknown = input { deferred_flavor = 1; };
    if seed == Int8Value::Unknown { deferred_flavor = 1; };
    if let ArrayValue::Unimplemented = input { deferred_flavor = 2; };
    if seed == Int8Value::Unimplemented { deferred_flavor = 2; };
    if deferred_flavor > 0 {
        return array_comparison_unresolved(deferred_flavor, 1);
    };
    if let ArrayValue::Null = input {
        return array_comparison_state(0, 1);
    };
    if seed == Int8Value::Null {
        return array_comparison_state(0, 1);
    };
    if let ArrayValue::Value(value) = input {
        if available == false {
            let formatted = sql_error_format_type(value.element_type.as_str());
            return array_comparison_error(
                sql_error_with_text(
                    ARRAY_COMPARISON_UNDEFINED,
                    "could not identify a hash function for type ",
                    formatted.as_str(),
                    "",
                ),
                1,
            );
        };
        let limit = value.elements.len();
        let right: Vec<ArrayElement> = Vec::new();
        return ArrayComparisonPayload {
            left: value.elements,
            right: right,
            limit: limit,
            state: 1,
            error: OptionalSqlError::None,
            tail: 0,
            value: 1,
            flavor: 2,
        };
    };
    array_comparison_state(-1, 1)
}

#[doc(hidden)]
pub fn array_hash_initial64(input: &ArrayComparisonPayload) -> Int8Value {
    let unresolved_flavor: i32 = 0;
    let initial = array_comparison_initial(input);
    if let Int4Value::Error(error) = initial {
        return Int8Value::Error(error);
    };
    let mut condition_flavor_3352_4: i32 = unresolved_flavor; if let Int4Value::Unknown = initial { if condition_flavor_3352_4 < 1 { condition_flavor_3352_4 = 1; }; }; if let Int4Value::Unimplemented = initial { condition_flavor_3352_4 = 2; }; if initial == Int4Value::Unknown || initial == Int4Value::Unimplemented {
        return int8_unresolved(condition_flavor_3352_4);
    };
    if initial == Int4Value::Null {
        return Int8Value::Null;
    };
    Int8Value::Value(1i64)
}

#[doc(hidden)]
pub fn array_hash_continues32(
    input: &ArrayComparisonPayload,
    index: Int4Value,
    first: Int4Value,
    second: Int4Value,
) -> bool {
    if let Int4Value::Value(_) = first {
        if let Int4Value::Value(_) = second {
            if let Int4Value::Value(offset) = index {
                return input.state == 1
                    && offset >= 0
                    && (offset as i64) < ((input.limit as i32) as i64);
            };
        };
    };
    false
}

#[doc(hidden)]
pub fn array_hash_continues64(
    input: &ArrayComparisonPayload,
    index: Int4Value,
    first: Int8Value,
    second: Int8Value,
) -> bool {
    if let Int8Value::Value(_) = first {
        if let Int8Value::Value(_) = second {
            if let Int4Value::Value(offset) = index {
                return input.state == 1
                    && offset >= 0
                    && (offset as i64) < ((input.limit as i32) as i64);
            };
        };
    };
    false
}

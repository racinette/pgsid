const SQLSTATE_XML_NAMESPACE_ARRAY: u32 = 3452544;
const SQLSTATE_XML_NAMESPACE_NULL: u32 = 3452548;
const SQLSTATE_XML_NAMESPACE_REGISTER: u32 = 56966976;
const XPATH_SQL_NULL: i32 = 8;
const XPATH_SQL_INPUT: i32 = 9;
const XPATH_SQL_ENCODING: i32 = 10;
const XPATH_SQL_STORAGE: i32 = 11;
const XPATH_SQL_NAMESPACES: i32 = 12;
const XPATH_SQL_LIBRARY: i32 = 14;

#[derive(Clone)]
#[doc(hidden)]
pub struct XPathSqlResult { state: i32, present: BoolValue, output: ArrayValue }

#[doc(hidden)]
pub fn xpath_diagnostic_execute(expression: TextValue, input: XmlValue, mappings: ArrayValue, utf8: bool, limit: i32, extra: i32, known: bool, power_words: &str, musl: bool, serialize: bool) -> XPathSqlResult {
    let powers = xpath_power_context(power_words,musl);
    xpath_sql_execute_profile(expression,input,mappings,utf8,limit,extra,known,serialize,&powers)
}

pub fn xpath_diagnostic_namespaces() -> ArrayValue { xpath_sql_empty_namespaces() }

#[doc(hidden)]
pub fn xpath_diagnostic_array(input: XPathSqlResult) -> ArrayValue { input.output }

#[doc(hidden)]
pub fn xpath_diagnostic_exists(input: XPathSqlResult) -> BoolValue { input.present }

#[doc(hidden)]
pub fn xpath_diagnostic_requirement(input: &XPathSqlResult) -> i32 { xpath_requirement_state(input.state) }

fn xpath_requirement_state(state: i32) -> i32 {
    if state == 1 { return 1; };
    if state == 2 { return 2; };
    if state == 3 { return 4; };
    if state == 4 { return 8; };
    if state == XPATH_RESULT_FLOAT_CONTEXT { return 16; };
    if state == XPATH_RESULT_NOTATION_CONTEXT { return 32; };
    if state == XPATH_SQL_ENCODING { return 64; };
    if state == XPATH_SQL_STORAGE { return 128; };
    if state == XPATH_SQL_NAMESPACES { return 256; };
    if state == XPATH_NUMBER_MATH_LIBRARY { return 1024; };
    if state == XPATH_SQL_LIBRARY { return 2048; };
    if state == XPATH_SQL_INPUT { return -1; };
    0
}

fn xpath_sql_unknown(state: i32) -> XPathSqlResult {
    XPathSqlResult { state, present: BoolValue::Unknown, output: ArrayValue::Unknown }
}

// An input the evaluator could not produce, or an impossible mapping array, is a gap, not a fact.
fn xpath_sql_unimplemented() -> XPathSqlResult {
    XPathSqlResult { state: XPATH_SQL_INPUT, present: BoolValue::Unimplemented, output: ArrayValue::Unimplemented }
}

fn xpath_sql_error(error: SqlError) -> XPathSqlResult {
    XPathSqlResult { state: XPATH_RESULT_SQL_ERROR, present: BoolValue::Error(error.clone()), output: ArrayValue::Error(error) }
}

fn xpath_sql_empty_namespaces() -> ArrayValue {
    let dimensions: Vec<ArrayDimension> = Vec::new(); let elements: Vec<ArrayElement> = Vec::new();
    let payload = ArrayPayload { element_type: "pg_catalog.text".to_owned(), element_kind: 8, dimensions, elements, null_bitmap: BoolValue::Value(false) };
    ArrayValue::Value(payload)
}

pub(crate) fn xpath_sql_array(input: XPathXmlResult) -> ArrayValue {
    let unresolved_flavor: i32 = 0;
    if input.state == XPATH_RESULT_SQL_ERROR {
        let pending_error = input.error;
        if let OptionalSqlError::Error(error) = pending_error {
            return ArrayValue::Error(error);
        };
        return array_unresolved(unresolved_flavor);
    };
    if input.state < 0 { return ArrayValue::Error(make_sql_error_message(SQLSTATE_INVALID_XPATH, "invalid XPath expression")); };
    if input.shaped == false { return array_unresolved(unresolved_flavor); };
    let mut elements: Vec<ArrayElement> = Vec::new(); let mut index: usize = 0;
    while index < input.values.len() {
        let cell = array_element_from_xml(input.values[index].clone()); elements.push(cell); index += 1;
    }
    let mut dimensions: Vec<ArrayDimension> = Vec::new();
    if elements.len() > 0 { dimensions.push(ArrayDimension { lower: 1, length: elements.len() as i32 }); };
    let payload = ArrayPayload { element_type: "pg_catalog.xml".to_owned(), element_kind: 45, dimensions, elements, null_bitmap: BoolValue::Value(false) };
    ArrayValue::Value(payload)
}

pub(crate) fn xpath_sql_execute(expression: TextValue, input: XmlValue, mappings: ArrayValue, utf8: bool, limit: i32, extra: i32, precision_known: bool, serialize: bool) -> XPathSqlResult {
    let powers = xpath_powers_empty();
    xpath_sql_execute_profile(expression,input,mappings,utf8,limit,extra,precision_known,serialize,&powers)
}

pub(crate) fn xpath_sql_execute_profile(expression: TextValue, input: XmlValue, mappings: ArrayValue, utf8: bool, limit: i32, extra: i32, precision_known: bool, serialize: bool, powers: &XPathPowers) -> XPathSqlResult {
    if let TextValue::Error(error) = expression { return xpath_sql_error(error); };
    if let XmlValue::Error(error) = input { return xpath_sql_error(error); };
    if let ArrayValue::Error(error) = mappings { return xpath_sql_error(error); };
    let mut is_null = false;
    if let TextValue::Null = expression { is_null = true; };
    if let XmlValue::Null = input { is_null = true; };
    if let ArrayValue::Null = mappings { is_null = true; };
    if is_null { return XPathSqlResult { state: XPATH_SQL_NULL, present: BoolValue::Null, output: ArrayValue::Null }; };
    if let TextValue::Unimplemented = expression { return xpath_sql_unimplemented(); };
    if let XmlValue::Unimplemented = input { return xpath_sql_unimplemented(); };
    if let ArrayValue::Unimplemented = mappings { return xpath_sql_unimplemented(); };
    let path_nullness = text_is_null(expression.clone());
    let input_nullness = xml_is_null(input.clone());
    if path_nullness != BoolValue::Value(false) || input_nullness != BoolValue::Value(false) { return xpath_sql_unknown(XPATH_SQL_INPUT); };
    let mut partial_fragment = false;
    let partial = input.clone();
    if let XmlValue::NonNull(knowledge) = partial {
        let checked = make_xml_knowledge(knowledge.document,knowledge.content);
        if let XmlValue::NonNull(actual) = checked {
            if actual.document == BoolValue::Value(false) { partial_fragment = true; };
        };
    };
    let mut path = String::new(); let mut source = String::new(); let mut rendered = false;
    let mut known_path = false; let mut known_input = false;
    if let TextValue::Value(value) = expression { path = value; known_path = true; };
    let stored = input.clone();
    if let XmlValue::Value(value) = stored { source = value; known_input = true; };
    if let XmlValue::RenderedText(value) = input { source = value; known_input = true; rendered = true; };
    if let ArrayValue::Value(mapping) = mappings {
        if mapping.element_type.as_str() != "pg_catalog.text" || mapping.element_kind != 8 { return xpath_sql_unimplemented(); };
        if mapping.dimensions.len() != 0 && (mapping.dimensions.len() != 2 || mapping.dimensions[1].length != 2) {
            return xpath_sql_error(make_sql_error_message(SQLSTATE_XML_NAMESPACE_ARRAY, "invalid array for XML namespace mapping"));
        };
        if (mapping.elements.len() as i32)%2 != 0 || (mapping.dimensions.len() == 0 && mapping.elements.len() != 0) { return xpath_sql_unimplemented(); };
        if known_path == false { return xpath_sql_unknown(XPATH_SQL_INPUT); };
        if path.as_str() == "" { return xpath_sql_error(make_sql_error_message(SQLSTATE_INVALID_XPATH, "empty XPath expression")); };
        if utf8 == false { return xpath_sql_unknown(XPATH_SQL_ENCODING); };
        if partial_fragment { return xpath_sql_error(make_sql_error_message(SQLSTATE_INVALID_XML_DOCUMENT, "could not parse XML document")); };
        if known_input == false { return xpath_sql_unknown(XPATH_SQL_INPUT); };
        if rendered {
            let characters = XmlSource { characters: source.as_str().chars().collect() };
            let declaration = xml_parse_declaration(&characters,0,false);
            if declaration.valid == false { return xpath_sql_unknown(XPATH_SQL_STORAGE); };
        };
        let content = xml_query_content(source.as_str());
        if xml_query_well_formed(content.as_str()) == false { return xpath_sql_error(make_sql_error_message(SQLSTATE_INVALID_XML_DOCUMENT, "could not parse XML document")); };
        if xml_query_library_decides(content.as_str()) { return xpath_sql_unknown(XPATH_SQL_LIBRARY); };
        let document = xpath_document_parse(content.as_str()); let tree = document.tree; let graph = document.graph;
        if graph.ids.valid == false || xml_query_names_valid(&tree) == false { return xpath_sql_error(make_sql_error_message(SQLSTATE_INVALID_XML_DOCUMENT, "could not parse XML document")); };
        let mut namespaces = xpath_namespaces_empty(); let mut index: usize = 0;
        while index < mapping.elements.len() {
            let prefix = mapping.elements[index].clone(); let uri = mapping.elements[index+1].clone();
            if let ArrayElement::Null = prefix { return xpath_sql_error(make_sql_error_message(SQLSTATE_XML_NAMESPACE_NULL, "neither namespace name nor URI may be null")); };
            if let ArrayElement::Null = uri { return xpath_sql_error(make_sql_error_message(SQLSTATE_XML_NAMESPACE_NULL, "neither namespace name nor URI may be null")); };
            if let ArrayElement::Unimplemented = prefix { return xpath_sql_unimplemented(); };
            if let ArrayElement::Unimplemented = uri { return xpath_sql_unimplemented(); };
            let mut name = String::new(); let mut address = String::new(); let mut name_known = false; let mut uri_known = false;
            if let ArrayElement::Text(value) = prefix { name = value; name_known = true; };
            if let ArrayElement::Text(value) = uri { address = value; uri_known = true; };
            if name_known == false || uri_known == false { return xpath_sql_unknown(XPATH_SQL_NAMESPACES); };
            if name.as_str() == "" { return xpath_sql_error(sql_error_with_two_texts(SQLSTATE_XML_NAMESPACE_REGISTER, "could not register XML namespace with name \"", name.as_str(), "\" and URI \"", address.as_str(), "\"")); };
            namespaces = xpath_namespaces_push(namespaces,name.as_str(),address.as_str()); index += 2;
        }
        let program = xpath_compile_with_limit(path.as_str(),limit);
        let value = xpath_evaluate(&program,&tree,&graph,&namespaces,powers);
        if value.state < 0 {
            if program.valid == false || program.budget.fault < 0 { return xpath_sql_error(make_sql_error_message(SQLSTATE_INVALID_XPATH, "invalid XPath expression")); };
            return xpath_sql_error(make_sql_error_message(SQLSTATE_INVALID_XPATH, "could not create XPath object"));
        };
        if value.state != 0 { return xpath_sql_unknown(value.state); };
        let present = xpath_result_exists(&value);
        if serialize == false { return XPathSqlResult { state: 0, present, output: ArrayValue::Unknown }; };
        let result = xpath_result_to_xml(value,&tree,&graph,extra,precision_known); let state = result.state;
        let output = xpath_sql_array(result);
        return XPathSqlResult { state, present, output };
    };
    xpath_sql_unknown(XPATH_SQL_INPUT)
}

pub fn sql__pg_catalog__xpath__abvz(expression: TextValue, input: XmlValue, namespaces: ArrayValue, utf8: bool, limit: i32, extra: i32, known: bool, power_words: &str, musl: bool) -> ArrayValue {
    let powers = xpath_power_context(power_words,musl);
    let result = xpath_sql_execute_profile(expression,input,namespaces,utf8,limit,extra,known,true,&powers); result.output
}

pub fn sql__pg_catalog__xpath__nuen(expression: TextValue, input: XmlValue, utf8: bool, limit: i32, extra: i32, known: bool, power_words: &str, musl: bool) -> ArrayValue {
    let namespaces = xpath_sql_empty_namespaces();
    let powers = xpath_power_context(power_words,musl);
    let result = xpath_sql_execute_profile(expression,input,namespaces,utf8,limit,extra,known,true,&powers); result.output
}

pub fn sql__pg_catalog__xpath_exists__1hns(expression: TextValue, input: XmlValue, namespaces: ArrayValue, utf8: bool, limit: i32, extra: i32, known: bool, power_words: &str, musl: bool) -> BoolValue {
    let powers = xpath_power_context(power_words,musl);
    let result = xpath_sql_execute_profile(expression,input,namespaces,utf8,limit,extra,known,false,&powers); result.present
}

pub fn sql__pg_catalog__xpath_exists__s9ul(expression: TextValue, input: XmlValue, utf8: bool, limit: i32, extra: i32, known: bool, power_words: &str, musl: bool) -> BoolValue {
    let namespaces = xpath_sql_empty_namespaces();
    let powers = xpath_power_context(power_words,musl);
    let result = xpath_sql_execute_profile(expression,input,namespaces,utf8,limit,extra,known,false,&powers); result.present
}

pub fn sql__pg_catalog__xmlexists__3gat(expression: TextValue, input: XmlValue, utf8: bool, limit: i32, extra: i32, known: bool, power_words: &str, musl: bool) -> BoolValue {
    sql__pg_catalog__xpath_exists__s9ul(expression,input,utf8,limit,extra,known,power_words,musl)
}

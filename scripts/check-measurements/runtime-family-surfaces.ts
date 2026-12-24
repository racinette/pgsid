// The type families a runtime package is divided by, each as the parts that can be measured apart:
// the PostgreSQL types of a part, and the evaluator items its value code names beside the
// callables the catalog gives it. An item is named as the evaluator's source declares it.

export interface FamilyPart {
  family: string
  part: string
  // Type names in pg_catalog.
  types: readonly string[]
  // Evaluator items a constructor, an accessor, a comparison or a wrap of the part calls.
  surface: readonly string[]
}

const part = (
  family: string,
  name: string,
  types: readonly string[],
  surface: string,
): FamilyPart => ({ family, part: name, types, surface: surface.split(/\s+/u).filter(Boolean) })

const whole = (family: string, types: readonly string[], surface: string): FamilyPart =>
  part(family, family, types, surface)

export const familyParts: readonly FamilyPart[] = [
  part('natives', 'boolean', ['bool'], 'BoolValue make_bool_value'),
  part(
    'natives',
    'integers',
    ['int2', 'int4', 'int8'],
    `Int2Value Int4Value Int8Value make_int2_value make_int4_value make_int8_value
     scalar_integer_from_text`,
  ),
  part(
    'natives',
    'floats',
    ['float4', 'float8'],
    `Float4Value Float8Value make_float4_bits make_float8_bits make_float4_value float4_number
     float8_number float4_from_text`,
  ),
  part(
    'natives',
    'text',
    ['text', 'varchar', 'bpchar', 'name'],
    'TextValue make_text_value make_name_text_value',
  ),
  part('natives', 'bytea', ['bytea'], 'ByteaValue make_bytea_value'),
  part(
    'natives',
    'identifier numbers',
    ['oid', 'xid', 'cid', 'xid8'],
    `OidValue XidValue CidValue Xid8Value make_oid_value make_xid_value make_cid_value
     make_xid8_bits oid_from_text xid8_from_text`,
  ),
  whole(
    'numeric',
    ['numeric'],
    `NumericValue NumericVar make_numeric_value numeric_text scalar_numeric_from_text
     numeric_power_integral numeric_value_identical sql__pg_catalog__numeric__11bc
     sql__pg_catalog__numeric__ev2s sql__pg_catalog__float8__bkfn sql__pg_catalog__scale__svql
     sql__pg_catalog__int8__xy54 sql__pg_catalog__numeric_eq__fw7r
     sql__pg_catalog__numeric_cmp__6h4s sql__pg_catalog__trim_scale__3rbp
     sql__pg_catalog__numeric_recv__hyf6`,
  ),
  whole(
    'date',
    ['date'],
    `DateValue make_date_value make_stored_date_value date_from_ymd date_from_constant_text
     temporal_calendar_from_julian date_output_context sql__pg_catalog__date_eq__d4us
     sql__pg_catalog__date_cmp__u18z`,
  ),
  whole(
    'timestamps',
    ['timestamp', 'timestamptz'],
    `TimestampValue TimestamptzValue make_timestamp_value make_timestamptz_value
     make_stored_timestamp_value make_stored_timestamptz_value
     sql__pg_catalog__make_timestamp__n30u sql__pg_catalog__timestamp__4biu`,
  ),
  whole(
    'time',
    ['time', 'timetz'],
    `TimeValue TimetzPayload TimetzValue make_time_value make_timetz_value timetz_order
     time_from_constant_text timetz_from_constant_text clock_time_to_text clock_timetz_to_text
     sql__pg_catalog__time_cmp__rxkq sql__pg_catalog__make_time__6c3q
     sql__pg_catalog__timezone__5q6e sql__pg_catalog__time__3hf3`,
  ),
  whole(
    'interval',
    ['interval'],
    `IntervalPayload IntervalValue interval_special make_interval_value interval_output_context
     interval_order interval_from_text_context dt_decode_iso_interval
     sql__pg_catalog__interval_cmp__swxt sql__pg_catalog__interval_hash__1uw4
     sql__pg_catalog__make_interval__nlc1`,
  ),
  whole(
    'uuid',
    ['uuid'],
    `Uuid UuidValue uuid_from_text uuid_to_text sql__pg_catalog__uuid_recv__aac1
     sql__pg_catalog__uuid_extract_version__ydwe sql__pg_catalog__uuid_extract_timestamp__p52j
     sql__pg_catalog__uuid_eq__6czo sql__pg_catalog__uuid_cmp__6t9k`,
  ),
  whole(
    'network',
    ['inet', 'cidr', 'macaddr', 'macaddr8'],
    `NetworkAddress MacAddress NetworkValue MacaddrValue Macaddr8Value make_network_value
     make_cidr_value make_macaddr_value make_macaddr8_value network_from_text cidr_from_text
     network_from_parts macaddr_from_text macaddr8_from_text network_cidr_host_bits_zero network_to_text
     network_output macaddr_to_text macaddr8_to_text sql__pg_catalog__cidr__6idb
     sql__pg_catalog__macaddr_recv__28ms sql__pg_catalog__macaddr8_recv__kzl1
     sql__pg_catalog__text__99pc sql__pg_catalog__network_eq__i7hn
     sql__pg_catalog__network_cmp__7dun sql__pg_catalog__macaddr_eq__uthl
     sql__pg_catalog__macaddr_cmp__jv7y sql__pg_catalog__macaddr8_eq__wy3p
     sql__pg_catalog__macaddr8_cmp__id7f`,
  ),
  whole(
    'bit-strings',
    ['bit', 'varbit'],
    `BitValue bit_from_text bit_from_bytes bit_from_literal
     bit_to_text
     sql__pg_catalog__biteq__320u sql__pg_catalog__bitcmp__2r1v sql__pg_catalog__varbiteq__d8r9
     sql__pg_catalog__varbitcmp__vqwo sql__pg_catalog__bit__eqck sql__pg_catalog__varbit__7ap7`,
  ),
  whole(
    'geometric',
    ['point', 'line', 'lseg', 'box', 'path', 'polygon', 'circle'],
    `PointPayload LinePayload LsegPayload BoxPayload CirclePayload PathPayload PolygonPayload
     BoxValue make_point_bits make_line_bits make_lseg_bits make_box_bits make_circle_bits
     make_path_value make_polygon_points box_from_points circle_parse point_from_text
     line_from_text lseg_from_text box_from_text path_from_text polygon_from_text
     circle_from_text line_from_parts path_from_parts polygon_from_parts circle_from_parts
     line_received path_received polygon_received circle_received geometry_point_output_context
     geometry_line_output_context geometry_lseg_output_context geometry_box_output_context
     geometry_path_output_context geometry_polygon_output_context geometry_circle_output_context
     sql__pg_catalog__point_eq__5be0`,
  ),
  whole(
    'text-search',
    ['tsvector', 'tsquery'],
    `TsvectorPayload TsvectorLexeme TsvectorPosition TsqueryPayload TsqueryNode TsvectorValue
     TsqueryValue make_tsvector_value make_tsquery_value tsvector_from_text_context
     tsquery_from_text_context tsvector_to_text tsquery_to_text tsvector_order tsquery_compare
     tsvector_from_output_text tsquery_from_output_text tsvector_sent_to_text
     tsquery_sent_to_text tsquery_identical sql__pg_catalog__tsvector_cmp__xinv
     sql__pg_catalog__tsvectorrecv__c6pt sql__pg_catalog__tsqueryrecv__ryrp
     sql__pg_catalog__tsvectorsend__37x7 sql__pg_catalog__tsquerysend__0660`,
  ),
  whole(
    'xml',
    ['xml'],
    `XmlValue XmlKnowledge make_xml_value xml_from_text_context xml_from_text_utf8
     xml_to_output_text xml_to_text xml_is_document_context sql__pg_catalog__xml_recv__zw7t`,
  ),
  whole(
    'json',
    ['json', 'jsonb'],
    `JsonPayload JsonbPayload JsonbNode JsonbValue JsonbKnowledge JsonValue make_json_value
     json_from_text json_sent_value jsonb_from_text_context jsonb_from_output_text jsonb_to_text
     jsonb_text_context jsonb_sent_value jsonb_key_text sql__pg_catalog__jsonb_eq__tfah`,
  ),
  whole(
    'money',
    ['money'],
    `MoneyValue make_money_value money_from_digits money_from_text_context money_to_text_context
     sql__pg_catalog__cash_eq__je3y sql__pg_catalog__cash_cmp__uvwe`,
  ),
  part(
    'system-types',
    'pg_lsn',
    ['pg_lsn'],
    'PgLsnValue make_pg_lsn_bits pg_lsn_from_text pg_lsn_from_integer_text pg_lsn_to_text',
  ),
  part(
    'system-types',
    'tid',
    ['tid'],
    'TidValue make_tid_value make_tid_parts tid_from_text tid_from_parts tid_to_text',
  ),
  part(
    'system-types',
    'snapshots',
    ['pg_snapshot', 'txid_snapshot'],
    'SnapshotPayload make_snapshot_value snapshot_from_text snapshot_to_text',
  ),
  part(
    'system-types',
    '"char"',
    ['char'],
    'InternalCharValue make_internal_char_value internal_char_from_text internal_char_from_integer_text',
  ),
  part(
    'system-types',
    'jsonpath',
    ['jsonpath'],
    'JsonpathPayload JsonpathValue jsonpath_from_encoded_text jsonpath_to_text',
  ),
  part('system-types', 'refcursor', ['refcursor'], 'make_refcursor_text_value'),
  part(
    'system-types',
    'vectors',
    ['int2vector', 'oidvector'],
    'catalog_vector_from_text catalog_vector_from_elements catalog_vector_to_text',
  ),
  part('system-types', 'aclitem', ['aclitem'], 'AclitemValue aclitem_from_text_encoding'),
  part(
    'system-types',
    'OID aliases',
    [
      'regclass',
      'regcollation',
      'regconfig',
      'regdictionary',
      'regnamespace',
      'regoper',
      'regoperator',
      'regproc',
      'regprocedure',
      'regrole',
      'regtype',
    ],
    'oid_alias_from_text',
  ),
  whole(
    'arrays',
    ['anyarray', 'anycompatiblearray'],
    `ArrayValue ArrayPayload ArrayDimension ArrayElement make_array_arguments
     append_array_dimension append_array_argument finish_array_arguments make_array_value
     array_dimensions_valid array_unknown finish_array_children parse_array_text
     finish_array_text array_fetch_subscript prepare_array_output prepare_array_comparison`,
  ),
  whole(
    'ranges',
    ['anyrange', 'anymultirange', 'anycompatiblerange', 'anycompatiblemultirange'],
    `RangeValue RangePayload RangeBoundContext RangeBoundProfile RangeSupport MultirangePayload
     multirange_from_profiled_ranges range_unknown multirange_unknown range_typed_compare
     range_builtin_canonical range_comparison_unavailable range_construct_typed
     range_profile_serialize range_from_typed_bounds range_from_text
     multirange_construct_array_with_support multirange_construct_normalize multirange_from_text
     range_to_text multirange_to_text multirange_compare`,
  ),
  whole(
    'composites',
    ['record'],
    `CompositeValue CompositePayload CompositeTypePlan make_composite_fields
     append_composite_field make_composite_value array_element_from_composite
     composite_field_count composite_field_at composite_datum_is_null composite_row_is_null
     composite_row_is_not_null prepare_composite_text finish_composite_text
     prepare_composite_output append_composite_output finish_composite_output
     prepare_record_comparison`,
  ),
  whole(
    'enums',
    ['anyenum'],
    `EnumPayload make_enum_value enum_unknown enum_to_text scalar_enum_from_text
     sql__pg_catalog__enum_cmp__hjt6`,
  ),
  whole('domains', [], 'CheckEvaluationResult domain_conversion_start domain_conversion_check'),
]

// Polymorphic types: a callable over one has a value for every argument, and no family of its own.
export const polymorphicTypes: ReadonlySet<string> = new Set([
  'any',
  'anyelement',
  'anynonarray',
  'anycompatible',
  'anycompatiblenonarray',
])

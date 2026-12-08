export const PG18_BTREE_IN_RANGE = {
  'pg_catalog.array_ops': {
    opclass: 'pg_catalog.array_ops',
    family: 'pg_catalog.array_ops',
    input: 'pg_catalog.anyarray',
    inRange: [],
  },
  'pg_catalog.bit_ops': {
    opclass: 'pg_catalog.bit_ops',
    family: 'pg_catalog.bit_ops',
    input: 'pg_catalog."bit"',
    inRange: [],
  },
  'pg_catalog.bool_ops': {
    opclass: 'pg_catalog.bool_ops',
    family: 'pg_catalog.bool_ops',
    input: 'pg_catalog.bool',
    inRange: [],
  },
  'pg_catalog.bpchar_ops': {
    opclass: 'pg_catalog.bpchar_ops',
    family: 'pg_catalog.bpchar_ops',
    input: 'pg_catalog.bpchar',
    inRange: [],
  },
  'pg_catalog.bpchar_pattern_ops': {
    opclass: 'pg_catalog.bpchar_pattern_ops',
    family: 'pg_catalog.bpchar_pattern_ops',
    input: 'pg_catalog.bpchar',
    inRange: [],
  },
  'pg_catalog.bytea_ops': {
    opclass: 'pg_catalog.bytea_ops',
    family: 'pg_catalog.bytea_ops',
    input: 'pg_catalog.bytea',
    inRange: [],
  },
  'pg_catalog.char_ops': {
    opclass: 'pg_catalog.char_ops',
    family: 'pg_catalog.char_ops',
    input: 'pg_catalog."char"',
    inRange: [],
  },
  'pg_catalog.cidr_ops': {
    opclass: 'pg_catalog.cidr_ops',
    family: 'pg_catalog.network_ops',
    input: 'pg_catalog.inet',
    inRange: [],
  },
  'pg_catalog.date_ops': {
    opclass: 'pg_catalog.date_ops',
    family: 'pg_catalog.datetime_ops',
    input: 'pg_catalog.date',
    inRange: [
      {
        right: 'pg_catalog."interval"',
        rightName: ['pg_catalog', 'interval'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.date,pg_catalog.date,pg_catalog."interval",pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.enum_ops': {
    opclass: 'pg_catalog.enum_ops',
    family: 'pg_catalog.enum_ops',
    input: 'pg_catalog.anyenum',
    inRange: [],
  },
  'pg_catalog.float4_ops': {
    opclass: 'pg_catalog.float4_ops',
    family: 'pg_catalog.float_ops',
    input: 'pg_catalog.float4',
    inRange: [
      {
        right: 'pg_catalog.float8',
        rightName: ['pg_catalog', 'float8'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.float4,pg_catalog.float4,pg_catalog.float8,pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.float8_ops': {
    opclass: 'pg_catalog.float8_ops',
    family: 'pg_catalog.float_ops',
    input: 'pg_catalog.float8',
    inRange: [
      {
        right: 'pg_catalog.float8',
        rightName: ['pg_catalog', 'float8'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.float8,pg_catalog.float8,pg_catalog.float8,pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.inet_ops': {
    opclass: 'pg_catalog.inet_ops',
    family: 'pg_catalog.network_ops',
    input: 'pg_catalog.inet',
    inRange: [],
  },
  'pg_catalog.int2_ops': {
    opclass: 'pg_catalog.int2_ops',
    family: 'pg_catalog.integer_ops',
    input: 'pg_catalog.int2',
    inRange: [
      {
        right: 'pg_catalog.int8',
        rightName: ['pg_catalog', 'int8'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.int2,pg_catalog.int2,pg_catalog.int8,pg_catalog.bool,pg_catalog.bool)',
      },
      {
        right: 'pg_catalog.int2',
        rightName: ['pg_catalog', 'int2'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.int2,pg_catalog.int2,pg_catalog.int2,pg_catalog.bool,pg_catalog.bool)',
      },
      {
        right: 'pg_catalog.int4',
        rightName: ['pg_catalog', 'int4'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.int2,pg_catalog.int2,pg_catalog.int4,pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.int4_ops': {
    opclass: 'pg_catalog.int4_ops',
    family: 'pg_catalog.integer_ops',
    input: 'pg_catalog.int4',
    inRange: [
      {
        right: 'pg_catalog.int8',
        rightName: ['pg_catalog', 'int8'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.int4,pg_catalog.int4,pg_catalog.int8,pg_catalog.bool,pg_catalog.bool)',
      },
      {
        right: 'pg_catalog.int2',
        rightName: ['pg_catalog', 'int2'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.int4,pg_catalog.int4,pg_catalog.int2,pg_catalog.bool,pg_catalog.bool)',
      },
      {
        right: 'pg_catalog.int4',
        rightName: ['pg_catalog', 'int4'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.int4,pg_catalog.int4,pg_catalog.int4,pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.int8_ops': {
    opclass: 'pg_catalog.int8_ops',
    family: 'pg_catalog.integer_ops',
    input: 'pg_catalog.int8',
    inRange: [
      {
        right: 'pg_catalog.int8',
        rightName: ['pg_catalog', 'int8'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.int8,pg_catalog.int8,pg_catalog.int8,pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.interval_ops': {
    opclass: 'pg_catalog.interval_ops',
    family: 'pg_catalog.interval_ops',
    input: 'pg_catalog."interval"',
    inRange: [
      {
        right: 'pg_catalog."interval"',
        rightName: ['pg_catalog', 'interval'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog."interval",pg_catalog."interval",pg_catalog."interval",pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.jsonb_ops': {
    opclass: 'pg_catalog.jsonb_ops',
    family: 'pg_catalog.jsonb_ops',
    input: 'pg_catalog.jsonb',
    inRange: [],
  },
  'pg_catalog.macaddr8_ops': {
    opclass: 'pg_catalog.macaddr8_ops',
    family: 'pg_catalog.macaddr8_ops',
    input: 'pg_catalog.macaddr8',
    inRange: [],
  },
  'pg_catalog.macaddr_ops': {
    opclass: 'pg_catalog.macaddr_ops',
    family: 'pg_catalog.macaddr_ops',
    input: 'pg_catalog.macaddr',
    inRange: [],
  },
  'pg_catalog.money_ops': {
    opclass: 'pg_catalog.money_ops',
    family: 'pg_catalog.money_ops',
    input: 'pg_catalog.money',
    inRange: [],
  },
  'pg_catalog.multirange_ops': {
    opclass: 'pg_catalog.multirange_ops',
    family: 'pg_catalog.multirange_ops',
    input: 'pg_catalog.anymultirange',
    inRange: [],
  },
  'pg_catalog.name_ops': {
    opclass: 'pg_catalog.name_ops',
    family: 'pg_catalog.text_ops',
    input: 'pg_catalog.name',
    inRange: [],
  },
  'pg_catalog.numeric_ops': {
    opclass: 'pg_catalog.numeric_ops',
    family: 'pg_catalog.numeric_ops',
    input: 'pg_catalog."numeric"',
    inRange: [
      {
        right: 'pg_catalog."numeric"',
        rightName: ['pg_catalog', 'numeric'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog."numeric",pg_catalog."numeric",pg_catalog."numeric",pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.oid_ops': {
    opclass: 'pg_catalog.oid_ops',
    family: 'pg_catalog.oid_ops',
    input: 'pg_catalog.oid',
    inRange: [],
  },
  'pg_catalog.oidvector_ops': {
    opclass: 'pg_catalog.oidvector_ops',
    family: 'pg_catalog.oidvector_ops',
    input: 'pg_catalog.oidvector',
    inRange: [],
  },
  'pg_catalog.pg_lsn_ops': {
    opclass: 'pg_catalog.pg_lsn_ops',
    family: 'pg_catalog.pg_lsn_ops',
    input: 'pg_catalog.pg_lsn',
    inRange: [],
  },
  'pg_catalog.range_ops': {
    opclass: 'pg_catalog.range_ops',
    family: 'pg_catalog.range_ops',
    input: 'pg_catalog.anyrange',
    inRange: [],
  },
  'pg_catalog.record_image_ops': {
    opclass: 'pg_catalog.record_image_ops',
    family: 'pg_catalog.record_image_ops',
    input: 'pg_catalog.record',
    inRange: [],
  },
  'pg_catalog.record_ops': {
    opclass: 'pg_catalog.record_ops',
    family: 'pg_catalog.record_ops',
    input: 'pg_catalog.record',
    inRange: [],
  },
  'pg_catalog.text_ops': {
    opclass: 'pg_catalog.text_ops',
    family: 'pg_catalog.text_ops',
    input: 'pg_catalog.text',
    inRange: [],
  },
  'pg_catalog.text_pattern_ops': {
    opclass: 'pg_catalog.text_pattern_ops',
    family: 'pg_catalog.text_pattern_ops',
    input: 'pg_catalog.text',
    inRange: [],
  },
  'pg_catalog.tid_ops': {
    opclass: 'pg_catalog.tid_ops',
    family: 'pg_catalog.tid_ops',
    input: 'pg_catalog.tid',
    inRange: [],
  },
  'pg_catalog.time_ops': {
    opclass: 'pg_catalog.time_ops',
    family: 'pg_catalog.time_ops',
    input: 'pg_catalog."time"',
    inRange: [
      {
        right: 'pg_catalog."interval"',
        rightName: ['pg_catalog', 'interval'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog."time",pg_catalog."time",pg_catalog."interval",pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.timestamp_ops': {
    opclass: 'pg_catalog.timestamp_ops',
    family: 'pg_catalog.datetime_ops',
    input: 'pg_catalog."timestamp"',
    inRange: [
      {
        right: 'pg_catalog."interval"',
        rightName: ['pg_catalog', 'interval'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog."timestamp",pg_catalog."timestamp",pg_catalog."interval",pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.timestamptz_ops': {
    opclass: 'pg_catalog.timestamptz_ops',
    family: 'pg_catalog.datetime_ops',
    input: 'pg_catalog.timestamptz',
    inRange: [
      {
        right: 'pg_catalog."interval"',
        rightName: ['pg_catalog', 'interval'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.timestamptz,pg_catalog.timestamptz,pg_catalog."interval",pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.timetz_ops': {
    opclass: 'pg_catalog.timetz_ops',
    family: 'pg_catalog.timetz_ops',
    input: 'pg_catalog.timetz',
    inRange: [
      {
        right: 'pg_catalog."interval"',
        rightName: ['pg_catalog', 'interval'],
        support:
          'function:["pg_catalog","in_range"](pg_catalog.timetz,pg_catalog.timetz,pg_catalog."interval",pg_catalog.bool,pg_catalog.bool)',
      },
    ],
  },
  'pg_catalog.tsquery_ops': {
    opclass: 'pg_catalog.tsquery_ops',
    family: 'pg_catalog.tsquery_ops',
    input: 'pg_catalog.tsquery',
    inRange: [],
  },
  'pg_catalog.tsvector_ops': {
    opclass: 'pg_catalog.tsvector_ops',
    family: 'pg_catalog.tsvector_ops',
    input: 'pg_catalog.tsvector',
    inRange: [],
  },
  'pg_catalog.uuid_ops': {
    opclass: 'pg_catalog.uuid_ops',
    family: 'pg_catalog.uuid_ops',
    input: 'pg_catalog.uuid',
    inRange: [],
  },
  'pg_catalog.varbit_ops': {
    opclass: 'pg_catalog.varbit_ops',
    family: 'pg_catalog.varbit_ops',
    input: 'pg_catalog.varbit',
    inRange: [],
  },
  'pg_catalog.varchar_ops': {
    opclass: 'pg_catalog.varchar_ops',
    family: 'pg_catalog.text_ops',
    input: 'pg_catalog.text',
    inRange: [],
  },
  'pg_catalog.varchar_pattern_ops': {
    opclass: 'pg_catalog.varchar_pattern_ops',
    family: 'pg_catalog.text_pattern_ops',
    input: 'pg_catalog.text',
    inRange: [],
  },
  'pg_catalog.xid8_ops': {
    opclass: 'pg_catalog.xid8_ops',
    family: 'pg_catalog.xid8_ops',
    input: 'pg_catalog.xid8',
    inRange: [],
  },
} as const

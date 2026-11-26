export const PG18_SQL_FUNCTIONS = {
  'function:["pg_catalog","age"](pg_catalog."timestamp")': {
    identity: 'function:["pg_catalog","age"](pg_catalog."timestamp")',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.age(timestamp without time zone)\n RETURNS interval\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT COST 1\nRETURN age((CURRENT_DATE)::timestamp without time zone, $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","age"](pg_catalog.timestamptz)': {
    identity: 'function:["pg_catalog","age"](pg_catalog.timestamptz)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.age(timestamp with time zone)\n RETURNS interval\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT COST 1\nRETURN age((CURRENT_DATE)::timestamp with time zone, $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","anytextcat"](pg_catalog.anynonarray,pg_catalog.text)': {
    identity: 'function:["pg_catalog","anytextcat"](pg_catalog.anynonarray,pg_catalog.text)',
    source: 'select $1::pg_catalog.text operator(pg_catalog.||) $2',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.anytextcat(anynonarray, text)\n RETURNS text\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT COST 1\nAS $function$select $1::pg_catalog.text operator(pg_catalog.||) $2$function$\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","bit_length"](pg_catalog."bit")': {
    identity: 'function:["pg_catalog","bit_length"](pg_catalog."bit")',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.bit_length(bit)\n RETURNS integer\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN length($1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","bit_length"](pg_catalog.bytea)': {
    identity: 'function:["pg_catalog","bit_length"](pg_catalog.bytea)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.bit_length(bytea)\n RETURNS integer\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN (octet_length($1) * 8)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","bit_length"](pg_catalog.text)': {
    identity: 'function:["pg_catalog","bit_length"](pg_catalog.text)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.bit_length(text)\n RETURNS integer\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN (octet_length($1) * 8)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","col_description"](pg_catalog.oid,pg_catalog.int4)': {
    identity: 'function:["pg_catalog","col_description"](pg_catalog.oid,pg_catalog.int4)',
    source: '',
    definition:
      "CREATE OR REPLACE FUNCTION pg_catalog.col_description(oid, integer)\n RETURNS text\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT\nBEGIN ATOMIC\n SELECT pg_description.description\n    FROM pg_description\n   WHERE ((pg_description.objoid = $1) AND (pg_description.classoid = ('pg_class'::regclass)::oid) AND (pg_description.objsubid = $2));\nEND\n",
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","date_part"](pg_catalog.text,pg_catalog.date)': {
    identity: 'function:["pg_catalog","date_part"](pg_catalog.text,pg_catalog.date)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.date_part(text, date)\n RETURNS double precision\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN date_part($1, ($2)::timestamp without time zone)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","int8pl_inet"](pg_catalog.int8,pg_catalog.inet)': {
    identity: 'function:["pg_catalog","int8pl_inet"](pg_catalog.int8,pg_catalog.inet)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.int8pl_inet(bigint, inet)\n RETURNS inet\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN ($2 + $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","integer_pl_date"](pg_catalog.int4,pg_catalog.date)': {
    identity: 'function:["pg_catalog","integer_pl_date"](pg_catalog.int4,pg_catalog.date)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.integer_pl_date(integer, date)\n RETURNS date\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN ($2 + $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","interval_pl_date"](pg_catalog."interval",pg_catalog.date)': {
    identity: 'function:["pg_catalog","interval_pl_date"](pg_catalog."interval",pg_catalog.date)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.interval_pl_date(interval, date)\n RETURNS timestamp without time zone\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN ($2 + $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","interval_pl_time"](pg_catalog."interval",pg_catalog."time")': {
    identity: 'function:["pg_catalog","interval_pl_time"](pg_catalog."interval",pg_catalog."time")',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.interval_pl_time(interval, time without time zone)\n RETURNS time without time zone\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN ($2 + $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","interval_pl_timestamp"](pg_catalog."interval",pg_catalog."timestamp")': {
    identity:
      'function:["pg_catalog","interval_pl_timestamp"](pg_catalog."interval",pg_catalog."timestamp")',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.interval_pl_timestamp(interval, timestamp without time zone)\n RETURNS timestamp without time zone\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN ($2 + $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","interval_pl_timestamptz"](pg_catalog."interval",pg_catalog.timestamptz)':
    {
      identity:
        'function:["pg_catalog","interval_pl_timestamptz"](pg_catalog."interval",pg_catalog.timestamptz)',
      source: '',
      definition:
        'CREATE OR REPLACE FUNCTION pg_catalog.interval_pl_timestamptz(interval, timestamp with time zone)\n RETURNS timestamp with time zone\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT COST 1\nRETURN ($2 + $1)\n',
      securityDefiner: false,
      config: null,
      acl: null,
    },
  'function:["pg_catalog","interval_pl_timetz"](pg_catalog."interval",pg_catalog.timetz)': {
    identity:
      'function:["pg_catalog","interval_pl_timetz"](pg_catalog."interval",pg_catalog.timetz)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.interval_pl_timetz(interval, time with time zone)\n RETURNS time with time zone\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN ($2 + $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","log"](pg_catalog."numeric")': {
    identity: 'function:["pg_catalog","log"](pg_catalog."numeric")',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.log(numeric)\n RETURNS numeric\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN log((10)::numeric, $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","log10"](pg_catalog."numeric")': {
    identity: 'function:["pg_catalog","log10"](pg_catalog."numeric")',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.log10(numeric)\n RETURNS numeric\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN log((10)::numeric, $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","lpad"](pg_catalog.text,pg_catalog.int4)': {
    identity: 'function:["pg_catalog","lpad"](pg_catalog.text,pg_catalog.int4)',
    source: '',
    definition:
      "CREATE OR REPLACE FUNCTION pg_catalog.lpad(text, integer)\n RETURNS text\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN lpad($1, $2, ' '::text)\n",
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","numeric_pl_pg_lsn"](pg_catalog."numeric",pg_catalog.pg_lsn)': {
    identity: 'function:["pg_catalog","numeric_pl_pg_lsn"](pg_catalog."numeric",pg_catalog.pg_lsn)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.numeric_pl_pg_lsn(numeric, pg_lsn)\n RETURNS pg_lsn\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN ($2 + $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","obj_description"](pg_catalog.oid)': {
    identity: 'function:["pg_catalog","obj_description"](pg_catalog.oid)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.obj_description(oid)\n RETURNS text\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT\nBEGIN ATOMIC\n SELECT pg_description.description\n    FROM pg_description\n   WHERE ((pg_description.objoid = $1) AND (pg_description.objsubid = 0));\nEND\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","obj_description"](pg_catalog.oid,pg_catalog.name)': {
    identity: 'function:["pg_catalog","obj_description"](pg_catalog.oid,pg_catalog.name)',
    source: '',
    definition:
      "CREATE OR REPLACE FUNCTION pg_catalog.obj_description(oid, name)\n RETURNS text\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT\nBEGIN ATOMIC\n SELECT pg_description.description\n    FROM pg_description\n   WHERE ((pg_description.objoid = $1) AND (pg_description.classoid = ( SELECT pg_class.oid\n            FROM pg_class\n           WHERE ((pg_class.relname = $2) AND (pg_class.relnamespace = ('pg_catalog'::regnamespace)::oid)))) AND (pg_description.objsubid = 0));\nEND\n",
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","overlaps"](pg_catalog."time",pg_catalog."interval",pg_catalog."time",pg_catalog."interval")':
    {
      identity:
        'function:["pg_catalog","overlaps"](pg_catalog."time",pg_catalog."interval",pg_catalog."time",pg_catalog."interval")',
      source: '',
      definition:
        'CREATE OR REPLACE FUNCTION pg_catalog."overlaps"(time without time zone, interval, time without time zone, interval)\n RETURNS boolean\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE COST 1\nRETURN (($1, ($1 + $2)) OVERLAPS ($3, ($3 + $4)))\n',
      securityDefiner: false,
      config: null,
      acl: null,
    },
  'function:["pg_catalog","overlaps"](pg_catalog."time",pg_catalog."interval",pg_catalog."time",pg_catalog."time")':
    {
      identity:
        'function:["pg_catalog","overlaps"](pg_catalog."time",pg_catalog."interval",pg_catalog."time",pg_catalog."time")',
      source: '',
      definition:
        'CREATE OR REPLACE FUNCTION pg_catalog."overlaps"(time without time zone, interval, time without time zone, time without time zone)\n RETURNS boolean\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE COST 1\nRETURN (($1, ($1 + $2)) OVERLAPS ($3, $4))\n',
      securityDefiner: false,
      config: null,
      acl: null,
    },
  'function:["pg_catalog","overlaps"](pg_catalog."time",pg_catalog."time",pg_catalog."time",pg_catalog."interval")':
    {
      identity:
        'function:["pg_catalog","overlaps"](pg_catalog."time",pg_catalog."time",pg_catalog."time",pg_catalog."interval")',
      source: '',
      definition:
        'CREATE OR REPLACE FUNCTION pg_catalog."overlaps"(time without time zone, time without time zone, time without time zone, interval)\n RETURNS boolean\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE COST 1\nRETURN (($1, $2) OVERLAPS ($3, ($3 + $4)))\n',
      securityDefiner: false,
      config: null,
      acl: null,
    },
  'function:["pg_catalog","overlaps"](pg_catalog."timestamp",pg_catalog."interval",pg_catalog."timestamp",pg_catalog."interval")':
    {
      identity:
        'function:["pg_catalog","overlaps"](pg_catalog."timestamp",pg_catalog."interval",pg_catalog."timestamp",pg_catalog."interval")',
      source: '',
      definition:
        'CREATE OR REPLACE FUNCTION pg_catalog."overlaps"(timestamp without time zone, interval, timestamp without time zone, interval)\n RETURNS boolean\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE COST 1\nRETURN (($1, ($1 + $2)) OVERLAPS ($3, ($3 + $4)))\n',
      securityDefiner: false,
      config: null,
      acl: null,
    },
  'function:["pg_catalog","overlaps"](pg_catalog."timestamp",pg_catalog."interval",pg_catalog."timestamp",pg_catalog."timestamp")':
    {
      identity:
        'function:["pg_catalog","overlaps"](pg_catalog."timestamp",pg_catalog."interval",pg_catalog."timestamp",pg_catalog."timestamp")',
      source: '',
      definition:
        'CREATE OR REPLACE FUNCTION pg_catalog."overlaps"(timestamp without time zone, interval, timestamp without time zone, timestamp without time zone)\n RETURNS boolean\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE COST 1\nRETURN (($1, ($1 + $2)) OVERLAPS ($3, $4))\n',
      securityDefiner: false,
      config: null,
      acl: null,
    },
  'function:["pg_catalog","overlaps"](pg_catalog."timestamp",pg_catalog."timestamp",pg_catalog."timestamp",pg_catalog."interval")':
    {
      identity:
        'function:["pg_catalog","overlaps"](pg_catalog."timestamp",pg_catalog."timestamp",pg_catalog."timestamp",pg_catalog."interval")',
      source: '',
      definition:
        'CREATE OR REPLACE FUNCTION pg_catalog."overlaps"(timestamp without time zone, timestamp without time zone, timestamp without time zone, interval)\n RETURNS boolean\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE COST 1\nRETURN (($1, $2) OVERLAPS ($3, ($3 + $4)))\n',
      securityDefiner: false,
      config: null,
      acl: null,
    },
  'function:["pg_catalog","overlaps"](pg_catalog.timestamptz,pg_catalog."interval",pg_catalog.timestamptz,pg_catalog."interval")':
    {
      identity:
        'function:["pg_catalog","overlaps"](pg_catalog.timestamptz,pg_catalog."interval",pg_catalog.timestamptz,pg_catalog."interval")',
      source: '',
      definition:
        'CREATE OR REPLACE FUNCTION pg_catalog."overlaps"(timestamp with time zone, interval, timestamp with time zone, interval)\n RETURNS boolean\n LANGUAGE sql\n STABLE PARALLEL SAFE COST 1\nRETURN (($1, ($1 + $2)) OVERLAPS ($3, ($3 + $4)))\n',
      securityDefiner: false,
      config: null,
      acl: null,
    },
  'function:["pg_catalog","overlaps"](pg_catalog.timestamptz,pg_catalog."interval",pg_catalog.timestamptz,pg_catalog.timestamptz)':
    {
      identity:
        'function:["pg_catalog","overlaps"](pg_catalog.timestamptz,pg_catalog."interval",pg_catalog.timestamptz,pg_catalog.timestamptz)',
      source: '',
      definition:
        'CREATE OR REPLACE FUNCTION pg_catalog."overlaps"(timestamp with time zone, interval, timestamp with time zone, timestamp with time zone)\n RETURNS boolean\n LANGUAGE sql\n STABLE PARALLEL SAFE COST 1\nRETURN (($1, ($1 + $2)) OVERLAPS ($3, $4))\n',
      securityDefiner: false,
      config: null,
      acl: null,
    },
  'function:["pg_catalog","overlaps"](pg_catalog.timestamptz,pg_catalog.timestamptz,pg_catalog.timestamptz,pg_catalog."interval")':
    {
      identity:
        'function:["pg_catalog","overlaps"](pg_catalog.timestamptz,pg_catalog.timestamptz,pg_catalog.timestamptz,pg_catalog."interval")',
      source: '',
      definition:
        'CREATE OR REPLACE FUNCTION pg_catalog."overlaps"(timestamp with time zone, timestamp with time zone, timestamp with time zone, interval)\n RETURNS boolean\n LANGUAGE sql\n STABLE PARALLEL SAFE COST 1\nRETURN (($1, $2) OVERLAPS ($3, ($3 + $4)))\n',
      securityDefiner: false,
      config: null,
      acl: null,
    },
  'function:["pg_catalog","path_contain_pt"](pg_catalog.path,pg_catalog.point)': {
    identity: 'function:["pg_catalog","path_contain_pt"](pg_catalog.path,pg_catalog.point)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.path_contain_pt(path, point)\n RETURNS boolean\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN on_ppath($2, $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","pg_relation_size"](pg_catalog.regclass)': {
    identity: 'function:["pg_catalog","pg_relation_size"](pg_catalog.regclass)',
    source: '',
    definition:
      "CREATE OR REPLACE FUNCTION pg_catalog.pg_relation_size(regclass)\n RETURNS bigint\n LANGUAGE sql\n PARALLEL SAFE STRICT COST 1\nRETURN pg_relation_size($1, 'main'::text)\n",
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","pg_sleep_for"](pg_catalog."interval")': {
    identity: 'function:["pg_catalog","pg_sleep_for"](pg_catalog."interval")',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.pg_sleep_for(interval)\n RETURNS void\n LANGUAGE sql\n PARALLEL SAFE STRICT COST 1\nRETURN pg_sleep(((EXTRACT(epoch FROM (clock_timestamp() + $1)) - EXTRACT(epoch FROM clock_timestamp())))::double precision)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","pg_sleep_until"](pg_catalog.timestamptz)': {
    identity: 'function:["pg_catalog","pg_sleep_until"](pg_catalog.timestamptz)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.pg_sleep_until(timestamp with time zone)\n RETURNS void\n LANGUAGE sql\n PARALLEL SAFE STRICT COST 1\nRETURN pg_sleep(((EXTRACT(epoch FROM $1) - EXTRACT(epoch FROM clock_timestamp())))::double precision)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","polygon"](pg_catalog.circle)': {
    identity: 'function:["pg_catalog","polygon"](pg_catalog.circle)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.polygon(circle)\n RETURNS polygon\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN polygon(12, $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","quote_literal"](pg_catalog.anyelement)': {
    identity: 'function:["pg_catalog","quote_literal"](pg_catalog.anyelement)',
    source: 'select pg_catalog.quote_literal($1::pg_catalog.text)',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.quote_literal(anyelement)\n RETURNS text\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT COST 1\nAS $function$select pg_catalog.quote_literal($1::pg_catalog.text)$function$\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","quote_nullable"](pg_catalog.anyelement)': {
    identity: 'function:["pg_catalog","quote_nullable"](pg_catalog.anyelement)',
    source: 'select pg_catalog.quote_nullable($1::pg_catalog.text)',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.quote_nullable(anyelement)\n RETURNS text\n LANGUAGE sql\n STABLE PARALLEL SAFE COST 1\nAS $function$select pg_catalog.quote_nullable($1::pg_catalog.text)$function$\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","round"](pg_catalog."numeric")': {
    identity: 'function:["pg_catalog","round"](pg_catalog."numeric")',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.round(numeric)\n RETURNS numeric\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN round($1, 0)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","rpad"](pg_catalog.text,pg_catalog.int4)': {
    identity: 'function:["pg_catalog","rpad"](pg_catalog.text,pg_catalog.int4)',
    source: '',
    definition:
      "CREATE OR REPLACE FUNCTION pg_catalog.rpad(text, integer)\n RETURNS text\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN rpad($1, $2, ' '::text)\n",
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","shobj_description"](pg_catalog.oid,pg_catalog.name)': {
    identity: 'function:["pg_catalog","shobj_description"](pg_catalog.oid,pg_catalog.name)',
    source: '',
    definition:
      "CREATE OR REPLACE FUNCTION pg_catalog.shobj_description(oid, name)\n RETURNS text\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT\nBEGIN ATOMIC\n SELECT pg_shdescription.description\n    FROM pg_shdescription\n   WHERE ((pg_shdescription.objoid = $1) AND (pg_shdescription.classoid = ( SELECT pg_class.oid\n            FROM pg_class\n           WHERE ((pg_class.relname = $2) AND (pg_class.relnamespace = ('pg_catalog'::regnamespace)::oid)))));\nEND\n",
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","substring"](pg_catalog.text,pg_catalog.text,pg_catalog.text)': {
    identity:
      'function:["pg_catalog","substring"](pg_catalog.text,pg_catalog.text,pg_catalog.text)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog."substring"(text, text, text)\n RETURNS text\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN "substring"($1, similar_to_escape($2, $3))\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","textanycat"](pg_catalog.text,pg_catalog.anynonarray)': {
    identity: 'function:["pg_catalog","textanycat"](pg_catalog.text,pg_catalog.anynonarray)',
    source: 'select $1 operator(pg_catalog.||) $2::pg_catalog.text',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.textanycat(text, anynonarray)\n RETURNS text\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT COST 1\nAS $function$select $1 operator(pg_catalog.||) $2::pg_catalog.text$function$\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","timedate_pl"](pg_catalog."time",pg_catalog.date)': {
    identity: 'function:["pg_catalog","timedate_pl"](pg_catalog."time",pg_catalog.date)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.timedate_pl(time without time zone, date)\n RETURNS timestamp without time zone\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN ($2 + $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","timestamptz"](pg_catalog.date,pg_catalog."time")': {
    identity: 'function:["pg_catalog","timestamptz"](pg_catalog.date,pg_catalog."time")',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.timestamptz(date, time without time zone)\n RETURNS timestamp with time zone\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT COST 1\nRETURN (($1 + $2))::timestamp with time zone\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","timetzdate_pl"](pg_catalog.timetz,pg_catalog.date)': {
    identity: 'function:["pg_catalog","timetzdate_pl"](pg_catalog.timetz,pg_catalog.date)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.timetzdate_pl(time with time zone, date)\n RETURNS timestamp with time zone\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN ($2 + $1)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","trunc"](pg_catalog."numeric")': {
    identity: 'function:["pg_catalog","trunc"](pg_catalog."numeric")',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.trunc(numeric)\n RETURNS numeric\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN trunc($1, 0)\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","ts_debug"](pg_catalog.regconfig,pg_catalog.text)': {
    identity: 'function:["pg_catalog","ts_debug"](pg_catalog.regconfig,pg_catalog.text)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.ts_debug(config regconfig, document text, OUT alias text, OUT description text, OUT token text, OUT dictionaries regdictionary[], OUT dictionary regdictionary, OUT lexemes text[])\n RETURNS SETOF record\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT\nBEGIN ATOMIC\n SELECT tt.alias,\n     tt.description,\n     parse.token,\n     ARRAY( SELECT (m.mapdict)::regdictionary AS mapdict\n            FROM pg_ts_config_map m\n           WHERE ((m.mapcfg = (ts_debug.config)::oid) AND (m.maptokentype = parse.tokid))\n           ORDER BY m.mapseqno) AS dictionaries,\n     ( SELECT (m.mapdict)::regdictionary AS mapdict\n            FROM pg_ts_config_map m\n           WHERE ((m.mapcfg = (ts_debug.config)::oid) AND (m.maptokentype = parse.tokid))\n           ORDER BY (ts_lexize((m.mapdict)::regdictionary, parse.token) IS NULL), m.mapseqno\n          LIMIT 1) AS dictionary,\n     ( SELECT ts_lexize((m.mapdict)::regdictionary, parse.token) AS ts_lexize\n            FROM pg_ts_config_map m\n           WHERE ((m.mapcfg = (ts_debug.config)::oid) AND (m.maptokentype = parse.tokid))\n           ORDER BY (ts_lexize((m.mapdict)::regdictionary, parse.token) IS NULL), m.mapseqno\n          LIMIT 1) AS lexemes\n    FROM ts_parse(( SELECT pg_ts_config.cfgparser\n            FROM pg_ts_config\n           WHERE (pg_ts_config.oid = (ts_debug.config)::oid)), ts_debug.document) parse(tokid, token),\n     ts_token_type(( SELECT pg_ts_config.cfgparser\n            FROM pg_ts_config\n           WHERE (pg_ts_config.oid = (ts_debug.config)::oid))) tt(tokid, alias, description)\n   WHERE (tt.tokid = parse.tokid);\nEND\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","ts_debug"](pg_catalog.text)': {
    identity: 'function:["pg_catalog","ts_debug"](pg_catalog.text)',
    source: '',
    definition:
      'CREATE OR REPLACE FUNCTION pg_catalog.ts_debug(document text, OUT alias text, OUT description text, OUT token text, OUT dictionaries regdictionary[], OUT dictionary regdictionary, OUT lexemes text[])\n RETURNS SETOF record\n LANGUAGE sql\n STABLE PARALLEL SAFE STRICT\nBEGIN ATOMIC\n SELECT ts_debug.alias,\n     ts_debug.description,\n     ts_debug.token,\n     ts_debug.dictionaries,\n     ts_debug.dictionary,\n     ts_debug.lexemes\n    FROM ts_debug(get_current_ts_config(), ts_debug.document) ts_debug(alias, description, token, dictionaries, dictionary, lexemes);\nEND\n',
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","xpath"](pg_catalog.text,pg_catalog.xml)': {
    identity: 'function:["pg_catalog","xpath"](pg_catalog.text,pg_catalog.xml)',
    source: '',
    definition:
      "CREATE OR REPLACE FUNCTION pg_catalog.xpath(text, xml)\n RETURNS xml[]\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN xpath($1, $2, '{}'::text[])\n",
    securityDefiner: false,
    config: null,
    acl: null,
  },
  'function:["pg_catalog","xpath_exists"](pg_catalog.text,pg_catalog.xml)': {
    identity: 'function:["pg_catalog","xpath_exists"](pg_catalog.text,pg_catalog.xml)',
    source: '',
    definition:
      "CREATE OR REPLACE FUNCTION pg_catalog.xpath_exists(text, xml)\n RETURNS boolean\n LANGUAGE sql\n IMMUTABLE PARALLEL SAFE STRICT COST 1\nRETURN xpath_exists($1, $2, '{}'::text[])\n",
    securityDefiner: false,
    config: null,
    acl: null,
  },
} as const

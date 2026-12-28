-- In the shape of TimescaleDB.
SET LOCAL pgsid.extension_version = '2.20.0';
SET LOCAL pgsid.option_prefixes = 'timescaledb, tsdb';

CREATE TYPE dimension_info;
CREATE FUNCTION dimension_info_in(cstring) RETURNS dimension_info LANGUAGE internal IMMUTABLE STRICT AS 'textin';
CREATE FUNCTION dimension_info_out(dimension_info) RETURNS cstring LANGUAGE internal IMMUTABLE STRICT AS 'textout';
CREATE TYPE dimension_info (INPUT = dimension_info_in, OUTPUT = dimension_info_out, LIKE = text);
CREATE FUNCTION by_range(column_name name, partition_interval anyelement DEFAULT NULL::bigint)
  RETURNS dimension_info LANGUAGE sql AS 'SELECT column_name::text::dimension_info';

-- The time column of a hypertable is NOT NULL.
CREATE FUNCTION create_hypertable(relation regclass, time_column_name name, if_not_exists boolean DEFAULT false)
  RETURNS TABLE(hypertable_id integer, created boolean) LANGUAGE plpgsql AS $$ BEGIN
    EXECUTE format('ALTER TABLE %s ALTER COLUMN %I SET NOT NULL', relation, time_column_name);
  END $$;
CREATE FUNCTION create_hypertable(relation regclass, dimension dimension_info, if_not_exists boolean DEFAULT false)
  RETURNS TABLE(hypertable_id integer, created boolean) LANGUAGE sql
  AS 'SELECT * FROM create_hypertable(relation, dimension::text::name, if_not_exists)';

CREATE FUNCTION time_bucket(bucket_width interval, ts timestamptz) RETURNS timestamptz
  LANGUAGE sql IMMUTABLE STRICT AS 'SELECT NULL::timestamptz';
CREATE FUNCTION add_compression_policy(hypertable regclass, compress_after "any") RETURNS integer
  LANGUAGE internal STRICT AS 'pg_last_wal_receive_lsn';
CREATE PROCEDURE refresh_continuous_aggregate(continuous_aggregate regclass, window_start "any", window_end "any")
  LANGUAGE internal AS 'pg_last_wal_receive_lsn';

package pgsid

// The query whose one row has the server's settings and then its version, each as text, or NULL
// where the server does not report it.
const connectionQuery = `-- A name the server lacks, or a table the role may not read, fails a statement whole. So a column only
-- some versions have is read through its row as JSON, and what may be missing or refused is asked in a
-- text of its own, which ts_stat runs only once the condition before it holds.
SELECT
  pg_catalog.current_setting('server_encoding', true) AS "serverEncoding",
  pg_catalog.current_setting('client_encoding', true) AS "clientEncoding",
  CASE d ->> 'provider'
    WHEN 'c' THEN CASE
      WHEN d ->> 'ctype' IN ('C', 'POSIX') THEN 'C'
      ELSE pg_catalog.regexp_replace(d ->> 'ctype', '\.utf-?8(@|$)', '.UTF-8\1', 'i')
    END
    WHEN 'b' THEN CASE WHEN d ->> 'locale' = 'C' THEN 'C' ELSE (d ->> 'locale') || ' (builtin)' END
    WHEN 'i' THEN (d ->> 'locale') || ' (icu)'
  END AS "defaultCtype",
  -- glibc gives its version for each of its locales but C and its like. One version can have other
  -- tables in another distribution, so what it makes of a few characters is asked as well. musl gives
  -- no version, and is told by such characters alone, under any locale of it but C.
  CASE WHEN pg_catalog.version() LIKE '% on %-linux-gnu%' THEN coalesce(
    CASE WHEN pg_catalog.has_table_privilege('pg_catalog.pg_collation', 'SELECT')
      AND pg_catalog.has_function_privilege(
        pg_catalog.to_regprocedure('pg_catalog.pg_collation_actual_version(oid)'), 'EXECUTE'
      ) THEN (
      SELECT word FROM pg_catalog.ts_stat($$
        SELECT pg_catalog.array_to_tsvector(ARRAY[(
          SELECT 'glibc ' || coalesce(
            pg_catalog.min(pg_catalog.split_part(release, '=', 1)) FILTER (
              WHERE answer IS NULL OR pg_catalog.split_part(release, '=', 2) = answer
            ),
            version || CASE WHEN pg_catalog.count(*) > 0 THEN ' (changed)' ELSE '' END
          )
          FROM pg_catalog.unnest(pg_catalog.string_to_array('2.26=XXXXXXXX 2.27=XXXXXXXX 2.28=XxXXXXXX 2.29=XxXXXXXX 2.30=XxXXXXxX 2.31=XxXXXXxX 2.31-debian=XxXXxXxX 2.32=XxXXxXxX 2.33=XxXXxXxX 2.34=XxXXxXxX 2.35=XxxXxXxX 2.36=XxxXxXxX 2.37=XxxXxxxX 2.38=XxxXxxxX 2.39=XxxXxxxx 2.40=XxxXxxxx 2.41=xxxXxxxx 2.42=xxxXxxxx 2.43=xxxxxxxx 2.44=xxxxxxxx' /* glibc releases */, ' ')) AS release
          WHERE pg_catalog.split_part(pg_catalog.split_part(release, '=', 1), '-', 1) = version
        )])
        FROM (
          SELECT version, CASE WHEN pg_catalog.getdatabaseencoding() = 'UTF8' THEN (
            SELECT word FROM pg_catalog.ts_stat(pg_catalog.format($answer$
              SELECT pg_catalog.array_to_tsvector(ARRAY[pg_catalog.string_agg(
                pg_catalog.right(pg_catalog.initcap(
                  (pg_catalog.chr(point::integer) || 'x') COLLATE pg_catalog.%I
                ), 1), '' ORDER BY point::integer
              )])
              FROM pg_catalog.unnest(pg_catalog.string_to_array('867 1376 2160 2191 2238 3076 3718 191472' /* glibc characters */, ' ')) AS point
            $answer$, collname))
          ) END AS answer
          FROM (
            SELECT collname, pg_catalog.pg_collation_actual_version(oid) AS version
            FROM pg_catalog.pg_collation
            WHERE collprovider = 'c' AND collcollate NOT LIKE 'C%'
              AND collnamespace = 'pg_catalog'::pg_catalog.regnamespace
              AND (
                collencoding IN (-1, pg_catalog.pg_char_to_encoding('UTF8'))
                OR pg_catalog.getdatabaseencoding() <> 'UTF8'
              )
              AND pg_catalog.pg_collation_actual_version(oid) IS NOT NULL
            LIMIT 1
          ) AS named
        ) AS library
      $$)
    ) END, 'glibc')
  WHEN pg_catalog.version() LIKE '% on %-linux-musl%'
    OR pg_catalog.version() LIKE '% on %-emscripten, %' THEN coalesce((
      SELECT word FROM pg_catalog.ts_stat(CASE WHEN pg_catalog.getdatabaseencoding() = 'UTF8' THEN
        pg_catalog.replace($$
          SELECT pg_catalog.array_to_tsvector(ARRAY['musl ' || pg_catalog.split_part(release, '=', 1)])
          FROM pg_catalog.unnest(pg_catalog.string_to_array('1.1=X 1.2=x' /* musl releases */, ' ')) AS release
          WHERE pg_catalog.split_part(release, '=', 2) = (
            SELECT pg_catalog.string_agg(
              pg_catalog.right(pg_catalog.initcap(
                (pg_catalog.chr(point::integer) || 'x') COLLATE musl_collation
              ), 1), '' ORDER BY point::integer
            )
            FROM pg_catalog.unnest(pg_catalog.string_to_array('1376' /* musl characters */, ' ')) AS point
          )
        $$, 'musl_collation', CASE
          WHEN d ->> 'provider' = 'c' AND d ->> 'ctype' NOT IN ('C', 'POSIX')
            THEN 'pg_catalog."default"'
          WHEN pg_catalog.has_table_privilege('pg_catalog.pg_collation', 'SELECT') THEN (
            SELECT word FROM pg_catalog.ts_stat($$
              SELECT pg_catalog.array_to_tsvector(ARRAY[oid::pg_catalog.regcollation::pg_catalog.text])
              FROM pg_catalog.pg_collation
              WHERE collprovider = 'c' AND collctype NOT IN ('C', 'POSIX')
                AND collencoding IN (-1, pg_catalog.pg_char_to_encoding('UTF8'))
              LIMIT 1
            $$)
          )
        END)
      END)
    ), 'musl')
  END AS "regexCharacterProfile",
  CASE d ->> 'provider'
    WHEN 'c' THEN CASE
      WHEN d ->> 'collate' IN ('C', 'POSIX') THEN 'C'
      ELSE pg_catalog.regexp_replace(d ->> 'collate', '\.utf-?8(@|$)', '.UTF-8\1', 'i')
    END
    WHEN 'b' THEN CASE WHEN d ->> 'locale' = 'C' THEN 'C' ELSE (d ->> 'locale') || ' (builtin)' END
    WHEN 'i' THEN (d ->> 'locale') || ' (icu)'
  END AS "defaultCollation",
  CASE pg_catalog.hashtext('abcdefgh') WHEN -1960928205 THEN 'little' END AS "nativeByteOrder",
  pg_catalog.current_setting('max_identifier_length', true) AS "maxIdentifierBytes",
  CASE WHEN pg_catalog.version() LIKE '% on %-emscripten, %' THEN 'fdlibm' END AS "trigonometry",
  CASE WHEN pg_catalog.version() LIKE '% on %-emscripten, %' THEN 'musl' END AS "mathLibrary",
  CASE WHEN pg_catalog.has_function_privilege(
    pg_catalog.to_regprocedure('pg_catalog.pg_input_is_valid(text,text)'), 'EXECUTE'
  ) THEN (
    SELECT word FROM pg_catalog.ts_stat($$
      SELECT pg_catalog.array_to_tsvector(ARRAY[
        'binaryPrefix ' || CASE
          WHEN pg_catalog.pg_input_is_valid('0b1', 'pg_catalog.oid') THEN 'on' ELSE 'off'
        END || ', bareHexPrefix ' || CASE
          WHEN pg_catalog.pg_input_is_valid('0x', 'pg_catalog.oid') THEN 'on' ELSE 'off'
        END || ', longBits ' || CASE
          WHEN pg_catalog.pg_input_is_valid('-2147483649', 'pg_catalog.oid') THEN '32' ELSE '64'
        END
      ])
    $$)
  ) END AS "identifierInput",
  pg_catalog.current_setting('array_nulls', true) AS "arrayNulls",
  pg_catalog.current_setting('quote_all_identifiers', true) AS "quoteAllIdentifiers",
  pg_catalog.current_setting('bytea_output', true) AS "byteaOutput",
  pg_catalog.current_setting('timezone_abbreviations', true) AS "timeZoneAbbreviations",
  pg_catalog.current_setting('TimeZone', true) AS "timeZone",
  pg_catalog.current_setting('IntervalStyle', true) AS "intervalStyle",
  pg_catalog.current_setting('DateStyle', true) AS "dateStyle",
  pg_catalog.current_setting('xmloption', true) AS "xmlOption",
  pg_catalog.current_setting('xmlbinary', true) AS "xmlBinary",
  CASE pg_catalog.current_setting('lc_time', true)
    WHEN 'POSIX' THEN 'C' ELSE pg_catalog.current_setting('lc_time', true)
  END AS "timeLocale",
  CASE pg_catalog.current_setting('lc_monetary', true)
    WHEN 'POSIX' THEN 'C' ELSE pg_catalog.current_setting('lc_monetary', true)
  END AS "moneyLocale",
  CASE pg_catalog.current_setting('lc_numeric', true)
    WHEN 'POSIX' THEN 'C' ELSE pg_catalog.current_setting('lc_numeric', true)
  END AS "numericLocale",
  pg_catalog.scale('1'::pg_catalog.money::pg_catalog.numeric)::pg_catalog.text AS "moneyFractionDigits",
  pg_catalog.current_setting('extra_float_digits', true) AS "extraFloatDigits",
  NULL::pg_catalog.text AS "xpathRecursionLimit",
  NULL::pg_catalog.text AS "xpathPowerOfTenBits",
  pg_catalog.current_setting('server_version_num', true) AS "serverVersion"
FROM (
  SELECT CASE WHEN pg_catalog.has_table_privilege('pg_catalog.pg_database', 'SELECT') THEN (
    SELECT word::pg_catalog.jsonb FROM pg_catalog.ts_stat($$
      SELECT pg_catalog.array_to_tsvector(ARRAY[
        pg_catalog.jsonb_build_object(
          'provider', COALESCE(d ->> 'datlocprovider', 'c'),
          'collate', d ->> 'datcollate',
          'ctype', d ->> 'datctype',
          'locale', COALESCE(d ->> 'datlocale', d ->> 'daticulocale')
        )::pg_catalog.text
      ])
      FROM (
        SELECT pg_catalog.to_jsonb(pg_database) AS d FROM pg_catalog.pg_database
        WHERE datname = pg_catalog.current_database()
      ) AS own
    $$)
  ) END AS d
) AS own
`

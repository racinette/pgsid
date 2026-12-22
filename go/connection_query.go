package pgsid

// The query whose one row has the server's settings, each as text, or NULL where the server does
// not report it.
const connectionQuery = `SELECT
  pg_catalog.current_setting('server_encoding', true) AS "serverEncoding",
  pg_catalog.current_setting('client_encoding', true) AS "clientEncoding",
  CASE datlocprovider
    WHEN 'c' THEN CASE WHEN datcollate IN ('C', 'POSIX') THEN 'C' ELSE datcollate END
    WHEN 'b' THEN CASE WHEN datlocale = 'C' THEN 'C' ELSE datlocale || ' (builtin)' END
    WHEN 'i' THEN datlocale || ' (icu)'
  END AS "defaultCollation",
  CASE datlocprovider
    WHEN 'c' THEN CASE
      WHEN datctype IN ('C', 'POSIX') THEN 'C'
      WHEN datctype IN ('C.UTF-8', 'C.utf8') THEN 'C.UTF-8'
      ELSE datctype
    END
    WHEN 'b' THEN CASE WHEN datlocale = 'C' THEN 'C' ELSE datlocale || ' (builtin)' END
    WHEN 'i' THEN datlocale || ' (icu)'
  END AS "defaultCtype",
  CASE
    WHEN datlocprovider = 'c' AND datctype IN ('C', 'POSIX') THEN 'C'
    WHEN datlocprovider = 'b' AND datlocale = 'C' THEN 'C'
  END AS "regexCharacterProfile",
  CASE pg_catalog.hashtext('abcdefgh') WHEN -1960928205 THEN 'little' END AS "nativeByteOrder",
  pg_catalog.current_setting('max_identifier_length', true) AS "maxIdentifierBytes",
  CASE WHEN pg_catalog.version() LIKE '% on %-emscripten, %' THEN 'fdlibm' END AS "trigonometry",
  CASE WHEN pg_catalog.version() LIKE '% on %-emscripten, %' THEN 'musl' END AS "mathLibrary",
  'binaryPrefix ' || CASE
    WHEN pg_catalog.pg_input_is_valid('0b1', 'pg_catalog.oid') THEN 'on' ELSE 'off'
  END || ', bareHexPrefix ' || CASE
    WHEN pg_catalog.pg_input_is_valid('0x', 'pg_catalog.oid') THEN 'on' ELSE 'off'
  END || ', longBits ' || CASE
    WHEN pg_catalog.pg_input_is_valid('-2147483649', 'pg_catalog.oid') THEN '32' ELSE '64'
  END AS "identifierInput",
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
  NULL::pg_catalog.text AS "xpathPowerOfTenBits"
FROM pg_catalog.pg_database
WHERE datname = pg_catalog.current_database()
`

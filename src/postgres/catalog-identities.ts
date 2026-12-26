export const catalogIdentifierSql = (
  value: string,
) => `(CASE WHEN (${value})::text COLLATE pg_catalog."C" ~ '^[a-z_][a-z0-9_$]*$'
  AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_get_keywords() keyword WHERE keyword.word=(${value})::text AND keyword.catcode<>'U')
  THEN (${value})::text ELSE '"'||pg_catalog.replace((${value})::text,'"','""')||'"' END)`

// The locale of a libc collation's character type where that is not C, its encoding spelled UTF-8 where it
// is that, of a row of pg_collation; NULL for any other collation.
export const collationCtypeSql = (row: string): string =>
  `CASE WHEN ${row}.collprovider = 'c' AND ${row}.collisdeterministic
    AND ${row}.collctype NOT IN ('C', 'POSIX')
    THEN pg_catalog.regexp_replace(${row}.collctype, '\\.utf-?8(@|$)', '.UTF-8\\1', 'i') END`

// The collations that order and classify characters as C does, by either of its names, as SQL.
export const cCollationsSql = `'pg_catalog."C"'::regcollation, 'pg_catalog."POSIX"'::regcollation`

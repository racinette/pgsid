export const catalogIdentifierSql = (
  value: string,
) => `(CASE WHEN (${value})::text COLLATE pg_catalog."C" ~ '^[a-z_][a-z0-9_$]*$'
  AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_get_keywords() keyword WHERE keyword.word=(${value})::text AND keyword.catcode<>'U')
  THEN (${value})::text ELSE '"'||pg_catalog.replace((${value})::text,'"','""')||'"' END)`

// The collations that order and classify characters as C does, by either of its names, as SQL.
export const cCollationsSql = `'pg_catalog."C"'::regcollation, 'pg_catalog."POSIX"'::regcollation`

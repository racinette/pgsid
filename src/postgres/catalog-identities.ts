export const catalogIdentifierSql = (
  value: string,
) => `(CASE WHEN (${value})::text COLLATE pg_catalog."C" ~ '^[a-z_][a-z0-9_$]*$'
  AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_get_keywords() keyword WHERE keyword.word=(${value})::text AND keyword.catcode<>'U')
  THEN (${value})::text ELSE '"'||pg_catalog.replace((${value})::text,'"','""')||'"' END)`

// The locale of a part of a collation, of a row of pg_collation, as `defaultCtype` and `defaultCollation`
// name one: libc's with its encoding spelled UTF-8 where it is that, or the builtin provider's; NULL
// for any other collation.
const collationLocaleSql = (row: string, part: 'collcollate' | 'collctype'): string =>
  `CASE ${row}.collprovider
    WHEN 'c' THEN CASE WHEN ${row}.${part} IN ('C', 'POSIX') THEN 'C'
      ELSE pg_catalog.regexp_replace(${row}.${part}, '\\.utf-?8(@|$)', '.UTF-8\\1', 'i') END
    WHEN 'b' THEN CASE pg_catalog.to_jsonb(${row}) ->> 'colllocale' WHEN 'C' THEN 'C'
      ELSE (pg_catalog.to_jsonb(${row}) ->> 'colllocale') || ' (builtin)' END END`

/**
 * Whether a collation orders text by its characters' code points, as C does, which the builtin
 * provider's all do, and libc's under C. One of another libc locale is left out, though the library
 * may order it so.
 */
export const collationByCodePointSql = (row: string): string =>
  `(${row}.collprovider = 'b' OR ${row}.collprovider = 'c' AND ${row}.collcollate IN ('C', 'POSIX'))`

/** The locale of a collation's character type, or NULL where that and its order are both C's. */
export const collationCtypeSql = (row: string): string =>
  `CASE WHEN ${collationByCodePointSql(row)}
    THEN nullif(${collationLocaleSql(row, 'collctype')}, 'C') ELSE ${collationLocaleSql(row, 'collctype')} END`

/** The locale of a libc collation's order where that is not C. */
export const collationOrderSql = (row: string): string =>
  `CASE WHEN ${row}.collprovider = 'c' THEN nullif(${collationLocaleSql(row, 'collcollate')}, 'C') END`

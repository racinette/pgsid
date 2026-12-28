# Uuid

Files: `uuid.rs`, `uuid_*.rs`

UUID values use a Copy payload of eight network-order sixteen-bit words. Public row adapters
accept SQL-coerced strings and defer malformed spellings; runtime text/varchar casts return
22P02 instead. Parsing permits optional braces, ASCII uppercase hex, and optional hyphens after
each four-digit group, without trimming whitespace. Comparisons use byte order, and uuid_cmp
preserves the first unequal octet's difference. Text output uses lowercase canonical groups. I/O
casts use maintained Rust helpers rather than exposing cstring callables. Domains, literals,
NULL tests, CASE, COALESCE, IN and BETWEEN share the wrapper. Binary send emits exactly sixteen
bytes. Hashes reuse PostgreSQL Jenkins mixing over those bytes and preserve every seed bit;
catalog widening supplies bigint seed arguments. Version extraction returns the version nibble
for RFC variants whose top two bits are 10, and SQL NULL for all other variants. Timestamp
extraction supports versions 1 and 7 of the same RFC variant, returning SQL NULL otherwise.
Version 1 truncates Gregorian-epoch 100-nanosecond ticks to microseconds before adjusting the
epoch; version 7 converts Unix milliseconds and ignores the remaining bits. Random generation
requires a volatility assessment. Run `tests/sql-semantics/check-uuid.test.ts`,
`tests/sql-semantics/check-uuid-output.test.ts`,
`tests/sql-semantics/check-uuid-timestamp.test.ts`, and the device identifiers world.

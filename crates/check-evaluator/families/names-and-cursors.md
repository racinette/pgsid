# Name, "char" and refcursor

Files: `name_*.rs`, `internal_char.rs`

## Name

Name values preserve nominal SQL identity over owned text and already SQL-coerced UTF8 row
contents. C relations preserve trailing spaces; hashes use those bytes independently of
collation. Conversions out retain contents. Nonempty input truncation requires the deployment
build's maximum identifier byte length; explicit limits clip at UTF8 boundaries. Empty text and
NULL do not need a limit. Public inputs reject NUL and malformed encodings before runtime
construction; raw query parameters defer assignment coercion. Run name core, payload, raw write
and identifier-name INSERT suites.

## "char"

Internal char values carry unsigned bytes, separately from SQL char(n). Comparisons use unsigned
order; integer casts use signed eight-bit values. Text input accepts wrapped three-digit octal
escapes or the first byte of the server's encoding, and defers beyond ASCII where the encoding
is not known; text output escapes high-bit bytes and renders zero as empty text. Binary send
preserves every byte. Public inputs require already SQL-coerced byte wrappers. High-bit hashes
require native C char signedness; raw zero or high-bit bpchar output cannot enter the UTF8 text
representation. Run internal char parity, public payload, raw write and protocol-byte INSERT
suites.

## Refcursor

Refcursor names retain nominal SQL identity over owned text. Explicit string casts preserve
cursor contents and bpchar output spaces through shared catalog text I/O. Equality and ordering
require an explicit conversion to a comparable type. Reading a live cursor requires session
state. Binary text/name output preserves ASCII bytes; other output and conversion errors require
client encoding. Run refcursor parity, payload, raw-write and report-cursor INSERT suites.

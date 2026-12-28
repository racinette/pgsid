# Bytea

Files: `bytea_*.rs`, `binary.rs`

Bytea payloads own their bytes, standalone and as an array element alike. Public adapters hand
over byte arrays and nested domains; `make_bytea_value` reads hexadecimal digits, two a byte,
and refuses any other text. Comparison preserves unsigned octet differences and signed-unit
prefix order. Lengths count bytes or bits; popcounts return int8. Reversal preserves bytes.
Get/set use zero-based byte indices and int8 bit indices, LSB-first per byte. Bounds fail with
2202E before set_bit rejects nonbinary replacements with 22023. Set_byte truncates replacements
to eight bits; edits preserve their inputs. Substring preserves one-based ranges,
negative-length errors and end overflow; overlay composes ranges with checked endpoints. Search
and trims align octets. Integer casts use unsigned short inputs and signed full-width inputs;
send uses network order for integers, dates, timestamps and booleans. Jenkins hashes, CRCs, MD5
and SHA preserve every bit. Hex/base64/escape codecs preserve wrapping, padding and UTF8
decoding; syntax returns 22023 or 22P02, size limits 54000. LIKE preserves byte wildcards,
reached 22025 escapes, and failed-search aborts. Text input shares hex/escape parsing; bpchar
I/O retains padding. Concat limits return XX000. Text output uses explicit hex/escape context,
shared by scalar casts, containers and JSON. Escape output quotes every control/high byte
separately from the encode codec. Missing context preserves bounded scalar non-NULL state and
defers bytes. Run `tests/sql-semantics/check-bytea*.test.ts` and the feature masks world.

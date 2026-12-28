# Bit and varbit

Files: `bit.rs`, `bit_*.rs`

Bit and varbit share one payload in BitValue, standalone and as an array element alike: the bits
packed into bytes from the high bit of the first, and their count, as PostgreSQL stores them.
The bits of the last byte past the count are zero; every function that builds a payload keeps
them so, and a range or composite refuses an element that does not (`bit_payload_valid`).
Leading zeros, trailing zeros, and empty values are preserved.

Literals accept binary and hexadecimal notation through the Rust decoder, which refuses a text
past the longest bit string with 54000 before it reads a digit. Bytes and a count make a bit
string too, their padding cleared.

Comparisons inspect padded bytes before bit length, and direct comparators preserve the first
unequal byte difference. Length returns bits; octet length rounds up. Both types implicitly
relabel without modifying contents, and mixed operators prefer varbit. CASE considers ELSE
first; COALESCE uses its first typed arm.

Bitwise operations preserve length and reject unequal binary widths with 22026. Shifts fill with
zeros, retain length, and reverse direction for negative distances. Clamp before negating the
minimum int4.

Explicit fixed-width casts truncate or zero-pad; explicit varying-width casts only truncate.
Assignment-style fixed coercion requires an exact width (22026); varying coercion rejects excess
length (22001). Text/varchar I/O casts parse binary and hexadecimal prefixes before explicit
width coercion; invalid digits return 22P02. Output casts preserve every bit.

Int4/int8 casts to fixed bit keep the low bits and sign-extend wider outputs; unspecified or
invalid direct-call widths select one bit. Bit-to-int4/int8 treats shorter strings as unsigned
and full-width strings as two's complement. Longer strings return 22003 even when their high
bits are zero. Resolve casts through catalog links; do not invent smallint-to-bit or
varbit-to-integer paths.

Function calls may use the catalog's implicit bit/varbit relabels. Raw query parameter coercion
remains deferred. Concatenation preserves exact lengths and returns 54000 when their sum exceeds
the bit limit.

Get/set use zero-based positions from the left, returning 2202E outside the payload. Set
validates the position before rejecting a replacement other than zero or one (22023), and builds
a new value.

Substring uses one-based positions, computes its end from the original start, and rejects
negative lengths with 22011 before checking for an empty result. Omitted lengths and overflowing
end positions run through the end. Overlay composes substring and concatenation; nonpositive
starts return 22011 before checked endpoint overflow (22003). Negative removal lengths retain
PostgreSQL overlap semantics; omitted lengths use the replacement.

Position returns the first one-based match or zero for absence or empty inputs; empty patterns
in nonempty inputs return one. Bit count returns int8 set-bit counts.

Binary send emits a network-order int4 length and MSB-first bytes with zero padding.

The `tests/sql-semantics/check-bit*.test.ts` suites and the feature masks world cover values,
casts, arithmetic, editing, searches, counts, and output.

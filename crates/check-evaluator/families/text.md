# Text, varchar and char

Files: `text.rs`, `text_*.rs`, `character.rs`, `character_text.rs`, `chr.rs`, `ctype.rs`, `literal_text_fields.rs`, `regex_*.rs`, `regex.rs`

## Comparison and collation

Text equality, hashing, searches and LIKE accept deterministic collations; bpchar hashes remove
trailing spaces. Ordering requires C and follows UTF8 byte order after resolving collation
identity and overrides. Lengths, trims, slicing, padding, repeats, translation, concatenation,
overlay, widths, literal quoting, pattern and index comparisons ignore collation; explicit
conflicts defer. C lower/upper/casefold and ILIKE use ASCII casing; initcap treats only ASCII
letters/digits as word characters.

## Varchar and char

Varchar values share owned text; binary relabels preserve their contents. Char comparisons use
the same wrapper and ignore only trailing ASCII spaces. Equality accepts deterministic
collations; ordering requires C. Inputs are already SQL-coerced. Raw bounded varchar and char
query parameters defer until assignment coercion is modeled. Char-to-text removes only trailing
ASCII spaces; explicit width casts truncate, assignment calls reject non-space excess, and char
pads with ASCII spaces.

## Text values

Text payloads own Rust `String`, lowered to immutable strings in both targets. Builders mutate
local strings; wrapper clones preserve ownership across branches. Target wrappers need no
copies; character codes, codecs, digests and temporal field decoding ignore collation. Legacy
ASCII conversion maps UTF8 bytes through the requested encoding table; it does not transliterate
Unicode. Invalid encoding codes return 42704 and unsupported encodings, including the
database-default UTF8 encoding, return 0A000. Unicode escapes decode four, six or eight
hexadecimal digits, combine mixed-form UTF16 surrogate pairs, and preserve plain text without
normalization. Malformed escapes or pairs return 42601; zero or out-of-range code
points return 22023. Regular-expression substring returns the first capture when one exists, the whole match
otherwise, and SQL NULL for an absent or nonparticipating capture. SQL-pattern substring
translates its pattern and escape through the maintained SIMILAR translator before using the
same capture path. Both require C collation and return owned text. Run
`tests/sql-semantics/check-regex-substring.test.ts` and the label registry world.

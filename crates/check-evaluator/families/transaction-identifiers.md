# Transactions, commands, WAL locations, tuples and snapshots

Files: `system_identifiers.rs`, `xid8_input.rs`, `pg_lsn_*.rs`, `tid_*.rs`, `snapshot_*.rs`

## Transaction and command identifiers

Transaction and command identifiers retain unsigned words; full transaction identifiers retain
every bit through signed carriers. Full-width comparisons use unsigned order and narrowing
discards only the epoch word. Text output divides both limbs before selecting decimal digits.
Runtime input shares the portable unsigned grammar and preserves overflow before trailing
syntax. Current transaction IDs and transaction age require database state. Run the system
identifier, public payload, raw write and transaction INSERT suites.

## WAL locations

WAL locations retain the unsigned 64-bit address through signed bit carriers. Input accepts two
hexadecimal words separated by a slash; output uses uppercase hexadecimal without padding.
Comparisons use unsigned order; differences retain the full exact numeric range. Numeric
conversion rounds halves away from zero, rejecting negative or overflowing results and special
numeric values. SQL exposes conversion as a function rather than a numeric cast. Public inputs
preserve already-coerced addresses; raw query strings reach database coercion. Run the WAL
location parity, public payload, raw write and WAL record INSERT suites.

## Tuple identifiers

Heap tuple identifiers retain an unsigned block number and offset in a packed scalar carrier.
Binary output writes the block before the offset; comparison orders both unsigned fields. Text
input preserves legacy prefix, delimiter and suffix handling. The identifier-input setting gives
the width of the C long, which decides a block past its range; without it such a block defers,
and a part without a digit always defers, as C libraries differ. Definite syntax and range
failures retain invalid-text errors. Hashes retain definite results for zero offsets with
matching block halfwords; other hash inputs require PostgreSQL native byte order. Heap lookup
requires relation and snapshot state. Run tuple-pointer parity, public payload, raw write and
heap record INSERT suites.

## Snapshots

Snapshot types retain nominal SQL identity over an owned list of full transaction identifier
words. SQL-coerced public rows use validated snapshot wrappers; raw query parameters retain
database conversion. Text input excludes the upper bound from the in-progress list; binary input
can include it. Keep native word bits intact in legacy signed results. Snapshot retrieval
requires transaction state; supplied snapshots support pure local operations.

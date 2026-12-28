# Money

Files: `money_*.rs`

Money payloads carry signed stored units, preserving every bigint bit. A public amount is that
count and crosses as the payload; the constructor from decimal digits refuses a count past 64
bits, for a target whose integers are unbounded. Integer arithmetic checks each operation,
naming money in its range error; floating scaling converts stored units to float8 before
arithmetic and rounds ties to even. Binary send preserves units. English word output uses a
fixed hundred units per dollar, including the signed minimum. Catalog reads capture rendered
money constants as exact units while restoring monetary locale settings. Runtime text input
recognizes context-free zero forms; other input grammar, numeric/integer casts and output
require a monetary context boundary. Domains, CASE, COALESCE, NULLIF, extrema and null-safe
equality use the money wrapper. Run the money and raw write suites and money transfer INSERT
world.

# Integers

Files: `integer.rs`, `integer_*.rs`, `smallint.rs`, `bigint.rs`, `bigint_*.rs`

## Comparison and bits

Integer comparators return signed unit ordering except btint2cmp's full i32 difference.
Selection chooses the second on ties. Strict Boolean state calls preserve NULL despite decisive
values. Bitwise helpers use bounded limbs; smallint/int4 shifts mask counts to five bits, bigint
to six, including negatives. Right shifts extend signs; smallint left shifts promote before
narrowing. Hashes retain signed bigint folding; radix output uses the original unsigned width.

## Smallint, casts and mixed operands

Int2 payloads use the existing i32 primitive, restricted to the PostgreSQL smallint range.
Public inputs are already SQL-coerced; out-of-range values defer. Mixed comparisons widen in
Rust before using int4 or int8 comparisons. Smallint arithmetic widens to i32, reuses integer
operations, and range-checks each result before returning an int2. Preserve intermediate
overflow even when a later operation would bring the value into range. Unary signs resolve
through the catalog like binary operators. Mixed int2/int4 addition, subtraction,
multiplication, and division widen the smallint operand and return int4.

Integer casts resolve catalog-generated pg_cast links to maintained functions. Int2 widens to
int4/int8; int4 widens to int8 or narrows to int2; int8 narrows to int2/int4. Narrowing checks
the destination range before converting and returns SQLSTATE 22003 on overflow. Mixed int2/int8
and int4/int8 addition, subtraction, multiplication, and division widen the smaller operand and
reuse bigint arithmetic.

Integer call binding preserves exact overloads, then uses catalog-declared implicit widening
casts and the unique candidate with the most exact argument types. Include noninteger candidates
when checking ambiguity; defer ties and unsupported winners. Never narrow integers implicitly or
use implementation availability to choose an overload. Raw CHECK expressions and PostgreSQL's
stored definitions must agree. Run `tests/sql-semantics/check-integer-promotion.test.ts` for
this boundary.

## Bigint

Int8 payloads use Rust `i64`, Go `int64`, and TypeScript `bigint`. Write decimal Rust literals
with an `i64` suffix. Widen an int4 payload with `as i64` into a distinct local before comparing
it with an int8 payload. I64 arithmetic requires two explicitly typed operands and rejects
overflow. Division truncates toward zero; remainder follows the dividend sign. Both reject zero
divisors and the signed minimum with negative one. Variable negation is outside this subset. SQL
bigint arithmetic checks the range before arithmetic. Negation uses zero minus the payload after
rejecting the signed minimum; absolute value shares that negation. Preserve intermediate
overflow even if a later operation would restore the range. SQL division returns 22012 for zero
and 22003 for minimum divided by negative one; SQL remainder returns zero for a divisor of
negative one, bypassing the Rust primitive. Narrow with `as i32` only after checking the SQL
range.

## Suites

`tools/check-rust-operations/check.sh`, the operation parity command, discovers comparisons,
arithmetic and casts in selected sources. The integer-functions suite discovers catalog identities
in the integer support, bitwise, hash, range, formatting and metadata sources. Run
`tests/sql-semantics/check-integer-functions.test.ts` and the package-capacity world.

# CASE and COALESCE

Files: none. The generator writes both as control flow.

## CASE

Integer CASE results select their common type independently of the enclosing expression,
considering ELSE before the WHEN arms. Use catalog implicit casts to widen each arm after its
original computation. Preserve intermediate overflow, branch laziness, and typed NULLs. Run
`tests/sql-semantics/check-integer-case.test.ts` for raw/stored parity.

## COALESCE

COALESCE is generated control flow with a common result type, including catalog integer widening
and binary text/varchar relabels. Evaluate arguments once, from left to right, and advance only
after SQL NULL. A known value, Unknown, or SQL error skips the remaining arguments. Retain
Boolean CHECK expressions and concrete enum identity. Run
`tests/sql-semantics/check-coalesce.test.ts` for raw/stored and partial-input parity, and the
shipment defaults world for public row validation.

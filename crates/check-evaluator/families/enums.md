# Enums

Files: `enumeration.rs`, `enumeration_*.rs`

Enum payloads carry label ordinals and optional catalog label OIDs within one concrete enum. A
zero OID denotes unavailable metadata; retain ordinal-only inputs for comparisons. Catalog OIDs
span the unsigned 32-bit range in i64. Keep schema and type identity in bound expressions, and
encode inputs against that enum's catalog label list. Comparisons use ordinal order within the
same concrete type, including labels added between existing labels. Selection retains the
selected payload and chooses the second operand on ties. Hashes use the label OID and defer when
it is unavailable. Enum domains require a cast to the base enum for polymorphic catalog calls;
CASE and COALESCE preserve an identical domain across every arm. Generated literals and public
label adapters retain ordinals without embedding generation-time label OIDs. Their OID hashes
defer because generated validators have no deployment catalog. Unrecognized input labels remain
unknown. The CHECK gate also runs the enum catalog and operation parity tests.

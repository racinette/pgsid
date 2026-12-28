# OIDs and their aliases

Files: `oid_*.rs`

## OID

OID payloads retain unsigned 32-bit values in signed 64-bit carriers. Binary int4 casts
reinterpret the low word; bigint casts validate the unsigned range. Comparisons use unsigned
order and hashing preserves the low word. Text output is decimal; input reads as the server's
strtoul does on x86-64 glibc: decimal, octal, hexadecimal and binary spellings, a 64-bit
unsigned long and its negative wrap. A constructor from a number refuses a negative one instead
of wrapping it. Name resolution requires database context. Run the OID parity and raw write
suites.

## Aliases, such as regclass

Catalog OID aliases retain nominal SQL types over the unsigned OID carrier. Catalog-declared
binary casts relabel the carrier; named constants, name lookup and nonzero name output defer
because generated validators have no deployment catalog. Text input reads a number by its first
digit and otherwise a name by the type's own grammar: a name no object can have is the server's
error, and any other is unknown. The catalog's text-to-regclass cast treats even numeric text as
a relation name. Run the catalog alias core, public payload, raw write and catalog export INSERT
suites.

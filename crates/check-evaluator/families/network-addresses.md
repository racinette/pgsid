# Inet, cidr, macaddr and macaddr8

Files: `network.rs`, `network_*.rs`, `address_bits.rs`, `mac.rs`, `mac_*.rs`

## Inet and cidr

Inet and cidr share an immutable address payload with a family, prefix length, and sixteen-bit
address words. The shared Rust parser handles IPv4, compressed IPv6, and embedded IPv4, and
answers every text. CIDR text also accepts abbreviated/classful and hexadecimal IPv4, and
rejects host bits. An address is also made from its bytes and a prefix, refused with 22P03 as
the receive functions refuse them. Comparisons order family, common network bits, prefix length,
then host bits. Containment and overlap compare network bits, and CIDR implicitly relabels to
INET using the catalog binary cast. CASE and COALESCE promote mixed CIDR/INET arms to INET.
Runtime text/varchar casts share the parser and return SQLSTATE 22P02 for malformed syntax or
CIDR host bits.

Addition and subtraction preserve the input prefix and check address overflow; address
differences ignore prefixes, require equal families, and check the bigint range after
PostgreSQL's address-width subtraction. Subtracting the minimum bigint offset retains
PostgreSQL's two's-complement negation behavior.

Inspection returns the family and prefix. Network extraction and INET-to-CIDR casts clear host
bits; broadcast fills them. Netmask and hostmask return full address-width prefixes. INET mask
changes preserve host bits, while CIDR mask changes clear them; negative one selects the family
width and invalid lengths return 22023. Merge returns the smallest common network and rejects
different families with 22023. Bitwise complement preserves the prefix; intersection and union
use the longer input prefix, include host bits, and reject different families with 22023.

Direct comparison preserves PGlite's whole-byte differences and prefix-length differences;
partial-byte differences and family ordering use signed unit results. Larger/smaller select by
this comparator and choose the second operand on ties. Hashes preserve PostgreSQL Jenkins mixing
and seeded unsigned wrapping.

Text output follows distinct host, cast, INET abbreviation, and CIDR abbreviation formatting.
Binary send emits the PostgreSQL family, prefix, type flag, address size, and network-order
bytes. Run `tests/sql-semantics/check-network*.test.ts` and the network access world for
native/target and public INSERT parity.

## Macaddr and macaddr8

Macaddr and macaddr8 have distinct Copy wrappers over network-order sixteen-bit words.
Comparisons use unsigned byte order and direct comparators return signed unit results. Runtime
text/varchar casts return 22P02 for syntax and 22003 for invalid macaddr octets, preserving
scanf's unsigned accumulation and int narrowing. Rust parsing preserves grouped macaddr forms,
consistent macaddr8 separators, six-byte expansion with FF:FE, and macaddr8 trailing-character
behavior. A macaddr octet `0x` without digits is zero to glibc's scanf and refused by musl's, so
a text the two read differently is Unknown; the public constructors read it as glibc does.

Bitwise operations retain the full width; truncation keeps the first three bytes; set7bit sets
the universal/local bit.

Both inter-type casts are implicit in the catalog; narrowing requires middle FF:FE bytes and
returns 22003 otherwise. CASE selects its type with ELSE first; COALESCE selects its first typed
argument, preserving lazy casts. Ambiguous mixed comparisons defer. NULL tests, literals, IN,
and BETWEEN reuse control flow.

Text output uses lowercase colon-separated octets; MAC-to-text I/O casts use schema formatters
without exposing PostgreSQL cstring as a public value. Binary send emits the raw six or eight
bytes; hashes reuse PostgreSQL Jenkins mixing over those bytes and preserve every seed bit.
Catalog integer widening applies to hash seed arguments. Internal receive and cstring callables
remain outside the public value types. Run `tests/sql-semantics/check-macaddr*.test.ts` and the
network access world.

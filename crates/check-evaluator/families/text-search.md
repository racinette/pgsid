# Text search

Files: `tsvector_*.rs`, `tsquery_*.rs`, `ts_rank*.rs`

Text search payloads hold a vector's lexemes in the server's order with their positions and
weights, and a query's nodes with the root of its tree, each with the bytes the server's native
form takes. Reading text beyond ASCII needs a UTF8 server, whose classes and lengths it is read
by; ASCII text needs no encoding, and a position past 32 bits waits on the C library. Input
refuses some text output writes, such as a lexeme a byte too long, so what the server printed is
read by a function of its own. The binary form prints without being made a payload and in any
encoding, since printing only quotes. Queries print alike that differ in how they group a run of
one operator, so identity compares the trees. Run the text search boundary, public range and raw
write suites.

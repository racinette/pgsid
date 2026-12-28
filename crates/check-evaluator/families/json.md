# JSON and JSONB

Files: `json_*.rs`, `jsonb_*.rs`, `jsonpath_*.rs`

JSON payloads are the text, with its kind and depth; JSONB payloads are a tree over the
characters of its normal form, its keys in the order of a UTF8 server. A document nested deeper
than 500 levels is unknown wherever a server reads its text, since the server's stack decides; a
payload already held may be deeper. The key of a JSONB value is its text with the zeros that end
a fraction left out of each number, as its hash leaves them out. Run the JSON and JSONB input
suites and the public JSON value suite.

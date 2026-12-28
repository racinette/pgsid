CREATE TABLE items (
 id integer PRIMARY KEY DEFAULT 1,
 payload jsonb NOT NULL, -- @json Event
 unchecked jsonb,
 maybe jsonb, -- @json Maybe
 literal json NOT NULL DEFAULT 'null', -- @json Maybe
 numbers jsonb, -- @json Numbers
 audit jsonb -- @json Audit
);

CREATE TABLE documents (
  payload jsonb NOT NULL, -- @json Document
  unchecked jsonb NOT NULL,
  forced jsonb NOT NULL, -- @json Document
  maybe jsonb, -- @json MaybeDocument
  strict jsonb -- @json Document
);

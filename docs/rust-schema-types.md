# Rust containers and schema types

Generated Rust gives a type to each array, JSON document, enum, composite type,
domain and table of a database, built from the values of the types they hold.

## Arrays

An array has the number of dimensions its column declares, one unless the
column's dimensions mapping declares another, and is never read for it from
the value. One dimension is a vector of options; a deeper single count is a
wrapper of nested vectors of that depth. Several declared counts are an enum
with a variant of nested vectors for each count, shared by every column that
declares the same counts. An array the server returns with another count fails
to read, naming the dimensions mapping, and an array whose sub-arrays differ in
length is refused before it is sent. The empty array reads as the variant of
the lowest declared count.

## JSON documents

A json or jsonb value is a container of the document's text, decoded into a
Rust type with serde on request, so a document is read without being parsed
and a decoding error belongs to the code that asked for the value. SQL NULL is
the absent option around the container; the JSON null document is a container
whose text is null. Building a document from text accepts only a single JSON
document, and building one from a value encodes it.

## Enums, composite types and domains

A PostgreSQL enum is a Rust enum with one variant for each label, and a
composite type a struct with one optional field for each attribute, both
matched to the server's names. A domain is a newtype over its base type. The
server describes a parameter as the domain but a result column as its base
type, so the newtype accepts either; a domain declared over another domain
wraps that domain's newtype.

## Literal sets

A text or integer column whose stored rows' CHECKs admit only some literals is
an enum of them, named after its table and column, and a domain whose CHECKs
admit only some literals is an enum instead of a newtype. Each variant holds one
admitted value, which it reads and writes as the base type, and a value outside
the set fails to read rather than become a variant no CHECK allows.

## Table rows

Each table is a struct with one field for each column, optional where the
column can hold NULL, and reads itself from a result row by column name.

Such a struct is comparable where every type it holds has an equality; one that
holds a type without one, such as a query or XML, is compared field by field.

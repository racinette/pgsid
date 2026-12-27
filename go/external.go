package pgsid

import (
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5/pgtype"
)

// The base types nothing is known of here beside their names, which are those of extensions and a few of the
// server's own. Each is a type of the generated code, or of this package, that embeds the External of itself.
// A value is the text the server gave for it, and none is made of a text.

// ExternalType is such a type as generated code declares it: its names, and what separates two of its values
// in the text of an array.
type ExternalType struct {
	schema, name string
	delimiter    byte
}

// ExternalTypeOf is the type of a schema with a delimiter. It is for generated code.
func ExternalTypeOf(schema, name, delimiter string) ExternalType {
	return ExternalType{schema: schema, name: name, delimiter: delimiter[0]}
}

func (t ExternalType) printed() string { return printedTypeName(t.schema, t.name) }

func (t ExternalType) zero() error {
	return errors.New("pgsid: the zero value of " + t.printed() + " is no value of it")
}

// External is what a type T that nothing is known of is beside its name. A value is one the server gave, and
// is sent back as it is. The zero value is none, and is refused wherever one is sent, written or held. It is
// not comparable with ==, since whether two values are equal is for the server to say.
type External[T any] struct {
	_    [0]func()
	text string
	held bool
}

// declaredExternal is an external type of the generated code or of this package.
type declaredExternal interface{ External_type() ExternalType }

func externalTypeOf[T any]() ExternalType {
	var zero T
	return any(zero).(declaredExternal).External_type()
}

// anyExternal is a value of any external type.
type anyExternal interface{ given() (string, bool) }

func (e External[T]) given() (string, bool) { return e.text, e.held }

func (e External[T]) present() (string, error) {
	if !e.held {
		return "", externalTypeOf[T]().zero()
	}
	return e.text, nil
}

// Text is the text the server gave for the value, and nothing for the zero value.
func (e External[T]) Text() string { return e.text }

// String is Text.
func (e External[T]) String() string { return e.text }

// IsIdentical is whether the server gave the same text for both. It is not the type's own equality, which may
// hold of two texts: only the server has that.
func (e External[T]) IsIdentical(other T) bool {
	text, held := any(other).(anyExternal).given()
	return e.text == text && e.held == held
}

// TextValue gives the text to pgx, as the server gave it.
func (e External[T]) TextValue() (pgtype.Text, error) {
	text, err := e.present()
	return pgtype.Text{String: text, Valid: err == nil}, err
}

// ScanText reads what the server sent.
func (e *External[T]) ScanText(text pgtype.Text) error {
	if !text.Valid {
		return fmt.Errorf("cannot scan NULL into %s", externalTypeOf[T]().printed())
	}
	e.text, e.held = text.String, true
	return nil
}

// MarshalText is the text, so that encoding/json writes a value as a string. None is read back from one.
func (e External[T]) MarshalText() ([]byte, error) {
	text, err := e.present()
	return []byte(text), err
}

// UnmarshalJSON refuses every value, since the server alone reads the text of one.
func (e *External[T]) UnmarshalJSON([]byte) error { return externalTypeOf[T]().unread() }

// UnmarshalText refuses every text, since the server alone reads one.
func (e *External[T]) UnmarshalText([]byte) error { return externalTypeOf[T]().unread() }

func (t ExternalType) unread() error {
	return errors.New("pgsid: the server alone reads the text of a value of " + t.printed())
}

// arrayElement is an external type as that of an array's elements, of a range's bounds and of a composite's
// fields.
func (External[T]) arrayElement() elementType {
	kind := externalTypeOf[T]()
	text := func(value any) string {
		text, _ := value.(anyExternal).given()
		return text
	}
	return elementType{
		name:      quotedTypeName(kind.name),
		delimiter: kind.delimiter,
		text:      text,
		identical: func(left, right any) bool { return text(left) == text(right) },
		refuse: func(_ Settings, value any) error {
			if _, held := value.(anyExternal).given(); !held {
				return kind.zero()
			}
			return nil
		},
		uncompared: fmt.Sprintf(uncomparedContainer, kind.printed()),
	}
}

// The server's own types of the kind, whose input refuses any text.

// PgNodeTree is a PostgreSQL pg_node_tree, the server's own form of an expression.
type PgNodeTree struct{ External[PgNodeTree] }

// PgNdistinct is a PostgreSQL pg_ndistinct, statistics of columns taken together.
type PgNdistinct struct{ External[PgNdistinct] }

// PgDependencies is a PostgreSQL pg_dependencies, statistics of columns taken together.
type PgDependencies struct{ External[PgDependencies] }

// PgMcvList is a PostgreSQL pg_mcv_list, statistics of columns taken together.
type PgMcvList struct{ External[PgMcvList] }

// PgBrinBloomSummary is a PostgreSQL pg_brin_bloom_summary, what an index holds of a range of pages.
type PgBrinBloomSummary struct{ External[PgBrinBloomSummary] }

// PgBrinMinmaxMultiSummary is a PostgreSQL pg_brin_minmax_multi_summary, what an index holds of a range of
// pages.
type PgBrinMinmaxMultiSummary struct {
	External[PgBrinMinmaxMultiSummary]
}

// Gtsvector is a PostgreSQL gtsvector, the key of an index over text search vectors.
type Gtsvector struct{ External[Gtsvector] }

func builtinExternal(name string) ExternalType { return ExternalTypeOf("pg_catalog", name, ",") }

// External_type is for this package, as is that of the types after it.
func (PgNodeTree) External_type() ExternalType     { return builtinExternal("pg_node_tree") }
func (PgNdistinct) External_type() ExternalType    { return builtinExternal("pg_ndistinct") }
func (PgDependencies) External_type() ExternalType { return builtinExternal("pg_dependencies") }
func (PgMcvList) External_type() ExternalType      { return builtinExternal("pg_mcv_list") }
func (PgBrinBloomSummary) External_type() ExternalType {
	return builtinExternal("pg_brin_bloom_summary")
}
func (PgBrinMinmaxMultiSummary) External_type() ExternalType {
	return builtinExternal("pg_brin_minmax_multi_summary")
}
func (Gtsvector) External_type() ExternalType { return builtinExternal("gtsvector") }

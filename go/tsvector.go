package pgsid

import (
	"database/sql/driver"

	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// Tsvector is a PostgreSQL tsvector: its distinct lexemes in the server's order, each with the
// positions it has in the document. ParseTsvector makes one of text. The zero value is the vector of
// no lexemes. Its fields are unexported, and it is not comparable with ==: Equal is the server's
// equality.
//
// A value read from a row keeps what the server sent, and its lexemes are read when something first
// needs them. Only then does a form that is no tsvector's panic, and a lexeme beyond ASCII from a
// server whose encoding is not known, or is not UTF8, with an UnansweredError.
type Tsvector struct {
	_     [0]func()
	state *textSearchState[checkruntime.TsvectorPayload]
}

// TsvectorLexeme is a lexeme of a Tsvector and its positions.
type TsvectorLexeme struct{ lexeme *checkruntime.TsvectorLexeme }

// TsvectorPosition is a position of a lexeme in the document, with its weight.
type TsvectorPosition struct {
	position uint16
	weight   TsWeight
}

// Text is the lexeme's text.
func (l TsvectorLexeme) Text() string { return l.lexeme.Text }

// Positions are the lexeme's positions, ascending; none where it has none.
func (l TsvectorLexeme) Positions() []TsvectorPosition {
	positions := make([]TsvectorPosition, len(l.lexeme.Positions))
	for index, item := range l.lexeme.Positions {
		positions[index] = TsvectorPosition{uint16(item.Position), TsWeightD - TsWeight(item.Weight)}
	}
	return positions
}

// Position is the position, up to 16383, which stands for every later one.
func (p TsvectorPosition) Position() uint16 { return p.position }
func (p TsvectorPosition) Weight() TsWeight { return p.weight }

// ParseTsvector is the vector of a text, read as tsvector input reads it: lexemes separated by
// spaces, in quotes where they need them, each with its positions after a colon, such as
// 'fat cat':1,2A rat:3. It normalises no word: to_tsvector does, with a configuration only the server
// has.
//
// What the server refuses is refused with its error, a *SQLError. It panics where the settings lack
// the server's encoding, and where a lexeme beyond ASCII is read under one other than UTF8.
func ParseTsvector(settings Settings, text string) (Tsvector, error) {
	state, err := parseTextSearch(&tsvectorType, settings, text)
	return Tsvector{state: state}, err
}

// MustParseTsvector is ParseTsvector for a text known to be one the server takes; it panics on any
// other.
func MustParseTsvector(settings Settings, text string) Tsvector {
	return mustText(ParseTsvector(settings, text))
}

func (v Tsvector) held() *textSearchState[checkruntime.TsvectorPayload] {
	if v.state == nil {
		return madeTextSearch(0, checkruntime.TsvectorPayload{NativeBytes: emptyTextSearchBytes})
	}
	return v.state
}
func (v Tsvector) payload() *checkruntime.TsvectorPayload { return v.held().payload(&tsvectorType) }
func (v Tsvector) serverEncoding() ServerEncoding         { return v.held().encoding }

// String is the server's text, which needs no encoding: 'cat':3 'fat':2,4A.
func (v Tsvector) String() string { return v.held().text(&tsvectorType) }

// Lexemes are the lexemes in the server's order: a shorter one before a longer one it begins, and
// otherwise by their characters.
func (v Tsvector) Lexemes() []TsvectorLexeme {
	payload := v.payload()
	lexemes := make([]TsvectorLexeme, len(payload.Lexemes))
	for index := range payload.Lexemes {
		lexemes[index] = TsvectorLexeme{&payload.Lexemes[index]}
	}
	return lexemes
}

// Len is how many lexemes the vector has.
func (v Tsvector) Len() int { return len(v.payload().Lexemes) }

// Equal is whether the vectors have the same lexemes at the same positions with the same weights.
func (v Tsvector) Equal(other Tsvector) bool { return v.Compare(other) == 0 }

// Compare is -1, 0 or 1, by the server's order, which puts a vector that takes less storage first, so
// it is not alphabetical.
func (v Tsvector) Compare(other Tsvector) int {
	sameEncoding("tsvector_cmp", v.serverEncoding(), other.serverEncoding())
	order := pg_catalog.TsvectorOrder(WrapTsvector(v), WrapTsvector(other))
	if order.Kind != checkruntime.Int4ValueValue {
		panic("pgsid: the evaluator left a tsvector comparison undecided")
	}
	return min(1, max(-1, order.Value))
}

// Key is a string two vectors share exactly when they are equal: the server's text.
func (v Tsvector) Key() string {
	v.payload()
	return v.String()
}

func (v Tsvector) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

func (v Tsvector) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	return v.held().append(&tsvectorType, format, to)
}
func (v *Tsvector) receiveEncoded(carried carriedSettings, format int16, raw []byte) error {
	v.state = receivedTextSearch[checkruntime.TsvectorPayload](carried.encoding, format, raw)
	return nil
}

// Value is the server's text.
func (v Tsvector) Value() (driver.Value, error) { return valueEncoded(v) }

// Scan reads the server's text, without the encoding of its server.
func (v *Tsvector) Scan(source any) error { return scanEncoded(v, source) }

// WrapTsvector is the evaluator's value of a vector.
func WrapTsvector(value Tsvector) checkruntime.TsvectorValue {
	return checkruntime.TsvectorValue{Kind: checkruntime.TsvectorValueValue, Value: *value.payload()}
}

// UnwrapTsvector is the vector of the evaluator's payload.
func UnwrapTsvector(payload checkruntime.TsvectorPayload) Tsvector {
	return Tsvector{state: madeTextSearch(0, payload)}
}

// InputTsvector is a vector as the server reads it from a parameter, given what the server makes of
// its text as it converts it: unknown where the encoding the value carries leaves it undecided.
func InputTsvector(converted checkruntime.TextValue, value Tsvector) checkruntime.TsvectorValue {
	if converted.Kind != checkruntime.TextValueValue {
		return pg_catalog.TsvectorFromTextContext(converted, false)
	}
	if read := value.held().input(&tsvectorType, false); read.state == textSearchValue {
		return checkruntime.TsvectorValue{Kind: checkruntime.TsvectorValueValue, Value: read.payload}
	}
	return checkruntime.TsvectorUnknown()
}

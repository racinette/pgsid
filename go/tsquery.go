package pgsid

import (
	"database/sql/driver"

	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// Tsquery is a PostgreSQL tsquery: a tree of terms, joined by the operators of its text.
// ParseTsquery makes one of text. The zero value is the empty query, which matches nothing. Its fields
// are unexported, and it is not comparable with ==. The server's = calls two queries equal that differ
// in a term's weights or prefix mark, so there is no method for it: IsIdentical tells them apart.
//
// A value read from a row keeps the server's text, and its tree is read when something first needs
// it. Only then does text that is no tsquery panic, and a term beyond ASCII from a server whose
// encoding is not known, or is not UTF8, with an UnansweredError.
type Tsquery struct {
	_     [0]func()
	state *textSearchState[checkruntime.TsqueryPayload]
}

// TsqueryKind is what a node of a Tsquery is: a term or an operator. The zero value is none of them.
type TsqueryKind uint8

const (
	TsqueryTerm TsqueryKind = iota + 1
	TsqueryNot
	TsqueryAnd
	TsqueryOr
	TsqueryPhrase
)

// String is the kind's name.
func (k TsqueryKind) String() string {
	return settingText(uint8(k), []string{"term", "not", "and", "or", "phrase"})
}

// TsqueryNode is a node of a Tsquery's tree. Each method but Kind is of the kinds it names, and
// panics on another.
type TsqueryNode struct {
	tree  *checkruntime.TsqueryPayload
	index int
}

func (n TsqueryNode) node() *checkruntime.TsqueryNode { return &n.tree.Nodes[n.index] }

func (n TsqueryNode) of(method string, kinds ...TsqueryKind) *checkruntime.TsqueryNode {
	for _, kind := range kinds {
		if n.Kind() == kind {
			return n.node()
		}
	}
	panic("pgsid: a tsquery's " + n.Kind().String() + " node has no " + method)
}

func (n TsqueryNode) Kind() TsqueryKind { return TsqueryTerm + TsqueryKind(n.node().Kind) }

// Text is a term's lexeme.
func (n TsqueryNode) Text() string { return n.of("Text", TsqueryTerm).Text }

// Weights are the weights a term matches at, in order; none where it matches at any.
func (n TsqueryNode) Weights() []TsWeight {
	mask := n.of("Weights", TsqueryTerm).Weight
	var weights []TsWeight
	for weight := TsWeightA; weight <= TsWeightD; weight++ {
		if mask&(1<<(TsWeightD-weight)) != 0 {
			weights = append(weights, weight)
		}
	}
	return weights
}

// Prefix is whether a term matches every lexeme it begins.
func (n TsqueryNode) Prefix() bool { return n.of("Prefix", TsqueryTerm).Prefix }

// Distance is a phrase's distance: 1 for <->.
func (n TsqueryNode) Distance() int { return n.of("Distance", TsqueryPhrase).Distance }

// Operand is what a not negates.
func (n TsqueryNode) Operand() TsqueryNode {
	return TsqueryNode{n.tree, n.of("Operand", TsqueryNot).Left}
}

// Left is the first operand of an and, an or, or a phrase.
func (n TsqueryNode) Left() TsqueryNode {
	return TsqueryNode{n.tree, n.of("Left", TsqueryAnd, TsqueryOr, TsqueryPhrase).Left}
}

// Right is the second operand of an and, an or, or a phrase.
func (n TsqueryNode) Right() TsqueryNode {
	return TsqueryNode{n.tree, n.of("Right", TsqueryAnd, TsqueryOr, TsqueryPhrase).Right}
}

// ParseTsquery is the query of a text, read as tsquery input reads it: terms joined by &, |, !, <->
// and <N>, each with its weights and prefix mark after a colon, such as fat & (rat:AB | cat:*). The
// empty text is the empty query. It normalises no word: to_tsquery does, with a configuration only the
// server has.
//
// What the server refuses is refused with its error, a *SQLError. It panics where the settings lack
// the server's encoding, and where a term beyond ASCII is read under one other than UTF8.
func ParseTsquery(settings Settings, text string) (Tsquery, error) {
	state, err := parseTextSearch(&tsqueryType, settings, text)
	return Tsquery{state: state}, err
}

// MustParseTsquery is ParseTsquery for a text known to be one the server takes; it panics on any
// other.
func MustParseTsquery(settings Settings, text string) Tsquery {
	return mustText(ParseTsquery(settings, text))
}

func (v Tsquery) held() *textSearchState[checkruntime.TsqueryPayload] {
	if v.state == nil {
		return madeTextSearch(0, checkruntime.TsqueryPayload{NativeBytes: emptyTextSearchBytes})
	}
	return v.state
}
func (v Tsquery) payload() *checkruntime.TsqueryPayload { return v.held().payload(&tsqueryType) }
func (v Tsquery) serverEncoding() ServerEncoding        { return v.held().encoding }

// String is the server's text, which needs no encoding: 'fat' & ( 'rat' | 'cat' ).
func (v Tsquery) String() string { return v.held().text(&tsqueryType) }

// Root is the node the whole tree hangs from; ok is false of the empty query, which has none.
func (v Tsquery) Root() (node TsqueryNode, ok bool) {
	tree := v.payload()
	if len(tree.Nodes) == 0 {
		return TsqueryNode{}, false
	}
	return TsqueryNode{tree, tree.Root}, true
}

// IsIdentical is whether the trees are the same: the same operators over the same operands in the same
// order, at the same distances, and terms of the same text, weights and prefix mark. Two queries that
// print the same may differ: a & (b & c) and (a & b) & c do.
func (v Tsquery) IsIdentical(other Tsquery) bool {
	return checkruntime.TsqueryIdentical(v.payload(), other.payload())
}

func (v Tsquery) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

func (v Tsquery) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	return v.held().append(&tsqueryType, format, to)
}
func (v *Tsquery) receiveEncoded(carried carriedSettings, format int16, raw []byte) error {
	v.state = receivedTextSearch[checkruntime.TsqueryPayload](carried.encoding, format, raw)
	return nil
}

// Value is a text the server reads as the same tree, which String's may not be: a & (b & c) prints
// without its parentheses.
func (v Tsquery) Value() (driver.Value, error) { return valueEncoded(v) }

// Scan reads the server's text, without the encoding of its server.
func (v *Tsquery) Scan(source any) error { return scanEncoded(v, source) }

// WrapTsquery is the evaluator's value of a query.
func WrapTsquery(value Tsquery) checkruntime.TsqueryValue {
	return checkruntime.TsqueryValue{Kind: checkruntime.TsqueryValueValue, Value: *value.payload()}
}

// UnwrapTsquery is the query of the evaluator's payload.
func UnwrapTsquery(payload checkruntime.TsqueryPayload) Tsquery {
	return Tsquery{state: madeTextSearch(0, payload)}
}

// InputTsquery is a query as the server reads it from a parameter's text, given what the server makes
// of that text as it converts it: refused where the server holds the query and its input refuses the
// text, and unknown where the encoding the value carries leaves it undecided.
func InputTsquery(converted checkruntime.TextValue, value Tsquery) checkruntime.TsqueryValue {
	if converted.Kind != checkruntime.TextValueValue {
		return pg_catalog.TsqueryFromTextContext(converted, false)
	}
	switch read := value.held().input(&tsqueryType, true); read.state {
	case textSearchValue:
		return checkruntime.TsqueryValue{Kind: checkruntime.TsqueryValueValue, Value: read.payload}
	case textSearchRefused:
		return checkruntime.TsqueryValue{Kind: checkruntime.TsqueryValueError, Error: read.refused}
	}
	return checkruntime.TsqueryUnknown()
}

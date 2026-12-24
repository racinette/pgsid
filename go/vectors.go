package pgsid

import (
	"cmp"
	"database/sql/driver"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// vectorState is what the copies of a vector share: its numbers, and the array the evaluator holds it as,
// made once something first needs it.
type vectorState[T any] struct {
	items []T
	once  sync.Once
	array checkruntime.ArrayValue
}

func (s *vectorState[T]) list() []T {
	if s == nil {
		return nil
	}
	return s.items
}
func (s *vectorState[T]) value(oid bool, element func(T) checkruntime.ArrayElement) checkruntime.ArrayValue {
	if s == nil {
		return pg_catalog.CatalogVectorFromElements(nil, oid)
	}
	s.once.Do(func() {
		elements := make([]checkruntime.ArrayElement, len(s.items))
		for index, item := range s.items {
			elements[index] = element(item)
		}
		s.array = pg_catalog.CatalogVectorFromElements(elements, oid)
	})
	return s.array
}

// Int2vector is a PostgreSQL int2vector: a list of smallints, as catalogs hold them. NewInt2vector makes
// one. The zero value is the empty vector; NULL needs the null wrapper. Its field is unexported.
type Int2vector struct {
	_     [0]func()
	state *vectorState[int16]
}

// OIDVector is a PostgreSQL oidvector: a list of OIDs, as catalogs hold them. NewOIDVector makes one. The
// zero value is the empty vector; NULL needs the null wrapper. Its field is unexported.
type OIDVector struct {
	_     [0]func()
	state *vectorState[OID]
}

// NewInt2vector is the vector of a list, which it copies.
func NewInt2vector(items []int16) Int2vector {
	return Int2vector{state: &vectorState[int16]{items: slices.Clone(items)}}
}

// NewOIDVector is the vector of a list, which it copies.
func NewOIDVector(items []OID) OIDVector {
	return OIDVector{state: &vectorState[OID]{items: slices.Clone(items)}}
}

// ParseInt2vector reads text as the server reads an int2vector parameter: smallints separated by spaces.
// What the server refuses is refused with its error, a *SQLError.
func ParseInt2vector(text string) (Int2vector, error) {
	switch read := pg_catalog.CatalogVectorFromText(WrapText(text), false, 0); read.Kind {
	case checkruntime.ArrayValueValue:
		return UnwrapInt2vector(read.Value), nil
	case checkruntime.ArrayValueError:
		return Int2vector{}, refusal(read.Error)
	}
	panic("pgsid: the evaluator read no int2vector of a text")
}

// MustParseInt2vector is ParseInt2vector for a text known to be a vector; it panics on any other.
func MustParseInt2vector(text string) Int2vector { return mustText(ParseInt2vector(text)) }

// ParseOIDVector reads text as the server reads an oidvector parameter: OIDs separated by spaces, of which
// a small negative one wraps: -1 is 4294967295. What the server refuses is refused with its error, a
// *SQLError. It panics where the text turns on the server's C library, as 0b1 does, and the settings lack
// its IdentifierInput.
func ParseOIDVector(settings Settings, text string) (OIDVector, error) {
	switch read := pg_catalog.CatalogVectorFromText(WrapText(text), true, IdentifierInputArgument(settings)); read.Kind {
	case checkruntime.ArrayValueValue:
		return UnwrapOIDVector(read.Value), nil
	case checkruntime.ArrayValueError:
		return OIDVector{}, refusal(read.Error)
	}
	panic(UnansweredError{Function: "oidvector", Reason: "The server's C library decides how it reads a number of the text.", Settings: []string{"identifierInput"}})
}

// MustParseOIDVector is ParseOIDVector for a text known to be a vector; it panics on any other.
func MustParseOIDVector(settings Settings, text string) OIDVector {
	return mustText(ParseOIDVector(settings, text))
}

// Len is how many numbers the vector has.
func (v Int2vector) Len() int { return len(v.state.list()) }

// Len is how many numbers the vector has.
func (v OIDVector) Len() int { return len(v.state.list()) }

// List is the numbers in order, a new slice each time.
func (v Int2vector) List() []int16 { return append([]int16{}, v.state.list()...) }

// List is the numbers in order, a new slice each time.
func (v OIDVector) List() []OID { return append([]OID{}, v.state.list()...) }

// Equal is whether the vectors have the same numbers in the same order, as the server's = tells.
func (v Int2vector) Equal(other Int2vector) bool {
	return slices.Equal(v.state.list(), other.state.list())
}

// Equal is whether the vectors have the same numbers in the same order, as the server's = tells.
func (v OIDVector) Equal(other OIDVector) bool {
	return slices.Equal(v.state.list(), other.state.list())
}

// Compare is -1, 0 or 1, by the server's order: number by number, a shorter vector before a longer one it
// begins, as arrays are ordered.
func (v Int2vector) Compare(other Int2vector) int {
	return slices.Compare(v.state.list(), other.state.list())
}

// Compare is -1, 0 or 1, by the server's order: a shorter vector first, and those of one length number by
// number.
func (v OIDVector) Compare(other OIDVector) int {
	return cmp.Or(cmp.Compare(v.Len(), other.Len()), slices.CompareFunc(v.state.list(), other.state.list(), func(left, right OID) int {
		return cmp.Compare(left.value, right.value)
	}))
}

// Key is a string that is the same for equal vectors alone: the text.
func (v Int2vector) Key() string { return v.String() }

// Key is a string that is the same for equal vectors alone: the text.
func (v OIDVector) Key() string { return v.String() }

func joined[T any](items []T, text func(T) string) string {
	parts := make([]string, len(items))
	for index, item := range items {
		parts[index] = text(item)
	}
	return strings.Join(parts, " ")
}

// String is the server's text: the numbers separated by spaces.
func (v Int2vector) String() string {
	return joined(v.state.list(), func(item int16) string { return strconv.Itoa(int(item)) })
}

// String is the server's text: the numbers separated by spaces.
func (v OIDVector) String() string { return joined(v.state.list(), OID.String) }

// MarshalJSON is a list of the numbers.
func (v Int2vector) MarshalJSON() ([]byte, error) { return json.Marshal(v.List()) }

// MarshalJSON is a list of the numbers.
func (v OIDVector) MarshalJSON() ([]byte, error) { return json.Marshal(v.List()) }

// UnmarshalJSON reads a list of the numbers.
func (v *Int2vector) UnmarshalJSON(data []byte) error {
	var items []int16
	err := json.Unmarshal(data, &items)
	if err == nil {
		*v = NewInt2vector(items)
	}
	return err
}

// UnmarshalJSON reads a list of the numbers.
func (v *OIDVector) UnmarshalJSON(data []byte) error {
	var items []OID
	err := json.Unmarshal(data, &items)
	if err == nil {
		*v = NewOIDVector(items)
	}
	return err
}

// The binary form is that of an array whose lower bound is 0. The server refuses it of an empty vector,
// which it takes as text.
func appendVector[T any](name, text string, format int16, element uint32, items []T, item func([]byte, T) []byte, to []byte) ([]byte, error) {
	if format != pgtype.BinaryFormatCode {
		return append(to, text...), nil
	}
	if len(items) == 0 {
		return nil, fmt.Errorf("pgsid: an empty %s has no binary form the server takes, so COPY cannot send it. The text format, which an INSERT sends it in, can", name)
	}
	for _, header := range []uint32{1, 0, element, uint32(len(items)), 0} {
		to = binary.BigEndian.AppendUint32(to, header)
	}
	for _, value := range items {
		written := item(nil, value)
		to = append(binary.BigEndian.AppendUint32(to, uint32(len(written))), written...)
	}
	return to, nil
}
func receiveVector[T any](name string, format int16, raw []byte, size int, parse func(string) (T, error), of func(uint64) T) (*vectorState[T], error) {
	items := []T{}
	if format != pgtype.BinaryFormatCode {
		for _, field := range strings.Fields(string(raw)) {
			item, err := parse(field)
			if err != nil {
				return nil, malformed(name, raw)
			}
			items = append(items, item)
		}
		return &vectorState[T]{items: items}, nil
	}
	const header = 20
	if len(raw) < header || (len(raw)-header)%(4+size) != 0 {
		return nil, malformed(name, raw)
	}
	for rest := raw[header:]; len(rest) > 0; rest = rest[4+size:] {
		number, err := exactBytes(name, rest[4:4+size], size)
		if err != nil || binary.BigEndian.Uint32(rest) != uint32(size) {
			return nil, malformed(name, raw)
		}
		items = append(items, of(number))
	}
	return &vectorState[T]{items: items}, nil
}

func (v Int2vector) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	return appendVector("int2vector", v.String(), format, pgtype.Int2OID, v.state.list(), func(to []byte, item int16) []byte {
		return binary.BigEndian.AppendUint16(to, uint16(item))
	}, to)
}
func (v OIDVector) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	return appendVector("oidvector", v.String(), format, pgtype.OIDOID, v.state.list(), func(to []byte, item OID) []byte {
		return binary.BigEndian.AppendUint32(to, item.value)
	}, to)
}
func (v *Int2vector) receiveEncoded(_ carriedSettings, format int16, raw []byte) (err error) {
	v.state, err = receiveVector("int2vector", format, raw, 2, func(text string) (int16, error) {
		item, err := strconv.ParseInt(text, 10, 16)
		return int16(item), err
	}, func(number uint64) int16 { return int16(number) })
	return err
}
func (v *OIDVector) receiveEncoded(_ carriedSettings, format int16, raw []byte) (err error) {
	v.state, err = receiveVector("oidvector", format, raw, 4, func(text string) (OID, error) {
		item, err := strconv.ParseUint(text, 10, 32)
		return OID{uint32(item)}, err
	}, func(number uint64) OID { return OID{uint32(number)} })
	return err
}

// Value is the server's text.
func (v Int2vector) Value() (driver.Value, error) { return valueEncoded(v) }

// Value is the server's text.
func (v OIDVector) Value() (driver.Value, error) { return valueEncoded(v) }

// Scan reads the server's text.
func (v *Int2vector) Scan(source any) error { return scanEncoded(v, source) }

// Scan reads the server's text.
func (v *OIDVector) Scan(source any) error { return scanEncoded(v, source) }

// WrapInt2vector is the array the evaluator holds the vector as, made once.
func WrapInt2vector(value Int2vector) checkruntime.ArrayValue {
	return value.state.value(false, func(item int16) checkruntime.ArrayElement {
		return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementInt2, Int2: int(item)}
	})
}

// WrapOIDVector is the array the evaluator holds the vector as, made once.
func WrapOIDVector(value OIDVector) checkruntime.ArrayValue {
	return value.state.value(true, func(item OID) checkruntime.ArrayElement {
		return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementOid, Oid: int64(item.value)}
	})
}

// UnwrapInt2vector is the vector of the evaluator's array.
func UnwrapInt2vector(payload checkruntime.ArrayPayload) Int2vector {
	items := make([]int16, len(payload.Elements))
	for index, element := range payload.Elements {
		items[index] = int16(element.Int2)
	}
	return Int2vector{state: &vectorState[int16]{items: items}}
}

// UnwrapOIDVector is the vector of the evaluator's array.
func UnwrapOIDVector(payload checkruntime.ArrayPayload) OIDVector {
	items := make([]OID, len(payload.Elements))
	for index, element := range payload.Elements {
		items[index] = UnwrapOID(element.Oid)
	}
	return OIDVector{state: &vectorState[OID]{items: items}}
}

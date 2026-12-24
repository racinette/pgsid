package pgsid

import (
	"encoding/hex"
	"fmt"
	"math"
	"reflect"
	"slices"
	"strings"

	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// What a container does with its elements, by their type: an array reads, prints and compares each
// element through these.

// textKind is the text type an element type is, or is a domain over; none for any other type.
type textKind uint8

const (
	noText textKind = iota
	plainText
	varcharText
	bpcharText
	nameText
	// Strings that hold values of a type that is not one of text.
	unknownText
)

func (k textKind) String() string {
	return []string{"", "text", "varchar", "bpchar", "name", "text"}[k]
}

func (k textKind) defaultCollation() Collation {
	if k == nameText {
		return CollationC()
	}
	return CollationDefault()
}

// comparison is how two elements of text are compared: whether the spaces that end them count for
// nothing, and the collation.
type comparison struct {
	text, padded bool
	collation    Collation
}

const uncomparedContainer = "Values of the type %s are not compared here."

// ElementType is what an array does with the elements of a Go type. It is for generated code, whose
// types of enums, domains and composites have a method that gives theirs.
type ElementType struct {
	// The name of the type, as the server's messages have it.
	name string
	// Whether a setting of the session changes the text the server writes for a value.
	session bool
	// Whether an array separates its elements by semicolons.
	semicolons bool
	// The canonical text of a value, which no setting changes.
	text      func(value any) string
	identical func(left, right any) bool
	// PostgreSQL's equality, with a string two values share exactly when they are equal, and its order;
	// nil where the type lacks the operator.
	equal   func(left, right any, under comparison) bool
	key     func(value any, under comparison) string
	compare func(left, right any, under comparison) int
	// The value of a text, as the server reads it; beneath a domain, whose constraints have those of the
	// domains it is over. Nil where text of the type is not read here.
	parse func(settings Settings, text string, beneath bool) (any, error)
	// The error refusing a value a constructor is given, and that refusing a NULL.
	refuse     func(value any) error
	refuseNull func(settings Settings) error
	// The text type, whether the type is a domain, and the collation of a domain with one of its own.
	kind      textKind
	domain    bool
	collation Null[Collation]
	// A value of text as its string, and the reverse.
	unwrap func(value any) string
	wrap   func(text string) any
	// A copy of a value whose holder can change it in place, as Go's byte slices are; nil for the others.
	owned func(value any) any
	// Gives a value read, by its address, the collations of the types within it.
	settle func(target any)
	// Why the elements are not compared here, where the server may have the operators.
	uncompared string
}

// declaredElement is a type of the generated code.
type declaredElement interface{ Array_element() ElementType }

// ownElement is a generic type of this package.
type ownElement interface{ arrayElement() ElementType }

type printedValue interface{ String() string }

func printed[T printedValue](name string, identical func(left, right T) bool, parse func(settings Settings, text string) (T, error)) ElementType {
	element := ElementType{
		name:      name,
		text:      func(value any) string { return value.(T).String() },
		identical: func(left, right any) bool { return identical(left.(T), right.(T)) },
	}
	if parse != nil {
		element.parse = func(settings Settings, text string, _ bool) (any, error) { return parse(settings, text) }
	}
	return element
}

// Types without an operator, whose values are told apart by their own IsIdentical.
func unequal[T interface {
	printedValue
	IsIdentical(T) bool
}](name string, parse func(settings Settings, text string) (T, error)) ElementType {
	return printed(name, func(left, right T) bool { return left.IsIdentical(right) }, parse)
}

type orderedValue[T any] interface {
	printedValue
	Equal(T) bool
	Compare(T) int
	Key() string
}

func ordered[T orderedValue[T]](name string, parse func(settings Settings, text string) (T, error)) ElementType {
	element := printed(name, func(left, right T) bool { return left.Equal(right) }, parse)
	element.equal = func(left, right any, _ comparison) bool { return left.(T).Equal(right.(T)) }
	element.key = func(value any, _ comparison) string { return value.(T).Key() }
	element.compare = func(left, right any, _ comparison) int { return left.(T).Compare(right.(T)) }
	return element
}

// Types whose equal values may differ, as 1.0 and 1.00 do.
func distinct[T interface {
	orderedValue[T]
	IsIdentical(T) bool
}](name string, parse func(settings Settings, text string) (T, error)) ElementType {
	element := ordered(name, parse)
	element.identical = func(left, right any) bool { return left.(T).IsIdentical(right.(T)) }
	return element
}

// Types whose values are compared as Go compares them.
func plainlyCompared[T interface {
	comparable
	printedValue
}](name string, parse func(settings Settings, text string) (T, error)) ElementType {
	element := printed(name, func(left, right T) bool { return left == right }, parse)
	element.equal = func(left, right any, _ comparison) bool { return left.(T) == right.(T) }
	element.key = func(value any, _ comparison) string { return value.(T).String() }
	return element
}

// Types the evaluator compares by a function of the server.
func evaluated[T any](
	name string,
	text func(T) string,
	key func(T) string,
	compare func(left, right T) checkruntime.Int4Value,
	parse func(settings Settings, text string) (T, error),
) ElementType {
	order := func(left, right any) int { return compare(left.(T), right.(T)).Value }
	return ElementType{
		name:      name,
		text:      func(value any) string { return text(value.(T)) },
		identical: func(left, right any) bool { return text(left.(T)) == text(right.(T)) },
		equal:     func(left, right any, _ comparison) bool { return order(left, right) == 0 },
		key:       func(value any, _ comparison) string { return key(value.(T)) },
		compare:   func(left, right any, _ comparison) int { return order(left, right) },
		parse:     func(settings Settings, text string, _ bool) (any, error) { return parse(settings, text) },
	}
}

// identicalFloats is whether two floats are the same bits, or are both NaN, of which PostgreSQL has one.
func identicalFloats[T float32 | float64](left, right any) bool {
	first, second := float64(left.(T)), float64(right.(T))
	return math.IsNaN(first) && math.IsNaN(second) || math.Float64bits(first) == math.Float64bits(second)
}

func alone[T any](parse func(text string) (T, error)) func(Settings, string) (T, error) {
	return func(_ Settings, text string) (T, error) { return parse(text) }
}

func inSession(element ElementType) ElementType {
	element.session = true
	return element
}

// elementRead is the value the evaluator read of an element's text, or its refusal. It panics where the
// text leaves it undecided, naming the settings its reading turns on that are absent.
func elementRead[T any](name string, settings Settings, value, refused bool, failure checkruntime.SqlError, of func() T, waits ...string) (T, error) {
	var none T
	switch {
	case value:
		return of(), nil
	case refused:
		return none, refusal(failure)
	}
	panic(UnansweredError{Function: name, Reason: "How the server reads the text of an element is not known.", Settings: AbsentSettings(settings, waits...)})
}

func integerElement[T int16 | int32 | int64](name string, bits int) ElementType {
	return ElementType{
		name:      name,
		text:      func(value any) string { return fmt.Sprint(value) },
		identical: func(left, right any) bool { return left == right },
		equal:     func(left, right any, _ comparison) bool { return left == right },
		key:       func(value any, _ comparison) string { return fmt.Sprint(value) },
		compare: func(left, right any, _ comparison) int {
			left_, right_ := left.(T), right.(T)
			return boolIndex(left_ > right_) - boolIndex(left_ < right_)
		},
		parse: func(settings Settings, text string, _ bool) (any, error) {
			read := pg_catalog.ScalarIntegerFromText(WrapText(text), bits)
			return elementRead(name, settings, read.Kind == checkruntime.Int8ValueValue, read.Kind == checkruntime.Int8ValueError, read.Error, func() T { return T(read.Value) })
		},
	}
}

func identifierElement[T interface {
	comparable
	printedValue
}, V any](name string, read func(text checkruntime.TextValue, input int) (V, bool, bool, checkruntime.SqlError), of func(V) T, order func(T) uint64) ElementType {
	element := plainlyCompared(name, func(settings Settings, text string) (T, error) {
		value, known, refused, failure := read(WrapText(text), IdentifierInputArgument(settings))
		return elementRead(name, settings, known, refused, failure, func() T { return of(value) }, "identifierInput")
	})
	if order != nil {
		element.compare = func(left, right any, _ comparison) int {
			first, second := order(left.(T)), order(right.(T))
			return boolIndex(first > second) - boolIndex(first < second)
		}
	}
	return element
}

func aliasElement[T interface {
	printedValue
	IsIdentical(T) bool
}, P interface {
	*T
	UnmarshalText([]byte) error
}](name string) ElementType {
	return unequal(name, func(_ Settings, text string) (value T, err error) {
		err = P(&value).UnmarshalText([]byte(text))
		return value, err
	})
}

func float4Text(value float32) string {
	return pg_catalog.Float4OutputContext(WrapFloat4(value), 1, true).Value
}
func float8Text(value float64) string {
	return pg_catalog.Float8OutputContext(WrapFloat8(value), 1, true).Value
}
func byteaText(value []byte) string { return `\x` + hex.EncodeToString(value) }

// The two zeros are equal.
func unsigned[T float32 | float64](text func(T) string) func(T) string {
	return func(value T) string {
		if value == 0 {
			value = 0
		}
		return text(value)
	}
}

func textElement(kind textKind) ElementType {
	return ElementType{
		name:      kind.String(),
		kind:      kind,
		text:      func(value any) string { return value.(string) },
		identical: func(left, right any) bool { return left == right },
		equal:     func(left, right any, under comparison) bool { return textEqual(left.(string), right.(string), under) },
		key:       func(value any, under comparison) string { return textKey(value.(string), under) },
		compare:   func(left, right any, under comparison) int { return textCompare(left.(string), right.(string), under) },
		parse: func(settings Settings, text string, _ bool) (any, error) {
			_, err := settledEncoding(kind.String(), settings, text)
			return text, err
		},
		unwrap: func(value any) string { return value.(string) },
		wrap:   func(text string) any { return text },
	}
}

// Text compared as bpchar is without the spaces that end it.
func textEqual(left, right string, under comparison) bool {
	if !under.padded {
		return left == right
	}
	return pg_catalog.BpchareqNpys(WrapText(left), WrapText(right)).Value
}
func textKey(value string, under comparison) string {
	if !under.padded {
		return value
	}
	return pg_catalog.TextVc4r(WrapText(value)).Value
}

// The order there is, which is the collation C's, compares characters by their code points.
func textCompare(left, right string, under comparison) int {
	if under.text {
		CollationOrder("btarraycmp", under.collation)
	}
	if under.padded {
		return pg_catalog.BpcharcmpB8vl(WrapText(left), WrapText(right), false, true).Value
	}
	return pg_catalog.BttextcmpPuxw(WrapText(left), WrapText(right), false, true).Value
}

// elementOf is the element type of a Go type: one of this package, one the generated code declares, or
// one an application maps a type to, whose values are told apart and printed as the driver has them.
func elementOf[T any]() ElementType {
	var zero T
	switch value := any(zero).(type) {
	case declaredElement:
		return value.Array_element()
	case ownElement:
		return value.arrayElement()
	case string:
		return textElement(plainText)
	case int16:
		return integerElement[int16]("smallint", 16)
	case int32:
		return integerElement[int32]("integer", 32)
	case int64:
		return integerElement[int64]("bigint", 64)
	case bool:
		text := func(value any) string {
			if value.(bool) {
				return "t"
			}
			return "f"
		}
		return ElementType{
			name:      "boolean",
			text:      text,
			identical: func(left, right any) bool { return left == right },
			equal:     func(left, right any, _ comparison) bool { return left == right },
			key:       func(value any, _ comparison) string { return text(value) },
			compare: func(left, right any, _ comparison) int {
				return boolIndex(left.(bool)) - boolIndex(right.(bool))
			},
			parse: func(settings Settings, text string, _ bool) (any, error) {
				read := pg_catalog.ScalarBooleanFromText(WrapText(text))
				return elementRead("bool", settings, read.Kind == checkruntime.BoolValueValue, read.Kind == checkruntime.BoolValueError, read.Error, func() bool { return read.Value })
			},
		}
	case float32:
		element := evaluated("real", float4Text, unsigned(float4Text), func(left, right float32) checkruntime.Int4Value {
			return pg_catalog.Btfloat4cmpYfof(WrapFloat4(left), WrapFloat4(right))
		}, func(settings Settings, text string) (float32, error) {
			read := pg_catalog.Float4FromText(WrapText(text))
			if read.Kind == checkruntime.Float4ValueUnspecifiedNan {
				return float32(math.NaN()), nil
			}
			return elementRead("float4", settings, read.Kind == checkruntime.Float4ValueValue, read.Kind == checkruntime.Float4ValueError, read.Error, func() float32 { return UnwrapFloat4(read.Value) })
		})
		element.identical = identicalFloats[float32]
		return element
	case float64:
		element := evaluated("double precision", float8Text, unsigned(float8Text), func(left, right float64) checkruntime.Int4Value {
			return pg_catalog.Btfloat8cmpAdn1(WrapFloat8(left), WrapFloat8(right))
		}, func(settings Settings, text string) (float64, error) {
			read := pg_catalog.Float8FromText(WrapText(text))
			if read.Kind == checkruntime.Float8ValueUnspecifiedNan {
				return math.NaN(), nil
			}
			return elementRead("float8", settings, read.Kind == checkruntime.Float8ValueValue, read.Kind == checkruntime.Float8ValueError, read.Error, func() float64 { return UnwrapFloat8(read.Value) })
		})
		element.identical = identicalFloats[float64]
		return element
	case []byte:
		element := evaluated("bytea", byteaText, byteaText, func(left, right []byte) checkruntime.Int4Value {
			return pg_catalog.Byteacmp2x4q(WrapBytea(left), WrapBytea(right), false, true)
		}, func(settings Settings, text string) ([]byte, error) {
			read := pg_catalog.ByteaFromText(WrapText(text))
			return elementRead("bytea", settings, read.Kind == checkruntime.ByteaValueValue, read.Kind == checkruntime.ByteaValueError, read.Error, func() []byte { return UnwrapBytea(read.Value) })
		})
		element.owned = func(value any) any { return slices.Clone(value.([]byte)) }
		return element
	case UUID:
		return evaluated("uuid", UUID.String, UUID.String, func(left, right UUID) checkruntime.Int4Value {
			return pg_catalog.UuidCmp6t9k(WrapUUID(left), WrapUUID(right), true)
		}, alone(ParseUUID))
	case OID:
		return identifierElement("oid", func(text checkruntime.TextValue, input int) (int64, bool, bool, checkruntime.SqlError) {
			read := pg_catalog.OidFromText(text, input)
			return read.Value, read.Kind == checkruntime.OidValueValue, read.Kind == checkruntime.OidValueError, read.Error
		}, UnwrapOID, func(value OID) uint64 { return uint64(value.value) })
	case XID:
		return identifierElement("xid", func(text checkruntime.TextValue, input int) (int64, bool, bool, checkruntime.SqlError) {
			read := pg_catalog.XidFromText(text, input)
			return read.Value, read.Kind == checkruntime.XidValueValue, read.Kind == checkruntime.XidValueError, read.Error
		}, UnwrapXID, nil)
	case CID:
		return identifierElement("cid", func(text checkruntime.TextValue, input int) (int64, bool, bool, checkruntime.SqlError) {
			read := pg_catalog.CidFromText(text, input)
			return read.Value, read.Kind == checkruntime.CidValueValue, read.Kind == checkruntime.CidValueError, read.Error
		}, UnwrapCID, nil)
	case XID8:
		return identifierElement("xid8", func(text checkruntime.TextValue, input int) (int64, bool, bool, checkruntime.SqlError) {
			read := pg_catalog.Xid8FromText(text, input)
			return read.Value, read.Kind == checkruntime.Xid8ValueValue, read.Kind == checkruntime.Xid8ValueError, read.Error
		}, UnwrapXID8, func(value XID8) uint64 { return value.value })
	case Numeric:
		return distinct("numeric", alone(ParseNumeric))
	case Date:
		return inSession(ordered("date", alone(ParseDate)))
	case Time:
		return ordered("time without time zone", alone(ParseTime))
	case Timetz:
		return ordered("time with time zone", alone(ParseTimetz))
	case Timestamp:
		return inSession(ordered("timestamp without time zone", alone(ParseTimestamp)))
	case Timestamptz:
		return inSession(ordered("timestamp with time zone", alone(ParseTimestamptz)))
	case Interval:
		return inSession(distinct("interval", alone(ParseInterval)))
	case Money:
		return inSession(ordered("money", func(settings Settings, text string) (Money, error) {
			read := pg_catalog.MoneyFromTextContext(WrapText(text), MoneyLocaleCArgument(settings))
			return elementRead("money", settings, read.Kind == checkruntime.MoneyValueValue, read.Kind == checkruntime.MoneyValueError, read.Error, func() Money { return UnwrapMoney(read.Value) }, "moneyLocale")
		}))
	case Inet:
		return ordered("inet", alone(ParseInet))
	case Cidr:
		return ordered("cidr", alone(ParseCidr))
	case Macaddr:
		return ordered("macaddr", alone(ParseMacaddr))
	case Macaddr8:
		return ordered("macaddr8", alone(ParseMacaddr8))
	case Bit:
		return ordered("bit", alone(ParseBit))
	case Varbit:
		return ordered("bit varying", alone(ParseVarbit))
	case Char:
		return ordered(`"char"`, ParseChar)
	case LSN:
		return ordered("pg_lsn", alone(ParseLSN))
	case TID:
		return ordered("tid", ParseTID)
	case Int2vector:
		return ordered("int2vector", alone(ParseInt2vector))
	case OIDVector:
		return ordered("oidvector", ParseOIDVector)
	case Tsvector:
		return ordered("tsvector", ParseTsvector)
	case Tsquery:
		return unequal("tsquery", ParseTsquery)
	case JSONPath:
		return unequal("jsonpath", ParseJSONPath)
	case XML:
		return unequal("xml", func(settings Settings, text string) (XML, error) {
			switch knownSetting(settings.XMLOption) {
			case XMLOptionContent:
				return ParseXMLContent(settings, text)
			case XMLOptionDocument:
				return ParseXMLDocument(settings, text)
			}
			panic(UnansweredError{Function: "xml", Reason: "Whether the text is content or a document is not known.", Settings: []string{"xmlOption"}})
		})
	case ACLItem:
		return unequal("aclitem", func(settings Settings, text string) (ACLItem, error) { return ACLItemFromText(settings, text), nil })
	case Refcursor:
		return unequal("refcursor", func(_ Settings, text string) (Refcursor, error) { return NewRefcursor(text), nil })
	case PgSnapshot:
		return unequal("pg_snapshot", alone(ParsePgSnapshot))
	case TxidSnapshot:
		return unequal("txid_snapshot", alone(ParseTxidSnapshot))
	case Point:
		return unequal("point", alone(ParsePoint))
	case Line:
		return unequal("line", alone(ParseLine))
	case Lseg:
		return unequal("lseg", alone(ParseLseg))
	case Box:
		element := unequal("box", alone(ParseBox))
		element.semicolons = true
		return element
	case Path:
		return unequal("path", alone(ParsePath))
	case Polygon:
		return unequal("polygon", alone(ParsePolygon))
	case Circle:
		return unequal("circle", alone(ParseCircle))
	case Regproc:
		return aliasElement[Regproc]("regproc")
	case Regprocedure:
		return aliasElement[Regprocedure]("regprocedure")
	case Regoper:
		return aliasElement[Regoper]("regoper")
	case Regoperator:
		return aliasElement[Regoperator]("regoperator")
	case Regclass:
		return aliasElement[Regclass]("regclass")
	case Regtype:
		return aliasElement[Regtype]("regtype")
	case Regconfig:
		return aliasElement[Regconfig]("regconfig")
	case Regdictionary:
		return aliasElement[Regdictionary]("regdictionary")
	case Regnamespace:
		return aliasElement[Regnamespace]("regnamespace")
	case Regrole:
		return aliasElement[Regrole]("regrole")
	case Regcollation:
		return aliasElement[Regcollation]("regcollation")
	}
	return ElementType{
		name:    reflect.TypeFor[T]().String(),
		session: true,
		text: func(value any) string {
			text, err := elementText(value)
			if err != nil {
				panic(fmt.Sprintf("pgsid: a %T has no text: %v", value, err))
			}
			return text
		},
		identical:  reflect.DeepEqual,
		uncompared: fmt.Sprintf(uncomparedContainer, reflect.TypeFor[T]()),
	}
}

func (JSON[T]) arrayElement() ElementType { return unequal("json", ParseJSON[T]) }
func (JSONB[T]) arrayElement() ElementType {
	element := unequal("jsonb", ParseJSONB[T])
	element.equal = func(left, right any, _ comparison) bool { return left.(JSONB[T]).Equal(right.(JSONB[T])) }
	element.key = func(value any, _ comparison) string { return value.(JSONB[T]).Key() }
	return element
}

// quotedPart is a part of a composite or a bound of a range as either is printed, in quotes where one of
// `special` or a space is in it.
func quotedPart(text, special string) string {
	if text != "" && !strings.ContainsAny(text, "\"\\(), \t\n\r\v\f"+special) {
		return text
	}
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `""`).Replace(text) + `"`
}

func identicalBounds[T any](item ElementType, left, right Bound[T]) bool {
	return left.present == right.present && left.inclusive == right.inclusive && (!left.present || item.identical(left.value, right.value))
}

func (Range[T]) arrayElement() ElementType {
	item := elementOf[T]()
	element := ElementType{
		name:       "anyrange",
		session:    item.session,
		uncompared: "Ranges are not compared here.",
		text: func(value any) string {
			held := value.(Range[T])
			if held.empty {
				return "empty"
			}
			bound := func(end Bound[T]) string {
				if !end.present {
					return ""
				}
				return quotedPart(item.text(end.value), "[]")
			}
			return "(["[boolIndex(held.lower.inclusive):][:1] + bound(held.lower) + "," + bound(held.upper) + ")]"[boolIndex(held.upper.inclusive):][:1]
		},
		identical: func(left, right any) bool {
			first, second := left.(Range[T]), right.(Range[T])
			return first.empty == second.empty && (first.empty || identicalBounds(item, first.lower, second.lower) && identicalBounds(item, first.upper, second.upper))
		},
	}
	if item.settle != nil {
		element.settle = func(target any) {
			held := target.(*Range[T])
			item.settle(&held.lower.value)
			item.settle(&held.upper.value)
		}
	}
	if item.owned != nil {
		element.owned = func(value any) any {
			held := value.(Range[T])
			held.lower.value = item.owned(held.lower.value).(T)
			held.upper.value = item.owned(held.upper.value).(T)
			return held
		}
	}
	return element
}

func (Multirange[T]) arrayElement() ElementType {
	item := Range[T]{}.arrayElement()
	element := ElementType{
		name:       "anymultirange",
		session:    item.session,
		uncompared: "Multiranges are not compared here.",
		text: func(value any) string {
			ranges := value.(Multirange[T])
			parts := make([]string, len(ranges))
			for index, held := range ranges {
				parts[index] = item.text(held)
			}
			return "{" + strings.Join(parts, ",") + "}"
		},
		identical: func(left, right any) bool {
			first, second := left.(Multirange[T]), right.(Multirange[T])
			if len(first) != len(second) {
				return false
			}
			for index := range first {
				if !item.identical(first[index], second[index]) {
					return false
				}
			}
			return true
		},
		owned: func(value any) any {
			ranges := slices.Clone(value.(Multirange[T]))
			if item.owned != nil {
				for index, held := range ranges {
					ranges[index] = item.owned(held).(Range[T])
				}
			}
			return ranges
		},
	}
	if item.settle != nil {
		element.settle = func(target any) {
			for index := range *target.(*Multirange[T]) {
				item.settle(&(*target.(*Multirange[T]))[index])
			}
		}
	}
	return element
}

// EnumElement is the element type of an enum of these labels, in the enum's order. It is for generated
// code, as are DomainElement and CompositeElement.
func EnumElement[E ~string](name string, labels ...E) ElementType {
	refused := func(label E) error {
		return NewSQLError("22P02", "invalid input value for enum "+name+`: "`+string(label)+`"`)
	}
	place := func(value any) int {
		for index, label := range labels {
			if label == value.(E) {
				return index
			}
		}
		panic(refused(value.(E)))
	}
	refuse := func(value any) error {
		for _, label := range labels {
			if label == value.(E) {
				return nil
			}
		}
		return refused(value.(E))
	}
	return ElementType{
		name:      name,
		text:      func(value any) string { return string(value.(E)) },
		identical: func(left, right any) bool { return left == right },
		equal:     func(left, right any, _ comparison) bool { return left == right },
		key:       func(value any, _ comparison) string { return string(value.(E)) },
		compare: func(left, right any, _ comparison) int {
			first, second := place(left), place(right)
			return boolIndex(first > second) - boolIndex(first < second)
		},
		parse: func(_ Settings, text string, _ bool) (any, error) {
			value := E(text)
			return value, refuse(value)
		},
		refuse: refuse,
	}
}

// DomainParts is what an array needs to know of a domain.
type DomainParts[D any] struct {
	Name string
	// The text type the domain is over, where it is one.
	Text string
	// The error of the first constraint, of the domain or of one it is over, that refuses a value or a
	// NULL; nil where none does. Nil itself where there is no constraint.
	Refuse func(settings Settings, value Null[D]) error
	// The collation of a domain over text, the zero one for any other.
	Collation Collation
}

// DomainElement is the element type of a domain D, whose elements are its base type's: of the Go type B,
// which the two functions convert it to and from.
func DomainElement[D, B any](toBase func(D) B, ofBase func(B) D, parts DomainParts[D]) ElementType {
	base := elementOf[B]()
	element := base
	element.name, element.domain = parts.Name, true
	of := func(value any) any { return toBase(value.(D)) }
	element.text = func(value any) string { return base.text(of(value)) }
	element.identical = func(left, right any) bool { return base.identical(of(left), of(right)) }
	if base.equal != nil {
		element.equal = func(left, right any, under comparison) bool { return base.equal(of(left), of(right), under) }
		element.key = func(value any, under comparison) string { return base.key(of(value), under) }
	}
	if base.compare != nil {
		element.compare = func(left, right any, under comparison) int { return base.compare(of(left), of(right), under) }
	}
	if base.parse != nil {
		element.parse = func(settings Settings, text string, beneath bool) (any, error) {
			read, err := base.parse(settings, text, true)
			if err != nil {
				return nil, err
			}
			value := ofBase(read.(B))
			if parts.Refuse != nil && !beneath {
				err = parts.Refuse(settings, Null[D]{V: value, Valid: true})
			}
			return value, err
		}
	}
	if base.refuse != nil {
		element.refuse = func(value any) error { return base.refuse(of(value)) }
	}
	element.refuseNull = nil
	if parts.Refuse != nil {
		element.refuseNull = func(settings Settings) error { return parts.Refuse(settings, Null[D]{}) }
	}
	if base.kind == plainText && !base.domain {
		element.kind = unknownText
	}
	for _, kind := range []textKind{plainText, varcharText, bpcharText, nameText} {
		if kind.String() == parts.Text {
			element.kind = kind
		}
	}
	if parts.Collation.parts.Name != "" {
		element.collation = Null[Collation]{V: parts.Collation, Valid: true}
	}
	if base.kind != noText {
		element.unwrap = func(value any) string { return base.unwrap(of(value)) }
		element.wrap = func(text string) any { return ofBase(base.wrap(text).(B)) }
	}
	if base.owned != nil {
		element.owned = func(value any) any { return ofBase(base.owned(of(value)).(B)) }
	}
	if base.settle != nil {
		element.settle = func(target any) {
			value := toBase(*target.(*D))
			base.settle(&value)
			*target.(*D) = ofBase(value)
		}
	}
	return element
}

// DomainRefusal is the error of the first constraint of a domain that refuses a value, of those its input
// meets in this order. It panics where one that is undecided here comes first.
func DomainRefusal(domain string, evaluations []CheckEvaluation, err error) error {
	if err != nil {
		return err
	}
	for _, evaluation := range evaluations {
		value, failure := evaluation.Result()
		switch failure := failure.(type) {
		case *SQLError:
			return failure
		case *UndecidedDatabase:
			panic(UnansweredError{Function: domain, Reason: failure.Reason(), Settings: failure.Waits()})
		case *Unsupported:
			panic(UnansweredError{Function: domain, Reason: failure.Reason()})
		}
		if value.Valid && !value.V {
			return NewSQLError("23514", "value for domain "+domain+` violates check constraint "`+evaluation.Constraint()+`"`)
		}
	}
	return nil
}

// ElementField is a field of a composite, by its address.
type ElementField struct {
	text      func() (string, bool)
	identical func(other ElementField) bool
	value     any
	settle    func()
	own       func()
	session   bool
}

// FieldElement is a field of a composite, which may be NULL.
func FieldElement[T any](field *Null[T]) ElementField {
	item := elementOf[T]()
	element := ElementField{
		value:   field,
		session: item.session,
		text: func() (string, bool) {
			if !field.Valid {
				return "", false
			}
			return item.text(field.V), true
		},
		identical: func(other ElementField) bool {
			against := other.value.(*Null[T])
			return field.Valid == against.Valid && (!field.Valid || item.identical(field.V, against.V))
		},
	}
	if item.owned != nil {
		element.own = func() {
			if field.Valid {
				field.V = item.owned(field.V).(T)
			}
		}
	}
	if item.settle != nil {
		element.settle = func() {
			if field.Valid {
				item.settle(&field.V)
			}
		}
	}
	return element
}

// TextArrayField is a field that is an array of text, whose collation the composite's type declares.
func TextArrayField[T any](field *Null[T], collation Collation) ElementField {
	element := FieldElement(field)
	element.settle = func() { CarryCollation(field, collation) }
	return element
}

// CompositeElement is the element type of a composite of these fields.
func CompositeElement[C any](name string, fields func(*C) []ElementField) ElementType {
	var none C
	element := ElementType{
		name:       name,
		uncompared: "Composites are not compared here.",
		text: func(value any) string {
			held := value.(C)
			parts := fields(&held)
			texts := make([]string, len(parts))
			for index, part := range parts {
				if text, present := part.text(); present {
					texts[index] = quotedPart(text, "")
				}
			}
			return "(" + strings.Join(texts, ",") + ")"
		},
		identical: func(left, right any) bool {
			first, second := left.(C), right.(C)
			against := fields(&second)
			for index, part := range fields(&first) {
				if !part.identical(against[index]) {
					return false
				}
			}
			return true
		},
	}
	settled, owned := false, false
	for _, part := range fields(&none) {
		element.session = element.session || part.session
		settled = settled || part.settle != nil
		owned = owned || part.own != nil
	}
	if owned {
		element.owned = func(value any) any {
			held := value.(C)
			for _, part := range fields(&held) {
				if part.own != nil {
					part.own()
				}
			}
			return held
		}
	}
	if settled {
		element.settle = func(target any) {
			for _, part := range fields(target.(*C)) {
				if part.settle != nil {
					part.settle()
				}
			}
		}
	}
	return element
}

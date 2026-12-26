package pgsid

import (
	"database/sql/driver"
	"fmt"
	"reflect"
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgtype"
)

// The server's encoding as a value that carries it has it: from the settings where a constructor makes
// it, and from its connection's where a row is read. A value read through a connection that does not
// know it has the zero encoding, which only an operation that turns on it minds.

// carriedSettings is what a value takes from the settings and keeps: the server's encoding, the
// database's default collation, which orders the strings of a jsonb, and the most bytes an identifier
// has, which bounds a role's name in an aclitem.
type carriedSettings struct {
	encoding        ServerEncoding
	collation       Collation
	identifierLimit Null[MaxIdentifierBytes]
}

func carriedOf(settings Settings) carriedSettings {
	return carriedSettings{knownSetting(settings.ServerEncoding), CollationDefault().within(settings), settings.MaxIdentifierBytes}
}

// undecidedEncoding is the panic of an operation that turns on how the server holds a value's text.
func undecidedEncoding(function string, encoding ServerEncoding) UnansweredError {
	reason := "The server's encoding is not known."
	if encoding.Valid() {
		reason = "Text beyond ASCII is not evaluated under the server encoding " + encoding.String() + "."
	}
	return UnansweredError{Function: function, Reason: reason, Settings: []string{"serverEncoding"}}
}

// settledEncoding is the encoding a constructor of the type gives its value, of a string the server
// can hold, or the server's error refusing it. It panics where the settings lack the encoding.
func settledEncoding(name string, settings Settings, value string) (ServerEncoding, error) {
	encoding := knownSetting(settings.ServerEncoding)
	if !encoding.Valid() {
		panic(undecidedEncoding(name, encoding))
	}
	if refused, _ := TextRefusal(value, settings); refused != nil {
		return encoding, refused
	}
	return encoding, nil
}

// sameEncoding panics for an operation on values of two servers, which hold one text differently. A
// value whose encoding is not known passes with any other.
func sameEncoding(function string, left, right ServerEncoding) {
	if left.Valid() && right.Valid() && left != right {
		panic(UnansweredError{Function: function, Reason: "Its operands are of two server encodings, " + left.String() + " and " + right.String() + "."})
	}
}

// EncodedValue is a value that carries the encoding of its server.
type EncodedValue interface{ serverEncoding() ServerEncoding }

// ValueSettings is the settings a value is checked under: those given, with the encoding the value
// carries where they lack one. It is for generated code.
func ValueSettings(settings Settings, value EncodedValue) Settings {
	if encoding := value.serverEncoding(); !settings.ServerEncoding.Valid && encoding.Valid() {
		settings.ServerEncoding = Null[ServerEncoding]{V: encoding, Valid: true}
	}
	return settings
}

// encodedCodec exchanges a value of this package as the server's own form of it, with the settings of its type map's server, and any other Go type as the codec it holds does.
// The types that hold the type keep a pointer to the codec, so the settings given to it later are
// theirs too.
type encodedCodec struct {
	pgtype.Codec
	// Read as a value of an array or a composite is, which any goroutine may do.
	given atomic.Pointer[carriedSettings]
}

// carryingCodec is an encodedCodec or a codec built on one.
type carryingCodec interface{ carry(*carriedSettings) }

func (c *encodedCodec) carry(carried *carriedSettings) { c.given.Store(carried) }

func (c *encodedCodec) carried() carriedSettings { return givenSettings(&c.given) }

func givenSettings(given *atomic.Pointer[carriedSettings]) carriedSettings {
	if carried := given.Load(); carried != nil {
		return *carried
	}
	return carriedSettings{}
}

// carryingCodecOf is the codec itself, or the one generated code has wrapped, where it is one.
func carryingCodecOf(codec pgtype.Codec) (carryingCodec, bool) {
	for {
		if carrying, ok := codec.(carryingCodec); ok {
			return carrying, true
		}
		wrapped, ok := codec.(interface{ Unwrap() pgtype.Codec })
		if !ok {
			return nil, false
		}
		codec = wrapped.Unwrap()
	}
}

type encodedSource interface {
	appendEncoded(connection ServerEncoding, format int16, to []byte) ([]byte, error)
}
type encodedTarget interface {
	receiveEncoded(carried carriedSettings, format int16, raw []byte) error
}

var encodedTargetType, declaredDomainType = reflect.TypeFor[encodedTarget](), reflect.TypeFor[declaredDomain]()

// The null wrappers a type map takes apart itself where a codec has no plan for them.
type nullWrapperTarget interface {
	SQLTarget() any
	SetSQLValid(bool)
}
type nullWrapperValue interface {
	SQLValid() bool
	SQLUnderlying() any
}

func (c *encodedCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	switch value.(type) {
	case encodedSource:
		return encodedPlan{c, format}
	case nullWrapperValue, declaredDomain:
		return nil
	}
	return c.Codec.PlanEncode(m, oid, format, value)
}

func (c *encodedCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	switch target.(type) {
	case encodedTarget:
		return encodedPlan{c, format}
	case nullWrapperTarget, declaredDomain:
		return nil
	}
	// The type map takes a pointer to a pointer apart too, for the NULL it can hold.
	if held := reflect.TypeOf(target); held != nil && held.Kind() == reflect.Pointer && (held.Elem().Implements(encodedTargetType) || held.Elem().Implements(declaredDomainType)) {
		return nil
	}
	return c.Codec.PlanScan(m, oid, format, target)
}

type encodedPlan struct {
	codec  *encodedCodec
	format int16
}

func (p encodedPlan) Encode(value any, to []byte) ([]byte, error) {
	return value.(encodedSource).appendEncoded(p.codec.carried().encoding, p.format, to)
}

func (p encodedPlan) Scan(from []byte, target any) error {
	if from == nil {
		return fmt.Errorf("cannot scan NULL into %T", target)
	}
	return target.(encodedTarget).receiveEncoded(p.codec.carried(), p.format, from)
}

// RegisterCarriedSettings gives the codecs of a type map the settings of its connection's server that
// the values read through it then carry: its encoding, its database's default collation and the most
// bytes an identifier has. It is for generated code; RegisterSettings gives them with the others.
func RegisterCarriedSettings(m *pgtype.Map, settings Settings) {
	registerTextSearch(m)
	registerXML(m)
	registerJSON(m)
	registerSystem(m)
	containers := containersOf(m)
	carried := &carriedSettings{}
	*carried = carriedOf(settings)
	if containers != nil {
		containers.given.Store(carried)
		containers.nulls.Store(ArrayNullsArgument(settings) == 1)
	}
	for _, oid := range []uint32{pgtype.TSVectorOID, tsqueryOID, pgtype.XMLOID, pgtype.JSONOID, pgtype.JSONBOID, pgtype.JSONPathOID, pgtype.ACLItemOID} {
		if known, ok := m.TypeForOID(oid); ok {
			if codec, ok := carryingCodecOf(known.Codec); ok {
				codec.carry(carried)
			}
		}
	}
}

// scanEncoded is the text database/sql or a type map without this package's codecs gives.
func scanEncoded(target encodedTarget, source any) error {
	switch source := source.(type) {
	case string:
		return target.receiveEncoded(carriedSettings{}, pgtype.TextFormatCode, []byte(source))
	case []byte:
		return target.receiveEncoded(carriedSettings{}, pgtype.TextFormatCode, source)
	}
	return fmt.Errorf("cannot scan %T into %T", source, target)
}

func valueEncoded(value encodedSource) (driver.Value, error) {
	text, err := value.appendEncoded(0, pgtype.TextFormatCode, nil)
	return string(text), err
}

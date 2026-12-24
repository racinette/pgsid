package pgsid

import (
	"database/sql/driver"
	"errors"
	"fmt"
	"sync"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// XML is a PostgreSQL xml value: a document, or content, which may hold several elements or text
// alone. ParseXMLDocument and ParseXMLContent make one of text; no other call does, since the
// session's xmloption decides which of the two the server reads a bare text as. The zero value is the
// empty content. Its fields are unexported, and it is not comparable with ==: the server has no
// equality for xml. IsIdentical compares the text held.
type XML struct {
	_     [0]func()
	state *xmlState
}

// xmlState is what the copies of a value share.
type xmlState struct {
	encoding ServerEncoding
	// The text the server stores, or the one it sent, which it prints without some declarations.
	text     string
	received bool
	once     sync.Once
	document bool
	// The server's XML library decides whether the value is a document.
	library bool
}

var emptyXML = &xmlState{}

func (v XML) held() *xmlState {
	if v.state == nil {
		return emptyXML
	}
	return v.state
}
func (v XML) serverEncoding() ServerEncoding { return v.held().encoding }

const (
	xmlDocumentMode = 1
	xmlContentMode  = 2
)

func parseXML(settings Settings, text string, mode int) (XML, error) {
	encoding, err := settledEncoding("xml", settings, text)
	if err != nil {
		return XML{}, err
	}
	// Whether a text is well formed is the same in every encoding that holds it.
	switch read := pg_catalog.XmlFromTextContext(checkruntime.MakeTextValue(text), mode, true); read.Kind {
	case checkruntime.XmlValueValue:
		return XML{state: &xmlState{encoding: encoding, text: read.Value}}, nil
	case checkruntime.XmlValueError:
		return XML{}, refusal(read.Error)
	}
	panic(xmlLibraryDecides("xml"))
}

func xmlLibraryDecides(function string) UnansweredError {
	return UnansweredError{Function: function, Reason: "The server's XML library decides whether it takes the text: it may refuse the encoding the declaration names, or a byte order mark."}
}

// ParseXMLDocument is the document of a text, read as XMLPARSE(DOCUMENT …) reads it: one element,
// with comments and processing instructions beside it. The text is kept as written.
//
// What the server refuses is refused with its error, a *SQLError, without the parser's detail. It
// panics where the settings lack the server's encoding, and with an UnansweredError where the
// server's XML library may refuse the text: for a byte order mark it begins with, or for the encoding
// its declaration names, unless that is UTF-8, UTF-16, ISO-8859-1 or US-ASCII.
func ParseXMLDocument(settings Settings, text string) (XML, error) {
	return parseXML(settings, text, xmlDocumentMode)
}

// ParseXMLContent is the content of a text, read as XMLPARSE(CONTENT …) reads it: elements and text
// side by side, or nothing, and a document too. The text is kept as written. It refuses and panics as
// ParseXMLDocument does, but a declaration may name any encoding unless the text has a DOCTYPE, and
// a byte order mark is text.
func ParseXMLContent(settings Settings, text string) (XML, error) {
	return parseXML(settings, text, xmlContentMode)
}

// MustParseXMLDocument is ParseXMLDocument for a text known to be a document; it panics on any other.
func MustParseXMLDocument(settings Settings, text string) XML {
	return mustText(ParseXMLDocument(settings, text))
}

// MustParseXMLContent is ParseXMLContent for a text known to be content; it panics on any other.
func MustParseXMLContent(settings Settings, text string) XML {
	return mustText(ParseXMLContent(settings, text))
}

// String is what the server prints: the text, without a declaration of version 1.0 or an encoding
// alone.
func (v XML) String() string {
	held := v.held()
	if held.received {
		return held.text
	}
	text := pg_catalog.XmlToOutputText(WrapXML(v))
	if text.Kind != checkruntime.TextValueValue {
		panic("pgsid: the evaluator wrote no text for an xml value")
	}
	return text.Value
}

// IsDocument is whether the value is one document, as the server's IS DOCUMENT tells. It panics with an
// UnansweredError where the server's XML library may refuse the text, as ParseXMLDocument does.
func (v XML) IsDocument() bool {
	document, decided := v.documentAnswer()
	if !decided {
		panic(xmlLibraryDecides("IS DOCUMENT"))
	}
	return document
}

// documentAnswer is whether the value is a document, and whether that is decided here: the server's XML
// library decides it otherwise.
func (v XML) documentAnswer() (bool, bool) {
	held := v.held()
	held.once.Do(func() {
		read := pg_catalog.XmlIsDocumentContext(WrapXML(v), true)
		held.document, held.library = read.Value, read.Kind != checkruntime.BoolValueValue
	})
	return held.document, !held.library
}

// IsIdentical is whether the values hold the same text, a declaration included: <a/> and <a></a>
// differ, and so do a value and what the server sends back of it, where it drops the declaration.
func (v XML) IsIdentical(other XML) bool { return v.held().text == other.held().text }

func (v XML) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

func (v XML) appendEncoded(connection ServerEncoding, format int16, to []byte) ([]byte, error) {
	held := v.held()
	if format == pgtype.TextFormatCode {
		return append(to, held.text...), nil
	}
	if !connection.Valid() {
		connection = held.encoding
	}
	return appendBinaryXML(connection, held.text, to)
}

// appendBinaryXML writes a text in the encoding its declaration names, which the server reads the
// binary form in, or fails where that would not make the server store the same text.
func appendBinaryXML(encoding ServerEncoding, text string, to []byte) ([]byte, error) {
	sent := pg_catalog.XmlToBinary(WrapText(text), encodingArgument(encoding))
	switch sent.Kind {
	case checkruntime.ByteaValueValue:
		return append(to, sent.Value...), nil
	case checkruntime.ByteaValueError:
		return nil, fmt.Errorf("pgsid: an xml value cannot be sent in the binary format: %s. The text format, which an INSERT sends it in, takes any declaration", checkruntime.SqlErrorMessage(sent.Error).Message)
	}
	return nil, errors.New("pgsid: an xml value of an invalid text cannot be sent in the binary format")
}
func (v *XML) receiveEncoded(carried carriedSettings, _ int16, raw []byte) error {
	v.state = &xmlState{encoding: carried.encoding, text: string(raw), received: true}
	return nil
}

// Value is the text the server stores.
func (v XML) Value() (driver.Value, error) { return valueEncoded(v) }

// Scan reads the server's text, without the encoding of its server.
func (v *XML) Scan(source any) error { return scanEncoded(v, source) }

// WrapXML is the evaluator's value of an xml value.
func WrapXML(value XML) checkruntime.XmlValue {
	return checkruntime.XmlValue{Kind: checkruntime.XmlValueValue, Value: value.held().text}
}

// UnwrapXML is the xml value of a text the server stores.
func UnwrapXML(payload string) XML { return XML{state: &xmlState{text: payload}} }

// documentRefusal is the error a session whose xmloption is document reads a value with that is none.
func (v XML) documentRefusal() checkruntime.SqlError {
	read := pg_catalog.XmlFromTextContext(checkruntime.MakeTextValue(v.held().text), xmlDocumentMode, true)
	if read.Kind != checkruntime.XmlValueError {
		panic("pgsid: the evaluator read an xml content as a document")
	}
	return read.Error
}

// InputXML is a value as a session of the settings reads it from a parameter's text, given what the
// server makes of that text as it converts it. The text is not parsed again: only a session whose
// xmloption is document refuses it, where it is none, and where the settings do not tell the option such
// a value is known only not to be NULL, as is one that the server's XML library may refuse.
func InputXML(settings Settings, converted checkruntime.TextValue, value XML) checkruntime.XmlValue {
	switch converted.Kind {
	case checkruntime.TextValueValue:
	case checkruntime.TextValueError:
		return checkruntime.XmlValue{Kind: checkruntime.XmlValueError, Error: converted.Error}
	default:
		return checkruntime.XmlUnknown()
	}
	option := knownSetting(settings.XMLOption)
	if option == XMLOptionContent {
		return WrapXML(value)
	}
	document, decided := value.documentAnswer()
	switch {
	case !decided:
		return checkruntime.MakeXmlKnowledge(checkruntime.BoolUnknown(), checkruntime.MakeBoolValue(true))
	case document:
		return WrapXML(value)
	case option == XMLOptionDocument:
		return checkruntime.XmlValue{Kind: checkruntime.XmlValueError, Error: value.documentRefusal()}
	}
	return checkruntime.MakeXmlKnowledge(checkruntime.MakeBoolValue(false), checkruntime.MakeBoolValue(true))
}

// registerXML has a type map exchange xml as text alone: the server reads the binary form in the
// encoding a declaration of the text names, and not in the client's.
func registerXML(m *pgtype.Map) {
	wrapCodec(m, pgtype.XMLOID, [][2]uint32{{pgtype.XMLArrayOID, pgtype.XMLOID}}, func(codec pgtype.Codec) pgtype.Codec {
		return &xmlCodec{encodedCodec{Codec: codec}}
	})
}

// xmlCodec sends xml as text wherever a format is chosen. COPY sends every value in the binary format,
// without asking.
type xmlCodec struct{ encodedCodec }

func (c *xmlCodec) FormatSupported(format int16) bool {
	return format == pgtype.TextFormatCode && c.Codec.FormatSupported(format)
}

func (c *xmlCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	if format == pgtype.BinaryFormatCode {
		switch value.(type) {
		case string, []byte:
			return binaryXMLPlan{c}
		}
	}
	return c.encodedCodec.PlanEncode(m, oid, format, value)
}

// DecodeValue is the XML of a text. pgx decodes one into no value, which its COPY then sends as NULL
// in place of a value that has no binary form.
func (c *xmlCodec) DecodeValue(_ *pgtype.Map, _ uint32, format int16, raw []byte) (any, error) {
	if raw == nil {
		return nil, nil
	}
	var value XML
	err := value.receiveEncoded(c.carried(), format, raw)
	return value, err
}

type binaryXMLPlan struct{ codec *xmlCodec }

func (p binaryXMLPlan) Encode(value any, to []byte) ([]byte, error) {
	switch value := value.(type) {
	case string:
		return appendBinaryXML(p.codec.carried().encoding, value, to)
	case []byte:
		if value == nil {
			return nil, nil
		}
		return appendBinaryXML(p.codec.carried().encoding, string(value), to)
	}
	return nil, fmt.Errorf("pgsid: %T is no xml text", value)
}

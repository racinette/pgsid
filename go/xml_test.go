package pgsid_test

import (
	"encoding/json"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	"github.com/racinette/pgsid/go/checkruntime"
)

func xmlSettings(option string) pgsid.Settings {
	settings := pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}}
	if option != "" {
		settings.XMLOption = pgsid.Null[pgsid.XMLOption]{V: pgsid.MustParseXMLOption(option), Valid: true}
	}
	return settings
}

func TestXMLHoldsItsText(t *testing.T) {
	const declared = `<?xml version="1.0"?><a/>`
	value := pgsid.MustParseXMLDocument(xmlSettings(""), declared)
	text, _ := json.Marshal(value)
	if value.String() != "<a/>" || string(text) != `"\u003ca/\u003e"` {
		t.Errorf("%s, %s", value, text)
	}
	if held, _ := value.Value(); held != declared {
		t.Error(held)
	}
	if value.IsIdentical(pgsid.MustParseXMLContent(xmlSettings(""), "<a/>")) {
		t.Error("a declaration is not told apart")
	}
	var zero pgsid.XML
	if zero.String() != "" || zero.IsDocument() || !zero.IsIdentical(pgsid.MustParseXMLContent(xmlSettings(""), "")) {
		t.Error("the zero value is not the empty content")
	}
	defer func() {
		if recover() == nil {
			t.Error("a refused text makes a value")
		}
	}()
	pgsid.MustParseXMLDocument(xmlSettings(""), "abc")
}

func TestXMLThroughATypeMap(t *testing.T) {
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	if format := m.FormatCodeForOID(pgtype.XMLArrayOID); format != pgtype.TextFormatCode {
		t.Errorf("an array of xml is sent in format %d", format)
	}
	// A text no server sends shows that nothing reads it.
	for _, text := range []string{"<a/>", "\n<a <b"} {
		var read pgsid.XML
		if err := m.Scan(pgtype.XMLOID, pgtype.TextFormatCode, []byte(text), &read); err != nil {
			t.Fatal(err)
		}
		sent, err := m.Encode(pgtype.XMLOID, pgtype.TextFormatCode, read, nil)
		if err != nil || read.String() != text || string(sent) != text {
			t.Errorf("%q, %q, %v", read, sent, err)
		}
	}
	var many []*pgsid.XML
	if err := m.Scan(pgtype.XMLArrayOID, pgtype.TextFormatCode, []byte(`{<a/>,NULL}`), &many); err != nil || many[0].String() != "<a/>" || many[1] != nil {
		t.Errorf("%v, %v", many, err)
	}
	// Any other Go type is read as the map's own codec reads it.
	var document struct {
		Text string `xml:",chardata"`
	}
	if err := m.Scan(pgtype.XMLOID, pgtype.TextFormatCode, []byte(`<a>b</a>`), &document); err != nil || document.Text != "b" {
		t.Errorf("%+v, %v", document, err)
	}
}

func TestXMLAsACheckReadsIt(t *testing.T) {
	text := checkruntime.MakeTextValue("abc")
	content, document := pgsid.MustParseXMLContent(xmlSettings(""), "abc"), pgsid.MustParseXMLContent(xmlSettings(""), "<a/>")
	for option, kind := range map[string]checkruntime.XmlValueKind{"": checkruntime.XmlValueNonNull, "content": checkruntime.XmlValueValue, "document": checkruntime.XmlValueError} {
		if read := pgsid.InputXML(xmlSettings(option), text, content); read.Kind != kind {
			t.Errorf("content under %q is read as %v", option, read.Kind)
		}
		if read := pgsid.InputXML(xmlSettings(option), text, document); read.Kind != checkruntime.XmlValueValue {
			t.Errorf("a document under %q is read as %v", option, read.Kind)
		}
	}
}

// Whether libxml2 takes an encoding or a byte order mark that not every one takes is for the server to say.
func TestXMLTheLibraryDecides(t *testing.T) {
	for _, text := range []string{`<?xml version="1.0" encoding="EUC_JP"?><a/>`, "\ufeff<a/>"} {
		value := pgsid.MustParseXMLContent(xmlSettings(""), text)
		for option, kind := range map[string]checkruntime.XmlValueKind{"": checkruntime.XmlValueNonNull, "content": checkruntime.XmlValueValue, "document": checkruntime.XmlValueNonNull} {
			if read := pgsid.InputXML(xmlSettings(option), checkruntime.MakeTextValue(text), value); read.Kind != kind {
				t.Errorf("under %q it is read as %v", option, read.Kind)
			}
		}
		mustBeUnanswered(t, "IS DOCUMENT", func() { value.IsDocument() })
		mustBeUnanswered(t, "IS DOCUMENT", func() { value.IsDocument() })
		mustBeUnanswered(t, "xml", func() { _, _ = pgsid.ParseXMLDocument(xmlSettings(""), text) })
	}
	if pgsid.MustParseXMLContent(xmlSettings(""), "\ufeff<a/><b/>").IsDocument() {
		t.Error("a mark makes two elements a document")
	}
	for _, text := range []string{"\ufeff<a/><b/>", "\ufeff\ufeff<a/>", "\ufeff"} {
		if _, err := pgsid.ParseXMLDocument(xmlSettings(""), text); err == nil {
			t.Errorf("%q is a document", text)
		}
	}
}

// COPY sends every value in the binary format, which the server reads in the encoding declared.
func TestXMLInTheBinaryFormat(t *testing.T) {
	encoded := func(encoding pgsid.ServerEncoding, value any) (string, error) {
		m := pgtype.NewMap()
		pgsid.RegisterCodecs(m)
		pgsid.RegisterCarriedSettings(m, pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: encoding, Valid: encoding.Valid()}})
		sent, err := m.Encode(pgtype.XMLOID, pgtype.BinaryFormatCode, value, nil)
		return string(sent), err
	}
	const head, tail = `<?xml version="1.0" encoding="latin-1"?><a>`, "</a>"
	value := pgsid.MustParseXMLContent(xmlSettings(""), head+"é"+tail)
	for _, value := range []any{value, head + "é" + tail, []byte(head + "é" + tail)} {
		if sent, err := encoded(pgsid.ServerEncodingLATIN1, value); err != nil || sent != head+"\xe9"+tail {
			t.Errorf("%T is sent as %q, %v", value, sent, err)
		}
		if _, err := encoded(pgsid.ServerEncodingSQLASCII, value); err == nil {
			t.Errorf("%T is sent to a server that converts nothing", value)
		}
	}
	// The encoding the value carries stands in where the connection's is not known.
	if sent, err := encoded(0, value); err != nil || sent != head+"\xe9"+tail {
		t.Errorf("%q, %v", sent, err)
	}
	if _, err := encoded(0, head+"é"+tail); err == nil {
		t.Error("a string is sent though how the server reads it is not known")
	}
	// What a map decodes for itself keeps its text, which COPY may encode again.
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	known, _ := m.TypeForOID(pgtype.XMLOID)
	if read, err := known.Codec.DecodeValue(m, pgtype.XMLOID, pgtype.TextFormatCode, []byte("<a/>")); err != nil || read.(pgsid.XML).String() != "<a/>" {
		t.Errorf("%v, %v", read, err)
	}
}

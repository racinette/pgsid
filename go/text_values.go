package pgsid

import checkruntime "github.com/racinette/pgsid/go/checkruntime"

// The values of the text types are for functions: a column gives a plain string, and a parameter
// takes one. Each is made of a string by its constructors, which refuse what the server's encoding
// cannot hold, and its fields are unexported. A zero value is none any server has.

type textValue struct {
	// Two values are compared by a function, which reads the collation.
	_         [0]func()
	value     string
	encoding  ServerEncoding
	collation Collation
}

func newTextValue(name string, settings Settings, value string, collation Collation) (textValue, error) {
	encoding := knownSetting(settings.ServerEncoding)
	if !encoding.Valid() {
		panic(UnansweredError{Function: name, Reason: "The server's encoding is not known.", Settings: []string{"serverEncoding"}})
	}
	if converted := convertText(value, encoding); converted.Kind == checkruntime.TextConversionRefused {
		return textValue{}, refusal(converted.Refused)
	}
	return textValue{value: value, encoding: encoding, collation: collation.within(settings)}, nil
}

func mustText[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

// Text is a text for a function: its string, the server's encoding and its collation.
type Text struct{ held textValue }

// NewText is the text of a string, with the database's default collation, which has those of its
// parts the settings give. A string the server refuses to read is refused with its error, a
// *SQLError. It panics where the settings lack the server's encoding.
func NewText(settings Settings, value string) (Text, error) {
	return NewTextWithCollation(settings, value, CollationDefault())
}

// NewTextWithCollation is NewText with the collation given. The database's default takes from the
// settings the parts it lacks.
func NewTextWithCollation(settings Settings, value string, collation Collation) (Text, error) {
	held, err := newTextValue("text", settings, value, collation)
	return Text{held}, err
}

// MustNewText is NewText for a string known to be one the server takes; it panics on any other.
func MustNewText(settings Settings, value string) Text { return mustText(NewText(settings, value)) }

// MustNewTextWithCollation is NewTextWithCollation for a string known to be one the server takes;
// it panics on any other.
func MustNewTextWithCollation(settings Settings, value string, collation Collation) Text {
	return mustText(NewTextWithCollation(settings, value, collation))
}

func (v Text) String() string { return v.held.value }

// Encoding is the encoding of the server the value is of.
func (v Text) Encoding() ServerEncoding { return v.held.encoding }
func (v Text) Collation() Collation     { return v.held.collation }
func (v Text) isTextArgument()          {}

// Varchar is a varchar for a function: its string, the server's encoding and its collation. A
// length limit stays with the column.
type Varchar struct{ held textValue }

// NewVarchar is the varchar of a string, with the database's default collation, which has those of
// its parts the settings give. A string the server refuses to read is refused with its error, a
// *SQLError. It panics where the settings lack the server's encoding.
func NewVarchar(settings Settings, value string) (Varchar, error) {
	return NewVarcharWithCollation(settings, value, CollationDefault())
}

// NewVarcharWithCollation is NewVarchar with the collation given, as for NewTextWithCollation.
func NewVarcharWithCollation(settings Settings, value string, collation Collation) (Varchar, error) {
	held, err := newTextValue("varchar", settings, value, collation)
	return Varchar{held}, err
}

// MustNewVarchar is NewVarchar for a string known to be one the server takes; it panics on any
// other.
func MustNewVarchar(settings Settings, value string) Varchar {
	return mustText(NewVarchar(settings, value))
}

// MustNewVarcharWithCollation is NewVarcharWithCollation for a string known to be one the server
// takes; it panics on any other.
func MustNewVarcharWithCollation(settings Settings, value string, collation Collation) Varchar {
	return mustText(NewVarcharWithCollation(settings, value, collation))
}

func (v Varchar) String() string { return v.held.value }

// Encoding is the encoding of the server the value is of.
func (v Varchar) Encoding() ServerEncoding { return v.held.encoding }
func (v Varchar) Collation() Collation     { return v.held.collation }
func (v Varchar) isTextArgument()          {}

// Bpchar is a bpchar for a function: its string, the server's encoding and its collation. A length
// stays with the column.
type Bpchar struct{ held textValue }

// NewBpchar is the bpchar of a string, with the database's default collation, which has those of
// its parts the settings give. A string the server refuses to read is refused with its error, a
// *SQLError. It panics where the settings lack the server's encoding.
func NewBpchar(settings Settings, value string) (Bpchar, error) {
	return NewBpcharWithCollation(settings, value, CollationDefault())
}

// NewBpcharWithCollation is NewBpchar with the collation given, as for NewTextWithCollation.
func NewBpcharWithCollation(settings Settings, value string, collation Collation) (Bpchar, error) {
	held, err := newTextValue("bpchar", settings, value, collation)
	return Bpchar{held}, err
}

// MustNewBpchar is NewBpchar for a string known to be one the server takes; it panics on any
// other.
func MustNewBpchar(settings Settings, value string) Bpchar {
	return mustText(NewBpchar(settings, value))
}

// MustNewBpcharWithCollation is NewBpcharWithCollation for a string known to be one the server
// takes; it panics on any other.
func MustNewBpcharWithCollation(settings Settings, value string, collation Collation) Bpchar {
	return mustText(NewBpcharWithCollation(settings, value, collation))
}

func (v Bpchar) String() string { return v.held.value }

// Encoding is the encoding of the server the value is of.
func (v Bpchar) Encoding() ServerEncoding { return v.held.encoding }
func (v Bpchar) Collation() Collation     { return v.held.collation }
func (v Bpchar) isTextArgument()          {}

// Name is a name for a function: its string, the server's encoding and its collation. A string
// longer than the server's limit on an identifier's bytes is cut to it, at the end of a character.
type Name struct{ held textValue }

// NewName is the name of a string, with the collation C. A string the server refuses to read is
// refused with its error, a *SQLError. It panics where the settings lack the server's encoding, or
// lack MaxIdentifierBytes and the string may be longer.
func NewName(settings Settings, value string) (Name, error) {
	return NewNameWithCollation(settings, value, CollationC())
}

// NewNameWithCollation is NewName with the collation given, as for NewTextWithCollation.
func NewNameWithCollation(settings Settings, value string, collation Collation) (Name, error) {
	held, err := newTextValue("name", settings, value, collation)
	if err != nil {
		return Name{}, err
	}
	held.value = identifier(settings, held)
	return Name{held}, nil
}

// MustNewName is NewName for a string known to be one the server takes; it panics on any other.
func MustNewName(settings Settings, value string) Name { return mustText(NewName(settings, value)) }

// MustNewNameWithCollation is NewNameWithCollation for a string known to be one the server takes;
// it panics on any other.
func MustNewNameWithCollation(settings Settings, value string, collation Collation) Name {
	return mustText(NewNameWithCollation(settings, value, collation))
}

func (v Name) String() string { return v.held.value }

// Encoding is the encoding of the server the value is of.
func (v Name) Encoding() ServerEncoding { return v.held.encoding }
func (v Name) Collation() Collation     { return v.held.collation }
func (v Name) isTextArgument()          {}

// identifier is the bytes of a name the server keeps.
func identifier(settings Settings, held textValue) string {
	limit := IdentifierLimitArgument(settings)
	kept := checkruntime.NameFromEncodedText(checkruntime.MakeTextValue(held.value), limit, encodingArgument(held.encoding))
	if kept.Kind == checkruntime.TextValueValue {
		return kept.Value
	}
	if limit < 0 {
		panic(UnansweredError{Function: "name", Reason: "The server's limit on an identifier's bytes is not known.", Settings: []string{"maxIdentifierBytes"}})
	}
	panic(UnansweredError{Function: "name", Reason: "The server cuts the text within the bytes of a character, which no string holds."})
}

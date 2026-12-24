package pgsid

import (
	"database/sql/driver"
	"errors"
	"sync"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// ACLItem is a PostgreSQL aclitem: privileges one role grants another, as reader=r/postgres. The zero value
// is the empty text, which the server refuses. Its fields are unexported, and it is not comparable with ==:
// the server's = compares the identifiers of the roles, which the value does not hold. IsIdentical compares
// the texts.
type ACLItem struct {
	_     [0]func()
	state *aclitemState
}

// aclitemState is what the copies of a value share: the text, what decides whether a role's name is too
// long, and the evaluator's value, read of the text once.
type aclitemState struct {
	text     string
	encoding ServerEncoding
	limit    Null[MaxIdentifierBytes]
	once     sync.Once
	read     checkruntime.AclitemValue
}

func (v ACLItem) held() *aclitemState {
	if v.state == nil {
		return &aclitemState{}
	}
	return v.state
}

// ACLItemFromText is the aclitem of a text. Nothing is read of it here, since only the server knows its
// roles: it refuses a text that is none when it is sent. The value takes the settings' ServerEncoding and
// MaxIdentifierBytes, which tell whether a role's name is too long.
func ACLItemFromText(settings Settings, text string) ACLItem {
	return ACLItem{state: &aclitemState{text: text, encoding: knownSetting(settings.ServerEncoding), limit: settings.MaxIdentifierBytes}}
}

// String is the text, as it was given or as the server printed it.
func (v ACLItem) String() string { return v.held().text }

// IsIdentical is whether the texts are the same.
func (v ACLItem) IsIdentical(other ACLItem) bool { return v.String() == other.String() }

func (v ACLItem) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

func (v ACLItem) serverEncoding() ServerEncoding { return v.held().encoding }
func (v ACLItem) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	if format == pgtype.BinaryFormatCode {
		return nil, errors.New("pgsid: aclitem has no binary form, so COPY cannot send it. The text format, which an INSERT sends it in, can")
	}
	return append(to, v.String()...), nil
}
func (v *ACLItem) receiveEncoded(carried carriedSettings, _ int16, raw []byte) error {
	v.state = &aclitemState{text: string(raw), encoding: carried.encoding, limit: carried.identifierLimit}
	return nil
}

// Value is the text.
func (v ACLItem) Value() (driver.Value, error) { return v.String(), nil }

// Scan reads the server's text, without the settings of its server.
func (v *ACLItem) Scan(source any) error { return scanEncoded(v, source) }

func readACLItem(text checkruntime.TextValue, limit Null[MaxIdentifierBytes], encoding ServerEncoding) checkruntime.AclitemValue {
	return pg_catalog.AclitemFromTextEncoding(text, IdentifierLimitArgument(Settings{MaxIdentifierBytes: limit}), encodingArgument(encoding))
}

// WrapACLItem is the value of its text's input under the settings the value carries: the error of the
// server's input where the text is none, and unknown where it names a role, which only the server knows.
func WrapACLItem(value ACLItem) checkruntime.AclitemValue {
	held := value.held()
	held.once.Do(func() { held.read = readACLItem(WrapText(held.text), held.limit, held.encoding) })
	return held.read
}

// InputACLItem is a value as the server of the settings reads it from a parameter's text, given what the
// server makes of that text as it converts it. It is for generated code.
func InputACLItem(settings Settings, converted checkruntime.TextValue, value ACLItem) checkruntime.AclitemValue {
	held := value.held()
	limit, encoding := settings.MaxIdentifierBytes, knownSetting(ValueSettings(settings, value).ServerEncoding)
	if converted.Kind == checkruntime.TextValueValue && limit == held.limit && encoding == held.encoding {
		return WrapACLItem(value)
	}
	return readACLItem(converted, limit, encoding)
}

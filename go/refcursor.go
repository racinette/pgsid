package pgsid

import "database/sql/driver"

// Refcursor is a PostgreSQL refcursor: the name of a cursor, any text. A name PostgreSQL text cannot hold
// is refused by the server when it is sent. The zero value is the empty name. Its field is unexported, and
// it is not comparable with ==: the server has no equality for it. IsIdentical compares the names.
type Refcursor struct {
	_    [0]func()
	name string
}

// NewRefcursor is the refcursor of a cursor's name.
func NewRefcursor(name string) Refcursor { return Refcursor{name: name} }

// Name is the cursor's name.
func (v Refcursor) Name() string { return v.name }

// String is the name, which is the server's text.
func (v Refcursor) String() string { return v.name }

// IsIdentical is whether the names are the same.
func (v Refcursor) IsIdentical(other Refcursor) bool { return v.name == other.name }

func (v Refcursor) MarshalText() ([]byte, error) { return []byte(v.name), nil }

func (v Refcursor) appendEncoded(_ ServerEncoding, _ int16, to []byte) ([]byte, error) {
	return append(to, v.name...), nil
}
func (v *Refcursor) receiveEncoded(_ carriedSettings, _ int16, raw []byte) error {
	v.name = string(raw)
	return nil
}

// Value is the name.
func (v Refcursor) Value() (driver.Value, error) { return v.name, nil }

// Scan reads the server's text.
func (v *Refcursor) Scan(source any) error { return scanEncoded(v, source) }

// UnmarshalText reads text as the name.
func (v *Refcursor) UnmarshalText(text []byte) error { return v.Scan(string(text)) }

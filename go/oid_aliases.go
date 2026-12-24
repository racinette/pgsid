package pgsid

import (
	"database/sql/driver"
	"encoding/binary"
	"fmt"
	"strconv"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// The OID aliases are types whose value is an object's identifier and whose text is the object's name. Only
// the server, with its catalog and its search_path, tells one from the other, so a value holds the one it
// was made of.

// aliasType is what tells the types apart.
type aliasType interface {
	// The type's name, whether - stands for OID 0 in its text, and the grammar of its names.
	reads() (name string, dash bool, grammar int)
}

// oidAlias is what a value of any of the types holds: an OID, or a name.
type oidAlias[T aliasType] struct {
	_     [0]func()
	named bool
	oid   OID
	name  string
}

// OID is the object's OID, and false where the value holds its name.
func (v oidAlias[T]) OID() (OID, bool) { return v.oid, !v.named }

// Name is the object's name, and false where the value holds its OID.
func (v oidAlias[T]) Name() (string, bool) { return v.name, v.named }

// String is the name, or the OID's digits: what the server reads the value by, and not always what it
// prints.
func (v oidAlias[T]) String() string {
	if v.named {
		return v.name
	}
	return v.oid.String()
}

func (v oidAlias[T]) MarshalText() ([]byte, error) { return []byte(v.String()), nil }

func (v oidAlias[T]) identical(other oidAlias[T]) bool {
	return v.named == other.named && v.oid == other.oid && v.name == other.name
}
func (v oidAlias[T]) appendEncoded(_ ServerEncoding, format int16, to []byte) ([]byte, error) {
	switch {
	case format != pgtype.BinaryFormatCode:
		return append(to, v.String()...), nil
	case v.named:
		var of T
		name, _, _ := of.reads()
		return nil, fmt.Errorf("pgsid: a %s that holds a name has no binary form, so COPY cannot send it: use its OID. The text format, which an INSERT sends it in, takes a name", name)
	}
	return binary.BigEndian.AppendUint32(to, v.oid.value), nil
}

// The server prints an object's name, quoted where it is digits alone, and the digits of an OID no object
// has.
func (v *oidAlias[T]) receiveEncoded(_ carriedSettings, format int16, raw []byte) error {
	var of T
	name, dash, _ := of.reads()
	if format == pgtype.BinaryFormatCode {
		number, err := exactBytes(name, raw, 4)
		*v = oidAlias[T]{oid: OID{uint32(number)}}
		return err
	}
	text := string(raw)
	if dash && text == "-" {
		*v = oidAlias[T]{}
	} else if number, err := strconv.ParseUint(text, 10, 32); err == nil {
		*v = oidAlias[T]{oid: OID{uint32(number)}}
	} else {
		*v = oidAlias[T]{named: true, name: text}
	}
	return nil
}

// Value is the text.
func (v oidAlias[T]) Value() (driver.Value, error) { return v.String(), nil }

// Scan reads the server's text.
func (v *oidAlias[T]) Scan(source any) error { return scanEncoded(v, source) }

// UnmarshalText reads digits as an OID and any other text as a name.
func (v *oidAlias[T]) UnmarshalText(text []byte) error { return v.Scan(string(text)) }

func (v oidAlias[T]) input(settings Settings, converted checkruntime.TextValue) checkruntime.OidValue {
	if !v.named {
		return WrapOID(v.oid)
	}
	var of T
	_, dash, grammar := of.reads()
	return pg_catalog.OidAliasFromText(converted, dash, grammar, IdentifierInputArgument(settings))
}

// OIDAlias is a value of one of the eleven types. It is for generated code.
type OIDAlias interface {
	fmt.Stringer
	OID() (OID, bool)
	input(settings Settings, converted checkruntime.TextValue) checkruntime.OidValue
}

// InputOIDAlias is a value as the server of the settings reads it from a parameter's text, given what the
// server makes of that text as it converts it: the OID it holds, the error of a name no object can have,
// and otherwise unknown, since only the server's catalog tells the object. It is for generated code.
func InputOIDAlias(settings Settings, converted checkruntime.TextValue, value OIDAlias) checkruntime.OidValue {
	return value.input(settings, converted)
}

type regprocType struct{}

func (regprocType) reads() (string, bool, int) { return "regproc", true, 0 }

// Regproc is a PostgreSQL regproc: a function, by its name alone. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regproc struct{ oidAlias[regprocType] }

// RegprocFromOID is the value of an object's OID.
func RegprocFromOID(oid OID) Regproc { return Regproc{oidAlias[regprocType]{oid: oid}} }

// RegprocFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegprocFromName(name string) Regproc {
	return Regproc{oidAlias[regprocType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regproc) IsIdentical(other Regproc) bool { return v.identical(other.oidAlias) }

type regprocedureType struct{}

func (regprocedureType) reads() (string, bool, int) { return "regprocedure", true, 1 }

// Regprocedure is a PostgreSQL regprocedure: a function, with the types of its arguments. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regprocedure struct{ oidAlias[regprocedureType] }

// RegprocedureFromOID is the value of an object's OID.
func RegprocedureFromOID(oid OID) Regprocedure {
	return Regprocedure{oidAlias[regprocedureType]{oid: oid}}
}

// RegprocedureFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegprocedureFromName(name string) Regprocedure {
	return Regprocedure{oidAlias[regprocedureType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regprocedure) IsIdentical(other Regprocedure) bool { return v.identical(other.oidAlias) }

type regoperType struct{}

func (regoperType) reads() (string, bool, int) { return "regoper", false, 0 }

// Regoper is a PostgreSQL regoper: an operator, by its name alone. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regoper struct{ oidAlias[regoperType] }

// RegoperFromOID is the value of an object's OID.
func RegoperFromOID(oid OID) Regoper { return Regoper{oidAlias[regoperType]{oid: oid}} }

// RegoperFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegoperFromName(name string) Regoper {
	return Regoper{oidAlias[regoperType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regoper) IsIdentical(other Regoper) bool { return v.identical(other.oidAlias) }

type regoperatorType struct{}

func (regoperatorType) reads() (string, bool, int) { return "regoperator", false, 1 }

// Regoperator is a PostgreSQL regoperator: an operator, with the types of its operands. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regoperator struct{ oidAlias[regoperatorType] }

// RegoperatorFromOID is the value of an object's OID.
func RegoperatorFromOID(oid OID) Regoperator { return Regoperator{oidAlias[regoperatorType]{oid: oid}} }

// RegoperatorFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegoperatorFromName(name string) Regoperator {
	return Regoperator{oidAlias[regoperatorType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regoperator) IsIdentical(other Regoperator) bool { return v.identical(other.oidAlias) }

type regclassType struct{}

func (regclassType) reads() (string, bool, int) { return "regclass", true, 0 }

// Regclass is a PostgreSQL regclass: a table, index, sequence or view. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regclass struct{ oidAlias[regclassType] }

// RegclassFromOID is the value of an object's OID.
func RegclassFromOID(oid OID) Regclass { return Regclass{oidAlias[regclassType]{oid: oid}} }

// RegclassFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegclassFromName(name string) Regclass {
	return Regclass{oidAlias[regclassType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regclass) IsIdentical(other Regclass) bool { return v.identical(other.oidAlias) }

type regtypeType struct{}

func (regtypeType) reads() (string, bool, int) { return "regtype", true, 2 }

// Regtype is a PostgreSQL regtype: a type. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regtype struct{ oidAlias[regtypeType] }

// RegtypeFromOID is the value of an object's OID.
func RegtypeFromOID(oid OID) Regtype { return Regtype{oidAlias[regtypeType]{oid: oid}} }

// RegtypeFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegtypeFromName(name string) Regtype {
	return Regtype{oidAlias[regtypeType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regtype) IsIdentical(other Regtype) bool { return v.identical(other.oidAlias) }

type regconfigType struct{}

func (regconfigType) reads() (string, bool, int) { return "regconfig", true, 0 }

// Regconfig is a PostgreSQL regconfig: a text search configuration. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regconfig struct{ oidAlias[regconfigType] }

// RegconfigFromOID is the value of an object's OID.
func RegconfigFromOID(oid OID) Regconfig { return Regconfig{oidAlias[regconfigType]{oid: oid}} }

// RegconfigFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegconfigFromName(name string) Regconfig {
	return Regconfig{oidAlias[regconfigType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regconfig) IsIdentical(other Regconfig) bool { return v.identical(other.oidAlias) }

type regdictionaryType struct{}

func (regdictionaryType) reads() (string, bool, int) { return "regdictionary", true, 0 }

// Regdictionary is a PostgreSQL regdictionary: a text search dictionary. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regdictionary struct{ oidAlias[regdictionaryType] }

// RegdictionaryFromOID is the value of an object's OID.
func RegdictionaryFromOID(oid OID) Regdictionary {
	return Regdictionary{oidAlias[regdictionaryType]{oid: oid}}
}

// RegdictionaryFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegdictionaryFromName(name string) Regdictionary {
	return Regdictionary{oidAlias[regdictionaryType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regdictionary) IsIdentical(other Regdictionary) bool { return v.identical(other.oidAlias) }

type regnamespaceType struct{}

func (regnamespaceType) reads() (string, bool, int) { return "regnamespace", true, 3 }

// Regnamespace is a PostgreSQL regnamespace: a schema. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regnamespace struct{ oidAlias[regnamespaceType] }

// RegnamespaceFromOID is the value of an object's OID.
func RegnamespaceFromOID(oid OID) Regnamespace {
	return Regnamespace{oidAlias[regnamespaceType]{oid: oid}}
}

// RegnamespaceFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegnamespaceFromName(name string) Regnamespace {
	return Regnamespace{oidAlias[regnamespaceType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regnamespace) IsIdentical(other Regnamespace) bool { return v.identical(other.oidAlias) }

type regroleType struct{}

func (regroleType) reads() (string, bool, int) { return "regrole", true, 3 }

// Regrole is a PostgreSQL regrole: a role. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regrole struct{ oidAlias[regroleType] }

// RegroleFromOID is the value of an object's OID.
func RegroleFromOID(oid OID) Regrole { return Regrole{oidAlias[regroleType]{oid: oid}} }

// RegroleFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegroleFromName(name string) Regrole {
	return Regrole{oidAlias[regroleType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regrole) IsIdentical(other Regrole) bool { return v.identical(other.oidAlias) }

type regcollationType struct{}

func (regcollationType) reads() (string, bool, int) { return "regcollation", true, 0 }

// Regcollation is a PostgreSQL regcollation: a collation. A value read from a row holds the name the server
// prints, or an OID where no object has it. It is not comparable with ==, since a name and an OID may be of
// one object. The zero value holds OID 0.
type Regcollation struct{ oidAlias[regcollationType] }

// RegcollationFromOID is the value of an object's OID.
func RegcollationFromOID(oid OID) Regcollation {
	return Regcollation{oidAlias[regcollationType]{oid: oid}}
}

// RegcollationFromName is the value of an object's name, which the server resolves, or refuses, when it is sent.
func RegcollationFromName(name string) Regcollation {
	return Regcollation{oidAlias[regcollationType]{named: true, name: name}}
}

// IsIdentical is whether the values hold the same OID, or the same name. One that holds an object's name
// and one that holds its OID are not identical, and neither are two names of one object.
func (v Regcollation) IsIdentical(other Regcollation) bool { return v.identical(other.oidAlias) }

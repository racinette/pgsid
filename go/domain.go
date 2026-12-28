package pgsid

import (
	"bytes"
	"database/sql/driver"
	"encoding"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"
)

// The domains of a project are types of its generated code, each a struct that embeds the Domain of itself.
// The type tells what the server does with a value for it by a method of its own, and what is done with a
// value is done here.

// DomainNull is what a domain answers for a NULL. It is for generated code, as are DomainParts and DomainType.
type DomainNull uint8

const (
	// DomainAcceptsNull takes one, whatever the settings.
	DomainAcceptsNull DomainNull = iota
	// DomainRefusesNull is of a domain that is NOT NULL, or is over one that is.
	DomainRefusesNull
	// DomainChecksNull leaves it to the constraints.
	DomainChecksNull
)

// DomainRefusal is a value of the type beneath a domain, with the constraint that refuses it.
type DomainRefusal[V any] struct {
	Value      V
	Constraint string
}

// DomainParts is a domain D over values of the type V, which is beneath every domain it is over.
type DomainParts[D, V any] struct {
	Schema, Name string
	// The name the server's messages give the domain, and the one they give it under quote_all_identifiers.
	Message, Quoted string
	// How the server reads a value of V for the domain: the text type and the collation of text or of an array
	// of it, and the type modifier.
	Beneath FieldType[V]
	// Where V is a choice of arrays, an empty one of each number of dimensions, that of the fewest first.
	Arrays []V
	Null   DomainNull
	// Whether the server may fail as it plans the constraints, which it does before it reads a value.
	Planned bool
	// The constraints of the domain and of those it is over, in the server's order; nil where there is none.
	Constraints func(settings Settings, value CheckValue[D]) ([]CheckEvaluation, error)
	// The values of a domain that has a list of them, and nil for any other.
	Members []V
	// The constraint that refuses any other value of such a domain, but those another one refuses, where that is
	// known without evaluating one; empty where it is not.
	Refusing string
	Refused  []DomainRefusal[V]
	// Whether the constraints of such a domain judge a text alike under every encoding.
	Alone bool
	// A column of a table that has a list of values, by the name with the table's, which has a type as a domain
	// does; empty for a domain.
	Column string
}

// DomainType is a domain as generated code declares it.
type DomainType struct {
	schema, name    string
	message, quoted string
	null            DomainNull
	kind            textKind
	// The collation of a domain over text with one of its own, and that of a domain over an array of text.
	collation, elements Null[Collation]
	// The server's value for the domain of one of the type beneath it, or of a text it reads as one.
	made   func(settings Settings, bottom any) (any, error)
	parsed func(settings Settings, text string) (any, error)
	// The error of the first constraint that refuses a NULL.
	refusesNull func(settings Settings) error
	// Whether a value of the type beneath is of the list of one that has a list, and nil for any other.
	member func(bottom any) bool
	// The column it is the type of, if any.
	column string
	// Whether the type beneath is a string.
	stringly bool
	// Of a domain over a choice of arrays, what it is over as the type of an element, and where one is read into.
	choice func() elementType
	read   func(held any) any
}

// DomainTypeOf is the domain of these parts.
func DomainTypeOf[D, V any](parts DomainParts[D, V]) DomainType {
	field := parts.Beneath
	field.arrays = parts.Arrays
	member := func(bottom V) bool {
		return slices.ContainsFunc(parts.Members, func(value V) bool { return any(value) == any(bottom) })
	}
	refusing := func(bottom V) string {
		for _, refusal := range parts.Refused {
			if any(refusal.Value) == any(bottom) {
				return refusal.Constraint
			}
		}
		if member(bottom) {
			return ""
		}
		return parts.Refusing
	}
	refused := func(settings Settings, value CheckValue[D]) error {
		if parts.Constraints == nil {
			return nil
		}
		evaluations, err := parts.Constraints(settings, value)
		return domainRefusal(CheckMessageName(settings, parts.Message, parts.Quoted), evaluations, err)
	}
	// The server plans the constraints before it reads the value, and may fail there.
	unread := func(settings Settings, err error) error {
		if parts.Planned && parts.Constraints != nil {
			if evaluations, failed := parts.Constraints(settings, CheckValue[D]{}); failed == nil {
				for _, evaluation := range evaluations {
					if _, failure := evaluation.Result(); failure != nil {
						if refused, ok := failure.(*SQLError); ok {
							return refused
						}
					}
				}
			}
		}
		return err
	}
	made := func(settings Settings, bottom V) (any, error) {
		if parts.Column != "" && !member(bottom) {
			return nil, NewSQLError("23514", literalText(bottom)+" is not a value the CHECKs of "+parts.Column+" admit")
		}
		if err := field.settleFor(settings, &bottom); err != nil {
			return nil, unread(settings, err)
		}
		if constraint := refusing(bottom); constraint != "" {
			return nil, domainViolation(CheckMessageName(settings, parts.Message, parts.Quoted), constraint)
		}
		var value D
		any(&value).(domainTarget).putBottom(bottom)
		if parts.Refusing == "" {
			if err := refused(settings, KnownCheckValue(value)); err != nil {
				return nil, err
			}
		}
		return value, nil
	}
	under := func(settings Settings) Settings {
		if parts.Alone {
			settings.ServerEncoding = Null[ServerEncoding]{V: ServerEncodingUTF8, Valid: true}
			settings.ClientEncoding = Null[ClientEncoding]{V: ClientEncodingUTF8, Valid: true}
		}
		return settings
	}
	kind := DomainType{
		schema: parts.Schema, name: parts.Name, message: parts.Message, quoted: parts.Quoted, null: parts.Null,
		made: func(settings Settings, bottom any) (any, error) {
			// Nil where V is an interface that holds nothing.
			value, _ := bottom.(V)
			return made(under(settings), value)
		},
		parsed: func(settings Settings, text string) (any, error) {
			settings = under(settings)
			bottom, err := field.parsed(field.valueType(), settings, text)
			if err != nil {
				return nil, unread(settings, err)
			}
			return made(settings, bottom.(Null[V]).V)
		},
		refusesNull: func(settings Settings) error { return refused(under(settings), NullCheckValue[D]()) },
		column:      parts.Column,
	}
	_, kind.stringly = any(*new(V)).(string)
	if len(parts.Arrays) > 0 {
		kind.choice = field.valueType
		kind.read = func(held any) any {
			if target, ok := held.(*V); ok {
				return &arrayChoice[V]{target, parts.Arrays}
			}
			return held
		}
	}
	if parts.Members != nil {
		kind.member = func(bottom any) bool {
			value, ok := bottom.(V)
			return ok && member(value)
		}
	}
	if field.strings() {
		kind.kind = field.kind
		if !field.collation.IsDefault() && field.kind != nameText {
			kind.collation = Null[Collation]{V: field.collation, Valid: true}
		}
	} else if field.kind != noText {
		kind.elements = Null[Collation]{V: field.collation, Valid: true}
	}
	return kind
}

func (t DomainType) printed() string {
	if t.column != "" {
		return t.column
	}
	return printedTypeName(t.schema, t.name)
}

func (t DomainType) zero() error {
	return errors.New("pgsid: the zero value of " + t.printed() + " is no value of it")
}

func domainViolation(domain, constraint string) error {
	return NewSQLError("23514", "value for domain "+domain+` violates check constraint "`+constraint+`"`)
}

// domainRefusal is the error of the first constraint of a domain that refuses a value, of those its input
// meets in this order. It panics where one that is undecided here comes first.
func domainRefusal(domain string, evaluations []CheckEvaluation, err error) error {
	if err != nil {
		return err
	}
	for _, evaluation := range evaluations {
		value, failure := evaluation.Result()
		check := func() string { return `the check "` + evaluation.Constraint() + `" of ` + evaluation.Owner() }
		switch failure := failure.(type) {
		case *SQLError:
			return failure
		case *UndecidedDatabase:
			panic(UnansweredError{Function: check(), Reason: failure.Reason(), Settings: failure.Waits()})
		case *Unsupported:
			panic(UnansweredError{Function: check(), Reason: failure.Reason()})
		}
		if value.Valid && !value.V {
			return domainViolation(domain, evaluation.Constraint())
		}
	}
	return nil
}

// settleFor makes of a value what the server holds of one it reads for a domain. Text the domain does not
// change is held as it is given, and is converted where a check reads it or it is sent.
func (f FieldType[V]) settleFor(settings Settings, value *V) error {
	element := f.valueType()
	if element.kind == noText || f.kind == noText {
		return f.settle(element, settings, value)
	}
	if f.kind != nameText && !f.modifier.Valid {
		return nil
	}
	given := element.unwrap(*value)
	if encoding := knownSetting(settings.ServerEncoding); f.kind != nameText && !encoding.Valid() {
		if beyondASCII(given) {
			panic(undecidedEncoding(f.kind.String(), encoding))
		}
		// Every encoding holds the text alike.
		settings.ServerEncoding = Null[ServerEncoding]{V: ServerEncodingUTF8, Valid: true}
	}
	text, err := settledText(f.kind, f.modifier, settings, given)
	if err == nil {
		*value = element.wrap(text).(V)
	}
	return err
}

// Domain is what a domain D of the generated code is beside its constructor, over the type B, which may be
// another domain's. The zero value is no value of the domain, and is refused wherever one is sent, written or
// held.
type Domain[D, B any] struct {
	held B
	made bool
}

// declaredDomain is a domain of the generated code.
type declaredDomain interface{ Domain_type() DomainType }

func domainTypeOf[D any]() DomainType {
	var zero D
	return any(zero).(declaredDomain).Domain_type()
}

// anyDomain is a value of any domain.
type anyDomain interface {
	declaredDomain
	// The value of the type the domain is over, and whether there is one.
	beneath() (any, bool)
	// The type of that value, by a nil pointer to one.
	kept() any
}

// domainTarget is where a value of the type a domain is over is put or read into.
type domainTarget interface {
	anyDomain
	// The place of the value the domain holds, which it has once `holds` is told so.
	target() any
	holds()
	putBottom(bottom any)
	carryCollation(collation Collation)
}

func (d Domain[D, B]) beneath() (any, bool) { return d.held, d.made }
func (d Domain[D, B]) kept() any            { return (*B)(nil) }

func (d *Domain[D, B]) target() any {
	*d = Domain[D, B]{}
	if kind := domainTypeOf[D](); kind.read != nil {
		return kind.read(&d.held)
	}
	return &d.held
}
func (d *Domain[D, B]) holds() { d.made = true }
func (d *Domain[D, B]) putBottom(bottom any) {
	if within, ok := any(&d.held).(domainTarget); ok {
		within.putBottom(bottom)
	} else if bottom != nil {
		d.held = bottom.(B)
	}
	d.made = true
}

// NewDomain is the value of a domain as the server makes it of one of the type beneath it, or the server's
// error refusing it. It panics where a check is met that is not decided here. It is for generated code, as are
// DirectDomain and MustDomain.
func NewDomain[D, V any](settings Settings, value V) (made D, _ error) {
	held, err := domainTypeOf[D]().made(settings, value)
	if err != nil {
		return made, err
	}
	return held.(D), nil
}

// DirectDomain is NewDomain for a domain that refuses no value.
func DirectDomain[D, V any](value V) D { return MustDomain(NewDomain[D](Settings{}, value)) }

// MustDomain is the value a constructor gave; it panics with the error of one that gave none.
func MustDomain[D any](made D, err error) D {
	if err != nil {
		panic(err)
	}
	return made
}

// Base is the value of the type the domain is over, and that type's zero value where there is none.
func (d Domain[D, B]) Base() B {
	if held, ok := any(d.held).([]byte); ok {
		return any(bytes.Clone(held)).(B)
	}
	return d.held
}

// present is the value of the type the domain is over, or the error refusing the zero value.
func (d Domain[D, B]) present() (B, error) {
	if !d.made {
		return d.held, domainTypeOf[D]().zero()
	}
	return d.held, nil
}

// String is the value of the type the domain is over as fmt prints it, and the text of a composite's, which may
// have a field of the name in place of its own String.
func (d Domain[D, B]) String() string {
	if _, composite := any(d.held).(declaredComposite); composite {
		if text, err := any(d.held).(encoding.TextMarshaler).MarshalText(); err == nil {
			return string(text)
		}
	}
	return fmt.Sprint(d.held)
}

// MarshalJSON is the value as encoding/json writes one of the type the domain is over.
func (d Domain[D, B]) MarshalJSON() ([]byte, error) {
	held, err := d.present()
	if err != nil {
		return nil, err
	}
	return json.Marshal(held)
}

// Value gives the value to a driver as the type the domain is over does.
func (d Domain[D, B]) Value() (driver.Value, error) {
	held, err := d.present()
	if err != nil {
		return nil, err
	}
	switch value := any(held).(type) {
	case driver.Valuer:
		return value.Value()
	case pgtype.TextValuer:
		text, err := value.TextValue()
		return text.String, err
	default:
		if nilValue(value) {
			return nil, domainTypeOf[D]().nothing()
		}
		return value, nil
	}
}

// nothing is the error of a nil the domain was made of, which a driver would send as NULL.
func (t DomainType) nothing() error {
	return fmt.Errorf("pgsid: a value of %s cannot be nil", t.printed())
}

// DomainText is a value of a domain over text or a number, or over a type with a MarshalText, as encoding/json
// writes one that is the key of an object. It is for generated code.
func DomainText(value any) ([]byte, error) {
	held, ok := value.(anyDomain).beneath()
	if !ok {
		return nil, value.(declaredDomain).Domain_type().zero()
	}
	if text, ok := held.(encoding.TextMarshaler); ok {
		return text.MarshalText()
	}
	return []byte(fmt.Sprint(held)), nil
}

// DomainHeld is the value beneath a domain, and beneath every domain that one is over: whether it is a value of
// a domain, and whether it is one the domain has, which the zero value is not. It is for generated code.
func DomainHeld(value any) (held any, made, domain bool) {
	made = true
	for {
		within, ok := value.(anyDomain)
		if !ok {
			return value, made, domain
		}
		domain = true
		if value, ok = within.beneath(); !ok {
			made = false
		}
	}
}

// IsDomain is whether a value is one of a domain, or a place for one. It is for generated code.
func IsDomain(value any) bool {
	_, domain := value.(declaredDomain)
	return domain
}

func (d *Domain[D, B]) carryCollation(collation Collation) {
	held := any(&d.held)
	if choice, ok := any(d.held).(choiceArray); ok {
		held = choice
	}
	if array, ok := held.(interface{ dropCollation() }); ok {
		// What the domain gave it gives way to that of the column.
		array.dropCollation()
	}
	CarryCollation(held, collation)
}

// arrayElement is a domain as the type of an array's elements, of a range's bounds and of a composite's fields:
// the type it is over, of values the domain has made.
func (d Domain[D, B]) arrayElement() elementType {
	kind, base := domainTypeOf[D](), elementType{}
	if kind.choice != nil && any(*new(B)) == nil {
		base = kind.choice()
	} else {
		base = elementOf[B]()
	}
	of := func(value any) any {
		held, _ := value.(anyDomain).beneath()
		return held
	}
	element := base
	element.name, element.domain = quotedTypeName(kind.name), true
	element.text = func(value any) string { return base.text(of(value)) }
	element.identical = func(left, right any) bool { return base.identical(of(left), of(right)) }
	if base.equal != nil {
		element.equal = func(left, right any, under comparison) bool { return base.equal(of(left), of(right), under) }
		element.key = func(value any, under comparison) string { return base.key(of(value), under) }
	}
	if base.compare != nil {
		element.compare = func(left, right any, under comparison) int { return base.compare(of(left), of(right), under) }
	}
	element.parse = kind.parsed
	element.refuse = func(_ Settings, value any) error {
		if _, made := value.(anyDomain).beneath(); !made {
			return kind.zero()
		}
		return nil
	}
	element.refuseNull = nil
	switch kind.null {
	case DomainRefusesNull:
		element.refuseNull = func(settings Settings) error {
			return NewSQLError("23502", "domain "+CheckMessageName(settings, kind.message, kind.quoted)+" does not allow null values")
		}
	case DomainChecksNull:
		element.refuseNull = kind.refusesNull
	}
	if kind.kind != noText {
		element.kind = kind.kind
	} else if base.kind == plainText && !base.domain {
		element.kind = unknownText
	}
	element.collation = kind.collation
	if base.kind != noText {
		element.unwrap = func(value any) string { return base.unwrap(of(value)) }
		// No text is put in place of one the domain has made.
		element.wrap = nil
	}
	// Nobody holds the bytes of a domain but the domain.
	element.owned = nil
	return element
}

// heldDomain is the error refusing a value of a domain for a field: the zero value, or a text the server's
// encoding cannot hold.
func heldDomain(element elementType, settings Settings, kind textKind, value any) error {
	if err := element.refuse(settings, value); err != nil || element.kind == noText || kind == noText {
		return err
	}
	_, err := settledEncoding(kind.String(), settings, element.unwrap(value))
	return err
}

// domainEncodePlan writes a value of a domain as one of the type it is over.
type domainEncodePlan struct{ next pgtype.EncodePlan }

func (p *domainEncodePlan) SetNext(next pgtype.EncodePlan) { p.next = next }
func (p *domainEncodePlan) Encode(value any, to []byte) ([]byte, error) {
	source := value.(anyDomain)
	held, made := source.beneath()
	if !made {
		return nil, source.Domain_type().zero()
	}
	if nilValue(held) {
		return nil, source.Domain_type().nothing()
	}
	return p.next.Encode(held, to)
}

func wrapDomainEncode(value any) (pgtype.WrappedEncodePlanNextSetter, any, bool) {
	source, ok := value.(anyDomain)
	if !ok {
		return nil, nil, false
	}
	if pointer := reflect.ValueOf(value); pointer.Kind() == reflect.Pointer && pointer.IsNil() {
		// The map plans for the pointer it has not made yet of a pointer to one.
		source = reflect.New(pointer.Type().Elem()).Interface().(anyDomain)
	}
	held, _ := source.beneath()
	if held == nil || reflect.TypeOf(source.kept()).Elem().Kind() == reflect.Interface {
		// The type of what an interface holds is that of a value, and a plan is kept for the domain: each
		// value is sent as Value gives it.
		return nil, nil, false
	}
	return &domainEncodePlan{}, held, true
}

// domainScanPlan reads a value of a domain as one of the type it is over: the server gives a domain only
// values it has.
type domainScanPlan struct{ next pgtype.ScanPlan }

func (p *domainScanPlan) SetNext(next pgtype.ScanPlan) { p.next = next }
func (p *domainScanPlan) Scan(raw []byte, target any) error {
	made := target.(domainTarget)
	if raw == nil {
		return fmt.Errorf("cannot scan NULL into %s", made.Domain_type().printed())
	}
	if err := p.next.Scan(raw, made.target()); err != nil {
		return err
	}
	made.holds()
	if kind := made.Domain_type(); kind.member != nil {
		if held, _, _ := DomainHeld(made); !kind.member(held) {
			return fmt.Errorf("pgsid: %s is not a value the CHECKs of %s admitted when this code was generated, which must be generated again", literalText(held), kind.printed())
		}
	}
	if collation := made.Domain_type().elements; collation.Valid {
		made.carryCollation(collation.V)
	}
	return nil
}

func wrapDomainScan(target any) (pgtype.WrappedScanPlanNextSetter, any, bool) {
	made, ok := target.(domainTarget)
	if !ok {
		return nil, nil, false
	}
	if pointer := reflect.ValueOf(target); pointer.IsNil() {
		made = reflect.New(pointer.Type().Elem()).Interface().(domainTarget)
	}
	return &domainScanPlan{}, made.target(), true
}

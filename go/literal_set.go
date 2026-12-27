package pgsid

import (
	"cmp"
	"encoding/json"
	"fmt"
	"reflect"
	"strconv"
)

// A domain or a column of a table that has a list of values is a type of the generated code as any domain is, with a
// variable for each value. What is done with one beside is done here, for generated code.

// DomainMember is the value of a domain that is this one of the type beneath, which it is known to have.
func DomainMember[D, V any](value V) (made D) {
	any(&made).(domainTarget).putBottom(value)
	return made
}

// ParseMember reads the text of a value as the server reads one for a parameter of the domain, or gives the server's
// error refusing it. It panics where a check is met that is not decided here.
func ParseMember[D any](settings Settings, text string) (made D, _ error) {
	kind := domainTypeOf[D]()
	read := kind.parsed
	if kind.stringly {
		// A text is its own value, which the checks alone read.
		read = func(settings Settings, text string) (any, error) { return kind.made(settings, text) }
	}
	held, err := read(settings, text)
	if err != nil {
		return made, err
	}
	return held.(D), nil
}

// UnmarshalMember reads a value of the domain from JSON of the type beneath it, and leaves the target as it is for a
// null, as encoding/json does.
func UnmarshalMember[D, V any](target *D, text []byte) error {
	var value *V
	if err := json.Unmarshal(text, &value); err != nil || value == nil {
		return err
	}
	made, err := NewDomain[D](Settings{}, *value)
	if err == nil {
		*target = made
	}
	return err
}

// UnmarshalMemberText reads a value of the domain from its text.
func UnmarshalMemberText[D any](target *D, text []byte) error {
	made, err := ParseMember[D](Settings{}, string(text))
	if err == nil {
		*target = made
	}
	return err
}

// IsMember is whether a value is one of its domain, which the zero value alone is not.
func IsMember(value any) bool {
	_, made, _ := DomainHeld(value)
	return made
}

// MemberKey is a string two values share exactly when they are equal, the same in each language pgsid has values for.
// That of the zero value is one no value has.
func MemberKey(value any) string {
	held, made, _ := DomainHeld(value)
	if !made {
		return "\x00"
	}
	return fmt.Sprint(held)
}

// CompareMembers is the order of two values of a domain over an integer, -1, 0 or 1. The zero value is before every
// other.
func CompareMembers(left, right any) int {
	place := func(value any) (bool, int64) {
		held, made, _ := DomainHeld(value)
		return made, reflect.ValueOf(held).Int()
	}
	leftMade, leftHeld := place(left)
	rightMade, rightHeld := place(right)
	if !leftMade || !rightMade {
		return boolIndex(leftMade) - boolIndex(rightMade)
	}
	return cmp.Compare(leftHeld, rightHeld)
}

// GivenMember is a value of the type beneath a column's list as the column's CHECKs take one of it: the value it is, NULL
// for one that is not valid, and nothing where it is none of the list, which is left to the server.
func GivenMember[D, V any](value any) CheckValue[D] {
	given, ok := value.(V)
	if null, nullable := value.(Null[V]); nullable {
		if !null.Valid {
			return NullCheckValue[D]()
		}
		given, ok = null.V, true
	}
	if !ok || !domainTypeOf[D]().member(given) {
		return CheckValue[D]{}
	}
	return KnownCheckValue(DomainMember[D](given))
}

func literalText(value any) string {
	if text, ok := value.(string); ok {
		return strconv.Quote(text)
	}
	return fmt.Sprint(value)
}

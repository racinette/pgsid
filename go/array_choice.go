package pgsid

import (
	"errors"
	"reflect"
)

// A domain over an array of one of several numbers of dimensions is over a choice of arrays, the interface
// they share, which is told by an empty array of each number, that of the fewest first.

// choiceArray is an array as a choice of arrays holds one.
type choiceArray interface {
	Key() (string, error)
	equalAny(other any) (bool, error)
	compareAny(other any) (int, error)
	identicalAny(other any) bool
}

func (a array[T]) equalAny(other any) (bool, error)  { return a.equalTo(innerArray[T](other)) }
func (a array[T]) compareAny(other any) (int, error) { return a.comparedTo(innerArray[T](other)) }
func (a array[T]) identicalAny(other any) bool       { return a.identicalTo(innerArray[T](other)) }

func chosenArray(value any) choiceArray {
	array, ok := value.(choiceArray)
	if !ok {
		panic("pgsid: a choice of arrays holds none")
	}
	return array
}

// ArrayChoiceEqual is Equal of two arrays of any of the numbers of dimensions of a choice. It is for generated
// code, as are the functions beside it.
func ArrayChoiceEqual[U any](left, right U) (bool, error) {
	return chosenArray(left).equalAny(chosenArray(right))
}

// ArrayChoiceCompare is their Compare.
func ArrayChoiceCompare[U any](left, right U) (int, error) {
	return chosenArray(left).compareAny(chosenArray(right))
}

// ArrayChoiceKey is the Key of such an array.
func ArrayChoiceKey[U any](value U) (string, error) { return chosenArray(value).Key() }

// ArrayChoiceIsIdentical is IsIdentical of two such arrays.
func ArrayChoiceIsIdentical[U any](left, right U) bool {
	return chosenArray(left).identicalAny(chosenArray(right))
}

// choiceElement is a choice of arrays as the type of an element, given an empty array of each.
func choiceElement[U any](members []U) elementType {
	element := any(members[0]).(ownElement).arrayElement()
	element.parse = func(settings Settings, text string) (any, error) {
		return parsedChoice(members, settings, noText, text)
	}
	return element
}

// parsedChoice reads an array as the first of the choice that has its number of dimensions.
func parsedChoice[U any](members []U, settings Settings, kind textKind, text string) (made any, err error) {
	for _, member := range members {
		made, err = any(member).(parsedArray).parsedAs(settings, kind, text)
		var refused *SQLError
		if err == nil || !errors.As(err, &refused) || refused.SQLState() != "22023" {
			break
		}
	}
	return made, err
}

// heldChoice is a choice of arrays held as a field holds its array.
func heldChoice[U any](value *U, hold func(array fieldArray) error) error {
	held := reflect.ValueOf(*value)
	if !held.IsValid() {
		return errors.New("pgsid: a choice of arrays holds none")
	}
	array := reflect.New(held.Type())
	array.Elem().Set(held)
	if err := hold(array.Interface().(fieldArray)); err != nil {
		return err
	}
	*value = array.Elem().Interface().(U)
	return nil
}

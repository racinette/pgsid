package pgsid

import "reflect"

// CheckValue is one input of a CHECK validator: left out, NULL, or a value. Its zero value is left
// out, which leaves undecided each check that reads it, as the database supplies the value: a
// value left out is not NULL. NullCheckValue makes NULL and KnownCheckValue a value; a nil slice,
// map, pointer or interface is NULL, as pgx sends it.
type CheckValue[T any] struct {
	value T
	state checkValueState
}

type checkValueState uint8

const (
	checkValueOmitted checkValueState = iota
	checkValueNull
	checkValueKnown
)

// KnownCheckValue is the input value, or NULL where pgx sends the value as NULL: a nil slice, map,
// pointer or interface.
func KnownCheckValue[T any](value T) CheckValue[T] {
	if checkValueIsNull(value) {
		return CheckValue[T]{state: checkValueNull}
	}
	return CheckValue[T]{value: value, state: checkValueKnown}
}

// NullCheckValue is NULL.
func NullCheckValue[T any]() CheckValue[T] { return CheckValue[T]{state: checkValueNull} }

// CheckValueOf is the value a nullable column holds as a pointer: NULL where it is nil.
func CheckValueOf[T any](value *T) CheckValue[T] {
	if value == nil {
		return NullCheckValue[T]()
	}
	return KnownCheckValue(*value)
}

// CheckValueOfNull is the value a nullable column holds as a Null: NULL where it is not valid.
func CheckValueOfNull[T any](value Null[T]) CheckValue[T] {
	if !value.Valid {
		return NullCheckValue[T]()
	}
	return KnownCheckValue(value.V)
}

// Omitted is whether the input is left out.
func (v CheckValue[T]) Omitted() bool { return v.state == checkValueOmitted }

// Null is whether the input is NULL.
func (v CheckValue[T]) Null() bool { return v.state == checkValueNull }

// Value is the input's value, and false where it is left out or NULL.
func (v CheckValue[T]) Value() (T, bool) { return v.value, v.state == checkValueKnown }

// A nil slice or map is NULL unless it says otherwise, as a Multirange's empty one does.
func checkValueIsNull(value any) bool {
	if value == nil {
		return true
	}
	native := reflect.ValueOf(value)
	switch native.Kind() {
	case reflect.Slice, reflect.Map:
		if nullable, ok := value.(interface{ IsNull() bool }); ok {
			return nullable.IsNull()
		}
		return native.IsNil()
	case reflect.Pointer, reflect.Interface, reflect.Func, reflect.Chan:
		return native.IsNil()
	}
	return false
}

// CheckEvaluation is one check's result, named by the table or domain that owns it: true, false or
// NULL as the server evaluates it, or why it has no value here.
type CheckEvaluation struct {
	owner, constraint string
	value             Null[bool]
	failure           CheckFailure
	relation          string
	named             bool
}

// NewCheckEvaluation is a check's value.
func NewCheckEvaluation(owner, constraint string, value Null[bool]) CheckEvaluation {
	return CheckEvaluation{owner: owner, constraint: constraint, value: value}
}

// NewFailedCheckEvaluation is a check that has no value here, and why; it panics on a nil
// failure, since only a defect produces one.
func NewFailedCheckEvaluation(owner, constraint string, failure CheckFailure) CheckEvaluation {
	if failure == nil {
		panic("pgsid: a failed check without its failure")
	}
	return CheckEvaluation{owner: owner, constraint: constraint, failure: failure}
}

// InRelation is the check evaluated in a relation a table's row is written to.
func (e CheckEvaluation) InRelation(relation string) CheckEvaluation {
	e.relation, e.named = relation, true
	return e
}

// Owner is the table or domain that declares the check, qualified.
func (e CheckEvaluation) Owner() string { return e.owner }

// Constraint is the check's name.
func (e CheckEvaluation) Constraint() string { return e.constraint }

// Result is the check's value, or why it has none.
func (e CheckEvaluation) Result() (Null[bool], CheckFailure) { return e.value, e.failure }

// Relation is the relation a table's check is evaluated in, as the server's message names it,
// unqualified; false for a domain's check, and where the relation is undecided, as for a row
// written through a partitioned table whose key is not given.
func (e CheckEvaluation) Relation() (string, bool) { return e.relation, e.named }

// CheckInputError reports a supplied input that holds no value of its type.
type CheckInputError struct{ Input string }

func (e *CheckInputError) Error() string {
	if e.Input == "" {
		return "CHECK input holds a malformed value"
	}
	return "CHECK input " + e.Input + " holds a malformed value"
}

// ParameterError reports a statement's parameter that holds no value of its type.
type ParameterError struct{ Parameter string }

func (e *ParameterError) Error() string {
	return "Parameter " + e.Parameter + " holds a malformed value"
}

// ParameterReadingError is a statement's parameter whose reading the server refuses before the
// statement runs: the parameter, as the query names it, and the error the server raises reading
// it, which Unwrap returns and whose message and SQLSTATE it reports.
type ParameterReadingError struct {
	parameter string
	err       *SQLError
}

// NewParameterReadingError is the server's refusal to read a parameter; it panics on a nil error,
// since only a defect produces one.
func NewParameterReadingError(parameter string, err *SQLError) *ParameterReadingError {
	if err == nil {
		panic("pgsid: a parameter reading error without its error")
	}
	return &ParameterReadingError{parameter: parameter, err: err}
}

func (e *ParameterReadingError) Error() string     { return e.err.Error() }
func (e *ParameterReadingError) SQLState() string  { return e.err.SQLState() }
func (e *ParameterReadingError) Parameter() string { return e.parameter }
func (e *ParameterReadingError) Unwrap() error     { return e.err }

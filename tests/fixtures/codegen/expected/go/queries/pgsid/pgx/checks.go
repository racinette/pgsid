package pgsidpgx

import (
	checkrust "example.com/pgsid-fixture/generated/go/queries/pgsid/pgx/checkrust"
	checkruntime "example.com/pgsid-fixture/generated/go/queries/pgsid/pgx/checkrust/checkruntime"
	public "example.com/pgsid-fixture/generated/go/schema/public"
	"reflect"
	"strconv"
	"strings"
)

type SqlInteger struct {
	Value int64
	Valid bool
	Error string
}
type EvalValue[T any] struct {
	Certain       bool
	Value         T
	Unimplemented bool
}
type SqlBoolean struct {
	Value bool
	Valid bool
	Error string
}
type EvalBool = EvalValue[SqlBoolean]

func evalBoolCertain(value SqlBoolean) EvalBool {
	return EvalBool{Certain: true, Value: value}
}
func evalBoolUncertain() EvalBool {
	return EvalBool{}
}
func evalBoolUnimplemented() EvalBool {
	return EvalBool{Unimplemented: true}
}

type CheckOptional[T any] struct {
	V    T
	Set  bool
	Null bool
}

func KnownCheckValue[T any](value T) CheckOptional[T] {
	return CheckOptional[T]{V: value, Set: true}
}
func NullCheckValue[T any]() CheckOptional[T] {
	return CheckOptional[T]{Set: true, Null: true}
}
func checkPrimitive(raw any) (any, bool) {
	if raw == nil {
		return nil, true
	}
	value := reflect.ValueOf(raw)
	for value.Kind() == reflect.Pointer {
		if value.IsNil() {
			return nil, true
		}
		value = value.Elem()
	}
	switch value.Kind() {
	case reflect.String:
		return value.String(), true
	case reflect.Bool:
		return value.Bool(), true
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return value.Int(), true
	case reflect.Float32, reflect.Float64:
		return value.Float(), true
	case reflect.Slice:
		if value.Type().Elem().Kind() == reflect.Uint8 {
			return value.Bytes(), true
		}
	}
	return nil, false
}
func checkIntegerRaw(raw any) (SqlInteger, bool) {
	switch value := raw.(type) {
	case nil:
		return SqlInteger{}, true
	case SqlInteger:
		return value, true
	case int:
		return SqlInteger{Value: int64(value), Valid: true}, true
	case int16:
		return SqlInteger{Value: int64(value), Valid: true}, true
	case int32:
		return SqlInteger{Value: int64(value), Valid: true}, true
	case int64:
		return SqlInteger{Value: value, Valid: true}, true
	case *int:
		if value == nil {
			return SqlInteger{}, true
		}
		return checkIntegerRaw(*value)
	case *int16:
		if value == nil {
			return SqlInteger{}, true
		}
		return checkIntegerRaw(*value)
	case *int32:
		if value == nil {
			return SqlInteger{}, true
		}
		return checkIntegerRaw(*value)
	case *int64:
		if value == nil {
			return SqlInteger{}, true
		}
		return checkIntegerRaw(*value)
	case interface {
		SQLValid() bool
		SQLValue() any
	}:
		if !value.SQLValid() {
			return SqlInteger{}, true
		}
		return checkIntegerRaw(value.SQLValue())
	}
	if primitive, ok := checkPrimitive(raw); ok {
		switch value := primitive.(type) {
		case nil:
			return SqlInteger{}, true
		case int64:
			return SqlInteger{Value: value, Valid: true}, true
		}
	}
	return SqlInteger{}, false
}
func checkInputInteger[T any](field CheckOptional[T]) EvalValue[SqlInteger] {
	if !field.Set {
		return EvalValue[SqlInteger]{}
	}
	if field.Null {
		return EvalValue[SqlInteger]{Certain: true}
	}
	value, known := checkIntegerRaw(any(field.V))
	return EvalValue[SqlInteger]{Certain: known, Value: value}
}
func checkRustInt8[T any](field CheckOptional[T]) checkruntime.Int8Value {
	if !field.Set {
		return checkruntime.Int8Unknown()
	}
	value := checkInputInteger(field)
	if !value.Certain {
		return checkruntime.Int8Unresolved(2)
	}
	if value.Value.Error != "" {
		if state, ok := checkRustState(value.Value.Error); ok {
			return checkruntime.Int8Value{Kind: checkruntime.Int8ValueError, Error: state}
		}
		return checkRustInvalid[checkruntime.Int8Value]()
	}
	if !value.Value.Valid {
		return checkruntime.Int8Null()
	}
	return checkruntime.MakeInt8Value(value.Value.Value)
}
func checkRustState(value string) (checkruntime.SqlError, bool) {
	if len(value) != 5 {
		return checkruntime.SqlError{}, false
	}
	state, error := strconv.ParseUint(value, 36, 32)
	if error != nil {
		return checkruntime.SqlError{}, false
	}
	return checkruntime.MakeSqlError(int(state)), true
}
func checkRustEvaluate(evaluate func() EvalBool) (result EvalBool) {
	defer func() {
		if fault, read := checkRustReadResult(recover()); read {
			result = fault
		}
	}()
	return evaluate()
}

type checkReadFault struct {
	failure                checkruntime.SqlError
	undecided, unsupported bool
}

func checkRustReadResult(fault any) (EvalBool, bool) {
	if fault == nil {
		return EvalBool{}, false
	}
	read, ok := fault.(checkReadFault)
	if !ok {
		panic(fault)
	}
	if read.undecided {
		return evalBoolUncertain(), true
	}
	if read.unsupported {
		return evalBoolUnimplemented(), true
	}
	return checkRustOutcome(checkruntime.CheckOutcome{Kind: checkruntime.CheckOutcomeError, Error: read.failure}), true
}
func checkRustOutcome(value checkruntime.CheckOutcome) EvalBool {
	switch value.Kind {
	case checkruntime.CheckOutcomeTrue:
		return evalBoolCertain(SqlBoolean{Value: true, Valid: true})
	case checkruntime.CheckOutcomeFalse:
		return evalBoolCertain(SqlBoolean{Value: false, Valid: true})
	case checkruntime.CheckOutcomeNull:
		return evalBoolCertain(SqlBoolean{})
	case checkruntime.CheckOutcomeUnknown:
		return evalBoolUncertain()
	case checkruntime.CheckOutcomeUnimplemented:
		return evalBoolUnimplemented()
	case checkruntime.CheckOutcomeError:
		state := strings.ToUpper(strconv.FormatInt(int64(value.Error.State), 36))
		for len(state) < 5 {
			state = "0" + state
		}
		return evalBoolCertain(SqlBoolean{Error: state})
	}
	panic("invalid Rust CHECK outcome")
}

type CheckViolationError struct{ Owner, Constraint string }

func (e *CheckViolationError) Error() string {
	return "new row violates check constraint " + e.Constraint
}
func (e *CheckViolationError) SQLState() string {
	return "23514"
}

type CheckInputError struct{ Input string }

func (e *CheckInputError) Error() string {
	if e.Input == "" {
		return "CHECK input holds a malformed value"
	}
	return "CHECK input " + e.Input + " holds a malformed value"
}

type checkInputFault struct{}

func checkInputAt[T any](at *string, name string, value T) T {
	*at = name
	return value
}
func checkRustInvalid[T any]() T {
	panic(checkInputFault{})
}
func checkInputRecover(at *string, results *[]CheckEvaluation, err *error) {
	fault := recover()
	if fault == nil {
		return
	}
	if _, ok := fault.(checkInputFault); !ok {
		panic(fault)
	}
	*results = nil
	*err = &CheckInputError{Input: *at}
}

type CheckEvaluationError struct{ Owner, Constraint, State, Message string }

func (e *CheckEvaluationError) Error() string {
	return "check constraint " + e.Constraint + " evaluation failed: " + e.Message + " (SQLSTATE " + e.State + ")"
}
func (e *CheckEvaluationError) SQLState() string {
	return e.State
}
func ValidateCheckInputs[T any](input T, evaluate func(T) ([]CheckEvaluation, error)) error {
	checks, err := evaluate(input)
	if err != nil {
		return err
	}
	for _, check := range checks {
		if !check.Result.Certain {
			continue
		}
		value := check.Result.Value
		if value.Error != "" {
			return &CheckEvaluationError{Owner: check.Owner, Constraint: check.Constraint, State: value.Error, Message: check.Message}
		}
		if value.Valid && !value.Value {
			return &CheckViolationError{Owner: check.Owner, Constraint: check.Constraint}
		}
	}
	return nil
}
func checkEvaluation(owner, constraint string, result EvalBool, unknownMessage string) CheckEvaluation {
	evaluation := CheckEvaluation{Owner: owner, Constraint: constraint, Result: result}
	if !result.Certain {
		evaluation.Message = unknownMessage
	}
	if result.Certain && result.Value.Error != "" {
		evaluation.Message = "SQL evaluation failed (SQLSTATE " + result.Value.Error + ")"
		if state, valid := checkRustState(result.Value.Error); valid {
			evaluation.Message = checkruntime.SqlErrorMessage(state).Message
		}
	}
	return evaluation
}
func checkRustReadInt8Value(supplied bool, value checkruntime.Int8Value) checkruntime.Int8Value {
	if supplied && value.Kind == checkruntime.Int8ValueError {
		panic(checkReadFault{failure: value.Error})
	}
	if supplied && value.Kind == checkruntime.Int8ValueUnknown {
		panic(checkReadFault{undecided: true})
	}
	if supplied && value.Kind == checkruntime.Int8ValueUnimplemented {
		panic(checkReadFault{unsupported: true})
	}
	return value
}

type publicDefaultEventIdCheckInput struct {
	Value CheckOptional[public.DefaultEventId]
	eager bool
}
type PublicDefaultEventIdCheckInput struct {
	Value CheckOptional[public.DefaultEventId]
}
type publicEventIdCheckInput struct {
	Value CheckOptional[public.EventId]
	eager bool
}
type PublicEventIdCheckInput struct {
	Value CheckOptional[public.EventId]
}
type CheckEvaluation struct {
	Owner      string
	Constraint string
	Result     EvalBool
	Message    string
}

func EvaluatePublicDefaultEventIdDomainChecks(input PublicDefaultEventIdCheckInput) (results []CheckEvaluation, err error) {
	return evaluatePublicDefaultEventIdDomainChecks(publicDefaultEventIdCheckInput{Value: input.Value, eager: true})
}
func EvaluatePublicEventIdDomainChecks(input PublicEventIdCheckInput) (results []CheckEvaluation, err error) {
	return evaluatePublicEventIdDomainChecks(publicEventIdCheckInput{Value: input.Value, eager: true})
}
func evaluatePublicDefaultEventIdDomainChecks(row publicDefaultEventIdCheckInput) (results []CheckEvaluation, err error) {
	at := ""
	defer checkInputRecover(&at, &results, &err)
	return []CheckEvaluation{checkEvaluation("public.event_id", "event_id_check", checkRustEvaluate(func() EvalBool {
		return checkRustOutcome(checkrust.EvaluateCheckPublicDomainDefaultEventIdFromPublicEventIdEventIdCheckH7azw(checkRustReadInt8Value(row.eager && row.Value.Set, checkRustInt8(checkInputAt(&at, "value", row.Value)))))
	}), "A required input is unavailable, or its value or an evaluated expression is not supported.")}, nil
}
func evaluatePublicEventIdDomainChecks(row publicEventIdCheckInput) (results []CheckEvaluation, err error) {
	at := ""
	defer checkInputRecover(&at, &results, &err)
	return []CheckEvaluation{checkEvaluation("public.event_id", "event_id_check", checkRustEvaluate(func() EvalBool {
		return checkRustOutcome(checkrust.EvaluateCheckPublicDomainEventIdEventIdCheckHcydw(checkRustReadInt8Value(row.eager && row.Value.Set, checkRustInt8(checkInputAt(&at, "value", row.Value)))))
	}), "A required input is unavailable, or its value or an evaluated expression is not supported.")}, nil
}

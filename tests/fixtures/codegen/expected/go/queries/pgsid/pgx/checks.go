package pgsidpgx

import (
	pgsid "example.com/pgsid-fixture/generated/go/pgsid"
	checkruntime "example.com/pgsid-fixture/generated/go/pgsid/checkrust/checkruntime"
	checkrust "example.com/pgsid-fixture/generated/go/queries/pgsid/pgx/checkrust"
	public "example.com/pgsid-fixture/generated/go/schema/public"
	"reflect"
	"strconv"
	"strings"
	"unicode/utf8"
)

type EvalValue[T any] struct {
	Certain bool
	Value   T
}
type SqlInteger struct {
	Value int64
	Valid bool
	Error string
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
	if !field.set {
		return EvalValue[SqlInteger]{}
	}
	if field.null {
		return EvalValue[SqlInteger]{Certain: true}
	}
	value, known := checkIntegerRaw(any(field.value))
	return EvalValue[SqlInteger]{Certain: known, Value: value}
}

type checkReadFault struct {
	input                            string
	failure                          checkruntime.SqlError
	message                          string
	database, unsupported, malformed bool
}

func checkReadDecided(owner, constraint string, fault *checkReadFault) (CheckEvaluation, error) {
	if fault.malformed {
		return CheckEvaluation{}, checkMalformed(fault.input)
	}
	return CheckEvaluation{owner: owner, constraint: constraint, failure: checkReadFailure(*fault), read: true}, nil
}
func checkReadFailure(read checkReadFault) pgsid.CheckFailure {
	if read.database {
		return pgsid.NewUndecidedDatabase("How the server reads the value given for "+read.input+" depends on the database or the session.", nil)
	}
	if read.unsupported {
		return pgsid.NewUnsupported("The evaluator does not read the value given for " + read.input + ".")
	}
	if read.message != "" {
		return pgsid.NewSQLError(checkRustStateCode(read.failure), read.message)
	}
	return checkRustSQLError(read.failure)
}
func checkRustStateCode(failure checkruntime.SqlError) string {
	state := strings.ToUpper(strconv.FormatInt(int64(failure.State), 36))
	for len(state) < 5 {
		state = "0" + state
	}
	return state
}
func checkRustSQLError(failure checkruntime.SqlError) *pgsid.SQLError {
	return pgsid.NewSQLError(checkRustStateCode(failure), checkruntime.SqlErrorMessage(failure).Message)
}

type checkInput struct {
	name string
	set  bool
}

const checkUnsupportedReason = "An evaluated expression is not supported by the evaluator."
const checkDatabaseReason = "The check depends on the database or the session."

func checkDatabaseReasonFor(inputs []checkInput, hint string) string {
	var omitted []string
	for _, input := range inputs {
		if !input.set {
			omitted = append(omitted, input.name)
		}
	}
	switch len(omitted) {
	case 0:
		if hint == "" {
			return checkDatabaseReason
		}
		return hint
	case 1:
		return "The check reads the omitted input " + omitted[0] + "."
	}
	return "The check reads the omitted inputs " + strings.Join(omitted, ", ") + "."
}
func checkRustOutcome(value checkruntime.CheckOutcome, inputs []checkInput, hint, reason string, diagnosed bool, waits []string) (pgsid.Null[bool], pgsid.CheckFailure) {
	switch value.Kind {
	case checkruntime.CheckOutcomeTrue:
		return pgsid.Null[bool]{V: true, Valid: true}, nil
	case checkruntime.CheckOutcomeFalse:
		return pgsid.Null[bool]{Valid: true}, nil
	case checkruntime.CheckOutcomeNull:
		return pgsid.Null[bool]{}, nil
	case checkruntime.CheckOutcomeUnknown:
		if !diagnosed {
			reason = checkDatabaseReasonFor(inputs, hint)
		}
		return pgsid.Null[bool]{}, pgsid.NewUndecidedDatabase(reason, waits)
	case checkruntime.CheckOutcomeUnimplemented:
		if !diagnosed {
			reason = checkUnsupportedReason
		}
		return pgsid.Null[bool]{}, pgsid.NewUnsupported(reason)
	case checkruntime.CheckOutcomeError:
		return pgsid.Null[bool]{}, checkRustSQLError(value.Error)
	}
	panic("invalid Rust CHECK outcome")
}
func checkRustInt8[T any](field CheckOptional[T]) (checkruntime.Int8Value, bool) {
	if !field.set {
		return checkruntime.Int8Unknown(), true
	}
	value := checkInputInteger(field)
	if !value.Certain {
		return checkruntime.Int8Unresolved(2), true
	}
	if value.Value.Error != "" {
		if state, ok := checkRustState(value.Value.Error); ok {
			return checkruntime.Int8Value{Kind: checkruntime.Int8ValueError, Error: state}, true
		}
		return checkruntime.Int8Value{}, false
	}
	if !value.Value.Valid {
		return checkruntime.Int8Null(), true
	}
	return checkruntime.MakeInt8Value(value.Value.Value), true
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
func checkRustEvaluate(owner, constraint string, inputs []checkInput, hint string, evaluate func() (checkruntime.CheckOutcome, *checkReadFault)) (CheckEvaluation, error) {
	outcome, fault := evaluate()
	if fault != nil {
		return checkReadDecided(owner, constraint, fault)
	}
	value, failure := checkRustOutcome(outcome, inputs, hint, "", false, nil)
	return CheckEvaluation{owner: owner, constraint: constraint, value: value, failure: failure}, nil
}

type CheckInputError struct{ Input string }

func (e *CheckInputError) Error() string {
	if e.Input == "" {
		return "CHECK input holds a malformed value"
	}
	return "CHECK input " + e.Input + " holds a malformed value"
}
func checkMalformed(input string) error {
	return pgsid.NewConversionError(&CheckInputError{Input: input})
}

type checkStage struct {
	domain   string
	evaluate func() ([]CheckEvaluation, error)
}

func checkFirstFailure(stages ...checkStage) pgsid.CheckValidationFailure {
	for _, stage := range stages {
		checks, err := stage.evaluate()
		if err != nil {
			return err.(pgsid.CheckValidationFailure)
		}
		for _, check := range checks {
			value, failure := check.Result()
			if sql, ok := failure.(*pgsid.SQLError); ok {
				return pgsid.NewCheckEvaluationFailure(check.owner, check.constraint, sql)
			}
			if failure == nil && value.Valid && !value.V {
				if stage.domain != "" {
					return pgsid.NewCheckViolation(check.owner, check.constraint, "value for domain "+stage.domain+" violates check constraint \""+check.constraint+"\"")
				}
				if !check.named {
					return pgsid.NewUnnamedCheckViolation(check.owner, check.constraint)
				}
				return pgsid.NewCheckViolation(check.owner, check.constraint, "new row for relation \""+check.relation+"\" violates check constraint \""+check.constraint+"\"")
			}
		}
	}
	return nil
}
func checkRelation(relation string, named bool, checks []CheckEvaluation) []CheckEvaluation {
	for index := range checks {
		checks[index].relation, checks[index].named = relation, named
	}
	return checks
}
func checkUnsupported(owner, constraint, reason string) CheckEvaluation {
	return CheckEvaluation{owner: owner, constraint: constraint, failure: pgsid.NewUnsupported(reason)}
}

type ParameterError struct{ Parameter string }

func (e *ParameterError) Error() string {
	return "Parameter " + e.Parameter + " holds a malformed value"
}
func CheckParameter(parameter string, failure pgsid.CheckValidationFailure) error {
	if _, ok := failure.(*pgsid.ConversionError); ok {
		return pgsid.NewConversionError(&ParameterError{Parameter: parameter})
	}
	return failure
}

type CheckReading struct {
	parameter string
	checks    []CheckEvaluation
	err       error
}

func ReadCheckParameter[I any](parameter string, evaluate func(I) ([]CheckEvaluation, error), input I) CheckReading {
	checks, err := evaluate(input)
	return CheckReading{parameter: parameter, checks: checks, err: err}
}
func CheckUnsent(readings ...CheckReading) error {
	for _, reading := range readings {
		if _, ok := reading.err.(*pgsid.ConversionError); ok {
			return pgsid.NewConversionError(&ParameterError{Parameter: reading.parameter})
		}
	}
	return nil
}
func (r CheckReading) Failure() error {
	if r.err != nil {
		return nil
	}
	for _, check := range r.checks {
		if sql, ok := check.failure.(*pgsid.SQLError); ok && check.read {
			return sql
		}
	}
	return nil
}
func (r CheckReading) DomainFailure(domain string) error {
	return CheckParameter(r.parameter, checkFirstFailure(checkStage{domain: domain, evaluate: func() ([]CheckEvaluation, error) {
		return r.checks, r.err
	}}))
}
func checkTextRefusal(value string, clientUtf8, serverUtf8 bool) (message string, decided bool) {
	refused := -1
	for index := 0; index < len(value); {
		character, width := utf8.DecodeRuneInString(value[index:])
		if character == 0 || character == utf8.RuneError && width == 1 {
			refused = index
			break
		}
		index += width
	}
	if refused < 0 {
		return "", true
	}
	if !clientUtf8 {
		return "", false
	}
	for index := 0; index < refused && !serverUtf8; index++ {
		if value[index] >= 0x80 {
			return "", false
		}
	}
	lead, width := value[refused], 1
	switch {
	case lead&0xe0 == 0xc0:
		width = 2
	case lead&0xf0 == 0xe0:
		width = 3
	case lead&0xf8 == 0xf0:
		width = 4
	}
	message = "invalid byte sequence for encoding \"UTF8\":"
	for _, part := range []byte(value[refused:min(refused+width, len(value))]) {
		message += " 0x" + string("0123456789abcdef"[part>>4]) + string("0123456789abcdef"[part&15])
	}
	return message, true
}
func CheckParameterText(value any, clientUtf8, serverUtf8 bool) error {
	if nullable, ok := value.(interface {
		SQLValid() bool
		SQLValue() any
	}); ok {
		if !nullable.SQLValid() {
			return nil
		}
		value = nullable.SQLValue()
	}
	text := reflect.ValueOf(value)
	for text.Kind() == reflect.Pointer {
		if text.IsNil() {
			return nil
		}
		text = text.Elem()
	}
	if text.Kind() != reflect.String {
		return nil
	}
	if message, decided := checkTextRefusal(text.String(), clientUtf8, serverUtf8); decided && message != "" {
		return pgsid.NewSQLError("22021", message)
	}
	return nil
}

type ParameterPart struct {
	kind       byte
	characters int
	parts      []ParameterPart
	fields     []string
}
type ParameterField struct {
	name string
	part ParameterPart
}

func ParameterText(characters int) ParameterPart {
	return ParameterPart{kind: 't', characters: characters}
}
func ParameterFixed() ParameterPart {
	return ParameterPart{kind: 'f'}
}
func ParameterOther() ParameterPart {
	return ParameterPart{kind: 'o'}
}
func ParameterUnread() ParameterPart {
	return ParameterPart{kind: 'u'}
}
func ParameterChecked(part ParameterPart) ParameterPart {
	return ParameterPart{kind: 'c', parts: []ParameterPart{part}}
}
func ParameterArray(element ParameterPart) ParameterPart {
	return ParameterPart{kind: 'a', parts: []ParameterPart{element}}
}
func ParameterRecordField(name string, part ParameterPart) ParameterField {
	return ParameterField{name: name, part: part}
}
func ParameterRecord(fields ...ParameterField) ParameterPart {
	record := ParameterPart{kind: 'r'}
	for _, field := range fields {
		record.fields = append(record.fields, field.name)
		record.parts = append(record.parts, field.part)
	}
	return record
}
func CheckParameterParts(value any, part ParameterPart, binary, clientUtf8, serverUtf8 bool) error {
	if message, decided := part.read(value, binary, clientUtf8, serverUtf8); decided && message != "" {
		return pgsid.NewSQLError("22021", message)
	}
	return nil
}
func parameterValue(value any) (reflect.Value, bool) {
	for {
		if value == nil {
			return reflect.Value{}, false
		}
		if nullable, ok := value.(interface {
			SQLValid() bool
			SQLValue() any
		}); ok {
			if !nullable.SQLValid() {
				return reflect.Value{}, false
			}
			value = nullable.SQLValue()
			continue
		}
		native := reflect.ValueOf(value)
		switch native.Kind() {
		case reflect.Pointer, reflect.Interface:
			if native.IsNil() {
				return reflect.Value{}, false
			}
			value = native.Elem().Interface()
			continue
		case reflect.Slice, reflect.Map:
			if native.IsNil() {
				return reflect.Value{}, false
			}
		}
		return native, true
	}
}
func parameterPlain(native reflect.Value) bool {
	return reflect.PointerTo(native.Type()).NumMethod() == 0
}
func (p ParameterPart) slices() bool {
	switch p.kind {
	case 't', 'r':
		return false
	case 'c':
		return p.parts[0].slices()
	}
	return true
}
func (p ParameterPart) read(value any, binary, clientUtf8, serverUtf8 bool) (string, bool) {
	native, set := parameterValue(value)
	switch p.kind {
	case 'u':
		return "", false
	case 'f':
		return "", true
	case 'o':
		return "", !set
	case 'c':
		if message, decided := p.parts[0].read(value, binary, clientUtf8, serverUtf8); message != "" || !decided {
			return message, decided
		}
		return "", false
	}
	if !set {
		return "", true
	}
	switch p.kind {
	case 't':
		if native.Kind() != reflect.String || !parameterPlain(native) {
			return "", false
		}
		text := native.String()
		message, decided := checkTextRefusal(text, clientUtf8, serverUtf8)
		if !decided {
			return "", false
		}
		if message != "" {
			if !binary && !parameterTextWindow(text) {
				return "", false
			}
			return message, true
		}
		for index := 0; index < len(text) && !serverUtf8; index++ {
			if text[index] >= 0x80 {
				return "", false
			}
		}
		if p.characters >= 0 && utf8.RuneCountInString(text) > p.characters {
			return "", false
		}
		return "", true
	case 'a':
		element := p.parts[0]
		lengths := []int{}
		var walk func(items reflect.Value, depth int) (string, bool)
		walk = func(items reflect.Value, depth int) (string, bool) {
			if items.Kind() != reflect.Slice && items.Kind() != reflect.Array || !parameterPlain(items) {
				return "", false
			}
			if len(lengths) == depth {
				lengths = append(lengths, items.Len())
			} else if lengths[depth] != items.Len() {
				return "", false
			}
			inner := items.Type().Elem().Kind()
			for index := 0; index < items.Len(); index++ {
				item := items.Index(index)
				if !item.CanInterface() {
					return "", false
				}
				if (inner == reflect.Slice || inner == reflect.Array) && !element.slices() {
					if message, decided := walk(item, depth+1); message != "" || !decided {
						return message, decided
					}
					continue
				}
				if message, decided := element.read(item.Interface(), binary, clientUtf8, serverUtf8); message != "" || !decided {
					return message, decided
				}
			}
			return "", true
		}
		return walk(native, 0)
	case 'r':
		if native.Kind() != reflect.Struct || !parameterPlain(native) || native.NumField() != len(p.fields) {
			return "", false
		}
		for index, name := range p.fields {
			field := native.Field(index)
			if native.Type().Field(index).Name != name || !field.CanInterface() {
				return "", false
			}
			if message, decided := p.parts[index].read(field.Interface(), binary, clientUtf8, serverUtf8); message != "" || !decided {
				return message, decided
			}
		}
		return "", true
	}
	return "", false
}
func parameterTextWindow(text string) bool {
	for index := 0; index < len(text); {
		character, width := utf8.DecodeRuneInString(text[index:])
		if character == 0 || character == utf8.RuneError && width == 1 {
			lead, size := text[index], 1
			switch {
			case lead&0xe0 == 0xc0:
				size = 2
			case lead&0xf0 == 0xe0:
				size = 3
			case lead&0xf8 == 0xf0:
				size = 4
			}
			return index+size <= len(text) && !strings.ContainsAny(text[index:index+size], "\"\\")
		}
		index += width
	}
	return false
}
func checkRustReadInt8Value(supplied bool, input string, value checkruntime.Int8Value) (checkruntime.Int8Value, *checkReadFault) {
	if supplied && value.Kind == checkruntime.Int8ValueError {
		return value, &checkReadFault{input: input, failure: value.Error}
	}
	if supplied && value.Kind == checkruntime.Int8ValueUnknown {
		return value, &checkReadFault{input: input, database: true}
	}
	if supplied && value.Kind == checkruntime.Int8ValueUnimplemented {
		return value, &checkReadFault{input: input, unsupported: true}
	}
	return value, nil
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
type CheckOptional[T any] struct {
	value T
	set   bool
	null  bool
}

func KnownCheckValue[T any](value T) CheckOptional[T] {
	return CheckOptional[T]{value: value, set: true}
}
func NullCheckValue[T any]() CheckOptional[T] {
	return CheckOptional[T]{set: true, null: true}
}

type CheckEvaluation struct {
	owner, constraint string
	value             pgsid.Null[bool]
	failure           pgsid.CheckFailure
	relation          string
	named             bool
	read              bool
}

func (e CheckEvaluation) Owner() string {
	return e.owner
}
func (e CheckEvaluation) Constraint() string {
	return e.constraint
}
func (e CheckEvaluation) Result() (pgsid.Null[bool], pgsid.CheckFailure) {
	return e.value, e.failure
}
func (e CheckEvaluation) Relation() (string, bool) {
	return e.relation, e.named
}
func EvaluatePublicDefaultEventIdDomainChecks(input PublicDefaultEventIdCheckInput) ([]CheckEvaluation, error) {
	return evaluatePublicDefaultEventIdDomainChecks(publicDefaultEventIdCheckInput{Value: input.Value, eager: true})
}
func EvaluatePublicEventIdDomainChecks(input PublicEventIdCheckInput) ([]CheckEvaluation, error) {
	return evaluatePublicEventIdDomainChecks(publicEventIdCheckInput{Value: input.Value, eager: true})
}
func evaluatePublicDefaultEventIdDomainChecks(row publicDefaultEventIdCheckInput) ([]CheckEvaluation, error) {
	check0, err := checkRustEvaluate("public.event_id", "event_id_check", []checkInput{checkInput{name: "value", set: row.Value.set}}, "", func() (checkruntime.CheckOutcome, *checkReadFault) {
		value0, ok := checkRustInt8(row.Value)
		if !ok {
			return checkruntime.CheckOutcome{}, &checkReadFault{input: "value", malformed: true}
		}
		read1, fault := checkRustReadInt8Value(row.eager && row.Value.set, "value", value0)
		if fault != nil {
			return checkruntime.CheckOutcome{}, fault
		}
		return checkrust.EvaluateCheckPublicDomainDefaultEventIdFromPublicEventIdEventIdCheckH7azw(read1), nil
	})
	if err != nil {
		return nil, err
	}
	return []CheckEvaluation{check0}, nil
}
func evaluatePublicEventIdDomainChecks(row publicEventIdCheckInput) ([]CheckEvaluation, error) {
	check0, err := checkRustEvaluate("public.event_id", "event_id_check", []checkInput{checkInput{name: "value", set: row.Value.set}}, "", func() (checkruntime.CheckOutcome, *checkReadFault) {
		value0, ok := checkRustInt8(row.Value)
		if !ok {
			return checkruntime.CheckOutcome{}, &checkReadFault{input: "value", malformed: true}
		}
		read1, fault := checkRustReadInt8Value(row.eager && row.Value.set, "value", value0)
		if fault != nil {
			return checkruntime.CheckOutcome{}, fault
		}
		return checkrust.EvaluateCheckPublicDomainEventIdEventIdCheckHcydw(read1), nil
	})
	if err != nil {
		return nil, err
	}
	return []CheckEvaluation{check0}, nil
}
func ValidatePublicDefaultEventIdDomainChecks(input PublicDefaultEventIdCheckInput) pgsid.CheckValidationFailure {
	return checkFirstFailure(checkStage{domain: "default_event_id", evaluate: func() ([]CheckEvaluation, error) {
		return EvaluatePublicDefaultEventIdDomainChecks(input)
	}})
}
func ValidatePublicEventIdDomainChecks(input PublicEventIdCheckInput) pgsid.CheckValidationFailure {
	return checkFirstFailure(checkStage{domain: "event_id", evaluate: func() ([]CheckEvaluation, error) {
		return EvaluatePublicEventIdDomainChecks(input)
	}})
}

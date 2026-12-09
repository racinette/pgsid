package public

import (
	jsonschemas "example.com/pgsid-fixture/generated/go/jsonschemas"
	pgsid "example.com/pgsid-fixture/generated/go/pgsid"
	checkruntime "example.com/pgsid-fixture/generated/go/pgsid/checkrust/checkruntime"
	checkrust "example.com/pgsid-fixture/generated/go/schema/public/checkrust"
	"reflect"
	"strconv"
	"strings"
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
func checkNullRaw(raw any) bool {
	if raw == nil {
		return true
	}
	value := reflect.ValueOf(raw)
	for value.Kind() == reflect.Pointer || value.Kind() == reflect.Interface {
		if value.IsNil() {
			return true
		}
		if nullable, ok := value.Interface().(interface{ SQLValid() bool }); ok {
			return !nullable.SQLValid()
		}
		value = value.Elem()
	}
	if nullable, ok := value.Interface().(interface{ SQLValid() bool }); ok {
		return !nullable.SQLValid()
	}
	switch value.Kind() {
	case reflect.Slice, reflect.Map:
		if nullable, ok := value.Interface().(interface{ IsNull() bool }); ok {
			return nullable.IsNull()
		}
		return value.IsNil()
	}
	return false
}

type checkReadNote struct{ message, owner, constraint string }
type checkReadFault struct {
	input                            string
	failure                          checkruntime.SqlError
	message, owner, constraint       string
	database, unsupported, malformed bool
}

func checkReadDecided(owner, constraint string, fault *checkReadFault) (CheckEvaluation, error) {
	if fault.malformed {
		return CheckEvaluation{}, checkMalformed(fault.input)
	}
	return CheckEvaluation{owner: owner, constraint: constraint, failure: checkReadFailure(*fault), read: fault.input, readOwner: fault.owner, readConstraint: fault.constraint}, nil
}
func checkReadFailure(read checkReadFault) pgsid.CheckFailure {
	if read.database && read.message != "" {
		return pgsid.NewUndecidedDatabase("How the server converts the text given for "+read.input+" depends on "+read.message+".", checkEncodingWaits(read.message))
	}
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
	column   string
	evaluate func() ([]CheckEvaluation, error)
}
type checkMet struct {
	CheckEvaluation
	domain string
}

func checkOrder(columns []string, stages []checkStage) ([]checkMet, error) {
	results := make([][]CheckEvaluation, len(stages))
	var rejected error
	for index, stage := range stages {
		checks, err := stage.evaluate()
		if _, conversion := err.(*pgsid.ConversionError); conversion {
			return nil, err
		}
		if err != nil {
			rejected = err
		}
		results[index] = checks
	}
	readOf := func(stage checkStage, check CheckEvaluation) string {
		if check.read == "" || check.failure == nil {
			return ""
		}
		if stage.column != "" {
			return stage.column
		}
		return check.read
	}
	var met []checkMet
	listed := map[string]bool{}
	for _, column := range columns {
		listed[column] = true
		var reading *checkMet
		for index, stage := range stages {
			for _, check := range results[index] {
				if readOf(stage, check) != column || !checkReadingFirst(reading, check) {
					continue
				}
				reading = &checkMet{check, stage.domain}
			}
		}
		if reading != nil {
			met = append(met, *reading)
			continue
		}
		for index, stage := range stages {
			if stage.column != column {
				continue
			}
			for _, check := range results[index] {
				met = append(met, checkMet{check, stage.domain})
			}
		}
	}
	if rejected != nil {
		for _, item := range met {
			if item.failure != nil || item.value.Valid && !item.value.V {
				return met, nil
			}
		}
		return nil, rejected
	}
	for index, stage := range stages {
		if stage.column != "" && listed[stage.column] {
			continue
		}
		for _, check := range results[index] {
			if check.read != "" && check.failure != nil && listed[check.read] {
				continue
			}
			met = append(met, checkMet{check, stage.domain})
		}
	}
	return met, nil
}

type checkColumns []string

func (columns checkColumns) readFirst(checks []CheckEvaluation, err error) ([]CheckEvaluation, error) {
	if err != nil {
		return checks, err
	}
	listed := map[string]bool{}
	for _, column := range columns {
		listed[column] = true
	}
	reading := func(check CheckEvaluation) bool {
		return check.read != "" && check.failure != nil && listed[check.read]
	}
	var met []CheckEvaluation
	for _, column := range columns {
		for _, failed := range []bool{false, true} {
			for _, check := range checks {
				_, sql := check.failure.(*pgsid.SQLError)
				if reading(check) && check.read == column && sql == failed {
					met = append(met, check)
				}
			}
		}
	}
	for _, check := range checks {
		if !reading(check) {
			met = append(met, check)
		}
	}
	return met, nil
}
func checkWalk(columns []string, stages ...checkStage) (pgsid.CheckValidationFailure, bool) {
	met, err := checkOrder(columns, stages)
	if err != nil {
		return err.(pgsid.CheckValidationFailure), true
	}
	for _, check := range met {
		value, failure := check.Result()
		if sql, ok := failure.(*pgsid.SQLError); ok {
			if check.readConstraint != "" {
				return pgsid.NewCheckViolation(check.readOwner, check.readConstraint, sql.Message()), true
			}
			if check.column != "" {
				return pgsid.NewNotNullViolation(check.owner, check.column, sql.Message()), true
			}
			return pgsid.NewCheckEvaluationFailure(check.owner, check.constraint, sql), true
		}
		if failure != nil {
			return nil, false
		}
		if !value.Valid || value.V {
			continue
		}
		if check.domain != "" {
			return pgsid.NewCheckViolation(check.owner, check.constraint, "value for domain "+check.domain+" violates check constraint \""+check.constraint+"\""), true
		}
		if !check.named {
			return pgsid.NewUnnamedCheckViolation(check.owner, check.constraint), true
		}
		return pgsid.NewCheckViolation(check.owner, check.constraint, "new row for relation \""+check.relation+"\" violates check constraint \""+check.constraint+"\""), true
	}
	return nil, true
}
func checkPlanPassed(check CheckEvaluation) bool {
	return check.failure == nil && (!check.value.Valid || check.value.V)
}
func checkJoin(parts ...[]CheckEvaluation) []CheckEvaluation {
	var out []CheckEvaluation
	for _, part := range parts {
		out = append(out, part...)
	}
	return out
}
func checkDomainOrder(planning, rest []CheckEvaluation) []CheckEvaluation {
	var met, undecided, failed []CheckEvaluation
	for _, check := range planning {
		if check.read == "" || check.failure == nil {
			met = append(met, check)
		}
	}
	for _, check := range append(append([]CheckEvaluation{}, planning...), rest...) {
		if check.read == "" || check.failure == nil {
			continue
		}
		if _, sql := check.failure.(*pgsid.SQLError); sql {
			failed = append(failed, check)
		} else {
			undecided = append(undecided, check)
		}
	}
	met = append(append(met, undecided...), failed...)
	for _, check := range rest {
		if check.read == "" || check.failure == nil {
			met = append(met, check)
		}
	}
	return met
}
func checkReadingFirst(found *checkMet, check CheckEvaluation) bool {
	if found == nil {
		return true
	}
	_, foundSQL := found.failure.(*pgsid.SQLError)
	_, sql := check.failure.(*pgsid.SQLError)
	return foundSQL && !sql
}
func checkNotNull(nulls map[string]bool, filled []string, owner, constraint, column, message string) CheckEvaluation {
	evaluation := CheckEvaluation{owner: owner, constraint: constraint, column: column}
	null, given := nulls[column]
	if given && null {
		evaluation.failure = pgsid.NewSQLError("23502", message)
		return evaluation
	}
	for _, name := range filled {
		given = given || name == column
	}
	if !given {
		evaluation.failure = pgsid.NewUndecidedDatabase("The value of "+column+" is left to the database, which may hold NULL.", nil)
		return evaluation
	}
	evaluation.value = pgsid.Null[bool]{V: true, Valid: true}
	return evaluation
}
func checkChecksAlone(checks []CheckEvaluation, err error) ([]CheckEvaluation, error) {
	var alone []CheckEvaluation
	for _, check := range checks {
		if check.column == "" {
			alone = append(alone, check)
		}
	}
	return alone, err
}
func checkFilled(given, always []string) []string {
	if given != nil {
		return given
	}
	return always
}
func checkStated(filled []string) []string {
	return append([]string{}, filled...)
}
func checkFirstFailure(stages ...checkStage) pgsid.CheckValidationFailure {
	return checkRowFailure(nil, stages...)
}
func checkRowFailure(columns []string, stages ...checkStage) pgsid.CheckValidationFailure {
	failure, _ := checkWalk(columns, stages...)
	return failure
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
	var failed error
	evaluated, unsupported := false, false
	for _, check := range r.checks {
		if check.read == "" {
			if check.failure == nil {
				evaluated = true
			}
			if _, ok := check.failure.(*pgsid.Unsupported); ok {
				unsupported = true
			}
			continue
		}
		if check.failure == nil {
			continue
		}
		sql, ok := check.failure.(*pgsid.SQLError)
		if !ok {
			return errParameterUndecided
		}
		if failed == nil {
			if check.readConstraint != "" {
				failed = pgsid.NewCheckViolation(check.readOwner, check.readConstraint, sql.Message())
			} else {
				failed = sql
			}
		}
	}
	if failed != nil {
		return failed
	}
	if !evaluated && unsupported {
		return errParameterUndecided
	}
	return nil
}
func (r CheckReading) DomainFailure(domain string) error {
	for _, check := range r.checks {
		value, failure := check.Result()
		if _, sql := failure.(*pgsid.SQLError); sql || failure == nil && value.Valid && !value.V {
			break
		}
		if failure != nil {
			return errParameterUndecided
		}
	}
	return CheckParameter(r.parameter, checkFirstFailure(checkStage{domain: domain, evaluate: func() ([]CheckEvaluation, error) {
		return r.checks, r.err
	}}))
}

var errParameterUndecided error = &parameterUndecided{}

type parameterUndecided struct{}

func (*parameterUndecided) Error() string {
	return "the server's reading of the parameter is undecided"
}
func checkGiven[T any](nulls map[string]bool, column string, field CheckOptional[T]) {
	if field.set {
		nulls[column] = field.null || checkNullRaw(any(field.value))
	}
}

const (
	checkClientEncoding = "the client encoding, which is not declared UTF8"
	checkServerEncoding = "the server encoding, which is not declared UTF8"
	checkBothEncodings  = "the client and server encodings, which are not declared UTF8"
)

func checkEncodingWaits(encodings string) []string {
	switch encodings {
	case checkClientEncoding:
		return []string{"sql.codegen.checks.clientEncoding"}
	case checkServerEncoding:
		return []string{"sql.codegen.checks.serverEncoding"}
	case checkBothEncodings:
		return []string{"sql.codegen.checks.clientEncoding", "sql.codegen.checks.serverEncoding"}
	}
	return nil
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

type publicEventsCheckInput struct {
	Id        CheckOptional[EventId]
	DefaultId CheckOptional[DefaultEventId]
	AccountId CheckOptional[*int64]
	State     CheckOptional[EventState]
	Note      CheckOptional[*string]
	eager     bool
	nulls     map[string]bool
	filled    []string
}
type PublicEventsCheckInput struct {
	Id        CheckOptional[EventId]
	DefaultId CheckOptional[DefaultEventId]
	AccountId CheckOptional[*int64]
	State     CheckOptional[EventState]
	States    CheckOptional[[]EventState]
	Payload   CheckOptional[pgsid.JSON[jsonschemas.EventPayload]]
	Audit     CheckOptional[*pgsid.JSON[jsonschemas.EventAudit]]
	Metadata  CheckOptional[*EventMetadata]
	Note      CheckOptional[*string]
	CreatedAt CheckOptional[pgsid.Timestamptz]
	filled    []string
}
type publicDefaultEventIdCheckInput struct {
	Value  CheckOptional[DefaultEventId]
	eager  bool
	nulls  map[string]bool
	filled []string
}
type PublicDefaultEventIdCheckInput struct {
	Value CheckOptional[DefaultEventId]
}
type publicEventIdCheckInput struct {
	Value  CheckOptional[EventId]
	eager  bool
	nulls  map[string]bool
	filled []string
}
type PublicEventIdCheckInput struct {
	Value CheckOptional[EventId]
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
	owner, constraint         string
	value                     pgsid.Null[bool]
	failure                   pgsid.CheckFailure
	relation                  string
	named                     bool
	read                      string
	readOwner, readConstraint string
	column                    string
	planned                   bool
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
func EvaluatePublicEventsConstraints(input PublicEventsCheckInput) ([]CheckEvaluation, error) {
	nulls := map[string]bool{}
	checkGiven(nulls, "id", input.Id)
	checkGiven(nulls, "state", input.State)
	checkGiven(nulls, "payload", input.Payload)
	checkGiven(nulls, "created_at", input.CreatedAt)
	return evaluatePublicEventsConstraints(publicEventsCheckInput{Id: input.Id, DefaultId: input.DefaultId, AccountId: input.AccountId, State: input.State, Note: input.Note, eager: true, nulls: nulls, filled: checkFilled(input.filled, []string{"state", "created_at"})})
}
func EvaluatePublicEventsChecks(input PublicEventsCheckInput) ([]CheckEvaluation, error) {
	return checkChecksAlone(EvaluatePublicEventsConstraints(input))
}
func EvaluatePublicDefaultEventIdDomainConstraints(input PublicDefaultEventIdCheckInput) ([]CheckEvaluation, error) {
	nulls := map[string]bool{}
	checkGiven(nulls, "value", input.Value)
	return evaluatePublicDefaultEventIdDomainConstraints(publicDefaultEventIdCheckInput{Value: input.Value, eager: true, nulls: nulls})
}
func EvaluatePublicDefaultEventIdDomainChecks(input PublicDefaultEventIdCheckInput) ([]CheckEvaluation, error) {
	return checkChecksAlone(EvaluatePublicDefaultEventIdDomainConstraints(input))
}
func EvaluatePublicEventIdDomainConstraints(input PublicEventIdCheckInput) ([]CheckEvaluation, error) {
	nulls := map[string]bool{}
	checkGiven(nulls, "value", input.Value)
	return evaluatePublicEventIdDomainConstraints(publicEventIdCheckInput{Value: input.Value, eager: true, nulls: nulls})
}
func EvaluatePublicEventIdDomainChecks(input PublicEventIdCheckInput) ([]CheckEvaluation, error) {
	return checkChecksAlone(EvaluatePublicEventIdDomainConstraints(input))
}
func evaluatePublicEventsConstraints(row publicEventsCheckInput) ([]CheckEvaluation, error) {
	return checkColumns{"id", "default_id"}.readFirst(checkRelation("events", true, []CheckEvaluation{checkNotNull(row.nulls, row.filled, "public.events", "events_id_not_null", "id", "null value in column \"id\" of relation \"events\" violates not-null constraint"), checkNotNull(row.nulls, row.filled, "public.events", "events_state_not_null", "state", "null value in column \"state\" of relation \"events\" violates not-null constraint"), checkNotNull(row.nulls, row.filled, "public.events", "events_payload_not_null", "payload", "null value in column \"payload\" of relation \"events\" violates not-null constraint"), checkNotNull(row.nulls, row.filled, "public.events", "events_created_at_not_null", "created_at", "null value in column \"created_at\" of relation \"events\" violates not-null constraint")}), nil)
}
func evaluatePublicEventsChecks(row publicEventsCheckInput) ([]CheckEvaluation, error) {
	return checkChecksAlone(evaluatePublicEventsConstraints(row))
}
func evaluatePublicDefaultEventIdDomainConstraints(row publicDefaultEventIdCheckInput) ([]CheckEvaluation, error) {
	check0, err := checkRustEvaluate("public.event_id", "event_id_check", []checkInput{checkInput{name: "value", set: row.Value.set}}, "", func() (checkruntime.CheckOutcome, *checkReadFault) {
		value0, ok := checkRustInt8(row.Value)
		if !ok {
			return checkruntime.CheckOutcome{}, &checkReadFault{input: "value", malformed: true}
		}
		read1, fault := checkRustReadInt8Value(row.Value.set, "value", value0)
		if fault != nil {
			return checkruntime.CheckOutcome{}, fault
		}
		return checkrust.EvaluateCheckPublicDomainDefaultEventIdFromPublicEventIdEventIdCheckH7azw(read1), nil
	})
	if err != nil {
		return nil, err
	}
	return checkDomainOrder([]CheckEvaluation{}, []CheckEvaluation{checkNotNull(row.nulls, nil, "public.default_event_id", "NOT NULL", "value", "domain default_event_id does not allow null values"), check0}), nil
}
func evaluatePublicDefaultEventIdDomainChecks(row publicDefaultEventIdCheckInput) ([]CheckEvaluation, error) {
	return checkChecksAlone(evaluatePublicDefaultEventIdDomainConstraints(row))
}
func evaluatePublicEventIdDomainConstraints(row publicEventIdCheckInput) ([]CheckEvaluation, error) {
	check0, err := checkRustEvaluate("public.event_id", "event_id_check", []checkInput{checkInput{name: "value", set: row.Value.set}}, "", func() (checkruntime.CheckOutcome, *checkReadFault) {
		value0, ok := checkRustInt8(row.Value)
		if !ok {
			return checkruntime.CheckOutcome{}, &checkReadFault{input: "value", malformed: true}
		}
		read1, fault := checkRustReadInt8Value(row.Value.set, "value", value0)
		if fault != nil {
			return checkruntime.CheckOutcome{}, fault
		}
		return checkrust.EvaluateCheckPublicDomainEventIdEventIdCheckHcydw(read1), nil
	})
	if err != nil {
		return nil, err
	}
	return checkDomainOrder([]CheckEvaluation{}, []CheckEvaluation{checkNotNull(row.nulls, nil, "public.event_id", "NOT NULL", "value", "domain event_id does not allow null values"), check0}), nil
}
func evaluatePublicEventIdDomainChecks(row publicEventIdCheckInput) ([]CheckEvaluation, error) {
	return checkChecksAlone(evaluatePublicEventIdDomainConstraints(row))
}
func ValidatePublicEventsChecks(input PublicEventsCheckInput) pgsid.CheckValidationFailure {
	return checkRowFailure([]string{"id", "default_id"}, checkStage{domain: "event_id", column: "id", evaluate: func() ([]CheckEvaluation, error) {
		return EvaluatePublicEventIdDomainConstraints(PublicEventIdCheckInput{Value: input.Id})
	}}, checkStage{domain: "default_event_id", column: "default_id", evaluate: func() ([]CheckEvaluation, error) {
		return EvaluatePublicDefaultEventIdDomainConstraints(PublicDefaultEventIdCheckInput{Value: input.DefaultId})
	}}, checkStage{evaluate: func() ([]CheckEvaluation, error) {
		return EvaluatePublicEventsConstraints(input)
	}})
}
func ValidatePublicEventsRow(row Events) pgsid.CheckValidationFailure {
	return ValidatePublicEventsChecks(PublicEventsCheckInput{Id: KnownCheckValue(row.Id), DefaultId: KnownCheckValue(row.DefaultId), AccountId: KnownCheckValue(row.AccountId), State: KnownCheckValue(row.State), States: KnownCheckValue(row.States), Payload: KnownCheckValue(row.Payload), Audit: KnownCheckValue(row.Audit), Metadata: KnownCheckValue(row.Metadata), Note: KnownCheckValue(row.Note), CreatedAt: KnownCheckValue(row.CreatedAt)})
}
func ValidatePublicDefaultEventIdDomainChecks(input PublicDefaultEventIdCheckInput) pgsid.CheckValidationFailure {
	return checkFirstFailure(checkStage{domain: "default_event_id", evaluate: func() ([]CheckEvaluation, error) {
		return EvaluatePublicDefaultEventIdDomainConstraints(input)
	}})
}
func ValidatePublicEventIdDomainChecks(input PublicEventIdCheckInput) pgsid.CheckValidationFailure {
	return checkFirstFailure(checkStage{domain: "event_id", evaluate: func() ([]CheckEvaluation, error) {
		return EvaluatePublicEventIdDomainConstraints(input)
	}})
}

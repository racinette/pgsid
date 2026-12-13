package billing

import (
	checkrust "example.com/pgsid-fixture/generated/go/schema/billing/checkrust"
	pgsid "example.com/pgsid-fixture/generated/go/schema/pgsid"
	checkruntime "example.com/pgsid-fixture/generated/go/schema/pgsid/checkrust/checkruntime"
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
type SqlText struct {
	Value string
	Valid bool
	Error string
}
type SqlInteger struct {
	Value int64
	Valid bool
	Error string
}

func checkPublicPointer[P any](field CheckOptional[*P]) CheckOptional[P] {
	if !field.set {
		return CheckOptional[P]{}
	}
	if field.null || field.value == nil {
		return CheckOptional[P]{set: true, null: true}
	}
	return KnownCheckValue(*field.value)
}
func checkPublicNilable[P any](field CheckOptional[P]) CheckOptional[P] {
	if !field.set || field.null {
		return field
	}
	native := reflect.ValueOf(any(field.value))
	if !native.IsValid() {
		return CheckOptional[P]{set: true, null: true}
	}
	switch native.Kind() {
	case reflect.Pointer, reflect.Interface:
		if native.IsNil() {
			return CheckOptional[P]{set: true, null: true}
		}
	case reflect.Slice, reflect.Map:
		if nullable, ok := any(field.value).(interface{ IsNull() bool }); ok {
			if nullable.IsNull() {
				return CheckOptional[P]{set: true, null: true}
			}
			return field
		}
		if native.IsNil() {
			return CheckOptional[P]{set: true, null: true}
		}
	}
	return field
}
func checkPublicContainer[P, R any](field CheckOptional[P], convert func(P) (R, checkReadNote, bool)) (CheckOptional[R], checkReadNote, bool) {
	if !field.set {
		return CheckOptional[R]{}, checkReadNote{}, true
	}
	if field.null {
		return CheckOptional[R]{set: true, null: true}, checkReadNote{}, true
	}
	value, note, ok := convert(field.value)
	return KnownCheckValue(value), note, ok
}
func checkPublicCell(value any) (any, bool) {
	for {
		if value == nil {
			return nil, true
		}
		if wrapper, ok := value.(interface {
			SQLValid() bool
			SQLUnderlying() any
		}); ok {
			if !wrapper.SQLValid() {
				return nil, true
			}
			value = wrapper.SQLUnderlying()
			continue
		}
		native := reflect.ValueOf(value)
		switch native.Kind() {
		case reflect.Pointer:
			if native.IsNil() {
				return nil, true
			}
			value = native.Elem().Interface()
			continue
		case reflect.Slice, reflect.Map:
			if nullable, ok := value.(interface{ IsNull() bool }); ok {
				if nullable.IsNull() {
					return nil, true
				}
				return value, false
			}
			if native.IsNil() {
				return nil, true
			}
		}
		return value, false
	}
}
func checkPublicNullElement() checkruntime.ArrayElement {
	return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementNull}
}
func checkPublicAs[T any](cell any) (T, bool) {
	value, ok := cell.(T)
	return value, ok
}
func checkPublicString(cell any) (string, bool) {
	if document, ok := cell.(interface{ Text() string }); ok {
		return document.Text(), true
	}
	native := reflect.ValueOf(cell)
	if native.Kind() != reflect.String {
		return "", false
	}
	return native.String(), true
}
func checkPublicUnsigned(cell any) (uint64, bool) {
	native := reflect.ValueOf(cell)
	switch native.Kind() {
	case reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Uint:
		return native.Uint(), true
	}
	return 0, false
}

type checkPublicParts struct {
	failed  bool
	kind    checkruntime.ArrayElementKind
	failure checkruntime.SqlError
	note    checkReadNote
}

func (p *checkPublicParts) read(part checkruntime.ArrayElement, note checkReadNote) checkruntime.ArrayElement {
	switch part.Kind {
	case checkruntime.ArrayElementError, checkruntime.ArrayElementUnknown, checkruntime.ArrayElementUnimplemented:
		p.fail(part.Kind, part.Error, note)
	}
	return part
}
func (p *checkPublicParts) fail(kind checkruntime.ArrayElementKind, failure checkruntime.SqlError, note checkReadNote) {
	if p.failed {
		return
	}
	p.failed, p.kind, p.failure, p.note = true, kind, failure, note
}
func checkPublicComposite(value any, typeName string, fields []string, convert []func(any) (checkruntime.ArrayElement, checkReadNote, bool)) (checkruntime.CompositeValue, checkReadNote, bool) {
	native := reflect.ValueOf(value)
	if native.Kind() != reflect.Struct {
		return checkruntime.CompositeValue{}, checkReadNote{}, false
	}
	composite := checkruntime.MakeCompositeFields(typeName)
	var parts checkPublicParts
	for index, name := range fields {
		field := native.FieldByName(name)
		if !field.IsValid() {
			return checkruntime.CompositeValue{}, checkReadNote{}, false
		}
		part, note, ok := convert[index](field.Interface())
		if !ok {
			return checkruntime.CompositeValue{}, checkReadNote{}, false
		}
		composite = checkruntime.AppendCompositeField(composite, parts.read(part, note))
	}
	if parts.failed {
		if parts.kind == checkruntime.ArrayElementUnknown {
			return checkruntime.CompositeUnknown(), parts.note, true
		}
		if parts.kind == checkruntime.ArrayElementUnimplemented {
			return checkruntime.CompositeValue{Kind: checkruntime.CompositeValueUnimplemented}, checkReadNote{}, true
		}
		return checkruntime.CompositeValue{Kind: checkruntime.CompositeValueError, Error: parts.failure}, parts.note, true
	}
	return composite, checkReadNote{}, true
}
func checkPublicDomainCell(value any, domain string, notNull bool, base func(any) (checkruntime.ArrayElement, checkReadNote, bool), evaluate func(any) ([]CheckEvaluation, bool, bool), planned int) (checkruntime.ArrayElement, checkReadNote, bool) {
	element, note, ok := base(value)
	if !ok {
		return checkruntime.ArrayElement{}, checkReadNote{}, false
	}
	var results []CheckEvaluation
	evaluated := evaluate == nil
	first := func(from, to int) (checkruntime.ArrayElement, checkReadNote, bool, bool) {
		if !evaluated {
			var decided, ok bool
			results, decided, ok = evaluate(value)
			if !ok {
				return checkruntime.ArrayElement{}, checkReadNote{}, false, true
			}
			if !decided {
				return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnimplemented}, checkReadNote{}, true, true
			}
			evaluated = true
		}
		if to < 0 {
			to = len(results)
		}
		for _, result := range results[from:to] {
			value, failure := result.Result()
			switch failure := failure.(type) {
			case *pgsid.Unsupported:
				return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnimplemented}, checkReadNote{}, true, true
			case *pgsid.UndecidedDatabase:
				return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnknown}, checkReadNote{}, true, true
			case *pgsid.SQLError:
				state, ok := checkRustState(failure.SQLState())
				if !ok {
					panic("invalid Rust CHECK outcome")
				}
				return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementError, Error: state}, checkReadNote{message: failure.Message(), owner: result.readOwner, constraint: result.readConstraint}, true, true
			}
			if value.Valid && !value.V {
				return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementError, Error: checkruntime.MakeSqlError(3505720)}, checkReadNote{message: "value for domain " + domain + " violates check constraint \"" + result.Constraint() + "\"", owner: result.Owner(), constraint: result.Constraint()}, true, true
			}
		}
		return checkruntime.ArrayElement{}, checkReadNote{}, true, false
	}
	planCount := planned
	if planned < 0 {
		if !evaluated {
			var decided, ok bool
			results, decided, ok = evaluate(value)
			if !ok {
				return checkruntime.ArrayElement{}, checkReadNote{}, false
			}
			if !decided {
				return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementUnimplemented}, checkReadNote{}, true
			}
			evaluated = true
		}
		planCount = 0
		for planCount < len(results) && results[planCount].planned {
			planCount++
		}
	}
	if planCount > 0 {
		if failed, note, ok, done := first(0, planCount); done {
			return failed, note, ok
		}
	}
	if element.Kind == checkruntime.ArrayElementError || element.Kind == checkruntime.ArrayElementUnknown || element.Kind == checkruntime.ArrayElementUnimplemented {
		return element, note, true
	}
	if _, null := checkPublicCell(value); null && notNull {
		return checkruntime.ArrayElement{Kind: checkruntime.ArrayElementError, Error: checkruntime.MakeSqlError(3505682)}, checkReadNote{message: "domain " + domain + " does not allow null values"}, true
	}
	if evaluate == nil {
		return element, checkReadNote{}, true
	}
	if failed, note, ok, done := first(planCount, -1); done {
		return failed, note, ok
	}
	return element, checkReadNote{}, true
}
func checkPublicOptional[X any](cell any, null bool) (CheckOptional[X], bool) {
	if null {
		return NullCheckValue[X](), true
	}
	var field X
	target := reflect.ValueOf(&field).Elem()
	value := reflect.ValueOf(cell)
	switch {
	case value.Type().AssignableTo(target.Type()):
		target.Set(value)
	case target.Kind() == reflect.Pointer && value.Type().AssignableTo(target.Type().Elem()):
		pointer := reflect.New(target.Type().Elem())
		pointer.Elem().Set(value)
		target.Set(pointer)
	case target.Kind() == reflect.Struct && target.FieldByName("V").IsValid() && value.Type().AssignableTo(target.FieldByName("V").Type()):
		target.FieldByName("V").Set(value)
		target.FieldByName("Valid").SetBool(true)
	default:
		return CheckOptional[X]{}, false
	}
	return KnownCheckValue(field), true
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
func checkTextRaw(raw any) (SqlText, bool) {
	switch value := raw.(type) {
	case nil:
		return SqlText{}, true
	case SqlText:
		return value, true
	case string:
		return SqlText{Value: value, Valid: true}, true
	case *string:
		if value == nil {
			return SqlText{}, true
		}
		return SqlText{Value: *value, Valid: true}, true
	case interface {
		SQLValid() bool
		SQLValue() any
	}:
		if !value.SQLValid() {
			return SqlText{}, true
		}
		return checkTextRaw(value.SQLValue())
	}
	if primitive, ok := checkPrimitive(raw); ok {
		switch value := primitive.(type) {
		case nil:
			return SqlText{}, true
		case string:
			return SqlText{Value: value, Valid: true}, true
		}
	}
	return SqlText{}, false
}
func checkTextKnown[T any](field CheckOptional[T]) bool {
	if !field.set {
		return false
	}
	if field.null {
		return true
	}
	_, known := checkTextRaw(any(field.value))
	return known
}
func checkTextValue[T any](field CheckOptional[T]) SqlText {
	value, _ := checkTextRaw(any(field.value))
	if field.null {
		return SqlText{}
	}
	return value
}
func checkInputText[T any](field CheckOptional[T]) EvalValue[SqlText] {
	if !checkTextKnown(field) {
		return EvalValue[SqlText]{}
	}
	return EvalValue[SqlText]{Certain: true, Value: checkTextValue(field)}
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
func checkRustConverted[T any](eager bool, field CheckOptional[T], unknown, null func() T, adapt func() (T, bool)) (T, bool) {
	if !eager {
		return adapt()
	}
	if !field.set {
		return unknown(), true
	}
	if field.null {
		return null(), true
	}
	return field.value, true
}
func checkRustArrayProfileWord(input string) int {
	word, width := utf8.DecodeRuneInString(input)
	if width == 0 || width != len(input) || (word == utf8.RuneError && width == 1) {
		return -1
	}
	return int(word)
}
func checkRustArray[T any](field CheckOptional[T], elementType string, elementKind int, boundProfile checkruntime.RangeBoundContext, tree ...string) (checkruntime.ArrayValue, bool) {
	if !field.set {
		return checkruntime.ArrayUnknown(), true
	}
	if field.null {
		return checkruntime.ArrayNull(), true
	}
	input, ok := any(field.value).(checkruntime.ArrayValue)
	if !ok {
		return checkruntime.ArrayUnresolved(2), true
	}
	if input.Kind == checkruntime.ArrayValueUnknown || input.Kind == checkruntime.ArrayValueNull || input.Kind == checkruntime.ArrayValueError {
		return input, true
	}
	if input.Kind != checkruntime.ArrayValueValue || input.Value.ElementType != elementType || input.Value.ElementKind != elementKind {
		return checkruntime.ArrayValue{}, false
	}
	depth := 0
	if len(tree) >= 2 {
		depth = len(tree[1]) - 1
	}
	if !checkRustArrayTree(input, depth, boundProfile, tree...) {
		return checkruntime.ArrayValue{}, false
	}
	input = checkRustArrayTypedMetadata(input, boundProfile, tree...)
	if len(boundProfile.Nodes) > 0 {
		if len(tree) == 7 {
			return checkruntime.ArrayFromCoercedRangeTypedProfileTree(input, tree[0], tree[1], tree[2], tree[3], checkRustArrayProfileWord(tree[4]), checkRustArrayProfileWord(tree[5]), checkRustArrayProfileWord(tree[6]), boundProfile), true
		}
		if len(tree) == 8 {
			return checkruntime.ArrayFromCoercedMultirangeTypedProfileTree(input, tree[0], tree[1], tree[2], tree[3], tree[4], checkRustArrayProfileWord(tree[5]), checkRustArrayProfileWord(tree[6]), checkRustArrayProfileWord(tree[7]), boundProfile), true
		}
		return checkruntime.ArrayUnresolved(2), true
	}
	if len(tree) == 9 {
		count, err := strconv.Atoi(tree[8])
		if err != nil {
			return checkruntime.ArrayUnresolved(2), true
		}
		return checkruntime.ArrayFromCoercedRangeDefinedProfileTree(input, tree[0], tree[1], tree[2], tree[3], checkRustArrayProfileWord(tree[4]), checkRustArrayProfileWord(tree[5]), checkRustArrayProfileWord(tree[6]), tree[7], count), true
	}
	if len(tree) == 10 {
		count, err := strconv.Atoi(tree[9])
		if err != nil {
			return checkruntime.ArrayUnresolved(2), true
		}
		return checkruntime.ArrayFromCoercedMultirangeDefinedProfileTree(input, tree[0], tree[1], tree[2], tree[3], tree[4], checkRustArrayProfileWord(tree[5]), checkRustArrayProfileWord(tree[6]), checkRustArrayProfileWord(tree[7]), tree[8], count), true
	}
	if len(tree) == 7 && checkRustArrayProfileWord(tree[4]) >= 0 && checkRustArrayProfileWord(tree[5]) >= 0 && checkRustArrayProfileWord(tree[6]) >= 0 {
		return checkruntime.ArrayFromCoercedRangeProfileTree(input, tree[0], tree[1], tree[2], tree[3], checkRustArrayProfileWord(tree[4]), checkRustArrayProfileWord(tree[5]), checkRustArrayProfileWord(tree[6])), true
	}
	if len(tree) == 8 && checkRustArrayProfileWord(tree[5]) >= 0 && checkRustArrayProfileWord(tree[6]) >= 0 && checkRustArrayProfileWord(tree[7]) >= 0 {
		return checkruntime.ArrayFromCoercedMultirangeProfileTree(input, tree[0], tree[1], tree[2], tree[3], tree[4], checkRustArrayProfileWord(tree[5]), checkRustArrayProfileWord(tree[6]), checkRustArrayProfileWord(tree[7])), true
	}
	if len(tree) >= 2 {
		return checkruntime.ArrayFromCoercedTree(input, tree[0], tree[1]), true
	}
	return checkruntime.ArrayFromCoercedValue(input, elementType, elementKind), true
}
func checkRustArrayTypedMetadata(input checkruntime.ArrayValue, boundProfile checkruntime.RangeBoundContext, tree ...string) checkruntime.ArrayValue {
	if input.Kind != checkruntime.ArrayValueValue || len(tree) < 5 {
		return input
	}
	payload := input.Value
	elements := make([]checkruntime.ArrayElement, len(payload.Elements))
	copy(elements, payload.Elements)
	labels := ""
	count := -1
	if len(tree) == 9 {
		labels = tree[7]
		count, _ = strconv.Atoi(tree[8])
	}
	if len(tree) == 10 {
		labels = tree[8]
		count, _ = strconv.Atoi(tree[9])
	}
	for i, element := range elements {
		if element.Kind == checkruntime.ArrayElementArray {
			nested := checkRustArrayTypedMetadata(checkruntime.ArrayValue{Kind: checkruntime.ArrayValueValue, Value: element.Array}, boundProfile, tree...)
			element.Array = nested.Value
		}
		if element.Kind == checkruntime.ArrayElementRange {
			span := checkRustRangeBoundMetadata(element.Range, boundProfile)
			span.BoundProfile = boundProfile
			span.Support = checkruntime.RangeBuiltinSupport(span.TypeName, span.ElementType, span.ElementKind)
			span.EnumLabels = labels
			span.EnumCount = count
			element.Range = span
		}
		if element.Kind == checkruntime.ArrayElementMultirange {
			multi := element.Multirange
			ranges := make([]checkruntime.RangeValue, len(multi.Ranges))
			copy(ranges, multi.Ranges)
			for j, rangeValue := range ranges {
				if rangeValue.Kind == checkruntime.RangeValueValue {
					span := checkRustRangeBoundMetadata(rangeValue.Value, boundProfile)
					span.BoundProfile = boundProfile
					span.Support = checkruntime.RangeBuiltinSupport(span.TypeName, span.ElementType, span.ElementKind)
					span.EnumLabels = labels
					span.EnumCount = count
					rangeValue.Value = span
					ranges[j] = rangeValue
				}
			}
			multi.Ranges = ranges
			multi.Support = checkruntime.RangeBuiltinSupport(multi.RangeType, multi.ElementType, multi.ElementKind)
			element.Multirange = multi
		}
		elements[i] = element
	}
	payload.Elements = elements
	return checkruntime.ArrayValue{Kind: checkruntime.ArrayValueValue, Value: payload}
}
func checkRustComposite(input CheckOptional[checkruntime.CompositeValue], plan checkruntime.CompositeTypePlan) (checkruntime.CompositeValue, bool) {
	if !input.set {
		return checkruntime.CompositeUnknown(), true
	}
	if input.null {
		return checkruntime.CompositeNull(), true
	}
	value := input.value
	if value.Kind != checkruntime.CompositeValueValue {
		return value, true
	}
	cell, ok := checkRustCompositeCell(checkruntime.ArrayElement{Kind: checkruntime.ArrayElementComposite, Composite: value.Value}, plan, 0)
	if !ok {
		return checkruntime.CompositeValue{}, false
	}
	return checkruntime.CompositeFromCoercedPlan(checkruntime.ArrayElementToComposite(cell), plan), true
}
func checkRustCompositeCell(input checkruntime.ArrayElement, plan checkruntime.CompositeTypePlan, index int) (checkruntime.ArrayElement, bool) {
	if input.Kind == checkruntime.ArrayElementUnknown || input.Kind == checkruntime.ArrayElementNull || input.Kind == checkruntime.ArrayElementError {
		return input, true
	}
	if plan.Kind != checkruntime.CompositeTypePlanValue || index < 0 || index >= len(plan.Value.Nodes) {
		return input, false
	}
	node := plan.Value.Nodes[index]
	if node.Kind == 42 || node.Kind == 43 {
		return checkRustProfiledBound(input, node.BoundProfile, 0)
	}
	if node.Kind != 41 && node.Kind != 44 {
		return input, checkRustArrayElement(input, node.Kind, 0, checkruntime.RangeBoundContext{})
	}
	if node.Kind == 44 {
		if input.Kind != checkruntime.ArrayElementComposite {
			return input, false
		}
		p := input.Composite
		if p.TypeName != node.TypeName || len(p.Fields) != len(node.Fields) {
			return input, false
		}
		fields := make([]checkruntime.ArrayElement, len(p.Fields))
		for i, field := range p.Fields {
			value, ok := checkRustCompositeCell(field, plan, node.Fields[i])
			if !ok {
				return input, false
			}
			fields[i] = value
		}
		p.Fields = fields
		input.Composite = p
		return input, true
	}
	if input.Kind != checkruntime.ArrayElementArray || node.Child < 0 || node.Child >= len(plan.Value.Nodes) {
		return input, false
	}
	child := plan.Value.Nodes[node.Child]
	p := input.Array
	if p.ElementType != node.ElementType || p.ElementKind != child.Kind || len(p.Dimensions) > 6 || len(p.Elements) > 2147483647 {
		return input, false
	}
	for _, d := range p.Dimensions {
		if d.Lower < -2147483648 || d.Lower > 2147483647 || d.Length < -2147483648 || d.Length > 2147483647 {
			return input, false
		}
	}
	if p.NullBitmap.Kind != checkruntime.BoolValueUnknown && p.NullBitmap.Kind != checkruntime.BoolValueNull && p.NullBitmap.Kind != checkruntime.BoolValueError && p.NullBitmap.Kind != checkruntime.BoolValueValue {
		return input, false
	}
	elements := make([]checkruntime.ArrayElement, len(p.Elements))
	for i, cell := range p.Elements {
		value, ok := checkRustCompositeCell(cell, plan, node.Child)
		if !ok {
			return input, false
		}
		elements[i] = value
	}
	p.Elements = elements
	if !checkruntime.ArrayDimensionsValid(p.Dimensions, len(p.Elements)) {
		return input, false
	}
	for _, cell := range p.Elements {
		if cell.Kind == checkruntime.ArrayElementNull && p.NullBitmap.Kind == checkruntime.BoolValueValue && !p.NullBitmap.Value {
			return input, false
		}
	}
	input.Array = p
	return input, true
}
func checkRustProfiledBound(input checkruntime.ArrayElement, profile checkruntime.RangeBoundContext, index int) (checkruntime.ArrayElement, bool) {
	if input.Kind == checkruntime.ArrayElementUnknown || input.Kind == checkruntime.ArrayElementNull || input.Kind == checkruntime.ArrayElementError {
		return input, true
	}
	if index < 0 || index >= len(profile.Nodes) {
		return input, false
	}
	node := profile.Nodes[index]
	if node.Kind == 6 && input.Kind == checkruntime.ArrayElementEnum {
		input.Enum.LabelOid = 0
	}
	if node.Kind == 44 {
		if input.Kind != checkruntime.ArrayElementComposite || input.Composite.TypeName != node.TypeName || len(input.Composite.Fields) != len(node.Fields) {
			return input, false
		}
		p := input.Composite
		fields := make([]checkruntime.ArrayElement, len(p.Fields))
		for i, cell := range p.Fields {
			value, ok := checkRustProfiledBound(cell, profile, node.Fields[i].Child)
			if !ok {
				return input, false
			}
			fields[i] = value
		}
		p.Fields = fields
		input.Composite = p
		return input, true
	}
	if node.Kind < 41 || node.Kind >= 45 {
		return input, checkRustArrayElement(input, node.Kind, 0, checkruntime.RangeBoundContext{})
	}
	if node.Child < 0 || node.Child >= len(profile.Nodes) {
		return input, false
	}
	child := profile.Nodes[node.Child]
	if node.Kind == 41 {
		if input.Kind != checkruntime.ArrayElementArray {
			return input, false
		}
		p := input.Array
		if p.ElementType != node.ElementType || p.ElementKind != child.Kind || len(p.Dimensions) > 6 || len(p.Elements) > 2147483647 {
			return input, false
		}
		for _, d := range p.Dimensions {
			if d.Lower < -2147483648 || d.Lower > 2147483647 || d.Length < -2147483648 || d.Length > 2147483647 {
				return input, false
			}
		}
		elements := make([]checkruntime.ArrayElement, len(p.Elements))
		for i, cell := range p.Elements {
			value, ok := checkRustProfiledBound(cell, profile, node.Child)
			if !ok {
				return input, false
			}
			elements[i] = value
		}
		p.Elements = elements
		if !checkruntime.ArrayDimensionsValid(p.Dimensions, len(p.Elements)) {
			return input, false
		}
		for _, cell := range p.Elements {
			if cell.Kind == checkruntime.ArrayElementNull && p.NullBitmap.Kind == checkruntime.BoolValueValue && !p.NullBitmap.Value {
				return input, false
			}
		}
		input.Array = p
		return input, true
	}
	if node.Kind == 42 {
		if input.Kind != checkruntime.ArrayElementRange {
			return input, false
		}
		p := input.Range
		if p.TypeName != node.TypeName || p.ElementType != node.ElementType || p.ElementKind != child.Kind || len(p.Bounds) > 2 {
			return input, false
		}
		bounds := make([]checkruntime.ArrayElement, len(p.Bounds))
		for i, bound := range p.Bounds {
			value, ok := checkRustProfiledBound(bound, profile, node.Child)
			if !ok {
				return input, false
			}
			bounds[i] = value
		}
		p.Bounds = bounds
		p.Support = checkruntime.MakeRangeSupport(child.Comparison, node.Canonical)
		p.BoundProfile = checkruntime.RangeBoundContextBranch(&profile, node.Child)
		p.EnumLabels = child.EnumLabels
		p.EnumCount = child.EnumCount
		input.Range = p
		return input, true
	}
	if node.Kind == 43 {
		if input.Kind != checkruntime.ArrayElementMultirange || child.Kind != 42 || child.Child < 0 || child.Child >= len(profile.Nodes) {
			return input, false
		}
		leaf := profile.Nodes[child.Child]
		p := input.Multirange
		if p.TypeName != node.TypeName || p.RangeType != node.ElementType || p.ElementType != child.ElementType || p.ElementKind != leaf.Kind || len(p.Ranges) > 2147483647 {
			return input, false
		}
		ranges := make([]checkruntime.RangeValue, len(p.Ranges))
		for i, span := range p.Ranges {
			if span.Kind == checkruntime.RangeValueUnknown || span.Kind == checkruntime.RangeValueNull || span.Kind == checkruntime.RangeValueError {
				ranges[i] = span
				continue
			}
			if span.Kind != checkruntime.RangeValueValue {
				return input, false
			}
			value, ok := checkRustProfiledBound(checkruntime.ArrayElement{Kind: checkruntime.ArrayElementRange, Range: span.Value}, profile, node.Child)
			if !ok {
				return input, false
			}
			span.Value = value.Range
			ranges[i] = span
		}
		p.Ranges = ranges
		p.Support = checkruntime.MakeRangeSupport(leaf.Comparison, child.Canonical)
		input.Multirange = p
		return input, true
	}
	return input, false
}
func checkRustRangeBoundMetadata(p checkruntime.RangePayload, profile checkruntime.RangeBoundContext) checkruntime.RangePayload {
	if len(profile.Nodes) == 0 {
		return p
	}
	bounds := make([]checkruntime.ArrayElement, len(p.Bounds))
	for i, bound := range p.Bounds {
		value, _ := checkRustProfiledBound(bound, profile, 0)
		bounds[i] = value
	}
	p.Bounds = bounds
	return p
}
func checkRustArrayTree(input checkruntime.ArrayValue, depth int, boundProfile checkruntime.RangeBoundContext, tree ...string) bool {
	if input.Kind != checkruntime.ArrayValueValue {
		return false
	}
	if len(input.Value.Dimensions) > 6 || len(input.Value.Elements) > 2147483647 {
		return false
	}
	for _, dimension := range input.Value.Dimensions {
		if dimension.Lower < -2147483648 || dimension.Lower > 2147483647 || dimension.Length < -2147483648 || dimension.Length > 2147483647 {
			return false
		}
	}
	for _, cell := range input.Value.Elements {
		if !checkRustArrayElement(cell, input.Value.ElementKind, depth, boundProfile, tree...) {
			return false
		}
	}
	for _, cell := range input.Value.Elements {
		if cell.Kind == checkruntime.ArrayElementNull && input.Value.NullBitmap.Kind == checkruntime.BoolValueValue && !input.Value.NullBitmap.Value {
			return false
		}
	}
	return checkruntime.ArrayDimensionsValid(input.Value.Dimensions, len(input.Value.Elements))
}
func checkRustArrayElement(input checkruntime.ArrayElement, family int, depth int, boundProfile checkruntime.RangeBoundContext, tree ...string) bool {
	if input.Kind == checkruntime.ArrayElementAclitem {
		p := input.Aclitem
		if p.Grantee < 0 || p.Grantee > 4294967295 || p.Grantor < 0 || p.Grantor > 4294967295 || p.Privileges < 0 || p.Privileges > 4294967295 || p.GrantOptions < 0 || p.GrantOptions > 4294967295 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementTsquery {
		for _, node := range input.Tsquery.Nodes {
			if !utf8.ValidString(node.Text) || strings.IndexByte(node.Text, 0) >= 0 {
				return false
			}
		}
	}
	if input.Kind == checkruntime.ArrayElementTsvector {
		if len(input.Tsvector.Lexemes) > 2147483647 {
			return false
		}
		for _, lexeme := range input.Tsvector.Lexemes {
			if !utf8.ValidString(lexeme.Text) || strings.IndexByte(lexeme.Text, 0) >= 0 || len(lexeme.Positions) > 2147483647 {
				return false
			}
		}
	}
	if input.Kind < checkruntime.ArrayElementUnknown || input.Kind > checkruntime.ArrayElementTsquery {
		return false
	}
	if input.Kind == checkruntime.ArrayElementUnknown || input.Kind == checkruntime.ArrayElementNull || input.Kind == checkruntime.ArrayElementError {
		return true
	}
	if input.Kind == checkruntime.ArrayElementArray {
		if depth < 1 || family != 41 {
			return false
		}
		return checkRustArrayTree(checkruntime.ArrayValue{Kind: checkruntime.ArrayValueValue, Value: input.Array}, depth-1, boundProfile, tree...)
	}
	if input.Kind == checkruntime.ArrayElementMultirange {
		if family != 43 || (len(tree) != 6 && len(tree) != 8 && len(tree) != 10) || checkRustArrayProfileWord(tree[5]) < 0 {
			return false
		}
		p := input.Multirange
		if p.TypeName != tree[2] || p.RangeType != tree[3] || p.ElementType != tree[4] || p.ElementKind != checkRustArrayProfileWord(tree[5]) || len(p.Ranges) > 2147483647 {
			return false
		}
		for _, span := range p.Ranges {
			if span.Kind == checkruntime.RangeValueUnknown || span.Kind == checkruntime.RangeValueNull || span.Kind == checkruntime.RangeValueError {
				continue
			}
			if span.Kind != checkruntime.RangeValueValue || !checkRustArrayElement(checkruntime.ArrayElement{Kind: checkruntime.ArrayElementRange, Range: span.Value}, 42, 0, boundProfile, tree[0], tree[1], tree[3], tree[4], tree[5]) {
				return false
			}
		}
		return true
	}
	if input.Kind == checkruntime.ArrayElementRange {
		if family != 42 || (len(tree) != 5 && len(tree) != 7 && len(tree) != 9) || checkRustArrayProfileWord(tree[4]) < 0 {
			return false
		}
		p := input.Range
		if p.TypeName != tree[2] || p.ElementType != tree[3] || p.ElementKind != checkRustArrayProfileWord(tree[4]) || len(p.Bounds) > 2 {
			return false
		}
		boundDepth := 0
		for _, node := range boundProfile.Nodes {
			if node.Kind == 41 {
				boundDepth++
			}
		}
		for _, bound := range p.Bounds {
			if len(boundProfile.Nodes) > 0 {
				if _, ok := checkRustProfiledBound(bound, boundProfile, 0); !ok {
					return false
				}
			} else if !checkRustArrayElement(bound, p.ElementKind, boundDepth, checkruntime.RangeBoundContext{}) {
				return false
			}
		}
		return true
	}
	if input.Kind == checkruntime.ArrayElementInt2 {
		if input.Int2 < -2147483648 || input.Int2 > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementInt4 {
		if input.Int4 < -2147483648 || input.Int4 > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementEnum {
		if input.Enum.Ordinal < -2147483648 || input.Enum.Ordinal > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementDate {
		if input.Date < -2147483648 || input.Date > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementText {
		if !utf8.ValidString(input.Text) || strings.IndexByte(input.Text, 0) >= 0 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementNumeric {
		if !utf8.ValidString(input.Numeric) || strings.IndexByte(input.Numeric, 0) >= 0 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementJson {
		if !utf8.ValidString(input.Json.Source) || strings.IndexByte(input.Json.Source, 0) >= 0 {
			return false
		}
		if input.Json.Kind < -2147483648 || input.Json.Kind > 2147483647 {
			return false
		}
		if input.Json.Depth < 0 || input.Json.Depth > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementJsonb {
		if len(input.Jsonb.Characters) > 2147483647 {
			return false
		}
		for _, element1 := range input.Jsonb.Characters {
			if !utf8.ValidRune(element1) || element1 == 0 {
				return false
			}
		}
		if len(input.Jsonb.Nodes) > 2147483647 {
			return false
		}
		for _, element2 := range input.Jsonb.Nodes {
			if element2.Kind < -2147483648 || element2.Kind > 2147483647 {
				return false
			}
			if element2.Child < 0 || element2.Child > 2147483647 {
				return false
			}
			if element2.Next < 0 || element2.Next > 2147483647 {
				return false
			}
			if element2.KeyStart < 0 || element2.KeyStart > 2147483647 {
				return false
			}
			if element2.KeyEnd < 0 || element2.KeyEnd > 2147483647 {
				return false
			}
			if element2.TextStart < 0 || element2.TextStart > 2147483647 {
				return false
			}
			if element2.TextEnd < 0 || element2.TextEnd > 2147483647 {
				return false
			}
		}
		if input.Jsonb.Root < 0 || input.Jsonb.Root > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementNetwork {
		if input.Network.Family < 0 || input.Network.Family > 2147483647 {
			return false
		}
		if input.Network.Prefix < -2147483648 || input.Network.Prefix > 2147483647 {
			return false
		}
		if input.Network.Word0 < -2147483648 || input.Network.Word0 > 2147483647 {
			return false
		}
		if input.Network.Word1 < -2147483648 || input.Network.Word1 > 2147483647 {
			return false
		}
		if input.Network.Word2 < -2147483648 || input.Network.Word2 > 2147483647 {
			return false
		}
		if input.Network.Word3 < -2147483648 || input.Network.Word3 > 2147483647 {
			return false
		}
		if input.Network.Word4 < -2147483648 || input.Network.Word4 > 2147483647 {
			return false
		}
		if input.Network.Word5 < -2147483648 || input.Network.Word5 > 2147483647 {
			return false
		}
		if input.Network.Word6 < -2147483648 || input.Network.Word6 > 2147483647 {
			return false
		}
		if input.Network.Word7 < -2147483648 || input.Network.Word7 > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementBit {
		if !utf8.ValidString(input.Bit) || strings.IndexByte(input.Bit, 0) >= 0 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementBytea {
		if !utf8.ValidString(input.Bytea) || strings.IndexByte(input.Bytea, 0) >= 0 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementMacaddr {
		if input.Macaddr.Word0 < -2147483648 || input.Macaddr.Word0 > 2147483647 {
			return false
		}
		if input.Macaddr.Word1 < -2147483648 || input.Macaddr.Word1 > 2147483647 {
			return false
		}
		if input.Macaddr.Word2 < -2147483648 || input.Macaddr.Word2 > 2147483647 {
			return false
		}
		if input.Macaddr.Word3 < -2147483648 || input.Macaddr.Word3 > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementMacaddr8 {
		if input.Macaddr8.Word0 < -2147483648 || input.Macaddr8.Word0 > 2147483647 {
			return false
		}
		if input.Macaddr8.Word1 < -2147483648 || input.Macaddr8.Word1 > 2147483647 {
			return false
		}
		if input.Macaddr8.Word2 < -2147483648 || input.Macaddr8.Word2 > 2147483647 {
			return false
		}
		if input.Macaddr8.Word3 < -2147483648 || input.Macaddr8.Word3 > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementUuid {
		if input.Uuid.Word0 < -2147483648 || input.Uuid.Word0 > 2147483647 {
			return false
		}
		if input.Uuid.Word1 < -2147483648 || input.Uuid.Word1 > 2147483647 {
			return false
		}
		if input.Uuid.Word2 < -2147483648 || input.Uuid.Word2 > 2147483647 {
			return false
		}
		if input.Uuid.Word3 < -2147483648 || input.Uuid.Word3 > 2147483647 {
			return false
		}
		if input.Uuid.Word4 < -2147483648 || input.Uuid.Word4 > 2147483647 {
			return false
		}
		if input.Uuid.Word5 < -2147483648 || input.Uuid.Word5 > 2147483647 {
			return false
		}
		if input.Uuid.Word6 < -2147483648 || input.Uuid.Word6 > 2147483647 {
			return false
		}
		if input.Uuid.Word7 < -2147483648 || input.Uuid.Word7 > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementFloat4 {
		if input.Float4 < -2147483648 || input.Float4 > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementTimetz {
		if input.Timetz.Zone < -2147483648 || input.Timetz.Zone > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementInterval {
		if input.Interval.Months < -2147483648 || input.Interval.Months > 2147483647 {
			return false
		}
		if input.Interval.Days < -2147483648 || input.Interval.Days > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementPath {
		if len(input.Path.Points) > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementPolygon {
		if len(input.Polygon.Points) > 2147483647 {
			return false
		}
		if input.Polygon.Bounds.Kind != checkruntime.BoxValueUnknown && input.Polygon.Bounds.Kind != checkruntime.BoxValueNonNull && input.Polygon.Bounds.Kind != checkruntime.BoxValueValue {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementInternalChar {
		if input.InternalChar < -2147483648 || input.InternalChar > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementSnapshot {
		if len(input.Snapshot.Xip) > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementJsonpath {
		if len(input.Jsonpath.Characters) > 2147483647 {
			return false
		}
		for _, element6 := range input.Jsonpath.Characters {
			if !utf8.ValidRune(element6) || element6 == 0 {
				return false
			}
		}
		if len(input.Jsonpath.Nodes) > 2147483647 {
			return false
		}
		for _, element7 := range input.Jsonpath.Nodes {
			if element7.Kind < -2147483648 || element7.Kind > 2147483647 {
				return false
			}
			if element7.Next < 0 || element7.Next > 2147483647 {
				return false
			}
			if element7.Left < 0 || element7.Left > 2147483647 {
				return false
			}
			if element7.Right < 0 || element7.Right > 2147483647 {
				return false
			}
			if element7.TextStart < 0 || element7.TextStart > 2147483647 {
				return false
			}
			if element7.TextEnd < 0 || element7.TextEnd > 2147483647 {
				return false
			}
			if element7.First < -2147483648 || element7.First > 2147483647 {
				return false
			}
			if element7.Last < -2147483648 || element7.Last > 2147483647 {
				return false
			}
			if element7.Flags < -2147483648 || element7.Flags > 2147483647 {
				return false
			}
		}
		if input.Jsonpath.Root < 0 || input.Jsonpath.Root > 2147483647 {
			return false
		}
	}
	if input.Kind == checkruntime.ArrayElementJsonpathStoredText && (!utf8.ValidString(input.JsonpathStoredText) || strings.IndexByte(input.JsonpathStoredText, 0) >= 0 || len(input.JsonpathStoredText) == 0) {
		return false
	}
	if input.Kind == checkruntime.ArrayElementByteaUnspecified && input.ByteaUnspecified < 0 {
		return false
	}
	if input.Kind == checkruntime.ArrayElementXml && (!utf8.ValidString(input.Xml) || strings.IndexByte(input.Xml, 0) >= 0) {
		return false
	}
	if input.Kind == checkruntime.ArrayElementXmlRenderedText && (!utf8.ValidString(input.XmlRenderedText) || strings.IndexByte(input.XmlRenderedText, 0) >= 0) {
		return false
	}
	if input.Kind == checkruntime.ArrayElementXmlNonNull && checkruntime.MakeXmlKnowledge(input.XmlNonNull.Document, input.XmlNonNull.Content).Kind != checkruntime.XmlValueNonNull {
		return false
	}
	actual := checkruntime.ArrayElementFamily(input)
	return actual != 0 && actual == family
}
func checkRustEnum[T any](field CheckOptional[T], clientUtf8 bool, labels []string) checkruntime.EnumValue {
	if !field.set {
		return checkruntime.EnumUnknown()
	}
	input := checkInputText(field)
	if !input.Certain {
		return checkruntime.EnumUnresolved(2)
	}
	if !input.Value.Valid {
		return checkruntime.EnumNull()
	}
	for order, label := range labels {
		if label == input.Value.Value {
			for index := 0; index < len(label) && !clientUtf8; index++ {
				if label[index] >= 0x80 {
					return checkruntime.EnumUnknown()
				}
			}
			return checkruntime.MakeEnumValue(order)
		}
	}
	return checkruntime.EnumUnknown()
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
func checkDomainNotNullOnly(nulls map[string]bool, filled []string, owner, column, message string) (CheckEvaluation, bool) {
	null, given := nulls[column]
	if given && null {
		return CheckEvaluation{owner: owner, constraint: "NOT NULL", column: "value", read: column, failure: pgsid.NewSQLError("23502", message)}, true
	}
	for _, name := range filled {
		given = given || name == column
	}
	if !given {
		return CheckEvaluation{owner: owner, constraint: "NOT NULL", column: "value", read: column, failure: pgsid.NewUndecidedDatabase("The value of "+column+" is left to the database, which may hold NULL.", nil)}, true
	}
	return CheckEvaluation{}, false
}
func checkUnreadMerge(unread []CheckEvaluation, checks []CheckEvaluation, err error) ([]CheckEvaluation, error) {
	if _, conversion := err.(*pgsid.ConversionError); conversion {
		return nil, err
	}
	if err != nil {
		if len(unread) > 0 {
			return unread, nil
		}
		return nil, err
	}
	if len(unread) == 0 {
		return checks, nil
	}
	return append(unread, checks...), nil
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

type ParameterReadingError struct {
	parameter string
	err       *pgsid.SQLError
}

func NewParameterReadingError(parameter string, err *pgsid.SQLError) *ParameterReadingError {
	if parameter == "" {
		panic("pgsid: a parameter reading error without its parameter")
	}
	if err == nil {
		panic("pgsid: a parameter reading error without its error")
	}
	return &ParameterReadingError{parameter: parameter, err: err}
}
func (e *ParameterReadingError) Error() string {
	return e.err.Error()
}
func (e *ParameterReadingError) SQLState() string {
	return e.err.SQLState()
}
func (e *ParameterReadingError) Parameter() string {
	return e.parameter
}
func (e *ParameterReadingError) Unwrap() error {
	return e.err
}
func parameterReadingFailure(parameter string, err *pgsid.SQLError) error {
	if err.SQLState()[:2] == "23" {
		return err
	}
	return NewParameterReadingError(parameter, err)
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
				failed = parameterReadingFailure(r.parameter, sql)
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
func checkGivenNonNull[T any](present map[string]bool, column string, field CheckOptional[T]) {
	if field.set && !field.null && !checkNullRaw(any(field.value)) {
		present[column] = true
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
func checkPublicElement1(value any) (checkruntime.ArrayElement, checkReadNote, bool) {
	cell, null := checkPublicCell(value)
	if null {
		return checkPublicNullElement(), checkReadNote{}, true
	}
	part0, ok := checkRustInt8(KnownCheckValue[any](cell))
	if !ok {
		return checkruntime.ArrayElement{}, checkReadNote{}, false
	}
	return checkruntime.ArrayElementFromInt8(part0), checkReadNote{}, true
}
func checkPublicDomain2(value any) (checkruntime.ArrayElement, checkReadNote, bool) {
	return checkPublicDomainCell(value, "event_id", true, checkPublicElement1, checkPublicDomainChecks0, 0)
}
func checkPublicComposite0(value any) (checkruntime.CompositeValue, checkReadNote, bool) {
	part0, message0, ok := checkPublicComposite(value, "billing.event_metadata", []string{"Event"}, []func(value any) (checkruntime.ArrayElement, checkReadNote, bool){checkPublicDomain2})
	if !ok {
		return checkruntime.CompositeValue{}, checkReadNote{}, false
	}
	return checkruntime.CompositeFromCoercedPlan(part0, checkruntime.CompositeTypePlan{Kind: checkruntime.CompositeTypePlanValue, Value: checkruntime.CompositeTypeContext{Nodes: []checkruntime.CompositeTypeNode{checkruntime.CompositeTypeNode{TypeName: "billing.event_metadata", Kind: 44, ElementType: "", Child: 0, Fields: []int{1}, BoundProfile: checkruntime.RangeBoundContext{Nodes: []checkruntime.RangeBoundProfile{}}}, checkruntime.CompositeTypeNode{TypeName: "pg_catalog.int8", Kind: 3, ElementType: "", Child: 0, Fields: []int{}, BoundProfile: checkruntime.RangeBoundContext{Nodes: []checkruntime.RangeBoundProfile{checkruntime.RangeBoundProfile{TypeName: "pg_catalog.int8", Kind: 3, Comparison: 0, Canonical: 1, MissingComparison: true, ElementType: "", Child: 0, EnumLabels: "", EnumCount: -1, Fields: []checkruntime.RangeBoundField{}}}}}}}}), message0, true
}
func checkPublicDomainChecks0(value any) ([]CheckEvaluation, bool, bool) {
	cell, null := checkPublicCell(value)
	given, ok := checkPublicOptional[public.EventId](cell, null)
	if !ok {
		return nil, false, false
	}
	results, err := EvaluatePublicEventIdDomainChecks(PublicEventIdCheckInput{Value: given})
	if err != nil {
		return nil, false, false
	}
	return results, true, true
}
func checkRustReadCompositeValue(supplied bool, input string, note checkReadNote, value checkruntime.CompositeValue) (checkruntime.CompositeValue, *checkReadFault) {
	if supplied && value.Kind == checkruntime.CompositeValueError {
		return value, &checkReadFault{input: input, failure: value.Error, message: note.message, owner: note.owner, constraint: note.constraint}
	}
	if supplied && value.Kind == checkruntime.CompositeValueUnknown {
		return value, &checkReadFault{input: input, database: true, message: note.message}
	}
	if supplied && value.Kind == checkruntime.CompositeValueUnimplemented {
		return value, &checkReadFault{input: input, unsupported: true}
	}
	return value, nil
}
func checkRustReadEnumValue(supplied bool, input string, value checkruntime.EnumValue) (checkruntime.EnumValue, *checkReadFault) {
	if supplied && value.Kind == checkruntime.EnumValueError {
		return value, &checkReadFault{input: input, failure: value.Error}
	}
	if supplied && value.Kind == checkruntime.EnumValueUnknown {
		return value, &checkReadFault{input: input, database: true}
	}
	if supplied && value.Kind == checkruntime.EnumValueUnimplemented {
		return value, &checkReadFault{input: input, unsupported: true}
	}
	return value, nil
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

type billingEventsCheckInput struct {
	Id       CheckOptional[EventId]
	SourceId CheckOptional[public.EventId]
	State    CheckOptional[EventState]
	Metadata CheckOptional[checkruntime.CompositeValue]
	eager    bool
	messages map[string]checkReadNote
	nulls    map[string]bool
	filled   []string
}
type BillingEventsCheckInput struct {
	Id       CheckOptional[EventId]
	SourceId CheckOptional[public.EventId]
	State    CheckOptional[EventState]
	Metadata CheckOptional[*EventMetadata]
	filled   []string
}
type publicEventIdCheckInput struct {
	Value  CheckOptional[public.EventId]
	eager  bool
	nulls  map[string]bool
	filled []string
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
func EvaluateBillingEventsConstraints(input BillingEventsCheckInput) ([]CheckEvaluation, error) {
	nulls := map[string]bool{}
	checkGiven(nulls, "id", input.Id)
	checkGiven(nulls, "source_id", input.SourceId)
	checkGiven(nulls, "state", input.State)
	field0, message0, ok := checkPublicContainer(checkPublicPointer(input.Metadata), func(value EventMetadata) (checkruntime.CompositeValue, checkReadNote, bool) {
		return checkPublicComposite0(value)
	})
	if !ok {
		return nil, checkMalformed("metadata")
	}
	return evaluateBillingEventsConstraints(billingEventsCheckInput{Id: input.Id, SourceId: input.SourceId, State: input.State, Metadata: field0, eager: true, messages: map[string]checkReadNote{"metadata": message0}, nulls: nulls, filled: checkFilled(input.filled, []string{})})
}
func EvaluateBillingEventsChecks(input BillingEventsCheckInput) ([]CheckEvaluation, error) {
	return checkChecksAlone(EvaluateBillingEventsConstraints(input))
}
func EvaluatePublicEventIdDomainConstraints(input PublicEventIdCheckInput) ([]CheckEvaluation, error) {
	nulls := map[string]bool{}
	checkGiven(nulls, "value", input.Value)
	return evaluatePublicEventIdDomainConstraints(publicEventIdCheckInput{Value: input.Value, eager: true, nulls: nulls})
}
func EvaluatePublicEventIdDomainChecks(input PublicEventIdCheckInput) ([]CheckEvaluation, error) {
	return checkChecksAlone(EvaluatePublicEventIdDomainConstraints(input))
}
func evaluateBillingEventsConstraints(row billingEventsCheckInput) ([]CheckEvaluation, error) {
	var unreadChecks []CheckEvaluation
	if row.State.set {
		fault := func() *checkReadFault {
			_, fault := checkRustReadEnumValue(row.State.set, "state", checkRustEnum(row.State, false, []string{"pending", "paid"}))
			return fault
		}()
		if fault != nil {
			ev, err := checkReadDecided("billing.events", "state", fault)
			if err != nil {
				return nil, err
			}
			unreadChecks = append(unreadChecks, ev)
		}
	}
	if row.Metadata.set {
		fault := func() *checkReadFault {
			value0, ok := checkRustConverted(row.eager, row.Metadata, checkruntime.CompositeUnknown, checkruntime.CompositeNull, func() (checkruntime.CompositeValue, bool) {
				return checkRustComposite(row.Metadata, checkruntime.CompositeTypePlan{Kind: checkruntime.CompositeTypePlanValue, Value: checkruntime.CompositeTypeContext{Nodes: []checkruntime.CompositeTypeNode{checkruntime.CompositeTypeNode{TypeName: "billing.event_metadata", Kind: 44, ElementType: "", Child: 0, Fields: []int{1}, BoundProfile: checkruntime.RangeBoundContext{Nodes: []checkruntime.RangeBoundProfile{}}}, checkruntime.CompositeTypeNode{TypeName: "pg_catalog.int8", Kind: 3, ElementType: "", Child: 0, Fields: []int{}, BoundProfile: checkruntime.RangeBoundContext{Nodes: []checkruntime.RangeBoundProfile{checkruntime.RangeBoundProfile{TypeName: "pg_catalog.int8", Kind: 3, Comparison: 0, Canonical: 1, MissingComparison: true, ElementType: "", Child: 0, EnumLabels: "", EnumCount: -1, Fields: []checkruntime.RangeBoundField{}}}}}}}})
			})
			if !ok {
				return &checkReadFault{input: "metadata", malformed: true}
			}
			_, fault := checkRustReadCompositeValue(row.eager && row.Metadata.set, "metadata", row.messages["metadata"], value0)
			return fault
		}()
		if fault != nil {
			ev, err := checkReadDecided("billing.events", "metadata", fault)
			if err != nil {
				return nil, err
			}
			unreadChecks = append(unreadChecks, ev)
		}
	}
	bodyRes, bodyErr := func() ([]CheckEvaluation, error) {
		return checkColumns{"id", "source_id", "state", "metadata"}.readFirst(checkRelation("events", true, []CheckEvaluation{checkNotNull(row.nulls, row.filled, "billing.events", "events_id_not_null", "id", "null value in column \"id\" of relation \"events\" violates not-null constraint"), checkNotNull(row.nulls, row.filled, "billing.events", "events_source_id_not_null", "source_id", "null value in column \"source_id\" of relation \"events\" violates not-null constraint"), checkNotNull(row.nulls, row.filled, "billing.events", "events_state_not_null", "state", "null value in column \"state\" of relation \"events\" violates not-null constraint")}), nil)
	}()
	return checkColumns{"id", "source_id", "state", "metadata"}.readFirst(checkUnreadMerge(unreadChecks, bodyRes, bodyErr))
}
func evaluateBillingEventsChecks(row billingEventsCheckInput) ([]CheckEvaluation, error) {
	return checkChecksAlone(evaluateBillingEventsConstraints(row))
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
func ValidateBillingEventsChecks(input BillingEventsCheckInput) pgsid.CheckValidationFailure {
	return checkRowFailure([]string{"id", "source_id", "state", "metadata"}, checkStage{domain: "event_id", column: "source_id", evaluate: func() ([]CheckEvaluation, error) {
		return EvaluatePublicEventIdDomainConstraints(PublicEventIdCheckInput{Value: input.SourceId})
	}}, checkStage{evaluate: func() ([]CheckEvaluation, error) {
		return EvaluateBillingEventsConstraints(input)
	}})
}
func ValidateBillingEventsRow(row Events) pgsid.CheckValidationFailure {
	return ValidateBillingEventsChecks(BillingEventsCheckInput{Id: KnownCheckValue(row.Id), SourceId: KnownCheckValue(row.SourceId), State: KnownCheckValue(row.State), Metadata: KnownCheckValue(row.Metadata)})
}
func ValidatePublicEventIdDomainChecks(input PublicEventIdCheckInput) pgsid.CheckValidationFailure {
	return checkFirstFailure(checkStage{domain: "event_id", evaluate: func() ([]CheckEvaluation, error) {
		return EvaluatePublicEventIdDomainConstraints(input)
	}})
}

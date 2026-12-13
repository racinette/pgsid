/*
 * PostgreSQL Database Management System
 * (also known as Postgres, formerly known as Postgres95)
 *
 * Portions Copyright (c) 1996-2026, PostgreSQL Global Development Group
 *
 * Portions Copyright (c) 1994, The Regents of the University of California
 *
 * Permission to use, copy, modify, and distribute this software and its
 * documentation for any purpose, without fee, and without a written agreement
 * is hereby granted, provided that the above copyright notice and this
 * paragraph and the following two paragraphs appear in all copies.
 *
 * IN NO EVENT SHALL THE UNIVERSITY OF CALIFORNIA BE LIABLE TO ANY PARTY FOR
 * DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, INCLUDING
 * LOST PROFITS, ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS
 * DOCUMENTATION, EVEN IF THE UNIVERSITY OF CALIFORNIA HAS BEEN ADVISED OF THE
 * POSSIBILITY OF SUCH DAMAGE.
 *
 * THE UNIVERSITY OF CALIFORNIA SPECIFICALLY DISCLAIMS ANY WARRANTIES,
 * INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY
 * AND FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
 * ON AN "AS IS" BASIS, AND THE UNIVERSITY OF CALIFORNIA HAS NO OBLIGATIONS TO
 * PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.
 */

package checkruntime

import langruntime "example.com/pgsid-fixture/generated/go/schema/pgsid/checkrust/langruntime"

type Int2ValueKind uint8

const (
	Int2ValueUnknown Int2ValueKind = iota
	Int2ValueUnimplemented
	Int2ValueNull
	Int2ValueValue
	Int2ValueError
)

type Int2Value struct {
	Kind  Int2ValueKind
	Value int
	Error SqlError
}

func MakeInt2Value(value int) Int2Value {
	value = langruntime.CheckedI32(value)
	unresolvedFlavor := 0
	if value < langruntime.CheckedSignedNegate(32768) || value > 32767 {
		return Int2Unresolved(unresolvedFlavor)
	}
	return Int2Value{Kind: Int2ValueValue, Value: value}
}

type Int4ValueKind uint8

const (
	Int4ValueUnknown Int4ValueKind = iota
	Int4ValueUnimplemented
	Int4ValueNull
	Int4ValueValue
	Int4ValueError
)

type Int4Value struct {
	Kind  Int4ValueKind
	Value int
	Error SqlError
}

type Int8ValueKind uint8

const (
	Int8ValueUnknown Int8ValueKind = iota
	Int8ValueUnimplemented
	Int8ValueNull
	Int8ValueValue
	Int8ValueError
)

type Int8Value struct {
	Kind  Int8ValueKind
	Value int64
	Error SqlError
}

const timestampFieldOverflow = 3452552

func timestampMicrosecondsValid(value int64) bool {
	return value == int64(-9223372036854775808) || value == int64(9223372036854775807) || (value >= int64(-211813488000000000) && value < int64(9223371331200000000))
}

type TimestampValueKind uint8

const (
	TimestampValueUnknown TimestampValueKind = iota
	TimestampValueUnimplemented
	TimestampValueNull
	TimestampValueValue
	TimestampValueError
)

type TimestampValue struct {
	Kind  TimestampValueKind
	Value int64
	Error SqlError
}

func MakeTimestampValue(value int64) TimestampValue {
	if timestampMicrosecondsValid(value) == false {
		return TimestampValue{Kind: TimestampValueError, Error: MakeSqlErrorMessage(timestampFieldOverflow, "timestamp out of range")}
	}
	return TimestampValue{Kind: TimestampValueValue, Value: value}
}

func MakeStoredTimestampValue(value int64) TimestampValue {
	if value >= int64(-211814092800000000) && value <= int64(9223371331200000000) {
		return TimestampValue{Kind: TimestampValueValue, Value: value}
	}
	return MakeTimestampValue(value)
}

type TimestamptzValueKind uint8

const (
	TimestamptzValueUnknown TimestamptzValueKind = iota
	TimestamptzValueUnimplemented
	TimestamptzValueNull
	TimestamptzValueValue
	TimestamptzValueError
)

type TimestamptzValue struct {
	Kind  TimestamptzValueKind
	Value int64
	Error SqlError
}

func TimestamptzUnknown() TimestamptzValue {
	return TimestamptzValue{Kind: TimestamptzValueUnknown}
}

func TimestamptzNull() TimestamptzValue {
	return TimestamptzValue{Kind: TimestamptzValueNull}
}

func MakeTimestamptzValue(value int64) TimestamptzValue {
	if timestampMicrosecondsValid(value) == false {
		return TimestamptzValue{Kind: TimestamptzValueError, Error: MakeSqlErrorMessage(timestampFieldOverflow, "timestamp out of range")}
	}
	return TimestamptzValue{Kind: TimestamptzValueValue, Value: value}
}

func MakeStoredTimestamptzValue(value int64) TimestamptzValue {
	if value == int64(9223371331200000000) {
		return TimestamptzValue{Kind: TimestamptzValueValue, Value: value}
	}
	return MakeTimestamptzValue(value)
}

type EnumPayload struct {
	Ordinal  int
	LabelOid int64
}

type EnumValueKind uint8

const (
	EnumValueUnknown EnumValueKind = iota
	EnumValueUnimplemented
	EnumValueNull
	EnumValueValue
	EnumValueError
)

type EnumValue struct {
	Kind  EnumValueKind
	Value EnumPayload
	Error SqlError
}

func EnumUnknown() EnumValue {
	return EnumValue{Kind: EnumValueUnknown}
}

func EnumNull() EnumValue {
	return EnumValue{Kind: EnumValueNull}
}

func MakeEnumValue(value int) EnumValue {
	value = langruntime.CheckedI32(value)
	return EnumValue{Kind: EnumValueValue, Value: EnumPayload{Ordinal: value, LabelOid: int64(0)}}
}

type DateValueKind uint8

const (
	DateValueUnknown DateValueKind = iota
	DateValueUnimplemented
	DateValueNull
	DateValueValue
	DateValueError
)

type DateValue struct {
	Kind  DateValueKind
	Value int
	Error SqlError
}

func MakeDateValue(value int) DateValue {
	value = langruntime.CheckedI32(value)
	if value != langruntime.CheckedSignedSubtract(langruntime.CheckedSignedNegate(2147483647), 1) && value != 2147483647 {
		if value < langruntime.CheckedSignedNegate(2451545) || value >= 2145031949 {
			return DateValue{Kind: DateValueError, Error: MakeSqlErrorMessage(dateFieldOverflow, "date out of range")}
		}
	}
	return DateValue{Kind: DateValueValue, Value: value}
}

func MakeStoredDateValue(value int) DateValue {
	value = langruntime.CheckedI32(value)
	if value >= langruntime.CheckedSignedNegate(2451552) && value < langruntime.CheckedSignedNegate(2451545) {
		return DateValue{Kind: DateValueValue, Value: value}
	}
	return MakeDateValue(value)
}

type TextValueKind uint8

const (
	TextValueUnknown TextValueKind = iota
	TextValueUnimplemented
	TextValueNull
	TextValueValue
	TextValueError
	TextValueNonNull
)

type TextValue struct {
	Kind  TextValueKind
	Value string
	Error SqlError
}

type XmlKnowledge struct {
	Document BoolValue
	Content  BoolValue
}

type XmlValueKind uint8

const (
	XmlValueUnknown XmlValueKind = iota
	XmlValueUnimplemented
	XmlValueNull
	XmlValueValue
	XmlValueRenderedText
	XmlValueError
	XmlValueNonNull
)

type XmlValue struct {
	Kind         XmlValueKind
	Value        string
	RenderedText string
	Error        SqlError
	NonNull      XmlKnowledge
}

func MakeXmlValue(source string) XmlValue {
	source = langruntime.CheckedString(source)
	unresolvedFlavor := 0
	characters := []rune(source)
	index := 0
	for index < len(characters) {
		if characters[index] == '\x00' {
			return XmlUnresolved(unresolvedFlavor)
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return XmlValue{Kind: XmlValueValue, Value: source}
}

func XmlFromRenderedText(input TextValue) XmlValue {
	unresolvedFlavor := 0
	if input.Kind == TextValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == TextValueNonNull {
		if unresolvedFlavor < 1 {
			unresolvedFlavor = langruntime.CheckedI32(1)
		}
	}
	if input.Kind == TextValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == TextValueError {
		error := input.Error
		return XmlValue{Kind: XmlValueError, Error: error}
	}
	if input.Kind == TextValueNull {
		return XmlValue{Kind: XmlValueNull}
	}
	if input.Kind == TextValueValue {
		value := langruntime.CheckedString(input.Value)
		checked := MakeXmlValue(value)
		if checked.Kind == XmlValueValue {
			source := langruntime.CheckedString(checked.Value)
			return XmlValue{Kind: XmlValueRenderedText, RenderedText: source}
		}
	}
	return XmlUnresolved(unresolvedFlavor)
}

func MakeXmlKnowledge(document BoolValue, content BoolValue) XmlValue {
	unresolvedFlavor := 0
	if document.Kind == BoolValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if content.Kind == BoolValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if document.Kind == BoolValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if content.Kind == BoolValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	validDocument := document == (BoolValue{Kind: BoolValueUnknown}) || document == (BoolValue{Kind: BoolValueUnimplemented})
	validContent := content == (BoolValue{Kind: BoolValueUnknown}) || content == (BoolValue{Kind: BoolValueUnimplemented})
	if document.Kind == BoolValueValue {
		validDocument = true
	}
	if content.Kind == BoolValueValue {
		validContent = true
	}
	if validDocument == false || validContent == false {
		return XmlUnresolved(unresolvedFlavor)
	}
	if document == (BoolValue{Kind: BoolValueValue, Value: true}) && content == (BoolValue{Kind: BoolValueValue, Value: false}) {
		return XmlUnresolved(unresolvedFlavor)
	}
	actualDocument := document
	actualContent := content
	if document == (BoolValue{Kind: BoolValueValue, Value: true}) {
		actualContent = BoolValue{Kind: BoolValueValue, Value: true}
	}
	if content == (BoolValue{Kind: BoolValueValue, Value: false}) {
		actualDocument = BoolValue{Kind: BoolValueValue, Value: false}
	}
	return XmlValue{Kind: XmlValueNonNull, NonNull: XmlKnowledge{Document: actualDocument, Content: actualContent}}
}

func MakeInt4Value(value int) Int4Value {
	value = langruntime.CheckedI32(value)
	return Int4Value{Kind: Int4ValueValue, Value: value}
}

func Int8Unknown() Int8Value {
	return Int8Value{Kind: Int8ValueUnknown}
}

func Int8Null() Int8Value {
	return Int8Value{Kind: Int8ValueNull}
}

func MakeInt8Value(value int64) Int8Value {
	return Int8Value{Kind: Int8ValueValue, Value: value}
}

func TextUnknown() TextValue {
	return TextValue{Kind: TextValueUnknown}
}

func TextNull() TextValue {
	return TextValue{Kind: TextValueNull}
}

func MakeTextValue(value string) TextValue {
	value = langruntime.CheckedString(value)
	return TextValue{Kind: TextValueValue, Value: value}
}

func BoolNull() BoolValue {
	return BoolValue{Kind: BoolValueNull}
}

func MakeBoolValue(value bool) BoolValue {
	return BoolValue{Kind: BoolValueValue, Value: value}
}

type CheckOutcomeKind uint8

const (
	CheckOutcomeTrue CheckOutcomeKind = iota
	CheckOutcomeFalse
	CheckOutcomeNull
	CheckOutcomeUnknown
	CheckOutcomeUnimplemented
	CheckOutcomeError
)

type CheckOutcome struct {
	Kind  CheckOutcomeKind
	Error SqlError
}

type SqlError struct {
	State   int
	Message string
}

func MakeSqlError(state int) SqlError {
	state = langruntime.CheckedIndex(state)
	return SqlError{State: state, Message: ""}
}

func MakeSqlErrorMessage(state int, message string) SqlError {
	state = langruntime.CheckedIndex(state)
	message = langruntime.CheckedString(message)
	return SqlError{State: state, Message: message}
}

type SqlErrorDescription struct {
	Message string
}

const sqlErrorNumericOutOfRange = 3452547

const sqlErrorNotNullViolation = 3505682

const sqlErrorCheckViolation = 3505720

const sqlErrorDatatypeMismatch = 6822148

const sqlErrorCardinalityViolation = 3405888

const sqlErrorNullValueNotAllowed = 3452548

const sqlErrorInvalidDatetimeFormat = 3452551

const sqlErrorDatetimeFieldOverflow = 3452552

const sqlErrorTimezoneDisplacement = 3452553

const sqlErrorInvalidUseOfEscape = 3452556

const sqlErrorZeroLengthCharacterString = 3452559

const sqlErrorInvalidXmlDocument = 3452566

const sqlErrorNotXmlDocument = 3452565

const sqlErrorInvalidXmlContent = 3452567

const sqlErrorInvalidXmlComment = 3452572

const sqlErrorInvalidXmlProcessingInstruction = 3452573

const sqlErrorDivisionByZero = 3452582

const sqlErrorInvalidFrameSize = 3452583

const sqlErrorSubstring = 3452581

const sqlErrorInvalidRegex = 3452591

const sqlErrorInvalidLogarithm = 3452594

const sqlErrorInvalidPower = 3452595

const sqlErrorInvalidWidthBucket = 3452596

const sqlErrorInvalidParameter = 3452619

const sqlErrorInvalidEscape = 3452621

const sqlErrorInvalidTextRepresentation = 3484946

const sqlErrorUndefinedObject = 6820852

const sqlErrorSyntax = 6819553

const sqlErrorStringLengthMismatch = 3452622

const sqlErrorStringRightTruncation = 3452545

const sqlErrorArraySubscript = 3452630

const sqlErrorFeatureNotSupported = 466560

const sqlErrorProgramLimit = 8584704

const sqlErrorInternal = 56966976

const sqlErrorObjectNotReady = 8631360

const sqlErrorJsonDatetime = 3452653

const sqlErrorJsonNonNumeric = 3452658

const sqlErrorJsonSubscript = 3452655

const sqlErrorJsonArray = 3452661

const sqlErrorJsonMember = 3452662

const sqlErrorJsonNumber = 3452663

const sqlErrorJsonObject = 3452664

const sqlErrorJsonSingleton = 3452660

func SqlErrorMessage(error SqlError) SqlErrorDescription {
	if error.Message != "" {
		return SqlErrorDescription{Message: error.Message}
	}
	if error.State == sqlErrorDatatypeMismatch {
		return SqlErrorDescription{Message: "could not convert row type"}
	}
	if error.State == sqlErrorZeroLengthCharacterString {
		return SqlErrorDescription{Message: "zero-length character string"}
	}
	if error.State == sqlErrorInvalidXmlProcessingInstruction {
		return SqlErrorDescription{Message: "invalid XML processing instruction"}
	}
	if error.State == sqlErrorNotXmlDocument {
		return SqlErrorDescription{Message: "not an XML document"}
	}
	if error.State == sqlErrorInvalidXmlDocument {
		return SqlErrorDescription{Message: "invalid XML document"}
	}
	if error.State == sqlErrorInvalidXmlContent {
		return SqlErrorDescription{Message: "invalid XML content"}
	}
	if error.State == sqlErrorInvalidXmlComment {
		return SqlErrorDescription{Message: "invalid XML comment"}
	}
	if error.State == sqlErrorCardinalityViolation {
		return SqlErrorDescription{Message: "cardinality violation"}
	}
	if error.State == sqlErrorNotNullViolation {
		return SqlErrorDescription{Message: "not-null constraint violation"}
	}
	if error.State == sqlErrorCheckViolation {
		return SqlErrorDescription{Message: "check constraint violation"}
	}
	if error.State == sqlErrorObjectNotReady {
		return SqlErrorDescription{Message: "object not in prerequisite state"}
	}
	if error.State == sqlErrorNullValueNotAllowed {
		return SqlErrorDescription{Message: "null value not allowed"}
	}
	if error.State == sqlErrorJsonDatetime {
		return SqlErrorDescription{Message: "invalid argument for SQL/JSON datetime function"}
	}
	if error.State == sqlErrorJsonNonNumeric {
		return SqlErrorDescription{Message: "non-numeric SQL/JSON item"}
	}
	if error.State == sqlErrorJsonSubscript {
		return SqlErrorDescription{Message: "invalid SQL/JSON subscript"}
	}
	if error.State == sqlErrorJsonArray {
		return SqlErrorDescription{Message: "SQL/JSON array not found"}
	}
	if error.State == sqlErrorJsonMember {
		return SqlErrorDescription{Message: "SQL/JSON member not found"}
	}
	if error.State == sqlErrorJsonNumber {
		return SqlErrorDescription{Message: "SQL/JSON number not found"}
	}
	if error.State == sqlErrorJsonObject {
		return SqlErrorDescription{Message: "SQL/JSON object not found"}
	}
	if error.State == sqlErrorJsonSingleton {
		return SqlErrorDescription{Message: "singleton SQL/JSON item required"}
	}
	if error.State == sqlErrorSyntax {
		return SqlErrorDescription{Message: "syntax error"}
	}
	if error.State == sqlErrorUndefinedObject {
		return SqlErrorDescription{Message: "undefined object"}
	}
	if error.State == sqlErrorFeatureNotSupported {
		return SqlErrorDescription{Message: "feature not supported"}
	}
	if error.State == sqlErrorInvalidFrameSize {
		return SqlErrorDescription{Message: "invalid preceding or following size"}
	}
	if error.State == sqlErrorInvalidEscape {
		return SqlErrorDescription{Message: "invalid escape sequence"}
	}
	if error.State == sqlErrorInvalidUseOfEscape {
		return SqlErrorDescription{Message: "invalid use of escape character"}
	}
	if error.State == sqlErrorInternal {
		return SqlErrorDescription{Message: "internal error"}
	}
	if error.State == sqlErrorSubstring {
		return SqlErrorDescription{Message: "substring error"}
	}
	if error.State == sqlErrorArraySubscript {
		return SqlErrorDescription{Message: "array subscript error"}
	}
	if error.State == sqlErrorProgramLimit {
		return SqlErrorDescription{Message: "program limit exceeded"}
	}
	if error.State == sqlErrorStringRightTruncation {
		return SqlErrorDescription{Message: "string data right truncation"}
	}
	if error.State == sqlErrorStringLengthMismatch {
		return SqlErrorDescription{Message: "string data length mismatch"}
	}
	if error.State == sqlErrorInvalidTextRepresentation {
		return SqlErrorDescription{Message: "invalid text representation"}
	}
	if error.State == sqlErrorNumericOutOfRange {
		return SqlErrorDescription{Message: "numeric value out of range"}
	}
	if error.State == sqlErrorInvalidDatetimeFormat {
		return SqlErrorDescription{Message: "invalid date/time format"}
	}
	if error.State == sqlErrorDatetimeFieldOverflow {
		return SqlErrorDescription{Message: "date/time field value out of range"}
	}
	if error.State == sqlErrorTimezoneDisplacement {
		return SqlErrorDescription{Message: "time zone displacement out of range"}
	}
	if error.State == sqlErrorDivisionByZero {
		return SqlErrorDescription{Message: "division by zero"}
	}
	if error.State == sqlErrorInvalidLogarithm {
		return SqlErrorDescription{Message: "invalid argument for logarithm"}
	}
	if error.State == sqlErrorInvalidPower {
		return SqlErrorDescription{Message: "invalid argument for power function"}
	}
	if error.State == sqlErrorInvalidWidthBucket {
		return SqlErrorDescription{Message: "invalid argument for width_bucket function"}
	}
	if error.State == sqlErrorInvalidRegex {
		return SqlErrorDescription{Message: "invalid regular expression"}
	}
	if error.State == sqlErrorInvalidParameter {
		return SqlErrorDescription{Message: "invalid parameter value"}
	}
	return SqlErrorDescription{Message: "SQL evaluation failed"}
}

type BoolValueKind uint8

const (
	BoolValueUnknown BoolValueKind = iota
	BoolValueUnimplemented
	BoolValueNull
	BoolValueValue
	BoolValueError
)

type BoolValue struct {
	Kind  BoolValueKind
	Value bool
	Error SqlError
}

func CheckFromBool(value BoolValue) CheckOutcome {
	unresolvedFlavor := 0
	if value.Kind == BoolValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if value.Kind == BoolValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if value.Kind == BoolValueError {
		error := value.Error
		return CheckOutcome{Kind: CheckOutcomeError, Error: error}
	}
	conditionFlavor8484 := unresolvedFlavor
	if value.Kind == BoolValueUnknown {
		if conditionFlavor8484 < 1 {
			conditionFlavor8484 = langruntime.CheckedI32(1)
		}
	}
	if value.Kind == BoolValueUnimplemented {
		conditionFlavor8484 = langruntime.CheckedI32(2)
	}
	if value == (BoolValue{Kind: BoolValueUnknown}) || value == (BoolValue{Kind: BoolValueUnimplemented}) {
		return CheckUnresolved(conditionFlavor8484)
	}
	if value == (BoolValue{Kind: BoolValueNull}) {
		return CheckOutcome{Kind: CheckOutcomeNull}
	}
	if value == (BoolValue{Kind: BoolValueValue, Value: false}) {
		return CheckOutcome{Kind: CheckOutcomeFalse}
	}
	return CheckOutcome{Kind: CheckOutcomeTrue}
}

func Int4IsNull(value Int4Value) BoolValue {
	unresolvedFlavor := 0
	if value.Kind == Int4ValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if value.Kind == Int4ValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if value.Kind == Int4ValueError {
		error := value.Error
		return BoolValue{Kind: BoolValueError, Error: error}
	}
	conditionFlavor8694 := unresolvedFlavor
	if value.Kind == Int4ValueUnknown {
		if conditionFlavor8694 < 1 {
			conditionFlavor8694 = langruntime.CheckedI32(1)
		}
	}
	if value.Kind == Int4ValueUnimplemented {
		conditionFlavor8694 = langruntime.CheckedI32(2)
	}
	if value == (Int4Value{Kind: Int4ValueUnknown}) || value == (Int4Value{Kind: Int4ValueUnimplemented}) {
		return BoolUnresolved(conditionFlavor8694)
	}
	return BoolValue{Kind: BoolValueValue, Value: value == (Int4Value{Kind: Int4ValueNull})}
}

func Int8IsNull(value Int8Value) BoolValue {
	unresolvedFlavor := 0
	if value.Kind == Int8ValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if value.Kind == Int8ValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if value.Kind == Int8ValueError {
		error := value.Error
		return BoolValue{Kind: BoolValueError, Error: error}
	}
	conditionFlavor8824 := unresolvedFlavor
	if value.Kind == Int8ValueUnknown {
		if conditionFlavor8824 < 1 {
			conditionFlavor8824 = langruntime.CheckedI32(1)
		}
	}
	if value.Kind == Int8ValueUnimplemented {
		conditionFlavor8824 = langruntime.CheckedI32(2)
	}
	if value == (Int8Value{Kind: Int8ValueUnknown}) || value == (Int8Value{Kind: Int8ValueUnimplemented}) {
		return BoolUnresolved(conditionFlavor8824)
	}
	return BoolValue{Kind: BoolValueValue, Value: value == (Int8Value{Kind: Int8ValueNull})}
}

func BoolIsNull(value BoolValue) BoolValue {
	unresolvedFlavor := 0
	if value.Kind == BoolValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if value.Kind == BoolValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if value.Kind == BoolValueError {
		error := value.Error
		return BoolValue{Kind: BoolValueError, Error: error}
	}
	conditionFlavor9084 := unresolvedFlavor
	if value.Kind == BoolValueUnknown {
		if conditionFlavor9084 < 1 {
			conditionFlavor9084 = langruntime.CheckedI32(1)
		}
	}
	if value.Kind == BoolValueUnimplemented {
		conditionFlavor9084 = langruntime.CheckedI32(2)
	}
	if value == (BoolValue{Kind: BoolValueUnknown}) || value == (BoolValue{Kind: BoolValueUnimplemented}) {
		return BoolUnresolved(conditionFlavor9084)
	}
	return BoolValue{Kind: BoolValueValue, Value: value == (BoolValue{Kind: BoolValueNull})}
}

type NumericValueKind uint8

const (
	NumericValueUnknown NumericValueKind = iota
	NumericValueUnimplemented
	NumericValueNull
	NumericValueValue
	NumericValueError
)

type NumericValue struct {
	Kind  NumericValueKind
	Value NumericVar
	Error SqlError
}

func CopyNumericValue(value NumericValue) NumericValue {
	switch value.Kind {
	case NumericValueUnknown:
		return NumericValue{Kind: NumericValueUnknown}
	case NumericValueUnimplemented:
		return NumericValue{Kind: NumericValueUnimplemented}
	case NumericValueNull:
		return NumericValue{Kind: NumericValueNull}
	case NumericValueValue:
		return NumericValue{Kind: NumericValueValue, Value: CopyNumericVar(value.Value)}
	case NumericValueError:
		return NumericValue{Kind: NumericValueError, Error: value.Error}
	}
	panic("unknown enum variant")
}

func MakeNumericValue(value string) NumericValue {
	value = langruntime.CheckedString(value)
	layout := NumericParts(value)
	if layout.Valid == false {
		return NumericUnresolved(0)
	}
	if layout.Special == 3 {
		return NumericValue{Kind: NumericValueValue, Value: NumericVarSpecial(NumericSignNan)}
	}
	if layout.Special == 2 {
		return NumericValue{Kind: NumericValueValue, Value: NumericVarSpecial(NumericSignPinf)}
	}
	if layout.Special == 0 {
		return NumericValue{Kind: NumericValueValue, Value: NumericVarSpecial(NumericSignNinf)}
	}
	chars := []rune(value)
	index := 0
	point := false
	power := false
	fractional := 0
	exponent := 0
	exponentSign := 1
	for index < len(chars) {
		digit := numericDigit(chars[index])
		if digit >= 0 {
			if power {
				exponent = langruntime.CheckedI32(langruntime.CheckedSignedAdd(langruntime.CheckedSignedMultiply(exponent, 10), digit))
			} else if point {
				fractional = langruntime.CheckedI32(langruntime.CheckedSignedAdd(fractional, 1))
			}
		} else if chars[index] == '.' {
			point = true
		} else if chars[index] == 'e' || chars[index] == 'E' {
			power = true
		} else if power && chars[index] == '-' {
			exponentSign = langruntime.CheckedI32(langruntime.CheckedSignedNegate(1))
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	dscale := langruntime.CheckedSignedSubtract(fractional, langruntime.CheckedSignedMultiply(exponent, exponentSign))
	if dscale < 0 {
		dscale = langruntime.CheckedI32(0)
	}
	digits := []int{}
	if layout.Sign == 0 {
		return NumericValue{Kind: NumericValueValue, Value: NumericVar{Sign: 1, Weight: 0, Dscale: dscale, Digits: digits}}
	}
	weight := langruntime.CheckedSignedDivide(layout.Weight, 4)
	if langruntime.CheckedSignedRemainder(layout.Weight, 4) < 0 {
		weight = langruntime.CheckedI32(langruntime.CheckedSignedSubtract(weight, 1))
	}
	leading := langruntime.CheckedSignedSubtract(langruntime.CheckedSignedAdd(langruntime.CheckedSignedMultiply(weight, 4), 3), layout.Weight)
	emitted := 0
	group := 0
	index = langruntime.CheckedIndex(layout.First)
	for index < layout.End || langruntime.CheckedSignedRemainder(emitted, 4) != 0 {
		decimal := 0
		if leading > 0 {
			leading = langruntime.CheckedI32(langruntime.CheckedSignedSubtract(leading, 1))
		} else if index < layout.End {
			decimal = langruntime.CheckedI32(numericDigit(chars[index]))
			for decimal < 0 {
				index = langruntime.CheckedAdd(index, 1)
				decimal = langruntime.CheckedI32(numericDigit(chars[index]))
			}
			index = langruntime.CheckedAdd(index, 1)
		}
		group = langruntime.CheckedI32(langruntime.CheckedSignedAdd(langruntime.CheckedSignedMultiply(group, 10), decimal))
		emitted = langruntime.CheckedI32(langruntime.CheckedSignedAdd(emitted, 1))
		if langruntime.CheckedSignedRemainder(emitted, 4) == 0 {
			langruntime.CheckedAdd(len(digits), 1)
			digits = append(digits, langruntime.CheckedIndex(langruntime.IndexFromI32(group, 0)))
			group = langruntime.CheckedI32(0)
		}
	}
	return NumericValue{Kind: NumericValueValue, Value: NumericVar{Sign: layout.Sign, Weight: weight, Dscale: dscale, Digits: digits}}
}

type JsonPayload struct {
	Source string
	Kind   int
	Depth  int
}

type JsonValueKind uint8

const (
	JsonValueUnknown JsonValueKind = iota
	JsonValueUnimplemented
	JsonValueNonNull
	JsonValueNull
	JsonValueValue
	JsonValueError
)

type JsonValue struct {
	Kind  JsonValueKind
	Value JsonPayload
	Error SqlError
}

func MakeJsonValue(source string) JsonValue {
	source = langruntime.CheckedString(source)
	unresolvedFlavor := 0
	syntax := JsonSyntaxScan(source)
	if syntax.Valid == false {
		return JsonUnresolved(unresolvedFlavor)
	}
	return JsonValue{Kind: JsonValueValue, Value: JsonPayload{Source: source, Kind: syntax.Kind, Depth: syntax.MaxDepth}}
}

type JsonbNode struct {
	Kind      int
	Child     int
	Next      int
	KeyStart  int
	KeyEnd    int
	TextStart int
	TextEnd   int
}

func CopyJsonbNode(value JsonbNode) JsonbNode {
	return JsonbNode{Kind: langruntime.CheckedI32(value.Kind), Child: langruntime.CheckedIndex(value.Child), Next: langruntime.CheckedIndex(value.Next), KeyStart: langruntime.CheckedIndex(value.KeyStart), KeyEnd: langruntime.CheckedIndex(value.KeyEnd), TextStart: langruntime.CheckedIndex(value.TextStart), TextEnd: langruntime.CheckedIndex(value.TextEnd)}
}

type JsonbPayload struct {
	Characters []rune
	Nodes      []JsonbNode
	Root       int
}

func CopyJsonbPayload(value JsonbPayload) JsonbPayload {
	return JsonbPayload{Characters: langruntime.CheckedChars(value.Characters), Nodes: langruntime.CheckedStructs(value.Nodes, CopyJsonbNode), Root: langruntime.CheckedIndex(value.Root)}
}

type JsonbKnowledge struct {
	Maximum int64
	Kind    int
	Length  int
	Shape   JsonbPayload
}

func CopyJsonbKnowledge(value JsonbKnowledge) JsonbKnowledge {
	return JsonbKnowledge{Maximum: value.Maximum, Kind: langruntime.CheckedI32(value.Kind), Length: langruntime.CheckedI32(value.Length), Shape: CopyJsonbPayload(value.Shape)}
}

type JsonbValueKind uint8

const (
	JsonbValueUnknown JsonbValueKind = iota
	JsonbValueUnimplemented
	JsonbValueNonNull
	JsonbValueNull
	JsonbValueValue
	JsonbValueError
)

type JsonbValue struct {
	Kind    JsonbValueKind
	NonNull JsonbKnowledge
	Value   JsonbPayload
	Error   SqlError
}

func CopyJsonbValue(value JsonbValue) JsonbValue {
	switch value.Kind {
	case JsonbValueUnknown:
		return JsonbValue{Kind: JsonbValueUnknown}
	case JsonbValueUnimplemented:
		return JsonbValue{Kind: JsonbValueUnimplemented}
	case JsonbValueNonNull:
		return JsonbValue{Kind: JsonbValueNonNull, NonNull: CopyJsonbKnowledge(value.NonNull)}
	case JsonbValueNull:
		return JsonbValue{Kind: JsonbValueNull}
	case JsonbValueValue:
		return JsonbValue{Kind: JsonbValueValue, Value: CopyJsonbPayload(value.Value)}
	case JsonbValueError:
		return JsonbValue{Kind: JsonbValueError, Error: value.Error}
	}
	panic("unknown enum variant")
}

func MakeJsonbValue(source string) JsonbValue {
	source = langruntime.CheckedString(source)
	unresolvedFlavor := 0
	parsed := jsonbParseText(TextValue{Kind: TextValueValue, Value: source}, false)
	if parsed.Kind == JsonbValueError {
		return JsonbUnresolved(unresolvedFlavor)
	}
	return parsed
}

func JsonbUnknown() JsonbValue {
	return JsonbValue{Kind: JsonbValueUnknown}
}

func JsonbNull() JsonbValue {
	return JsonbValue{Kind: JsonbValueNull}
}

func JsonbFromCoercedValue(input JsonbValue) JsonbValue {
	input = CopyJsonbValue(input)
	unresolvedFlavor := 0
	if input.Kind == JsonbValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == JsonbValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == JsonbValueValue {
		value := CopyJsonbPayload(input.Value)
		if jsonbInputValid(&value) == false {
			return JsonbUnresolved(unresolvedFlavor)
		}
		source := jsonbRender(JsonbValue{Kind: JsonbValueValue, Value: value}, false, false)
		if source.Kind == TextValueValue {
			text := langruntime.CheckedString(source.Value)
			return MakeJsonbValue(text)
		}
		return JsonbUnresolved(unresolvedFlavor)
	}
	return input
}

type NetworkAddress struct {
	Family int
	Prefix int
	Word0  int
	Word1  int
	Word2  int
	Word3  int
	Word4  int
	Word5  int
	Word6  int
	Word7  int
}

type BitValueKind uint8

const (
	BitValueUnknown BitValueKind = iota
	BitValueUnimplemented
	BitValueNull
	BitValueValue
	BitValueError
)

type BitValue struct {
	Kind  BitValueKind
	Value string
	Error SqlError
}

func MakeBitValue(value string) BitValue {
	value = langruntime.CheckedString(value)
	unresolvedFlavor := 0
	chars := []rune(value)
	if len(chars) > 2147483640 {
		return BitUnresolved(unresolvedFlavor)
	}
	index := 0
	for index < len(chars) {
		if chars[index] != '0' && chars[index] != '1' {
			return BitUnresolved(unresolvedFlavor)
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return BitValue{Kind: BitValueValue, Value: value}
}

type ByteaValueKind uint8

const (
	ByteaValueUnknown ByteaValueKind = iota
	ByteaValueUnimplemented
	ByteaValueNull
	ByteaValueValue
	ByteaValueError
	ByteaValueUnspecified
)

type ByteaValue struct {
	Kind        ByteaValueKind
	Value       string
	Error       SqlError
	Unspecified int
}

func MakeByteaValue(value string) ByteaValue {
	value = langruntime.CheckedString(value)
	unresolvedFlavor := 0
	chars := []rune(value)
	even := true
	output := langruntime.NewTextBuffer("")
	index := 0
	for index < len(chars) {
		character := langruntime.AsciiLowercase(chars[index])
		code := int(langruntime.CheckedChar(character))
		if (code < 48 || code > 57) && (code < 97 || code > 102) {
			return ByteaUnresolved(unresolvedFlavor)
		}
		output = append(output, string(langruntime.CheckedChar(character))...)
		even = even == false
		index = langruntime.CheckedAdd(index, 1)
	}
	if even == false {
		return ByteaUnresolved(unresolvedFlavor)
	}
	return ByteaValue{Kind: ByteaValueValue, Value: string(output)}
}

type MacAddress struct {
	Word0 int
	Word1 int
	Word2 int
	Word3 int
}

type Uuid struct {
	Word0 int
	Word1 int
	Word2 int
	Word3 int
	Word4 int
	Word5 int
	Word6 int
	Word7 int
}

func Float8Number(bits int64) float64 {
	return langruntime.F64FromI64Bits(bits)
}

type TimeValueKind uint8

const (
	TimeValueUnknown TimeValueKind = iota
	TimeValueUnimplemented
	TimeValueNull
	TimeValueValue
	TimeValueError
)

type TimeValue struct {
	Kind  TimeValueKind
	Value int64
	Error SqlError
}

func MakeTimeValue(time int64) TimeValue {
	unresolvedFlavor := 0
	if time < int64(0) || time > int64(86400000000) {
		return TimeUnresolved(unresolvedFlavor)
	}
	return TimeValue{Kind: TimeValueValue, Value: time}
}

type TimetzPayload struct {
	Time int64
	Zone int
}

type TimetzValueKind uint8

const (
	TimetzValueUnknown TimetzValueKind = iota
	TimetzValueUnimplemented
	TimetzValueNull
	TimetzValueValue
	TimetzValueError
)

type TimetzValue struct {
	Kind  TimetzValueKind
	Value TimetzPayload
	Error SqlError
}

func MakeTimetzValue(time int64, zone int) TimetzValue {
	zone = langruntime.CheckedI32(zone)
	unresolvedFlavor := 0
	if time < int64(0) || time > int64(86400000000) {
		return TimetzUnresolved(unresolvedFlavor)
	}
	return TimetzValue{Kind: TimetzValueValue, Value: TimetzPayload{Time: time, Zone: zone}}
}

type IntervalPayload struct {
	Months int
	Days   int
	Time   int64
}

type IntervalValueKind uint8

const (
	IntervalValueUnknown IntervalValueKind = iota
	IntervalValueUnimplemented
	IntervalValueNull
	IntervalValueValue
	IntervalValueError
)

type IntervalValue struct {
	Kind  IntervalValueKind
	Value IntervalPayload
	Error SqlError
}

func MakeIntervalValue(months int, days int, time int64) IntervalValue {
	months = langruntime.CheckedI32(months)
	days = langruntime.CheckedI32(days)
	return IntervalValue{Kind: IntervalValueValue, Value: IntervalPayload{Months: months, Days: days, Time: time}}
}

type PointPayload struct {
	X         int64
	Y         int64
	WireKnown bool
}

func CopyPointPayload(value PointPayload) PointPayload {
	return PointPayload{X: value.X, Y: value.Y, WireKnown: value.WireKnown}
}

type LinePayload struct {
	A         int64
	B         int64
	C         int64
	WireKnown bool
}

type LsegPayload struct {
	X1        int64
	Y1        int64
	X2        int64
	Y2        int64
	WireKnown bool
}

type BoxPayload struct {
	HighX     int64
	HighY     int64
	LowX      int64
	LowY      int64
	WireKnown bool
}

type BoxValueKind uint8

const (
	BoxValueUnknown BoxValueKind = iota
	BoxValueUnimplemented
	BoxValueNull
	BoxValueValue
	BoxValueError
	BoxValueNonNull
)

type BoxValue struct {
	Kind  BoxValueKind
	Value BoxPayload
	Error SqlError
}

type CirclePayload struct {
	X         int64
	Y         int64
	Radius    int64
	WireKnown bool
}

type PathPayload struct {
	Closed bool
	Points []PointPayload
}

func CopyPathPayload(value PathPayload) PathPayload {
	return PathPayload{Closed: value.Closed, Points: langruntime.CheckedStructs(value.Points, CopyPointPayload)}
}

type PathValueKind uint8

const (
	PathValueUnknown PathValueKind = iota
	PathValueUnimplemented
	PathValueNull
	PathValueValue
	PathValueError
)

type PathValue struct {
	Kind  PathValueKind
	Value PathPayload
	Error SqlError
}

func CopyPathValue(value PathValue) PathValue {
	switch value.Kind {
	case PathValueUnknown:
		return PathValue{Kind: PathValueUnknown}
	case PathValueUnimplemented:
		return PathValue{Kind: PathValueUnimplemented}
	case PathValueNull:
		return PathValue{Kind: PathValueNull}
	case PathValueValue:
		return PathValue{Kind: PathValueValue, Value: CopyPathPayload(value.Value)}
	case PathValueError:
		return PathValue{Kind: PathValueError, Error: value.Error}
	}
	panic("unknown enum variant")
}

func MakePathValue(payload PathPayload) PathValue {
	payload = CopyPathPayload(payload)
	unresolvedFlavor := 0
	if len(payload.Points) == 0 {
		return PathUnresolved(unresolvedFlavor)
	}
	return PathValue{Kind: PathValueValue, Value: payload}
}

type PolygonPayload struct {
	Points []PointPayload
	Bounds BoxValue
}

func CopyPolygonPayload(value PolygonPayload) PolygonPayload {
	return PolygonPayload{Points: langruntime.CheckedStructs(value.Points, CopyPointPayload), Bounds: value.Bounds}
}

type PolygonValueKind uint8

const (
	PolygonValueUnknown PolygonValueKind = iota
	PolygonValueUnimplemented
	PolygonValueNull
	PolygonValueValue
	PolygonValueError
)

type PolygonValue struct {
	Kind  PolygonValueKind
	Value PolygonPayload
	Error SqlError
}

func CopyPolygonValue(value PolygonValue) PolygonValue {
	switch value.Kind {
	case PolygonValueUnknown:
		return PolygonValue{Kind: PolygonValueUnknown}
	case PolygonValueUnimplemented:
		return PolygonValue{Kind: PolygonValueUnimplemented}
	case PolygonValueNull:
		return PolygonValue{Kind: PolygonValueNull}
	case PolygonValueValue:
		return PolygonValue{Kind: PolygonValueValue, Value: CopyPolygonPayload(value.Value)}
	case PolygonValueError:
		return PolygonValue{Kind: PolygonValueError, Error: value.Error}
	}
	panic("unknown enum variant")
}

func polygonCoordinateLess(left int64, right int64) bool {
	a := Float8Number(left)
	b := Float8Number(right)
	if b != b {
		return a == a
	}
	return a < b
}

func polygonCoordinateEqual(left int64, right int64) bool {
	a := Float8Number(left)
	b := Float8Number(right)
	return a == b || (a != a && b != b)
}

func polygonCoordinateKnown(point PointPayload, y bool) bool {
	bits := point.X
	if y {
		bits = point.Y
	}
	value := Float8Number(bits)
	return point.WireKnown || value == value
}

func polygonCalculatedBounds(payload PolygonPayload) BoxPayload {
	payload = CopyPolygonPayload(payload)
	first := payload.Points[0]
	highX := first.X
	highY := first.Y
	lowX := first.X
	lowY := first.Y
	highXKnown := polygonCoordinateKnown(first, false)
	highYKnown := polygonCoordinateKnown(first, true)
	lowXKnown := highXKnown
	lowYKnown := highYKnown
	index := 1
	for index < len(payload.Points) {
		point := payload.Points[index]
		if polygonCoordinateLess(point.X, lowX) {
			lowX = point.X
			lowXKnown = polygonCoordinateKnown(point, false)
		}
		if polygonCoordinateLess(highX, point.X) {
			highX = point.X
			highXKnown = polygonCoordinateKnown(point, false)
		}
		if polygonCoordinateLess(point.Y, lowY) {
			lowY = point.Y
			lowYKnown = polygonCoordinateKnown(point, true)
		}
		if polygonCoordinateLess(highY, point.Y) {
			highY = point.Y
			highYKnown = polygonCoordinateKnown(point, true)
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return BoxPayload{HighX: highX, HighY: highY, LowX: lowX, LowY: lowY, WireKnown: highXKnown && highYKnown && lowXKnown && lowYKnown}
}

func polygonBoundsAmbiguous(payload PolygonPayload, bounds BoxPayload) bool {
	payload = CopyPolygonPayload(payload)
	if bounds.WireKnown == false {
		return true
	}
	index := 0
	for index < len(payload.Points) {
		point := payload.Points[index]
		if (polygonCoordinateEqual(point.X, bounds.HighX) && point.X != bounds.HighX) || (polygonCoordinateEqual(point.X, bounds.LowX) && point.X != bounds.LowX) || (polygonCoordinateEqual(point.Y, bounds.HighY) && point.Y != bounds.HighY) || (polygonCoordinateEqual(point.Y, bounds.LowY) && point.Y != bounds.LowY) {
			return true
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return false
}

func MakePolygonValue(payload PolygonPayload) PolygonValue {
	payload = CopyPolygonPayload(payload)
	unresolvedFlavor := 0
	maximumPoints := 134217725
	fallback := 0
	maximum := langruntime.IndexFromI32(maximumPoints, fallback)
	if len(payload.Points) == 0 || len(payload.Points) > maximum {
		return PolygonUnresolved(unresolvedFlavor)
	}
	calculated := polygonCalculatedBounds(CopyPolygonPayload(payload))
	bounds := payload.Bounds
	if bounds == (BoxValue{Kind: BoxValueUnknown}) || bounds == (BoxValue{Kind: BoxValueUnimplemented}) {
		bounds = BoxValue{Kind: BoxValueNonNull}
		if polygonBoundsAmbiguous(CopyPolygonPayload(payload), calculated) == false {
			bounds = BoxValue{Kind: BoxValueValue, Value: calculated}
		}
	}
	if bounds.Kind == BoxValueValue {
		actual := bounds.Value
		if polygonCoordinateEqual(actual.HighX, calculated.HighX) == false || polygonCoordinateEqual(actual.HighY, calculated.HighY) == false || polygonCoordinateEqual(actual.LowX, calculated.LowX) == false || polygonCoordinateEqual(actual.LowY, calculated.LowY) == false {
			return PolygonUnresolved(unresolvedFlavor)
		}
	}
	if bounds == (BoxValue{Kind: BoxValueNull}) {
		return PolygonUnresolved(unresolvedFlavor)
	}
	if bounds.Kind == BoxValueError {
		return PolygonUnresolved(unresolvedFlavor)
	}
	return PolygonValue{Kind: PolygonValueValue, Value: PolygonPayload{Points: payload.Points, Bounds: bounds}}
}

type AclitemPayload struct {
	Grantee      int64
	Grantor      int64
	Privileges   int64
	GrantOptions int64
}

type AclitemCatalogPayload struct {
	Privileges     int64
	GrantOptions   int64
	PublicGrantee  bool
	InvalidGrantor bool
}

type AclitemValueKind uint8

const (
	AclitemValueUnknown AclitemValueKind = iota
	AclitemValueUnimplemented
	AclitemValueNull
	AclitemValueValue
	AclitemValueError
	AclitemValueCatalog
)

type AclitemValue struct {
	Kind    AclitemValueKind
	Value   AclitemPayload
	Error   SqlError
	Catalog AclitemCatalogPayload
}

func MakeAclitemValue(grantee int64, grantor int64, privileges int64, grantOptions int64) AclitemValue {
	unresolvedFlavor := 0
	if grantee < int64(0) || grantee > int64(4294967295) || grantor < int64(0) || grantor > int64(4294967295) || privileges < int64(0) || privileges > int64(4294967295) || grantOptions < int64(0) || grantOptions > int64(4294967295) {
		return AclitemUnresolved(unresolvedFlavor)
	}
	return AclitemValue{Kind: AclitemValueValue, Value: AclitemPayload{Grantee: grantee, Grantor: grantor, Privileges: privileges, GrantOptions: grantOptions}}
}

func MakeAclitemCatalogValue(privileges int64, grantOptions int64, publicGrantee bool, invalidGrantor bool) AclitemValue {
	unresolvedFlavor := 0
	if privileges < int64(0) || privileges > int64(4294967295) || grantOptions < int64(0) || grantOptions > int64(4294967295) {
		return AclitemUnresolved(unresolvedFlavor)
	}
	if publicGrantee && invalidGrantor {
		return MakeAclitemValue(int64(0), int64(0), privileges, grantOptions)
	}
	return AclitemValue{Kind: AclitemValueCatalog, Catalog: AclitemCatalogPayload{Privileges: privileges, GrantOptions: grantOptions, PublicGrantee: publicGrantee, InvalidGrantor: invalidGrantor}}
}

type InternalCharValueKind uint8

const (
	InternalCharValueUnknown InternalCharValueKind = iota
	InternalCharValueUnimplemented
	InternalCharValueNull
	InternalCharValueValue
	InternalCharValueError
)

type InternalCharValue struct {
	Kind  InternalCharValueKind
	Value int
	Error SqlError
}

func MakeInternalCharValue(units int) InternalCharValue {
	units = langruntime.CheckedI32(units)
	unresolvedFlavor := 0
	if units < 0 || units > 255 {
		return InternalCharUnresolved(unresolvedFlavor)
	}
	return InternalCharValue{Kind: InternalCharValueValue, Value: units}
}

type OidValueKind uint8

const (
	OidValueUnknown OidValueKind = iota
	OidValueUnimplemented
	OidValueNull
	OidValueValue
	OidValueError
)

type OidValue struct {
	Kind  OidValueKind
	Value int64
	Error SqlError
}

func MakeOidValue(units int64) OidValue {
	unresolvedFlavor := 0
	if units < int64(0) || units > int64(4294967295) {
		return OidUnresolved(unresolvedFlavor)
	}
	return OidValue{Kind: OidValueValue, Value: units}
}

type XidValueKind uint8

const (
	XidValueUnknown XidValueKind = iota
	XidValueUnimplemented
	XidValueNull
	XidValueValue
	XidValueError
)

type XidValue struct {
	Kind  XidValueKind
	Value int64
	Error SqlError
}

func MakeXidValue(units int64) XidValue {
	unresolvedFlavor := 0
	if units < int64(0) || units > int64(4294967295) {
		return XidUnresolved(unresolvedFlavor)
	}
	return XidValue{Kind: XidValueValue, Value: units}
}

type CidValueKind uint8

const (
	CidValueUnknown CidValueKind = iota
	CidValueUnimplemented
	CidValueNull
	CidValueValue
	CidValueError
)

type CidValue struct {
	Kind  CidValueKind
	Value int64
	Error SqlError
}

func MakeCidValue(units int64) CidValue {
	unresolvedFlavor := 0
	if units < int64(0) || units > int64(4294967295) {
		return CidUnresolved(unresolvedFlavor)
	}
	return CidValue{Kind: CidValueValue, Value: units}
}

type SnapshotXid struct {
	Bits int64
}

func CopySnapshotXid(value SnapshotXid) SnapshotXid {
	return SnapshotXid{Bits: value.Bits}
}

type SnapshotPayload struct {
	Xmin int64
	Xmax int64
	Xip  []SnapshotXid
}

func CopySnapshotPayload(value SnapshotPayload) SnapshotPayload {
	return SnapshotPayload{Xmin: value.Xmin, Xmax: value.Xmax, Xip: langruntime.CheckedStructs(value.Xip, CopySnapshotXid)}
}

type SnapshotValueKind uint8

const (
	SnapshotValueUnknown SnapshotValueKind = iota
	SnapshotValueUnimplemented
	SnapshotValueNull
	SnapshotValueValue
	SnapshotValueError
)

type SnapshotValue struct {
	Kind  SnapshotValueKind
	Value SnapshotPayload
	Error SqlError
}

func CopySnapshotValue(value SnapshotValue) SnapshotValue {
	switch value.Kind {
	case SnapshotValueUnknown:
		return SnapshotValue{Kind: SnapshotValueUnknown}
	case SnapshotValueUnimplemented:
		return SnapshotValue{Kind: SnapshotValueUnimplemented}
	case SnapshotValueNull:
		return SnapshotValue{Kind: SnapshotValueNull}
	case SnapshotValueValue:
		return SnapshotValue{Kind: SnapshotValueValue, Value: CopySnapshotPayload(value.Value)}
	case SnapshotValueError:
		return SnapshotValue{Kind: SnapshotValueError, Error: value.Error}
	}
	panic("unknown enum variant")
}

func SnapshotXidOrder(left int64, right int64) int {
	if left < int64(0) && right >= int64(0) {
		return 1
	}
	if left >= int64(0) && right < int64(0) {
		return langruntime.CheckedSignedNegate(1)
	}
	if left < right {
		return langruntime.CheckedSignedNegate(1)
	}
	if left > right {
		return 1
	}
	return 0
}

func SnapshotCountFits(count int) bool {
	count = langruntime.CheckedIndex(count)
	return count <= 134217724
}

func MakeSnapshotValue(payload SnapshotPayload) SnapshotValue {
	payload = CopySnapshotPayload(payload)
	unresolvedFlavor := 0
	if SnapshotCountFits(len(payload.Xip)) == false {
		return SnapshotUnresolved(unresolvedFlavor)
	}
	if langruntime.CheckedI64Remainder(payload.Xmin, int64(4294967296)) == int64(0) || langruntime.CheckedI64Remainder(payload.Xmax, int64(4294967296)) == int64(0) || SnapshotXidOrder(payload.Xmin, payload.Xmax) > 0 {
		return SnapshotUnresolved(unresolvedFlavor)
	}
	index := 0
	previous := int64(0)
	for index < len(payload.Xip) {
		bits := payload.Xip[index].Bits
		if SnapshotXidOrder(bits, payload.Xmin) < 0 || SnapshotXidOrder(bits, payload.Xmax) > 0 || SnapshotXidOrder(bits, previous) <= 0 {
			return SnapshotUnresolved(unresolvedFlavor)
		}
		previous = bits
		index = langruntime.CheckedAdd(index, 1)
	}
	return SnapshotValue{Kind: SnapshotValueValue, Value: payload}
}

type TidValueKind uint8

const (
	TidValueUnknown TidValueKind = iota
	TidValueUnimplemented
	TidValueNull
	TidValueValue
	TidValueError
)

type TidValue struct {
	Kind  TidValueKind
	Value int64
	Error SqlError
}

func MakeTidValue(units int64) TidValue {
	unresolvedFlavor := 0
	if units < int64(0) || units > int64(281474976710655) {
		return TidUnresolved(unresolvedFlavor)
	}
	return TidValue{Kind: TidValueValue, Value: units}
}

func JsonpathFromCoercedValue(input JsonpathValue) JsonpathValue {
	input = CopyJsonpathValue(input)
	unresolvedFlavor := 0
	if input.Kind == JsonpathValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == JsonpathValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == JsonpathValueStoredText {
		text := langruntime.CheckedString(input.StoredText)
		characters := []rune(text)
		if len(characters) == 0 {
			return JsonpathUnresolved(unresolvedFlavor)
		}
		index := 0
		for index < len(characters) {
			if characters[index] == '\x00' {
				return JsonpathUnresolved(unresolvedFlavor)
			}
			index = langruntime.CheckedAdd(index, 1)
		}
		return JsonpathValue{Kind: JsonpathValueStoredText, StoredText: text}
	}
	if input.Kind == JsonpathValueValue {
		value := CopyJsonpathPayload(input.Value)
		if value.Root == 0 || value.Root >= len(value.Nodes) {
			return JsonpathUnresolved(unresolvedFlavor)
		}
		index := 0
		for index < len(value.Characters) {
			if value.Characters[index] == '\x00' {
				return JsonpathUnresolved(unresolvedFlavor)
			}
			index = langruntime.CheckedAdd(index, 1)
		}
		visited := []int{}
		langruntime.CheckedAdd(len(visited), 1)
		visited = append(visited, langruntime.CheckedIndex(0))
		index = langruntime.CheckedIndex(1)
		for index < len(value.Nodes) {
			if jsonpathPayloadNodeValid(&value, index) == false {
				return JsonpathUnresolved(unresolvedFlavor)
			}
			langruntime.CheckedAdd(len(visited), 1)
			visited = append(visited, langruntime.CheckedIndex(0))
			index = langruntime.CheckedAdd(index, 1)
		}
		pending := []jsonpathBoundaryVisit{}
		langruntime.CheckedAdd(len(pending), 1)
		pending = append(pending, copyjsonpathBoundaryVisit(jsonpathBoundaryVisit{node: value.Root, filters: 0, subscript: false, accessor: false, list: false}))
		depth := 1
		for depth > 0 {
			depth = langruntime.CheckedIndex(langruntime.CheckedSubtract(depth, 1))
			visit := pending[depth]
			if visited[visit.node] != 0 {
				return JsonpathUnresolved(unresolvedFlavor)
			}
			visited[visit.node] = langruntime.CheckedIndex(1)
			node := value.Nodes[visit.node]
			if (node.Kind == JsonpathNodeSubscript) != visit.list {
				return JsonpathUnresolved(unresolvedFlavor)
			}
			if visit.list == false && jsonpathAccessorKind(node.Kind) != visit.accessor {
				return JsonpathUnresolved(unresolvedFlavor)
			}
			if node.Kind == JsonpathNodeCurrent && visit.filters == 0 {
				return JsonpathUnresolved(unresolvedFlavor)
			}
			if node.Kind == JsonpathNodeLast && visit.subscript == false {
				return JsonpathUnresolved(unresolvedFlavor)
			}
			child := 0
			for child < 3 {
				next := node.Next
				filters := visit.filters
				subscript := visit.subscript
				accessor := true
				list := node.Kind == JsonpathNodeSubscript
				if child == 1 {
					next = langruntime.CheckedIndex(node.Left)
					accessor = false
					list = node.Kind == JsonpathNodeIndex
					if node.Kind == JsonpathNodeFilter {
						filters = langruntime.CheckedAdd(filters, 1)
					}
					if node.Kind == JsonpathNodeIndex || node.Kind == JsonpathNodeSubscript {
						subscript = true
					}
				}
				if child == 2 {
					next = langruntime.CheckedIndex(node.Right)
					accessor = false
					list = false
					if node.Kind == JsonpathNodeSubscript {
						subscript = true
					}
				}
				if next > 0 {
					task := jsonpathBoundaryVisit{node: next, filters: filters, subscript: subscript, accessor: accessor, list: list}
					if depth < len(pending) {
						pending[depth] = copyjsonpathBoundaryVisit(task)
					} else {
						langruntime.CheckedAdd(len(pending), 1)
						pending = append(pending, copyjsonpathBoundaryVisit(task))
					}
					depth = langruntime.CheckedAdd(depth, 1)
				}
				child = langruntime.CheckedAdd(child, 1)
			}
		}
		return JsonpathValue{Kind: JsonpathValueValue, Value: value}
	}
	return input
}

type TsvectorPosition struct {
	Position int
	Weight   int
}

func CopyTsvectorPosition(value TsvectorPosition) TsvectorPosition {
	return TsvectorPosition{Position: langruntime.CheckedI32(value.Position), Weight: langruntime.CheckedI32(value.Weight)}
}

type TsvectorLexeme struct {
	Text      string
	Positions []TsvectorPosition
}

func CopyTsvectorLexeme(value TsvectorLexeme) TsvectorLexeme {
	return TsvectorLexeme{Text: langruntime.CheckedString(value.Text), Positions: langruntime.CheckedStructs(value.Positions, CopyTsvectorPosition)}
}

type TsvectorPayload struct {
	Lexemes     []TsvectorLexeme
	NativeBytes int
}

func CopyTsvectorPayload(value TsvectorPayload) TsvectorPayload {
	return TsvectorPayload{Lexemes: langruntime.CheckedStructs(value.Lexemes, CopyTsvectorLexeme), NativeBytes: langruntime.CheckedI32(value.NativeBytes)}
}

type TsvectorValueKind uint8

const (
	TsvectorValueUnknown TsvectorValueKind = iota
	TsvectorValueUnimplemented
	TsvectorValueNull
	TsvectorValueValue
	TsvectorValueError
)

type TsvectorValue struct {
	Kind  TsvectorValueKind
	Value TsvectorPayload
	Error SqlError
}

func CopyTsvectorValue(value TsvectorValue) TsvectorValue {
	switch value.Kind {
	case TsvectorValueUnknown:
		return TsvectorValue{Kind: TsvectorValueUnknown}
	case TsvectorValueUnimplemented:
		return TsvectorValue{Kind: TsvectorValueUnimplemented}
	case TsvectorValueNull:
		return TsvectorValue{Kind: TsvectorValueNull}
	case TsvectorValueValue:
		return TsvectorValue{Kind: TsvectorValueValue, Value: CopyTsvectorPayload(value.Value)}
	case TsvectorValueError:
		return TsvectorValue{Kind: TsvectorValueError, Error: value.Error}
	}
	panic("unknown enum variant")
}

func TsvectorLexemeBytes(input string) int {
	input = langruntime.CheckedString(input)
	chars := []rune(input)
	bytes := 0
	index := 0
	for index < len(chars) {
		point := int(langruntime.CheckedChar(chars[index]))
		width := 1
		if point == 0 {
			return langruntime.CheckedSignedNegate(1)
		}
		if point >= 65536 {
			width = langruntime.CheckedI32(4)
		} else if point >= 2048 {
			width = langruntime.CheckedI32(3)
		} else if point >= 128 {
			width = langruntime.CheckedI32(2)
		}
		if bytes > langruntime.CheckedSignedSubtract(2147483647, width) {
			return langruntime.CheckedSignedNegate(1)
		}
		bytes = langruntime.CheckedI32(langruntime.CheckedSignedAdd(bytes, width))
		index = langruntime.CheckedAdd(index, 1)
	}
	return bytes
}

func TsvectorLexemeOrder(left string, right string) int {
	left = langruntime.CheckedString(left)
	right = langruntime.CheckedString(right)
	a := []rune(left)
	b := []rune(right)
	index := 0
	for index < len(a) && index < len(b) {
		if (int(langruntime.CheckedChar(a[index]))) < (int(langruntime.CheckedChar(b[index]))) {
			return langruntime.CheckedSignedNegate(1)
		}
		if (int(langruntime.CheckedChar(a[index]))) > (int(langruntime.CheckedChar(b[index]))) {
			return 1
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	if len(a) < len(b) {
		return langruntime.CheckedSignedNegate(1)
	}
	if len(a) > len(b) {
		return 1
	}
	return 0
}

func TsvectorCanonicalBytes(input *TsvectorPayload) int {
	input = langruntime.CheckedBorrowed(input, CopyTsvectorPayload)
	if len(input.Lexemes) > 1048575 {
		return langruntime.CheckedSignedNegate(1)
	}
	bytes := 0
	index := 0
	for index < len(input.Lexemes) {
		width := TsvectorLexemeBytes(input.Lexemes[index].Text)
		if width < 0 || width > 2047 {
			return langruntime.CheckedSignedNegate(1)
		}
		bytes = langruntime.CheckedI32(langruntime.CheckedSignedAdd(bytes, width))
		count := len(input.Lexemes[index].Positions)
		if count > 256 {
			return langruntime.CheckedSignedNegate(1)
		}
		if count > 0 {
			if langruntime.CheckedSignedRemainder(bytes, 2) != 0 {
				bytes = langruntime.CheckedI32(langruntime.CheckedSignedAdd(bytes, 1))
			}
			bytes = langruntime.CheckedI32(langruntime.CheckedSignedAdd(langruntime.CheckedSignedAdd(bytes, 2), langruntime.CheckedSignedMultiply((int(int32(count))), 2)))
		}
		if bytes > 1048575 {
			return langruntime.CheckedSignedNegate(1)
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return langruntime.CheckedSignedAdd(langruntime.CheckedSignedAdd(8, langruntime.CheckedSignedMultiply((int(int32(len(input.Lexemes)))), 4)), bytes)
}

func MakeTsvectorValue(input TsvectorPayload) TsvectorValue {
	input = CopyTsvectorPayload(input)
	unresolvedFlavor := 0
	if input.NativeBytes > 1073741823 {
		return TsvectorUnresolved(unresolvedFlavor)
	}
	if TsvectorCanonicalBytes(&input) < 0 {
		return TsvectorUnresolved(unresolvedFlavor)
	}
	if input.NativeBytes != langruntime.CheckedSignedNegate(1) && input.NativeBytes < langruntime.CheckedSignedAdd(8, langruntime.CheckedSignedMultiply((int(int32(len(input.Lexemes)))), 4)) {
		return TsvectorUnresolved(unresolvedFlavor)
	}
	index := 0
	for index < len(input.Lexemes) {
		text := input.Lexemes[index].Text
		if text == "" {
			return TsvectorUnresolved(unresolvedFlavor)
		}
		if index > 0 && TsvectorLexemeOrder(input.Lexemes[langruntime.CheckedSubtract(index, 1)].Text, text) > 0 {
			return TsvectorUnresolved(unresolvedFlavor)
		}
		position := 0
		previous := langruntime.CheckedSignedNegate(1)
		for position < len(input.Lexemes[index].Positions) {
			value := input.Lexemes[index].Positions[position]
			if value.Position < 0 || value.Position < previous || value.Position > 16383 || value.Weight < 0 || value.Weight > 3 {
				return TsvectorUnresolved(unresolvedFlavor)
			}
			previous = langruntime.CheckedI32(value.Position)
			position = langruntime.CheckedAdd(position, 1)
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return TsvectorValue{Kind: TsvectorValueValue, Value: input}
}

type TsqueryNode struct {
	Kind     int
	Text     string
	Weight   int
	Prefix   bool
	Distance int
	Left     int
	Right    int
}

func CopyTsqueryNode(value TsqueryNode) TsqueryNode {
	return TsqueryNode{Kind: langruntime.CheckedI32(value.Kind), Text: langruntime.CheckedString(value.Text), Weight: langruntime.CheckedI32(value.Weight), Prefix: value.Prefix, Distance: langruntime.CheckedI32(value.Distance), Left: langruntime.CheckedIndex(value.Left), Right: langruntime.CheckedIndex(value.Right)}
}

type TsqueryPayload struct {
	Nodes       []TsqueryNode
	Root        int
	NativeBytes int
}

func CopyTsqueryPayload(value TsqueryPayload) TsqueryPayload {
	return TsqueryPayload{Nodes: langruntime.CheckedStructs(value.Nodes, CopyTsqueryNode), Root: langruntime.CheckedIndex(value.Root), NativeBytes: langruntime.CheckedI32(value.NativeBytes)}
}

type TsqueryValueKind uint8

const (
	TsqueryValueUnknown TsqueryValueKind = iota
	TsqueryValueUnimplemented
	TsqueryValueNull
	TsqueryValueValue
	TsqueryValueError
)

type TsqueryValue struct {
	Kind  TsqueryValueKind
	Value TsqueryPayload
	Error SqlError
}

func CopyTsqueryValue(value TsqueryValue) TsqueryValue {
	switch value.Kind {
	case TsqueryValueUnknown:
		return TsqueryValue{Kind: TsqueryValueUnknown}
	case TsqueryValueUnimplemented:
		return TsqueryValue{Kind: TsqueryValueUnimplemented}
	case TsqueryValueNull:
		return TsqueryValue{Kind: TsqueryValueNull}
	case TsqueryValueValue:
		return TsqueryValue{Kind: TsqueryValueValue, Value: CopyTsqueryPayload(value.Value)}
	case TsqueryValueError:
		return TsqueryValue{Kind: TsqueryValueError, Error: value.Error}
	}
	panic("unknown enum variant")
}

func MakeTsqueryValue(input TsqueryPayload) TsqueryValue {
	input = CopyTsqueryPayload(input)
	unresolvedFlavor := 0
	if len(input.Nodes) > 89478484 {
		return TsqueryUnresolved(unresolvedFlavor)
	}
	if input.NativeBytes < langruntime.CheckedSignedNegate(1) || input.NativeBytes > 1073741823 {
		return TsqueryUnresolved(unresolvedFlavor)
	}
	count := int(int32(len(input.Nodes)))
	if input.NativeBytes != langruntime.CheckedSignedNegate(1) && (int64(langruntime.CheckedI32(input.NativeBytes))) < langruntime.CheckedI64Add(int64(8), langruntime.CheckedI64Multiply((int64(langruntime.CheckedI32(count))), int64(12))) {
		return TsqueryUnresolved(unresolvedFlavor)
	}
	if len(input.Nodes) == 0 {
		if input.Root != 0 {
			return TsqueryUnresolved(unresolvedFlavor)
		}
		return TsqueryValue{Kind: TsqueryValueValue, Value: input}
	}
	if input.Root != langruntime.CheckedSubtract(len(input.Nodes), 1) {
		return TsqueryUnresolved(unresolvedFlavor)
	}
	stack := []int{}
	depth := 0
	index := 0
	for index < len(input.Nodes) {
		node := input.Nodes[index]
		if node.Kind < 0 || node.Kind > 4 {
			return TsqueryUnresolved(unresolvedFlavor)
		}
		if node.Kind == 0 {
			width := TsvectorLexemeBytes(node.Text)
			if width < 0 || width > 2047 {
				return TsqueryUnresolved(unresolvedFlavor)
			}
			if node.Weight < 0 || node.Weight > 15 || node.Distance != 0 || node.Left != 0 || node.Right != 0 {
				return TsqueryUnresolved(unresolvedFlavor)
			}
		} else {
			if node.Text != "" || node.Weight != 0 || node.Prefix {
				return TsqueryUnresolved(unresolvedFlavor)
			}
			if node.Kind != 4 && node.Distance != 0 {
				return TsqueryUnresolved(unresolvedFlavor)
			}
			if node.Kind == 4 && (node.Distance < langruntime.CheckedSignedNegate(32768) || node.Distance > 32767) {
				return TsqueryUnresolved(unresolvedFlavor)
			}
			if node.Kind == 1 {
				if depth < 1 || node.Left != stack[langruntime.CheckedSubtract(depth, 1)] || node.Right != 0 {
					return TsqueryUnresolved(unresolvedFlavor)
				}
				depth = langruntime.CheckedIndex(langruntime.CheckedSubtract(depth, 1))
			} else {
				if depth < 2 || node.Left != stack[langruntime.CheckedSubtract(depth, 2)] || node.Right != stack[langruntime.CheckedSubtract(depth, 1)] {
					return TsqueryUnresolved(unresolvedFlavor)
				}
				depth = langruntime.CheckedIndex(langruntime.CheckedSubtract(depth, 2))
			}
		}
		if depth < len(stack) {
			stack[depth] = langruntime.CheckedIndex(index)
		} else {
			langruntime.CheckedAdd(len(stack), 1)
			stack = append(stack, langruntime.CheckedIndex(index))
		}
		depth = langruntime.CheckedAdd(depth, 1)
		index = langruntime.CheckedAdd(index, 1)
	}
	if depth != 1 {
		return TsqueryUnresolved(unresolvedFlavor)
	}
	return TsqueryValue{Kind: TsqueryValueValue, Value: input}
}

func AclitemUnresolved(flavor int) AclitemValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return AclitemValue{Kind: AclitemValueUnknown}
	}
	return AclitemValue{Kind: AclitemValueUnimplemented}
}

func ArrayUnresolved(flavor int) ArrayValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return ArrayValue{Kind: ArrayValueUnknown}
	}
	return ArrayValue{Kind: ArrayValueUnimplemented}
}

func BitUnresolved(flavor int) BitValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return BitValue{Kind: BitValueUnknown}
	}
	return BitValue{Kind: BitValueUnimplemented}
}

func BoolUnresolved(flavor int) BoolValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return BoolValue{Kind: BoolValueUnknown}
	}
	return BoolValue{Kind: BoolValueUnimplemented}
}

func ByteaUnresolved(flavor int) ByteaValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return ByteaValue{Kind: ByteaValueUnknown}
	}
	return ByteaValue{Kind: ByteaValueUnimplemented}
}

func CidUnresolved(flavor int) CidValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return CidValue{Kind: CidValueUnknown}
	}
	return CidValue{Kind: CidValueUnimplemented}
}

func CompositeUnresolved(flavor int) CompositeValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return CompositeValue{Kind: CompositeValueUnknown}
	}
	return CompositeValue{Kind: CompositeValueUnimplemented}
}

func EnumUnresolved(flavor int) EnumValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return EnumValue{Kind: EnumValueUnknown}
	}
	return EnumValue{Kind: EnumValueUnimplemented}
}

func Int2Unresolved(flavor int) Int2Value {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return Int2Value{Kind: Int2ValueUnknown}
	}
	return Int2Value{Kind: Int2ValueUnimplemented}
}

func Int8Unresolved(flavor int) Int8Value {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return Int8Value{Kind: Int8ValueUnknown}
	}
	return Int8Value{Kind: Int8ValueUnimplemented}
}

func InternalCharUnresolved(flavor int) InternalCharValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return InternalCharValue{Kind: InternalCharValueUnknown}
	}
	return InternalCharValue{Kind: InternalCharValueUnimplemented}
}

func JsonbUnresolved(flavor int) JsonbValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return JsonbValue{Kind: JsonbValueUnknown}
	}
	return JsonbValue{Kind: JsonbValueUnimplemented}
}

func JsonpathUnresolved(flavor int) JsonpathValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return JsonpathValue{Kind: JsonpathValueUnknown}
	}
	return JsonpathValue{Kind: JsonpathValueUnimplemented}
}

func JsonUnresolved(flavor int) JsonValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return JsonValue{Kind: JsonValueUnknown}
	}
	return JsonValue{Kind: JsonValueUnimplemented}
}

func MultirangeUnresolved(flavor int) MultirangeValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return MultirangeValue{Kind: MultirangeValueUnknown}
	}
	return MultirangeValue{Kind: MultirangeValueUnimplemented}
}

func NumericUnresolved(flavor int) NumericValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return NumericValue{Kind: NumericValueUnknown}
	}
	return NumericValue{Kind: NumericValueUnimplemented}
}

func OidUnresolved(flavor int) OidValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return OidValue{Kind: OidValueUnknown}
	}
	return OidValue{Kind: OidValueUnimplemented}
}

func PathUnresolved(flavor int) PathValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return PathValue{Kind: PathValueUnknown}
	}
	return PathValue{Kind: PathValueUnimplemented}
}

func PolygonUnresolved(flavor int) PolygonValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return PolygonValue{Kind: PolygonValueUnknown}
	}
	return PolygonValue{Kind: PolygonValueUnimplemented}
}

func RangeUnresolved(flavor int) RangeValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return RangeValue{Kind: RangeValueUnknown}
	}
	return RangeValue{Kind: RangeValueUnimplemented}
}

func SnapshotUnresolved(flavor int) SnapshotValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return SnapshotValue{Kind: SnapshotValueUnknown}
	}
	return SnapshotValue{Kind: SnapshotValueUnimplemented}
}

func TextUnresolved(flavor int) TextValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return TextValue{Kind: TextValueUnknown}
	}
	return TextValue{Kind: TextValueUnimplemented}
}

func TidUnresolved(flavor int) TidValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return TidValue{Kind: TidValueUnknown}
	}
	return TidValue{Kind: TidValueUnimplemented}
}

func TimestamptzUnresolved(flavor int) TimestamptzValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return TimestamptzValue{Kind: TimestamptzValueUnknown}
	}
	return TimestamptzValue{Kind: TimestamptzValueUnimplemented}
}

func TimetzUnresolved(flavor int) TimetzValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return TimetzValue{Kind: TimetzValueUnknown}
	}
	return TimetzValue{Kind: TimetzValueUnimplemented}
}

func TimeUnresolved(flavor int) TimeValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return TimeValue{Kind: TimeValueUnknown}
	}
	return TimeValue{Kind: TimeValueUnimplemented}
}

func TsqueryUnresolved(flavor int) TsqueryValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return TsqueryValue{Kind: TsqueryValueUnknown}
	}
	return TsqueryValue{Kind: TsqueryValueUnimplemented}
}

func TsvectorUnresolved(flavor int) TsvectorValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return TsvectorValue{Kind: TsvectorValueUnknown}
	}
	return TsvectorValue{Kind: TsvectorValueUnimplemented}
}

func XidUnresolved(flavor int) XidValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return XidValue{Kind: XidValueUnknown}
	}
	return XidValue{Kind: XidValueUnimplemented}
}

func XmlUnresolved(flavor int) XmlValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return XmlValue{Kind: XmlValueUnknown}
	}
	return XmlValue{Kind: XmlValueUnimplemented}
}

func ArrayElementUnresolved(flavor int) ArrayElement {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return ArrayElement{Kind: ArrayElementUnknown}
	}
	return ArrayElement{Kind: ArrayElementUnimplemented}
}

func CheckUnresolved(flavor int) CheckOutcome {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return CheckOutcome{Kind: CheckOutcomeUnknown}
	}
	return CheckOutcome{Kind: CheckOutcomeUnimplemented}
}

func ResolutionContext(flavor int) int {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 2 {
		return 2
	}
	return 1
}

type NumericLayout struct {
	Valid   bool
	Special int
	Sign    int
	Weight  int
	First   int
	End     int
}

func invalidNumericParts() NumericLayout {
	return NumericLayout{Valid: false, Special: 1, Sign: 0, Weight: 0, First: 0, End: 0}
}

func NumericSpace(value rune) bool {
	value = langruntime.CheckedChar(value)
	return value == ' ' || value == '\t' || value == '\n' || value == '\r' || value == '\v' || value == '\f'
}

func numericDigit(value rune) int {
	value = langruntime.CheckedChar(value)
	if value == '0' {
		return 0
	}
	if value == '1' {
		return 1
	}
	if value == '2' {
		return 2
	}
	if value == '3' {
		return 3
	}
	if value == '4' {
		return 4
	}
	if value == '5' {
		return 5
	}
	if value == '6' {
		return 6
	}
	if value == '7' {
		return 7
	}
	if value == '8' {
		return 8
	}
	if value == '9' {
		return 9
	}
	return langruntime.CheckedSignedNegate(1)
}

func NumericParts(value string) NumericLayout {
	value = langruntime.CheckedString(value)
	chars := []rune(value)
	if len(chars) > 1000000 {
		return invalidNumericParts()
	}
	begin := 0
	end := len(chars)
	for begin < end && NumericSpace(chars[begin]) {
		begin = langruntime.CheckedAdd(begin, 1)
	}
	for end > begin && NumericSpace(chars[langruntime.CheckedSubtract(end, 1)]) {
		end = langruntime.CheckedIndex(langruntime.CheckedSubtract(end, 1))
	}
	if begin == end {
		return invalidNumericParts()
	}
	index := begin
	sign := 1
	if chars[index] == '-' {
		sign = langruntime.CheckedI32(langruntime.CheckedSignedNegate(1))
		index = langruntime.CheckedAdd(index, 1)
	} else if chars[index] == '+' {
		index = langruntime.CheckedAdd(index, 1)
	}
	if index == end {
		return invalidNumericParts()
	}
	if langruntime.CheckedSubtract(end, begin) == 3 && langruntime.AsciiLowercase(chars[begin]) == 'n' && langruntime.AsciiLowercase(chars[langruntime.CheckedAdd(begin, 1)]) == 'a' && langruntime.AsciiLowercase(chars[langruntime.CheckedAdd(begin, 2)]) == 'n' {
		return NumericLayout{Valid: true, Special: 3, Sign: 0, Weight: 0, First: 0, End: 0}
	}
	if (langruntime.CheckedSubtract(end, index) == 3 || langruntime.CheckedSubtract(end, index) == 8) && langruntime.AsciiLowercase(chars[index]) == 'i' && langruntime.AsciiLowercase(chars[langruntime.CheckedAdd(index, 1)]) == 'n' && langruntime.AsciiLowercase(chars[langruntime.CheckedAdd(index, 2)]) == 'f' {
		if langruntime.CheckedSubtract(end, index) == 8 && (langruntime.AsciiLowercase(chars[langruntime.CheckedAdd(index, 3)]) != 'i' || langruntime.AsciiLowercase(chars[langruntime.CheckedAdd(index, 4)]) != 'n' || langruntime.AsciiLowercase(chars[langruntime.CheckedAdd(index, 5)]) != 'i' || langruntime.AsciiLowercase(chars[langruntime.CheckedAdd(index, 6)]) != 't' || langruntime.AsciiLowercase(chars[langruntime.CheckedAdd(index, 7)]) != 'y') {
			return invalidNumericParts()
		}
		special := 2
		if sign < 0 {
			special = langruntime.CheckedI32(0)
		}
		return NumericLayout{Valid: true, Special: special, Sign: 0, Weight: 0, First: 0, End: 0}
	}
	point := false
	digits := 0
	before := 0
	fractional := 0
	first := end
	last := 0
	leading := 0
	for index < end {
		digit := numericDigit(chars[index])
		if digit >= 0 {
			if first == end && digit == 0 {
				leading = langruntime.CheckedI32(langruntime.CheckedSignedAdd(leading, 1))
			}
			if digit != 0 {
				if first == end {
					first = langruntime.CheckedIndex(index)
				}
				last = langruntime.CheckedIndex(langruntime.CheckedAdd(index, 1))
			}
			digits = langruntime.CheckedI32(langruntime.CheckedSignedAdd(digits, 1))
			if point {
				fractional = langruntime.CheckedI32(langruntime.CheckedSignedAdd(fractional, 1))
			} else {
				before = langruntime.CheckedI32(langruntime.CheckedSignedAdd(before, 1))
			}
			index = langruntime.CheckedAdd(index, 1)
		} else if chars[index] == '.' {
			if point {
				return invalidNumericParts()
			}
			point = true
			index = langruntime.CheckedAdd(index, 1)
			if index < end && chars[index] == '_' {
				return invalidNumericParts()
			}
		} else if chars[index] == '_' {
			if index == begin || numericDigit(chars[langruntime.CheckedSubtract(index, 1)]) < 0 || langruntime.CheckedAdd(index, 1) == end || numericDigit(chars[langruntime.CheckedAdd(index, 1)]) < 0 {
				return invalidNumericParts()
			}
			index = langruntime.CheckedAdd(index, 1)
		} else {
			break
		}
	}
	if digits == 0 {
		return invalidNumericParts()
	}
	exponent := 0
	if index < end && (chars[index] == 'e' || chars[index] == 'E') {
		index = langruntime.CheckedAdd(index, 1)
		negative := false
		if index < end && chars[index] == '-' {
			negative = true
			index = langruntime.CheckedAdd(index, 1)
		} else if index < end && chars[index] == '+' {
			index = langruntime.CheckedAdd(index, 1)
		}
		start := index
		if index == end || numericDigit(chars[index]) < 0 {
			return invalidNumericParts()
		}
		for index < end {
			digit := numericDigit(chars[index])
			if digit >= 0 {
				if exponent > 107374182 || (exponent == 107374182 && digit > 3) {
					return invalidNumericParts()
				}
				exponent = langruntime.CheckedI32(langruntime.CheckedSignedAdd(langruntime.CheckedSignedMultiply(exponent, 10), digit))
				index = langruntime.CheckedAdd(index, 1)
			} else if chars[index] == '_' {
				if index == start || numericDigit(chars[langruntime.CheckedSubtract(index, 1)]) < 0 || langruntime.CheckedAdd(index, 1) == end || numericDigit(chars[langruntime.CheckedAdd(index, 1)]) < 0 {
					return invalidNumericParts()
				}
				index = langruntime.CheckedAdd(index, 1)
			} else {
				break
			}
		}
		if negative {
			exponent = langruntime.CheckedI32(langruntime.CheckedSignedSubtract(0, exponent))
		}
	}
	if index != end || langruntime.CheckedSignedSubtract(fractional, exponent) > 16383 {
		return invalidNumericParts()
	}
	weight := langruntime.CheckedSignedAdd(langruntime.CheckedSignedSubtract(langruntime.CheckedSignedSubtract(before, leading), 1), exponent)
	if first == end {
		return NumericLayout{Valid: true, Special: 1, Sign: 0, Weight: 0, First: 0, End: 0}
	}
	if weight > 131071 || weight < langruntime.CheckedSignedNegate(131072) {
		return invalidNumericParts()
	}
	return NumericLayout{Valid: true, Special: 1, Sign: sign, Weight: weight, First: first, End: last}
}

const NumericSignPinf = 2

const NumericSignNinf = 4

const NumericSignNan = 3

type NumericVar struct {
	Sign   int
	Weight int
	Dscale int
	Digits []int
}

func CopyNumericVar(value NumericVar) NumericVar {
	return NumericVar{Sign: langruntime.CheckedI32(value.Sign), Weight: langruntime.CheckedI32(value.Weight), Dscale: langruntime.CheckedI32(value.Dscale), Digits: langruntime.CheckedIndices(value.Digits)}
}

func NumericVarSpecial(sign int) NumericVar {
	sign = langruntime.CheckedI32(sign)
	digits := []int{}
	return NumericVar{Sign: sign, Weight: 0, Dscale: 0, Digits: digits}
}

func NumericText(value *NumericVar) string {
	value = langruntime.CheckedBorrowed(value, CopyNumericVar)
	if value.Sign == NumericSignNan {
		return "NaN"
	}
	if value.Sign == NumericSignPinf {
		return "Infinity"
	}
	if value.Sign == NumericSignNinf {
		return "-Infinity"
	}
	output := langruntime.NewTextBuffer("")
	if value.Sign < 0 {
		output = append(output, string(langruntime.CheckedChar('-'))...)
	}
	count := int(int32(len(value.Digits)))
	if value.Weight < 0 {
		output = append(output, string(langruntime.CheckedChar('0'))...)
	} else {
		d := 0
		for d <= value.Weight {
			dig := 0
			if d < count {
				dig = langruntime.CheckedI32(int(int32(value.Digits[langruntime.IndexFromI32(d, 0)])))
			}
			putit := d > 0
			place := 1000
			for place > 1 {
				d1 := langruntime.CheckedSignedDivide(dig, place)
				dig = langruntime.CheckedI32(langruntime.CheckedSignedSubtract(dig, langruntime.CheckedSignedMultiply(d1, place)))
				if d1 > 0 {
					putit = true
				}
				if putit {
					output = append(output, string(langruntime.CheckedChar(langruntime.CharacterFromI32((langruntime.CheckedSignedAdd(d1, 48)), '0')))...)
				}
				place = langruntime.CheckedI32(langruntime.CheckedSignedDivide(place, 10))
			}
			output = append(output, string(langruntime.CheckedChar(langruntime.CharacterFromI32((langruntime.CheckedSignedAdd(dig, 48)), '0')))...)
			d = langruntime.CheckedI32(langruntime.CheckedSignedAdd(d, 1))
		}
	}
	if value.Dscale > 0 {
		output = append(output, string(langruntime.CheckedChar('.'))...)
		written := 0
		d := langruntime.CheckedSignedAdd(value.Weight, 1)
		for written < value.Dscale {
			dig := 0
			if d >= 0 && d < count {
				dig = langruntime.CheckedI32(int(int32(value.Digits[langruntime.IndexFromI32(d, 0)])))
			}
			place := 1000
			for place > 0 && written < value.Dscale {
				d1 := langruntime.CheckedSignedDivide(dig, place)
				dig = langruntime.CheckedI32(langruntime.CheckedSignedSubtract(dig, langruntime.CheckedSignedMultiply(d1, place)))
				output = append(output, string(langruntime.CheckedChar(langruntime.CharacterFromI32((langruntime.CheckedSignedAdd(d1, 48)), '0')))...)
				written = langruntime.CheckedI32(langruntime.CheckedSignedAdd(written, 1))
				place = langruntime.CheckedI32(langruntime.CheckedSignedDivide(place, 10))
			}
			d = langruntime.CheckedI32(langruntime.CheckedSignedAdd(d, 1))
		}
	}
	return string(output)
}

func NetworkAddressWord(address NetworkAddress, index int) int {
	index = langruntime.CheckedIndex(index)
	if index == 0 {
		return address.Word0
	}
	if index == 1 {
		return address.Word1
	}
	if index == 2 {
		return address.Word2
	}
	if index == 3 {
		return address.Word3
	}
	if index == 4 {
		return address.Word4
	}
	if index == 5 {
		return address.Word5
	}
	if index == 6 {
		return address.Word6
	}
	return address.Word7
}

func NetworkCidrHostBitsZero(address NetworkAddress) bool {
	remaining := address.Prefix
	wordIndex := 0
	wordCount := 8
	if address.Family == 4 {
		wordCount = langruntime.CheckedIndex(2)
	} else if address.Family != 6 {
		return false
	}
	if remaining < 0 || remaining > langruntime.CheckedSignedMultiply((int(int32(wordCount))), 16) {
		return false
	}
	for wordIndex < wordCount {
		bits := remaining
		if bits > 16 {
			bits = langruntime.CheckedI32(16)
		}
		remaining = langruntime.CheckedI32(langruntime.CheckedSignedSubtract(remaining, bits))
		divisor := 1
		padding := langruntime.CheckedSignedSubtract(16, bits)
		for padding > 0 {
			divisor = langruntime.CheckedI32(langruntime.CheckedSignedMultiply(divisor, 2))
			padding = langruntime.CheckedI32(langruntime.CheckedSignedSubtract(padding, 1))
		}
		if langruntime.CheckedSignedRemainder(NetworkAddressWord(address, wordIndex), divisor) != 0 {
			return false
		}
		wordIndex = langruntime.CheckedAdd(wordIndex, 1)
	}
	return true
}

type jsonSyntaxSource struct {
	characters []rune
}

type jsonSyntaxToken struct {
	kind int
	end  int
}

type jsonSyntaxFrame struct {
	state int
}

func copyjsonSyntaxFrame(value jsonSyntaxFrame) jsonSyntaxFrame {
	return jsonSyntaxFrame{state: langruntime.CheckedI32(value.state)}
}

type JsonSyntaxLayout struct {
	Valid    bool
	Kind     int
	MaxDepth int
}

const jsonSyntaxInvalid = 12

const jsonSyntaxEnd = 0

const jsonSyntaxString = 1

const jsonSyntaxNumber = 2

const jsonSyntaxTrue = 3

const jsonSyntaxFalse = 4

const jsonSyntaxNull = 5

const jsonSyntaxObjectStart = 6

const jsonSyntaxObjectEnd = 7

const jsonSyntaxArrayStart = 8

const jsonSyntaxArrayEnd = 9

const jsonSyntaxColon = 10

const jsonSyntaxComma = 11

const jsonSyntaxRootValue = 0

const jsonSyntaxRootEnd = 1

const jsonSyntaxArrayFirst = 2

const jsonSyntaxArrayNext = 3

const jsonSyntaxArrayValue = 4

const jsonSyntaxObjectFirst = 5

const jsonSyntaxObjectColon = 6

const jsonSyntaxObjectValue = 7

const jsonSyntaxObjectNext = 8

const jsonSyntaxObjectKey = 9

func jsonSyntaxSpace(character rune) bool {
	character = langruntime.CheckedChar(character)
	return character == ' ' || character == '\t' || character == '\n' || character == '\r'
}

func jsonSyntaxDigit(character rune) bool {
	character = langruntime.CheckedChar(character)
	code := int(langruntime.CheckedChar(character))
	return code >= 48 && code <= 57
}

func jsonSyntaxAlphanumeric(character rune) bool {
	character = langruntime.CheckedChar(character)
	code := int(langruntime.CheckedChar(character))
	return jsonSyntaxDigit(character) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code >= 128 || character == '_'
}

func jsonSyntaxHex(character rune) bool {
	character = langruntime.CheckedChar(character)
	code := int(langruntime.CheckedChar(character))
	return (code >= 48 && code <= 57) || (code >= 65 && code <= 70) || (code >= 97 && code <= 102)
}

func jsonSyntaxBadToken(end int) jsonSyntaxToken {
	end = langruntime.CheckedIndex(end)
	return jsonSyntaxToken{kind: jsonSyntaxInvalid, end: end}
}

func jsonSyntaxReadString(source *jsonSyntaxSource, begin int) jsonSyntaxToken {
	begin = langruntime.CheckedIndex(begin)
	position := langruntime.CheckedAdd(begin, 1)
	for position < len(source.characters) {
		character := source.characters[position]
		position = langruntime.CheckedAdd(position, 1)
		if character == '"' {
			return jsonSyntaxToken{kind: jsonSyntaxString, end: position}
		}
		code := int(langruntime.CheckedChar(character))
		if code < 32 {
			return jsonSyntaxBadToken(position)
		}
		if character == '\\' {
			if position >= len(source.characters) {
				return jsonSyntaxBadToken(position)
			}
			escape := source.characters[position]
			position = langruntime.CheckedAdd(position, 1)
			if escape == 'u' {
				digit := 0
				for digit < 4 {
					if position >= len(source.characters) || jsonSyntaxHex(source.characters[position]) == false {
						return jsonSyntaxBadToken(position)
					}
					position = langruntime.CheckedAdd(position, 1)
					digit = langruntime.CheckedAdd(digit, 1)
				}
			} else if escape != '"' && escape != '\\' && escape != '/' && escape != 'b' && escape != 'f' && escape != 'n' && escape != 'r' && escape != 't' {
				return jsonSyntaxBadToken(position)
			}
		}
	}
	return jsonSyntaxBadToken(position)
}

func jsonSyntaxReadNumber(source *jsonSyntaxSource, begin int) jsonSyntaxToken {
	begin = langruntime.CheckedIndex(begin)
	position := begin
	if source.characters[position] == '-' {
		position = langruntime.CheckedAdd(position, 1)
	}
	if position >= len(source.characters) || jsonSyntaxDigit(source.characters[position]) == false {
		return jsonSyntaxBadToken(position)
	}
	if source.characters[position] == '0' {
		position = langruntime.CheckedAdd(position, 1)
	} else {
		for position < len(source.characters) && jsonSyntaxDigit(source.characters[position]) {
			position = langruntime.CheckedAdd(position, 1)
		}
	}
	if position < len(source.characters) && source.characters[position] == '.' {
		position = langruntime.CheckedAdd(position, 1)
		first := position
		for position < len(source.characters) && jsonSyntaxDigit(source.characters[position]) {
			position = langruntime.CheckedAdd(position, 1)
		}
		if position == first {
			return jsonSyntaxBadToken(position)
		}
	}
	if position < len(source.characters) && (source.characters[position] == 'e' || source.characters[position] == 'E') {
		position = langruntime.CheckedAdd(position, 1)
		if position < len(source.characters) && (source.characters[position] == '+' || source.characters[position] == '-') {
			position = langruntime.CheckedAdd(position, 1)
		}
		first := position
		for position < len(source.characters) && jsonSyntaxDigit(source.characters[position]) {
			position = langruntime.CheckedAdd(position, 1)
		}
		if position == first {
			return jsonSyntaxBadToken(position)
		}
	}
	if position < len(source.characters) && jsonSyntaxAlphanumeric(source.characters[position]) {
		return jsonSyntaxBadToken(position)
	}
	return jsonSyntaxToken{kind: jsonSyntaxNumber, end: position}
}

func jsonSyntaxKeyword(source *jsonSyntaxSource, begin int, word string, kind int) jsonSyntaxToken {
	begin = langruntime.CheckedIndex(begin)
	word = langruntime.CheckedString(word)
	kind = langruntime.CheckedI32(kind)
	expected := []rune(word)
	index := 0
	position := begin
	for index < len(expected) {
		if position >= len(source.characters) || source.characters[position] != expected[index] {
			return jsonSyntaxBadToken(position)
		}
		position = langruntime.CheckedAdd(position, 1)
		index = langruntime.CheckedAdd(index, 1)
	}
	if position < len(source.characters) && jsonSyntaxAlphanumeric(source.characters[position]) {
		return jsonSyntaxBadToken(position)
	}
	return jsonSyntaxToken{kind: kind, end: position}
}

func jsonSyntaxReadToken(source *jsonSyntaxSource, begin int) jsonSyntaxToken {
	begin = langruntime.CheckedIndex(begin)
	position := begin
	for position < len(source.characters) && jsonSyntaxSpace(source.characters[position]) {
		position = langruntime.CheckedAdd(position, 1)
	}
	if position == len(source.characters) {
		return jsonSyntaxToken{kind: jsonSyntaxEnd, end: position}
	}
	character := source.characters[position]
	if character == '"' {
		return jsonSyntaxReadString(source, position)
	}
	if character == '-' || jsonSyntaxDigit(character) {
		return jsonSyntaxReadNumber(source, position)
	}
	if character == 't' {
		return jsonSyntaxKeyword(source, position, "true", jsonSyntaxTrue)
	}
	if character == 'f' {
		return jsonSyntaxKeyword(source, position, "false", jsonSyntaxFalse)
	}
	if character == 'n' {
		return jsonSyntaxKeyword(source, position, "null", jsonSyntaxNull)
	}
	kind := jsonSyntaxInvalid
	if character == '{' {
		kind = langruntime.CheckedI32(jsonSyntaxObjectStart)
	} else if character == '}' {
		kind = langruntime.CheckedI32(jsonSyntaxObjectEnd)
	} else if character == '[' {
		kind = langruntime.CheckedI32(jsonSyntaxArrayStart)
	} else if character == ']' {
		kind = langruntime.CheckedI32(jsonSyntaxArrayEnd)
	} else if character == ':' {
		kind = langruntime.CheckedI32(jsonSyntaxColon)
	} else if character == ',' {
		kind = langruntime.CheckedI32(jsonSyntaxComma)
	}
	return jsonSyntaxToken{kind: kind, end: langruntime.CheckedAdd(position, 1)}
}

func jsonSyntaxRootKind(token int) int {
	token = langruntime.CheckedI32(token)
	if token == jsonSyntaxNull {
		return 0
	}
	if token == jsonSyntaxFalse {
		return 1
	}
	if token == jsonSyntaxTrue {
		return 2
	}
	if token == jsonSyntaxNumber {
		return 3
	}
	if token == jsonSyntaxString {
		return 4
	}
	if token == jsonSyntaxArrayStart {
		return 5
	}
	if token == jsonSyntaxObjectStart {
		return 6
	}
	return langruntime.CheckedSignedNegate(1)
}

func jsonSyntaxInvalidLayout(depth int) JsonSyntaxLayout {
	depth = langruntime.CheckedIndex(depth)
	return JsonSyntaxLayout{Valid: false, Kind: langruntime.CheckedSignedNegate(1), MaxDepth: depth}
}

type jsonSyntaxTransition struct {
	state  int
	action int
}

const jsonSyntaxReject = 7

const jsonSyntaxContinue = 0

const jsonSyntaxFinish = 1

const jsonSyntaxClose = 2

const jsonSyntaxKey = 3

const jsonSyntaxValue = 4

const jsonSyntaxOpenArray = 5

const jsonSyntaxOpenObject = 6

func jsonSyntaxStep(state int, token int) jsonSyntaxTransition {
	state = langruntime.CheckedI32(state)
	token = langruntime.CheckedI32(token)
	next := state
	action := jsonSyntaxReject
	if state == jsonSyntaxRootEnd {
		if token == jsonSyntaxEnd {
			action = langruntime.CheckedI32(jsonSyntaxFinish)
		}
	} else if state == jsonSyntaxArrayNext || state == jsonSyntaxObjectNext {
		close := jsonSyntaxArrayEnd
		continuation := jsonSyntaxArrayValue
		if state == jsonSyntaxObjectNext {
			close = langruntime.CheckedI32(jsonSyntaxObjectEnd)
			continuation = langruntime.CheckedI32(jsonSyntaxObjectKey)
		}
		if token == close {
			action = langruntime.CheckedI32(jsonSyntaxClose)
		} else if token == jsonSyntaxComma {
			next = langruntime.CheckedI32(continuation)
			action = langruntime.CheckedI32(jsonSyntaxContinue)
		}
	} else if state == jsonSyntaxObjectColon {
		if token == jsonSyntaxColon {
			next = langruntime.CheckedI32(jsonSyntaxObjectValue)
			action = langruntime.CheckedI32(jsonSyntaxContinue)
		}
	} else if state == jsonSyntaxObjectFirst || state == jsonSyntaxObjectKey {
		if state == jsonSyntaxObjectFirst && token == jsonSyntaxObjectEnd {
			action = langruntime.CheckedI32(jsonSyntaxClose)
		} else if token == jsonSyntaxString {
			next = langruntime.CheckedI32(jsonSyntaxObjectColon)
			action = langruntime.CheckedI32(jsonSyntaxKey)
		}
	} else if state == jsonSyntaxArrayFirst && token == jsonSyntaxArrayEnd {
		action = langruntime.CheckedI32(jsonSyntaxClose)
	} else if jsonSyntaxRootKind(token) >= 0 {
		action = langruntime.CheckedI32(jsonSyntaxValue)
		if token == jsonSyntaxArrayStart {
			action = langruntime.CheckedI32(jsonSyntaxOpenArray)
		} else if token == jsonSyntaxObjectStart {
			action = langruntime.CheckedI32(jsonSyntaxOpenObject)
		}
		next = langruntime.CheckedI32(jsonSyntaxArrayNext)
		if state == jsonSyntaxRootValue {
			next = langruntime.CheckedI32(jsonSyntaxRootEnd)
		} else if state == jsonSyntaxObjectValue {
			next = langruntime.CheckedI32(jsonSyntaxObjectNext)
		}
	}
	return jsonSyntaxTransition{state: next, action: action}
}

func JsonSyntaxScan(value string) JsonSyntaxLayout {
	value = langruntime.CheckedString(value)
	source := jsonSyntaxSource{characters: []rune(value)}
	frames := []jsonSyntaxFrame{}
	langruntime.CheckedAdd(len(frames), 1)
	frames = append(frames, copyjsonSyntaxFrame(jsonSyntaxFrame{state: jsonSyntaxRootValue}))
	depth := 1
	maximum := 0
	position := 0
	rootKind := langruntime.CheckedSignedNegate(1)
	for depth > 0 {
		token := jsonSyntaxReadToken(&source, position)
		if token.kind == jsonSyntaxInvalid {
			return jsonSyntaxInvalidLayout(maximum)
		}
		frame := langruntime.CheckedSubtract(depth, 1)
		state := frames[frame].state
		transition := jsonSyntaxStep(state, token.kind)
		if transition.action == jsonSyntaxReject {
			return jsonSyntaxInvalidLayout(maximum)
		}
		if transition.action == jsonSyntaxFinish {
			return JsonSyntaxLayout{Valid: true, Kind: rootKind, MaxDepth: maximum}
		}
		if transition.action == jsonSyntaxClose {
			depth = langruntime.CheckedIndex(langruntime.CheckedSubtract(depth, 1))
		} else {
			frames[frame] = copyjsonSyntaxFrame(jsonSyntaxFrame{state: transition.state})
			if state == jsonSyntaxRootValue {
				rootKind = langruntime.CheckedI32(jsonSyntaxRootKind(token.kind))
			}
			if transition.action == jsonSyntaxOpenArray || transition.action == jsonSyntaxOpenObject {
				child := jsonSyntaxArrayFirst
				if transition.action == jsonSyntaxOpenObject {
					child = langruntime.CheckedI32(jsonSyntaxObjectFirst)
				}
				if depth > maximum {
					maximum = langruntime.CheckedIndex(depth)
				}
				if depth < len(frames) {
					frames[depth] = copyjsonSyntaxFrame(jsonSyntaxFrame{state: child})
				} else {
					langruntime.CheckedAdd(len(frames), 1)
					frames = append(frames, copyjsonSyntaxFrame(jsonSyntaxFrame{state: child}))
				}
				depth = langruntime.CheckedAdd(depth, 1)
			}
		}
		position = langruntime.CheckedIndex(token.end)
	}
	return jsonSyntaxInvalidLayout(maximum)
}

type jsonReadToken struct {
	start  int
	end    int
	kind   int
	syntax int
}

func copyjsonReadToken(value jsonReadToken) jsonReadToken {
	return jsonReadToken{start: langruntime.CheckedIndex(value.start), end: langruntime.CheckedIndex(value.end), kind: langruntime.CheckedI32(value.kind), syntax: langruntime.CheckedI32(value.syntax)}
}

const jsonReadEnd = 0

const jsonReadQuote = 1

const jsonReadAtom = 2

const jsonReadObjectOpen = 3

const jsonReadObjectClose = 4

const jsonReadArrayOpen = 5

const jsonReadArrayClose = 6

const jsonReadColon = 7

const jsonReadComma = 8

const jsonReadZero = 3484949

const jsonReadInvalidText = 3484946

func jsonReadNextToken(source *jsonSyntaxSource, begin int) jsonReadToken {
	begin = langruntime.CheckedIndex(begin)
	start := begin
	for start < len(source.characters) && jsonSyntaxSpace(source.characters[start]) {
		start = langruntime.CheckedAdd(start, 1)
	}
	token := jsonSyntaxReadToken(source, start)
	kind := jsonReadAtom
	if token.kind == jsonSyntaxString {
		kind = langruntime.CheckedI32(jsonReadQuote)
	} else if token.kind == jsonSyntaxObjectStart {
		kind = langruntime.CheckedI32(jsonReadObjectOpen)
	} else if token.kind == jsonSyntaxObjectEnd {
		kind = langruntime.CheckedI32(jsonReadObjectClose)
	} else if token.kind == jsonSyntaxArrayStart {
		kind = langruntime.CheckedI32(jsonReadArrayOpen)
	} else if token.kind == jsonSyntaxArrayEnd {
		kind = langruntime.CheckedI32(jsonReadArrayClose)
	} else if token.kind == jsonSyntaxColon {
		kind = langruntime.CheckedI32(jsonReadColon)
	} else if token.kind == jsonSyntaxComma {
		kind = langruntime.CheckedI32(jsonReadComma)
	} else if token.kind == jsonSyntaxEnd {
		kind = langruntime.CheckedI32(jsonReadEnd)
	}
	return jsonReadToken{start: start, end: token.end, kind: kind, syntax: token.kind}
}

func jsonReadHex(character rune) int {
	character = langruntime.CheckedChar(character)
	code := int(langruntime.CheckedChar(character))
	if code >= 48 && code <= 57 {
		return langruntime.CheckedSignedSubtract(code, 48)
	}
	if code >= 65 && code <= 70 {
		return langruntime.CheckedSignedSubtract(code, 55)
	}
	return langruntime.CheckedSignedSubtract(code, 87)
}

func jsonReadDecodeStringContext(source *jsonSyntaxSource, token jsonReadToken, utf8 bool) TextValue {
	token = copyjsonReadToken(token)
	unresolvedFlavor := 0
	position := langruntime.CheckedAdd(token.start, 1)
	high := langruntime.CheckedSignedNegate(1)
	output := langruntime.NewTextBuffer("")
	for position < len(source.characters) {
		character := source.characters[position]
		position = langruntime.CheckedAdd(position, 1)
		if character == '"' {
			if high >= 0 {
				return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
			}
			return TextValue{Kind: TextValueValue, Value: string(output)}
		}
		if (int(langruntime.CheckedChar(character))) < 32 {
			return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
		}
		if character == '\\' {
			if position == len(source.characters) {
				return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
			}
			escape := source.characters[position]
			position = langruntime.CheckedAdd(position, 1)
			if escape == 'u' {
				code := 0
				digit := 0
				for digit < 4 {
					if position == len(source.characters) || jsonSyntaxHex(source.characters[position]) == false {
						return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
					}
					code = langruntime.CheckedI32(langruntime.CheckedSignedAdd(langruntime.CheckedSignedMultiply(code, 16), jsonReadHex(source.characters[position])))
					position = langruntime.CheckedAdd(position, 1)
					digit = langruntime.CheckedAdd(digit, 1)
				}
				if code >= 55296 && code <= 56319 {
					if high >= 0 {
						return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
					}
					high = langruntime.CheckedI32(code)
				} else {
					if code >= 56320 && code <= 57343 {
						if high < 0 {
							return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
						}
						code = langruntime.CheckedI32(langruntime.CheckedSignedSubtract(langruntime.CheckedSignedAdd(langruntime.CheckedSignedAdd(65536, langruntime.CheckedSignedMultiply((langruntime.CheckedSignedSubtract(high, 55296)), 1024)), code), 56320))
						high = langruntime.CheckedI32(langruntime.CheckedSignedNegate(1))
					}
					if high >= 0 {
						return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
					}
					if code == 0 {
						return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadZero, "unsupported Unicode escape sequence")}
					}
					if code > 127 && utf8 == false {
						return TextUnresolved(ResolutionContext(unresolvedFlavor))
					}
					output = append(output, string(langruntime.CheckedChar(langruntime.CharacterFromI32(code, ' ')))...)
				}
			} else {
				if high >= 0 {
					return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
				}
				decoded := escape
				if escape == 'b' {
					decoded = langruntime.CheckedChar('\b')
				} else if escape == 'f' {
					decoded = langruntime.CheckedChar('\f')
				} else if escape == 'n' {
					decoded = langruntime.CheckedChar('\n')
				} else if escape == 'r' {
					decoded = langruntime.CheckedChar('\r')
				} else if escape == 't' {
					decoded = langruntime.CheckedChar('\t')
				} else if escape != '"' && escape != '\\' && escape != '/' {
					return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
				}
				output = append(output, string(langruntime.CheckedChar(decoded))...)
			}
		} else {
			if high >= 0 {
				return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
			}
			output = append(output, string(langruntime.CheckedChar(character))...)
		}
	}
	return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
}

type jsonbFrame struct {
	state    int
	node     int
	tail     int
	keyStart int
	keyEnd   int
}

func copyjsonbFrame(value jsonbFrame) jsonbFrame {
	return jsonbFrame{state: langruntime.CheckedI32(value.state), node: langruntime.CheckedIndex(value.node), tail: langruntime.CheckedIndex(value.tail), keyStart: langruntime.CheckedIndex(value.keyStart), keyEnd: langruntime.CheckedIndex(value.keyEnd)}
}

type jsonbCharacters struct {
	characters []rune
}

const jsonbNumericRange = 3452547

func jsonbNodeLink(node JsonbNode, next int) JsonbNode {
	next = langruntime.CheckedIndex(next)
	return JsonbNode{Kind: node.Kind, Child: node.Child, Next: next, KeyStart: node.KeyStart, KeyEnd: node.KeyEnd, TextStart: node.TextStart, TextEnd: node.TextEnd}
}

func jsonbNodeChild(node JsonbNode, child int) JsonbNode {
	child = langruntime.CheckedIndex(child)
	return JsonbNode{Kind: node.Kind, Child: child, Next: node.Next, KeyStart: node.KeyStart, KeyEnd: node.KeyEnd, TextStart: node.TextStart, TextEnd: node.TextEnd}
}

func jsonbScalarReady(source *jsonSyntaxSource, token jsonReadToken, utf8 bool) BoolValue {
	token = copyjsonReadToken(token)
	unresolvedFlavor := 0
	following := jsonReadNextToken(source, token.end)
	if following.start < len(source.characters) && source.characters[following.start] == '"' {
		decoded := jsonReadDecodeStringContext(source, following, utf8)
		if decoded.Kind == TextValueError {
			error := decoded.Error
			return BoolValue{Kind: BoolValueError, Error: error}
		}
		conditionFlavor498 := unresolvedFlavor
		if decoded.Kind == TextValueUnknown {
			if conditionFlavor498 < 1 {
				conditionFlavor498 = langruntime.CheckedI32(1)
			}
		}
		if decoded.Kind == TextValueUnimplemented {
			conditionFlavor498 = langruntime.CheckedI32(2)
		}
		if (decoded == (TextValue{Kind: TextValueUnknown}) || decoded == (TextValue{Kind: TextValueUnimplemented})) || decoded == (TextValue{Kind: TextValueNonNull}) {
			return BoolUnresolved(conditionFlavor498)
		}
	}
	if following.syntax == jsonSyntaxInvalid {
		return BoolValue{Kind: BoolValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
	}
	return BoolValue{Kind: BoolValueValue, Value: true}
}

func jsonbNumberText(source *jsonSyntaxSource, token jsonReadToken, utf8 bool) TextValue {
	token = copyjsonReadToken(token)
	unresolvedFlavor := 0
	ready := jsonbScalarReady(source, token, utf8)
	if ready.Kind == BoolValueError {
		error := ready.Error
		return TextValue{Kind: TextValueError, Error: error}
	}
	conditionFlavor654 := unresolvedFlavor
	if ready.Kind == BoolValueUnknown {
		if conditionFlavor654 < 1 {
			conditionFlavor654 = langruntime.CheckedI32(1)
		}
	}
	if ready.Kind == BoolValueUnimplemented {
		conditionFlavor654 = langruntime.CheckedI32(2)
	}
	if ready == (BoolValue{Kind: BoolValueUnknown}) || ready == (BoolValue{Kind: BoolValueUnimplemented}) {
		return TextUnresolved(conditionFlavor654)
	}
	position := token.start
	negative := source.characters[position] == '-'
	if negative {
		position = langruntime.CheckedAdd(position, 1)
	}
	digits := []rune{}
	before := 0
	point := false
	first := langruntime.CheckedSignedNegate(1)
	for position < token.end && source.characters[position] != 'e' && source.characters[position] != 'E' {
		character := source.characters[position]
		if character == '.' {
			point = true
		} else {
			if first < 0 && character != '0' {
				first = langruntime.CheckedI32(int(int32(len(digits))))
			}
			langruntime.CheckedAdd(len(digits), 1)
			digits = append(digits, langruntime.CheckedChar(character))
			if point == false {
				before = langruntime.CheckedI32(langruntime.CheckedSignedAdd(before, 1))
			}
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	exponent := 0
	if position < token.end {
		position = langruntime.CheckedAdd(position, 1)
		sign := 1
		if source.characters[position] == '-' {
			sign = langruntime.CheckedI32(langruntime.CheckedSignedNegate(1))
			position = langruntime.CheckedAdd(position, 1)
		} else if source.characters[position] == '+' {
			position = langruntime.CheckedAdd(position, 1)
		}
		for position < token.end {
			digit := langruntime.CheckedSignedSubtract(int(langruntime.CheckedChar(source.characters[position])), 48)
			if exponent > 107374182 || (exponent == 107374182 && digit > 3) {
				return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonbNumericRange, "value overflows numeric format")}
			}
			exponent = langruntime.CheckedI32(langruntime.CheckedSignedAdd(langruntime.CheckedSignedMultiply(exponent, 10), digit))
			position = langruntime.CheckedAdd(position, 1)
		}
		exponent = langruntime.CheckedI32(langruntime.CheckedSignedMultiply(exponent, sign))
	}
	count := int(int32(len(digits)))
	scale := langruntime.CheckedI64Subtract(int64(langruntime.CheckedI32((langruntime.CheckedSignedSubtract(count, before)))), int64(langruntime.CheckedI32(exponent)))
	if scale < int64(0) {
		scale = int64(0)
	}
	boundary := langruntime.CheckedI64Add(int64(langruntime.CheckedI32(before)), int64(langruntime.CheckedI32(exponent)))
	weight := langruntime.CheckedI64Subtract(langruntime.CheckedI64Subtract(boundary, int64(langruntime.CheckedI32(first))), int64(1))
	if scale > int64(16383) || (first >= 0 && weight > int64(131071)) {
		return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonbNumericRange, "value overflows numeric format")}
	}
	output := langruntime.NewTextBuffer("")
	if first >= 0 && negative {
		output = append(output, string(langruntime.CheckedChar('-'))...)
	}
	place := int64(0)
	if first >= 0 && weight > int64(0) {
		place = weight
	}
	for place >= int64(0) {
		index := langruntime.CheckedI64Subtract(langruntime.CheckedI64Subtract(boundary, place), int64(1))
		digit := '0'
		if first >= 0 && index >= int64(0) && index < int64(langruntime.CheckedI32(count)) {
			digit = langruntime.CheckedChar(digits[langruntime.IndexFromI32(int(int32(index)), 0)])
		}
		output = append(output, string(langruntime.CheckedChar(digit))...)
		place = langruntime.CheckedI64Subtract(place, int64(1))
	}
	if scale > int64(0) {
		output = append(output, string(langruntime.CheckedChar('.'))...)
	}
	fraction := int64(0)
	for fraction < scale {
		index := langruntime.CheckedI64Add(boundary, fraction)
		digit := '0'
		if first >= 0 && index >= int64(0) && index < int64(langruntime.CheckedI32(count)) {
			digit = langruntime.CheckedChar(digits[langruntime.IndexFromI32(int(int32(index)), 0)])
		}
		output = append(output, string(langruntime.CheckedChar(digit))...)
		fraction = langruntime.CheckedI64Add(fraction, int64(1))
	}
	numeric := NumericParts(string(output))
	if numeric.Valid == false {
		return TextValue{Kind: TextValueError, Error: MakeSqlErrorMessage(jsonbNumericRange, "value overflows numeric format")}
	}
	return TextValue{Kind: TextValueValue, Value: string(output)}
}

func jsonbKeyCompare(source *jsonbCharacters, left JsonbNode, right JsonbNode) int {
	a := langruntime.CheckedSubtract(left.KeyEnd, left.KeyStart)
	b := langruntime.CheckedSubtract(right.KeyEnd, right.KeyStart)
	if a < b {
		return langruntime.CheckedSignedNegate(1)
	}
	if a > b {
		return 1
	}
	offset := 0
	for offset < a {
		x := int(langruntime.CheckedChar(source.characters[langruntime.CheckedAdd(left.KeyStart, offset)]))
		y := int(langruntime.CheckedChar(source.characters[langruntime.CheckedAdd(right.KeyStart, offset)]))
		if x < y {
			return langruntime.CheckedSignedNegate(1)
		}
		if x > y {
			return 1
		}
		offset = langruntime.CheckedAdd(offset, 1)
	}
	return 0
}

func jsonbNormalizeObjects(input JsonbPayload) JsonbPayload {
	input = CopyJsonbPayload(input)
	source := jsonbCharacters{characters: input.Characters}
	nodes := input.Nodes
	index := 1
	for index < len(nodes) {
		parent := nodes[index]
		if parent.Kind == 6 {
			entries := []int{}
			scratch := []int{}
			child := parent.Child
			for child > 0 {
				langruntime.CheckedAdd(len(entries), 1)
				entries = append(entries, langruntime.CheckedIndex(child))
				langruntime.CheckedAdd(len(scratch), 1)
				scratch = append(scratch, langruntime.CheckedIndex(0))
				child = langruntime.CheckedIndex(nodes[child].Next)
			}
			width := 1
			for width < len(entries) {
				begin := 0
				for begin < len(entries) {
					middle := langruntime.CheckedAdd(begin, width)
					if middle > len(entries) {
						middle = langruntime.CheckedIndex(len(entries))
					}
					end := langruntime.CheckedAdd(middle, width)
					if end > len(entries) {
						end = langruntime.CheckedIndex(len(entries))
					}
					a := begin
					b := middle
					out := begin
					for out < end {
						takeLeft := b == end
						if a < middle && b < end {
							comparison := jsonbKeyCompare(&source, nodes[entries[a]], nodes[entries[b]])
							takeLeft = comparison < 0 || (comparison == 0 && entries[a] > entries[b])
						}
						if a < middle && takeLeft {
							scratch[out] = langruntime.CheckedIndex(entries[a])
							a = langruntime.CheckedAdd(a, 1)
						} else {
							scratch[out] = langruntime.CheckedIndex(entries[b])
							b = langruntime.CheckedAdd(b, 1)
						}
						out = langruntime.CheckedAdd(out, 1)
					}
					begin = langruntime.CheckedIndex(end)
				}
				out := 0
				for out < len(entries) {
					entries[out] = langruntime.CheckedIndex(scratch[out])
					out = langruntime.CheckedAdd(out, 1)
				}
				width = langruntime.CheckedIndex(langruntime.CheckedAdd(width, width))
			}
			first := 0
			last := 0
			out := 0
			for out < len(entries) {
				current := entries[out]
				if last == 0 || jsonbKeyCompare(&source, nodes[last], nodes[current]) != 0 {
					if last == 0 {
						first = langruntime.CheckedIndex(current)
					} else {
						nodes[last] = jsonbNodeLink(nodes[last], current)
					}
					last = langruntime.CheckedIndex(current)
				}
				out = langruntime.CheckedAdd(out, 1)
			}
			if last > 0 {
				nodes[last] = jsonbNodeLink(nodes[last], 0)
			}
			nodes[index] = jsonbNodeChild(parent, first)
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return JsonbPayload{Characters: source.characters, Nodes: nodes, Root: input.Root}
}

func jsonbParseTextContext(input TextValue, admission bool, utf8 bool) JsonbValue {
	unresolvedFlavor := 0
	if input.Kind == TextValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == TextValueNonNull {
		if unresolvedFlavor < 1 {
			unresolvedFlavor = langruntime.CheckedI32(1)
		}
	}
	if input.Kind == TextValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == TextValueError {
		error := input.Error
		return JsonbValue{Kind: JsonbValueError, Error: error}
	}
	if input.Kind == TextValueNull {
		return JsonbValue{Kind: JsonbValueNull}
	}
	if input.Kind == TextValueValue {
		value := langruntime.CheckedString(input.Value)
		source := jsonSyntaxSource{characters: []rune(value)}
		characters := []rune{}
		nodes := []JsonbNode{}
		langruntime.CheckedAdd(len(nodes), 1)
		nodes = append(nodes, JsonbNode{Kind: langruntime.CheckedSignedNegate(1), Child: 0, Next: 0, KeyStart: 0, KeyEnd: 0, TextStart: 0, TextEnd: 0})
		frames := []jsonbFrame{}
		langruntime.CheckedAdd(len(frames), 1)
		frames = append(frames, copyjsonbFrame(jsonbFrame{state: jsonSyntaxRootValue, node: 0, tail: 0, keyStart: 0, keyEnd: 0}))
		depth := 1
		position := 0
		root := 0
		for depth > 0 {
			token := jsonReadNextToken(&source, position)
			decoded := TextValue{Kind: TextValueNull}
			if token.start < len(source.characters) && source.characters[token.start] == '"' {
				decoded = jsonReadDecodeStringContext(&source, token, utf8)
				if decoded.Kind == TextValueError {
					error := decoded.Error
					return JsonbValue{Kind: JsonbValueError, Error: error}
				}
				conditionFlavor31716 := unresolvedFlavor
				if decoded.Kind == TextValueUnknown {
					if conditionFlavor31716 < 1 {
						conditionFlavor31716 = langruntime.CheckedI32(1)
					}
				}
				if decoded.Kind == TextValueUnimplemented {
					conditionFlavor31716 = langruntime.CheckedI32(2)
				}
				if (decoded == (TextValue{Kind: TextValueUnknown}) || decoded == (TextValue{Kind: TextValueUnimplemented})) || decoded == (TextValue{Kind: TextValueNonNull}) {
					return JsonbUnresolved(conditionFlavor31716)
				}
			}
			if token.syntax == jsonSyntaxInvalid {
				return JsonbValue{Kind: JsonbValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
			}
			frame := frames[langruntime.CheckedSubtract(depth, 1)]
			if admission && frame.state == jsonSyntaxObjectValue {
				low := int64(0)
				high := int64(0)
				key := frame.keyStart
				for key < frame.keyEnd {
					low = langruntime.CheckedI64Add(low, int64(1))
					high = langruntime.CheckedI64Add(high, int64(1))
					if int(langruntime.CheckedChar(characters[key])) > 127 {
						high = langruntime.CheckedI64Add(high, int64(3))
					}
					key = langruntime.CheckedAdd(key, 1)
				}
				decision := jsonbStringStorageDecision(low, high)
				if decision.Kind == BoolValueError {
					error := decision.Error
					return JsonbValue{Kind: JsonbValueError, Error: error}
				}
				conditionFlavor34116 := unresolvedFlavor
				if decision.Kind == BoolValueUnknown {
					if conditionFlavor34116 < 1 {
						conditionFlavor34116 = langruntime.CheckedI32(1)
					}
				}
				if decision.Kind == BoolValueUnimplemented {
					conditionFlavor34116 = langruntime.CheckedI32(2)
				}
				if decision == (BoolValue{Kind: BoolValueUnknown}) || decision == (BoolValue{Kind: BoolValueUnimplemented}) {
					return JsonbUnresolved(conditionFlavor34116)
				}
			}
			transition := jsonSyntaxStep(frame.state, token.syntax)
			if transition.action == jsonSyntaxReject {
				return JsonbValue{Kind: JsonbValueError, Error: MakeSqlErrorMessage(jsonReadInvalidText, "invalid input syntax for type json")}
			}
			if transition.action == jsonSyntaxFinish {
				payload := JsonbPayload{Characters: characters, Nodes: nodes, Root: root}
				normalized := jsonbNormalizeObjects(payload)
				if admission {
					decision := JsonbStorageAdmission(&normalized)
					if decision.Kind == BoolValueError {
						error := decision.Error
						return JsonbValue{Kind: JsonbValueError, Error: error}
					}
					conditionFlavor36120 := unresolvedFlavor
					if decision.Kind == BoolValueUnknown {
						if conditionFlavor36120 < 1 {
							conditionFlavor36120 = langruntime.CheckedI32(1)
						}
					}
					if decision.Kind == BoolValueUnimplemented {
						conditionFlavor36120 = langruntime.CheckedI32(2)
					}
					if decision == (BoolValue{Kind: BoolValueUnknown}) || decision == (BoolValue{Kind: BoolValueUnimplemented}) {
						return JsonbUnresolved(conditionFlavor36120)
					}
				}
				return JsonbValue{Kind: JsonbValueValue, Value: normalized}
			}
			keyStart := frame.keyStart
			keyEnd := frame.keyEnd
			tail := frame.tail
			if transition.action == jsonSyntaxClose {
				depth = langruntime.CheckedIndex(langruntime.CheckedSubtract(depth, 1))
			} else {
				if transition.action == jsonSyntaxKey {
					keyStart = langruntime.CheckedIndex(len(characters))
					if decoded.Kind == TextValueValue {
						key := langruntime.CheckedString(decoded.Value)
						content := []rune(key)
						i := 0
						for i < len(content) {
							langruntime.CheckedAdd(len(characters), 1)
							characters = append(characters, langruntime.CheckedChar(content[i]))
							i = langruntime.CheckedAdd(i, 1)
						}
					}
					keyEnd = langruntime.CheckedIndex(len(characters))
				} else if transition.action == jsonSyntaxValue || transition.action == jsonSyntaxOpenArray || transition.action == jsonSyntaxOpenObject {
					if token.syntax == jsonSyntaxNumber {
						decoded = jsonbNumberText(&source, token, utf8)
						if decoded.Kind == TextValueError {
							error := decoded.Error
							return JsonbValue{Kind: JsonbValueError, Error: error}
						}
						conditionFlavor39324 := unresolvedFlavor
						if decoded.Kind == TextValueUnknown {
							if conditionFlavor39324 < 1 {
								conditionFlavor39324 = langruntime.CheckedI32(1)
							}
						}
						if decoded.Kind == TextValueUnimplemented {
							conditionFlavor39324 = langruntime.CheckedI32(2)
						}
						if (decoded == (TextValue{Kind: TextValueUnknown}) || decoded == (TextValue{Kind: TextValueUnimplemented})) || decoded == (TextValue{Kind: TextValueNonNull}) {
							return JsonbUnresolved(conditionFlavor39324)
						}
					}
					if admission && token.kind == jsonReadQuote {
						ready := jsonbScalarReady(&source, token, utf8)
						if ready.Kind == BoolValueError {
							error := ready.Error
							return JsonbValue{Kind: JsonbValueError, Error: error}
						}
						conditionFlavor40224 := unresolvedFlavor
						if ready.Kind == BoolValueUnknown {
							if conditionFlavor40224 < 1 {
								conditionFlavor40224 = langruntime.CheckedI32(1)
							}
						}
						if ready.Kind == BoolValueUnimplemented {
							conditionFlavor40224 = langruntime.CheckedI32(2)
						}
						if ready == (BoolValue{Kind: BoolValueUnknown}) || ready == (BoolValue{Kind: BoolValueUnimplemented}) {
							return JsonbUnresolved(conditionFlavor40224)
						}
						sizeText := decoded
						if sizeText.Kind == TextValueValue {
							text := langruntime.CheckedString(sizeText.Value)
							content := []rune(text)
							low := int64(0)
							high := int64(0)
							position := 0
							for position < len(content) {
								low = langruntime.CheckedI64Add(low, int64(1))
								high = langruntime.CheckedI64Add(high, int64(1))
								if int(langruntime.CheckedChar(content[position])) > 127 {
									high = langruntime.CheckedI64Add(high, int64(3))
								}
								position = langruntime.CheckedAdd(position, 1)
							}
							decision := jsonbStringStorageDecision(low, high)
							if decision.Kind == BoolValueError {
								error := decision.Error
								return JsonbValue{Kind: JsonbValueError, Error: error}
							}
							conditionFlavor42328 := unresolvedFlavor
							if decision.Kind == BoolValueUnknown {
								if conditionFlavor42328 < 1 {
									conditionFlavor42328 = langruntime.CheckedI32(1)
								}
							}
							if decision.Kind == BoolValueUnimplemented {
								conditionFlavor42328 = langruntime.CheckedI32(2)
							}
							if decision == (BoolValue{Kind: BoolValueUnknown}) || decision == (BoolValue{Kind: BoolValueUnimplemented}) {
								return JsonbUnresolved(conditionFlavor42328)
							}
						}
					}
					textStart := len(characters)
					if decoded.Kind == TextValueValue {
						text := langruntime.CheckedString(decoded.Value)
						content := []rune(text)
						i := 0
						for i < len(content) {
							langruntime.CheckedAdd(len(characters), 1)
							characters = append(characters, langruntime.CheckedChar(content[i]))
							i = langruntime.CheckedAdd(i, 1)
						}
					}
					current := len(nodes)
					langruntime.CheckedAdd(len(nodes), 1)
					nodes = append(nodes, JsonbNode{Kind: jsonSyntaxRootKind(token.syntax), Child: 0, Next: 0, KeyStart: keyStart, KeyEnd: keyEnd, TextStart: textStart, TextEnd: len(characters)})
					if frame.node == 0 {
						root = langruntime.CheckedIndex(current)
					} else if tail == 0 {
						nodes[frame.node] = jsonbNodeChild(nodes[frame.node], current)
					} else {
						nodes[tail] = jsonbNodeLink(nodes[tail], current)
					}
					tail = langruntime.CheckedIndex(current)
				}
				frames[langruntime.CheckedSubtract(depth, 1)] = copyjsonbFrame(jsonbFrame{state: transition.state, node: frame.node, tail: tail, keyStart: keyStart, keyEnd: keyEnd})
				if transition.action == jsonSyntaxOpenArray || transition.action == jsonSyntaxOpenObject {
					state := jsonSyntaxArrayFirst
					if transition.action == jsonSyntaxOpenObject {
						state = langruntime.CheckedI32(jsonSyntaxObjectFirst)
					}
					child := jsonbFrame{state: state, node: tail, tail: 0, keyStart: 0, keyEnd: 0}
					if depth < len(frames) {
						frames[depth] = copyjsonbFrame(child)
					} else {
						langruntime.CheckedAdd(len(frames), 1)
						frames = append(frames, copyjsonbFrame(child))
					}
					depth = langruntime.CheckedAdd(depth, 1)
				}
			}
			position = langruntime.CheckedIndex(token.end)
		}
	}
	return JsonbUnresolved(unresolvedFlavor)
}

func jsonbQuote(source *JsonbPayload, begin int, end int) string {
	begin = langruntime.CheckedIndex(begin)
	end = langruntime.CheckedIndex(end)
	output := langruntime.NewTextBuffer("")
	output = append(output, string(langruntime.CheckedChar('"'))...)
	hex := []rune("0123456789abcdef")
	position := begin
	for position < end {
		character := source.Characters[position]
		code := int(langruntime.CheckedChar(character))
		if character == '"' {
			output = append(output, "\\\""...)
		} else if character == '\\' {
			output = append(output, "\\\\"...)
		} else if character == '\b' {
			output = append(output, "\\b"...)
		} else if character == '\f' {
			output = append(output, "\\f"...)
		} else if character == '\n' {
			output = append(output, "\\n"...)
		} else if character == '\r' {
			output = append(output, "\\r"...)
		} else if character == '\t' {
			output = append(output, "\\t"...)
		} else if code < 32 {
			output = append(output, "\\u00"...)
			output = append(output, string(langruntime.CheckedChar(hex[langruntime.IndexFromI32(langruntime.CheckedSignedDivide(code, 16), 0)]))...)
			output = append(output, string(langruntime.CheckedChar(hex[langruntime.IndexFromI32(langruntime.CheckedSignedRemainder(code, 16), 0)]))...)
		} else {
			output = append(output, string(langruntime.CheckedChar(character))...)
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	output = append(output, string(langruntime.CheckedChar('"'))...)
	return string(output)
}

type jsonbOutputFrame struct {
	node  int
	child int
}

func copyjsonbOutputFrame(value jsonbOutputFrame) jsonbOutputFrame {
	return jsonbOutputFrame{node: langruntime.CheckedIndex(value.node), child: langruntime.CheckedIndex(value.child)}
}

func jsonbRender(input JsonbValue, requireOrder bool, pretty bool) TextValue {
	input = CopyJsonbValue(input)
	unresolvedFlavor := 0
	if input.Kind == JsonbValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == JsonbValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == JsonbValueNonNull {
		maximum := CopyJsonbKnowledge(input.NonNull)
		_ = maximum
		if pretty {
			return TextUnresolved(unresolvedFlavor)
		}
		return TextValue{Kind: TextValueNonNull}
	}
	if input.Kind == JsonbValueError {
		error := input.Error
		return TextValue{Kind: TextValueError, Error: error}
	}
	if input.Kind == JsonbValueNull {
		return TextValue{Kind: TextValueNull}
	}
	if input.Kind == JsonbValueValue {
		value := CopyJsonbPayload(input.Value)
		output := langruntime.NewTextBuffer("")
		frames := []jsonbOutputFrame{}
		depth := 0
		current := value.Root
		visiting := true
		for visiting || depth > 0 {
			if visiting {
				node := value.Nodes[current]
				if node.Kind == 0 {
					output = append(output, "null"...)
				} else if node.Kind == 1 {
					output = append(output, "false"...)
				} else if node.Kind == 2 {
					output = append(output, "true"...)
				} else if node.Kind == 3 {
					position := node.TextStart
					for position < node.TextEnd {
						output = append(output, string(langruntime.CheckedChar(value.Characters[position]))...)
						position = langruntime.CheckedAdd(position, 1)
					}
				} else if node.Kind == 4 {
					quoted := jsonbQuote(&value, node.TextStart, node.TextEnd)
					output = append(output, quoted...)
				} else {
					if node.Kind == 6 && requireOrder {
						member := node.Child
						nonempty := 0
						unicode := false
						for member > 0 {
							entry := value.Nodes[member]
							if entry.KeyEnd > entry.KeyStart {
								nonempty = langruntime.CheckedAdd(nonempty, 1)
							}
							position := entry.KeyStart
							for position < entry.KeyEnd {
								if int(langruntime.CheckedChar(value.Characters[position])) > 127 {
									unicode = true
								}
								position = langruntime.CheckedAdd(position, 1)
							}
							member = langruntime.CheckedIndex(entry.Next)
						}
						if unicode && nonempty > 1 {
							return TextUnresolved(ResolutionContext(unresolvedFlavor))
						}
					}
					if node.Kind == 5 {
						output = append(output, string(langruntime.CheckedChar('['))...)
					} else {
						output = append(output, string(langruntime.CheckedChar('{'))...)
					}
					frame := jsonbOutputFrame{node: current, child: node.Child}
					if depth < len(frames) {
						frames[depth] = copyjsonbOutputFrame(frame)
					} else {
						langruntime.CheckedAdd(len(frames), 1)
						frames = append(frames, copyjsonbOutputFrame(frame))
					}
					depth = langruntime.CheckedAdd(depth, 1)
				}
				visiting = false
			} else {
				frame := frames[langruntime.CheckedSubtract(depth, 1)]
				node := value.Nodes[frame.node]
				if frame.child == 0 {
					if pretty {
						output = append(output, string(langruntime.CheckedChar('\n'))...)
						level := 0
						for langruntime.CheckedAdd(level, 1) < depth {
							output = append(output, "    "...)
							level = langruntime.CheckedAdd(level, 1)
						}
					}
					if node.Kind == 5 {
						output = append(output, string(langruntime.CheckedChar(']'))...)
					} else {
						output = append(output, string(langruntime.CheckedChar('}'))...)
					}
					depth = langruntime.CheckedIndex(langruntime.CheckedSubtract(depth, 1))
				} else {
					child := value.Nodes[frame.child]
					if frame.child != node.Child {
						if pretty {
							output = append(output, string(langruntime.CheckedChar(','))...)
						} else {
							output = append(output, ", "...)
						}
					}
					if pretty {
						output = append(output, string(langruntime.CheckedChar('\n'))...)
						level := 0
						for level < depth {
							output = append(output, "    "...)
							level = langruntime.CheckedAdd(level, 1)
						}
					}
					if node.Kind == 6 {
						key := jsonbQuote(&value, child.KeyStart, child.KeyEnd)
						output = append(output, key...)
						output = append(output, ": "...)
					}
					frames[langruntime.CheckedSubtract(depth, 1)] = copyjsonbOutputFrame(jsonbOutputFrame{node: frame.node, child: child.Next})
					current = langruntime.CheckedIndex(frame.child)
					visiting = true
				}
			}
		}
		return TextValue{Kind: TextValueValue, Value: string(output)}
	}
	return TextUnresolved(unresolvedFlavor)
}

type jsonbInputVisit struct {
	node   int
	parent int
}

func copyjsonbInputVisit(value jsonbInputVisit) jsonbInputVisit {
	return jsonbInputVisit{node: langruntime.CheckedIndex(value.node), parent: langruntime.CheckedI32(value.parent)}
}

func jsonbInputSpan(source *JsonbPayload, begin int, end int) bool {
	begin = langruntime.CheckedIndex(begin)
	end = langruntime.CheckedIndex(end)
	if end < begin || end > len(source.Characters) {
		return false
	}
	position := begin
	for position < end {
		if source.Characters[position] == '\x00' {
			return false
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	return true
}

func jsonbInputValid(source *JsonbPayload) bool {
	seen := []int{}
	index := 0
	for index < len(source.Nodes) {
		langruntime.CheckedAdd(len(seen), 1)
		seen = append(seen, langruntime.CheckedIndex(0))
		index = langruntime.CheckedAdd(index, 1)
	}
	pending := []jsonbInputVisit{}
	langruntime.CheckedAdd(len(pending), 1)
	pending = append(pending, copyjsonbInputVisit(jsonbInputVisit{node: source.Root, parent: langruntime.CheckedSignedNegate(1)}))
	depth := 1
	for depth > 0 {
		depth = langruntime.CheckedIndex(langruntime.CheckedSubtract(depth, 1))
		visit := pending[depth]
		if visit.node == 0 || visit.node >= len(source.Nodes) {
			return false
		}
		if seen[visit.node] != 0 {
			return false
		}
		seen[visit.node] = langruntime.CheckedIndex(1)
		node := source.Nodes[visit.node]
		if node.Kind < 0 || node.Kind > 6 {
			return false
		}
		if jsonbInputSpan(source, node.TextStart, node.TextEnd) == false {
			return false
		}
		if visit.parent == 6 && jsonbInputSpan(source, node.KeyStart, node.KeyEnd) == false {
			return false
		}
		if node.Kind < 5 && node.Child != 0 {
			return false
		}
		if node.Kind == 3 {
			number := langruntime.NewTextBuffer("")
			position := node.TextStart
			for position < node.TextEnd {
				number = append(number, string(langruntime.CheckedChar(source.Characters[position]))...)
				position = langruntime.CheckedAdd(position, 1)
			}
			syntax := JsonSyntaxScan(string(number))
			if syntax.Valid == false || syntax.Kind != 3 {
				return false
			}
		}
		if visit.parent >= 0 && node.Next > 0 {
			sibling := jsonbInputVisit{node: node.Next, parent: visit.parent}
			if depth < len(pending) {
				pending[depth] = copyjsonbInputVisit(sibling)
			} else {
				langruntime.CheckedAdd(len(pending), 1)
				pending = append(pending, copyjsonbInputVisit(sibling))
			}
			depth = langruntime.CheckedAdd(depth, 1)
		}
		if node.Kind >= 5 && node.Child > 0 {
			child := jsonbInputVisit{node: node.Child, parent: node.Kind}
			if depth < len(pending) {
				pending[depth] = copyjsonbInputVisit(child)
			} else {
				langruntime.CheckedAdd(len(pending), 1)
				pending = append(pending, copyjsonbInputVisit(child))
			}
			depth = langruntime.CheckedAdd(depth, 1)
		}
	}
	return true
}

func JsonbFromTextContext(input TextValue, utf8 bool) JsonbValue {
	return jsonbParseTextContext(input, true, utf8)
}

func jsonbParseText(input TextValue, admission bool) JsonbValue {
	return jsonbParseTextContext(input, admission, false)
}

type jsonbStorageSize struct {
	low       int64
	high      int64
	reachable bool
}

func copyjsonbStorageSize(value jsonbStorageSize) jsonbStorageSize {
	return jsonbStorageSize{low: value.low, high: value.high, reachable: value.reachable}
}

const jsonbStorageLimit = int64(268435455)

const jsonbStorageError = 8584704

func jsonbStorageBounds(low int64, high int64) jsonbStorageSize {
	ceiling := langruntime.CheckedI64Add(jsonbStorageLimit, int64(4))
	a := low
	b := high
	if a > ceiling {
		a = ceiling
	}
	if b > ceiling {
		b = ceiling
	}
	return jsonbStorageSize{low: a, high: b, reachable: true}
}

func jsonbStorageDecisionKind(size jsonbStorageSize, isObject bool) BoolValue {
	size = copyjsonbStorageSize(size)
	unresolvedFlavor := 0
	if size.low > jsonbStorageLimit {
		if isObject {
			return BoolValue{Kind: BoolValueError, Error: MakeSqlErrorMessage(jsonbStorageError, "total size of jsonb object elements exceeds the maximum of 268435455 bytes")}
		}
		return BoolValue{Kind: BoolValueError, Error: MakeSqlErrorMessage(jsonbStorageError, "total size of jsonb array elements exceeds the maximum of 268435455 bytes")}
	}
	if size.high > jsonbStorageLimit {
		return BoolUnresolved(ResolutionContext(unresolvedFlavor))
	}
	return BoolValue{Kind: BoolValueValue, Value: true}
}

func jsonbStorageDecision(size jsonbStorageSize) BoolValue {
	size = copyjsonbStorageSize(size)
	return jsonbStorageDecisionKind(size, false)
}

func jsonbStringStorageDecision(low int64, high int64) BoolValue {
	decision := jsonbStorageDecision(jsonbStorageBounds(low, high))
	if decision.Kind == BoolValueError {
		return BoolValue{Kind: BoolValueError, Error: MakeSqlErrorMessage(jsonbStorageError, "string too long to represent as jsonb string")}
	}
	return decision
}

func jsonbStorageAligned(value int64) int64 {
	return langruntime.CheckedI64Multiply((langruntime.CheckedI64Divide((langruntime.CheckedI64Add(value, int64(3))), int64(4))), int64(4))
}

func jsonbStorageAppend(current jsonbStorageSize, child jsonbStorageSize, align bool, ordered bool) jsonbStorageSize {
	current = copyjsonbStorageSize(current)
	child = copyjsonbStorageSize(child)
	if align {
		if ordered {
			return jsonbStorageBounds(langruntime.CheckedI64Add(jsonbStorageAligned(current.low), child.low), langruntime.CheckedI64Add(jsonbStorageAligned(current.high), child.high))
		}
		return jsonbStorageBounds(langruntime.CheckedI64Add(current.low, child.low), langruntime.CheckedI64Add(langruntime.CheckedI64Add(current.high, child.high), int64(3)))
	}
	return jsonbStorageBounds(langruntime.CheckedI64Add(current.low, child.low), langruntime.CheckedI64Add(current.high, child.high))
}

func jsonbStoragePadding(current jsonbStorageSize, ordered bool) jsonbStorageSize {
	current = copyjsonbStorageSize(current)
	if ordered && current.low == current.high {
		padding := langruntime.CheckedI64Subtract(jsonbStorageAligned(current.low), current.low)
		return jsonbStorageBounds(padding, padding)
	}
	return jsonbStorageBounds(int64(0), int64(3))
}

type jsonbStorageCharacters struct {
	nonAscii  []int
	utf8Extra []int
}

func jsonbStorageUnicodeBefore(source *jsonbStorageCharacters, end int) int {
	end = langruntime.CheckedIndex(end)
	low := 0
	high := len(source.nonAscii)
	for low < high {
		distance := int(int32((langruntime.CheckedSubtract(high, low))))
		middle := langruntime.CheckedAdd(low, langruntime.IndexFromI32(langruntime.CheckedSignedDivide(distance, 2), 0))
		if source.nonAscii[middle] < end {
			low = langruntime.CheckedIndex(langruntime.CheckedAdd(middle, 1))
		} else {
			high = langruntime.CheckedIndex(middle)
		}
	}
	return low
}

func jsonbStorageSpan(source *jsonbStorageCharacters, begin int, end int, utf8 bool) jsonbStorageSize {
	begin = langruntime.CheckedIndex(begin)
	end = langruntime.CheckedIndex(end)
	length := int(int32((langruntime.CheckedSubtract(end, begin))))
	first := jsonbStorageUnicodeBefore(source, begin)
	last := jsonbStorageUnicodeBefore(source, end)
	unicode := int(int32((langruntime.CheckedSubtract(last, first))))
	low := int64(langruntime.CheckedI32(length))
	if utf8 {
		extra := langruntime.CheckedSubtract(source.utf8Extra[last], source.utf8Extra[first])
		bytes := langruntime.CheckedI64Add(low, int64(langruntime.CheckedI32((int(int32(extra))))))
		return jsonbStorageBounds(bytes, bytes)
	}
	return jsonbStorageBounds(low, langruntime.CheckedI64Add(low, langruntime.CheckedI64Multiply((int64(langruntime.CheckedI32(unicode))), int64(3))))
}

func jsonbStorageGroup(weight int) int {
	weight = langruntime.CheckedI32(weight)
	group := langruntime.CheckedSignedDivide(weight, 4)
	if weight < 0 && langruntime.CheckedSignedRemainder(weight, 4) != 0 {
		group = langruntime.CheckedI32(langruntime.CheckedSignedSubtract(group, 1))
	}
	return group
}

func jsonbStorageNumeric(source *JsonbPayload, node JsonbNode) jsonbStorageSize {
	number := langruntime.NewTextBuffer("")
	position := node.TextStart
	fractional := false
	scale := 0
	for position < node.TextEnd {
		character := source.Characters[position]
		number = append(number, string(langruntime.CheckedChar(character))...)
		if fractional {
			scale = langruntime.CheckedI32(langruntime.CheckedSignedAdd(scale, 1))
		}
		if character == '.' {
			fractional = true
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	layout := NumericParts(string(number))
	first := 0
	groups := 0
	if layout.Sign != 0 {
		first = langruntime.CheckedI32(jsonbStorageGroup(layout.Weight))
		significant := 0
		position = langruntime.CheckedIndex(layout.First)
		for position < layout.End {
			if source.Characters[langruntime.CheckedAdd(node.TextStart, position)] != '.' {
				significant = langruntime.CheckedI32(langruntime.CheckedSignedAdd(significant, 1))
			}
			position = langruntime.CheckedAdd(position, 1)
		}
		last := jsonbStorageGroup(langruntime.CheckedSignedAdd(langruntime.CheckedSignedSubtract(layout.Weight, significant), 1))
		groups = langruntime.CheckedI32(langruntime.CheckedSignedAdd(langruntime.CheckedSignedSubtract(first, last), 1))
	}
	header := int64(8)
	if scale <= 63 && first >= langruntime.CheckedSignedNegate(64) && first <= 63 {
		header = int64(6)
	}
	size := langruntime.CheckedI64Add(header, langruntime.CheckedI64Multiply((int64(langruntime.CheckedI32(groups))), int64(2)))
	return jsonbStorageBounds(size, size)
}

func jsonbStorageCharacterIndex(source *JsonbPayload) jsonbStorageCharacters {
	nonAscii := []int{}
	utf8Extra := []int{}
	totalExtra := 0
	langruntime.CheckedAdd(len(utf8Extra), 1)
	utf8Extra = append(utf8Extra, langruntime.CheckedIndex(0))
	position := 0
	for position < len(source.Characters) {
		if int(langruntime.CheckedChar(source.Characters[position])) > 127 {
			langruntime.CheckedAdd(len(nonAscii), 1)
			nonAscii = append(nonAscii, langruntime.CheckedIndex(position))
			character := int(langruntime.CheckedChar(source.Characters[position]))
			totalExtra = langruntime.CheckedAdd(totalExtra, 1)
			if character >= 2048 {
				totalExtra = langruntime.CheckedAdd(totalExtra, 1)
			}
			if character >= 65536 {
				totalExtra = langruntime.CheckedAdd(totalExtra, 1)
			}
			langruntime.CheckedAdd(len(utf8Extra), 1)
			utf8Extra = append(utf8Extra, langruntime.CheckedIndex(totalExtra))
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	return jsonbStorageCharacters{nonAscii: nonAscii, utf8Extra: utf8Extra}
}

func jsonbStorageExtents(source *JsonbPayload, characters *jsonbStorageCharacters, utf8 bool) []jsonbStorageSize {
	sizes := []jsonbStorageSize{}
	index := 0
	for index < len(source.Nodes) {
		langruntime.CheckedAdd(len(sizes), 1)
		sizes = append(sizes, copyjsonbStorageSize(jsonbStorageSize{low: int64(0), high: int64(0), reachable: false}))
		index = langruntime.CheckedAdd(index, 1)
	}
	sizes[source.Root] = copyjsonbStorageSize(jsonbStorageBounds(int64(0), int64(0)))
	index = langruntime.CheckedIndex(1)
	for index < len(source.Nodes) {
		if sizes[index].reachable {
			child := source.Nodes[index].Child
			for child > 0 {
				sizes[child] = copyjsonbStorageSize(jsonbStorageBounds(int64(0), int64(0)))
				child = langruntime.CheckedIndex(source.Nodes[child].Next)
			}
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	uncertain := false
	index = langruntime.CheckedIndex(len(source.Nodes))
	for index > 1 {
		index = langruntime.CheckedIndex(langruntime.CheckedSubtract(index, 1))
		if sizes[index].reachable {
			node := source.Nodes[index]
			size := jsonbStorageBounds(int64(0), int64(0))
			if node.Kind == 3 {
				if node.TextStart == node.TextEnd {
					size = copyjsonbStorageSize(jsonbStorageBounds(int64(6), int64(16)))
				} else {
					size = copyjsonbStorageSize(jsonbStorageNumeric(source, node))
				}
			} else if node.Kind == 4 {
				size = copyjsonbStorageSize(jsonbStorageSpan(characters, node.TextStart, node.TextEnd, utf8))
			} else if node.Kind >= 5 {
				count := int64(0)
				keys := jsonbStorageBounds(int64(0), int64(0))
				nonempty := 0
				unicode := false
				child := node.Child
				for child > 0 {
					count = langruntime.CheckedI64Add(count, int64(1))
					if node.Kind == 6 {
						entry := source.Nodes[child]
						key := jsonbStorageSpan(characters, entry.KeyStart, entry.KeyEnd, utf8)
						if key.high != key.low {
							unicode = true
						}
						if entry.KeyEnd > entry.KeyStart {
							nonempty = langruntime.CheckedAdd(nonempty, 1)
						}
						keys = copyjsonbStorageSize(jsonbStorageAppend(keys, key, false, true))
					}
					child = langruntime.CheckedIndex(source.Nodes[child].Next)
				}
				ordered := utf8 || unicode == false || nonempty <= 1
				entries := int64(4)
				if node.Kind == 6 {
					entries = int64(8)
				}
				header := langruntime.CheckedI64Add(int64(4), langruntime.CheckedI64Multiply(count, entries))
				size = copyjsonbStorageSize(jsonbStorageAppend(jsonbStorageBounds(header, header), keys, false, true))
				child = langruntime.CheckedIndex(node.Child)
				for child > 0 {
					entry := source.Nodes[child]
					childSize := sizes[child]
					align := entry.Kind == 3 || entry.Kind >= 5
					if entry.Kind >= 5 {
						padding := jsonbStoragePadding(size, ordered)
						total := jsonbStorageBounds(langruntime.CheckedI64Add(childSize.low, padding.low), langruntime.CheckedI64Add(childSize.high, padding.high))
						decision := jsonbStorageDecision(total)
						if decision.Kind == BoolValueError {
							sizes[source.Root] = copyjsonbStorageSize(jsonbStorageBounds(langruntime.CheckedI64Add(jsonbStorageLimit, int64(1)), langruntime.CheckedI64Add(jsonbStorageLimit, int64(1))))
							return sizes
						}
						if decision == (BoolValue{Kind: BoolValueUnknown}) || decision == (BoolValue{Kind: BoolValueUnimplemented}) {
							uncertain = true
						}
					}
					size = copyjsonbStorageSize(jsonbStorageAppend(size, childSize, align, ordered))
					child = langruntime.CheckedIndex(entry.Next)
				}
				decision := jsonbStorageDecision(size)
				if decision.Kind == BoolValueError {
					sizes[source.Root] = copyjsonbStorageSize(jsonbStorageBounds(langruntime.CheckedI64Add(jsonbStorageLimit, int64(1)), langruntime.CheckedI64Add(jsonbStorageLimit, int64(1))))
					return sizes
				}
				if decision == (BoolValue{Kind: BoolValueUnknown}) || decision == (BoolValue{Kind: BoolValueUnimplemented}) {
					uncertain = true
				}
			}
			sizes[index] = copyjsonbStorageSize(size)
		}
	}
	root := sizes[source.Root]
	if source.Nodes[source.Root].Kind < 5 {
		root = copyjsonbStorageSize(jsonbStorageAppend(jsonbStorageBounds(int64(8), int64(8)), root, false, true))
	}
	if uncertain && root.high <= jsonbStorageLimit {
		root = copyjsonbStorageSize(jsonbStorageBounds(root.low, langruntime.CheckedI64Add(jsonbStorageLimit, int64(1))))
	}
	sizes[source.Root] = copyjsonbStorageSize(root)
	return sizes
}

func jsonbStorageLayout(source *JsonbPayload) jsonbStorageSize {
	characters := jsonbStorageCharacterIndex(source)
	sizes := jsonbStorageExtents(source, &characters, false)
	return sizes[source.Root]
}

func JsonbStorageAdmission(source *JsonbPayload) BoolValue {
	source = langruntime.CheckedBorrowed(source, CopyJsonbPayload)
	isObject := source.Root < len(source.Nodes) && source.Nodes[source.Root].Kind == 6
	return jsonbStorageDecisionKind(jsonbStorageLayout(source), isObject)
}

const JsonpathNodeRoot = 1

const JsonpathNodeCurrent = 2

const JsonpathNodeLast = 3

const JsonpathNodeString = 4

const JsonpathNodeNumber = 5

const JsonpathNodeKey = 10

const JsonpathNodeIndex = 13

const JsonpathNodeSubscript = 14

const JsonpathNodeDescendant = 15

const JsonpathNodeFilter = 16

const JsonpathNodePlus = 20

const JsonpathNodeMinus = 21

const JsonpathNodeAdd = 22

const JsonpathNodeStarts = 35

const JsonpathNodeRegex = 36

const JsonpathNodeMethod = 100

type JsonpathNode struct {
	Kind      int
	Next      int
	Left      int
	Right     int
	TextStart int
	TextEnd   int
	First     int
	Last      int
	Flags     int
}

func CopyJsonpathNode(value JsonpathNode) JsonpathNode {
	return JsonpathNode{Kind: langruntime.CheckedI32(value.Kind), Next: langruntime.CheckedIndex(value.Next), Left: langruntime.CheckedIndex(value.Left), Right: langruntime.CheckedIndex(value.Right), TextStart: langruntime.CheckedIndex(value.TextStart), TextEnd: langruntime.CheckedIndex(value.TextEnd), First: langruntime.CheckedI32(value.First), Last: langruntime.CheckedI32(value.Last), Flags: langruntime.CheckedI32(value.Flags)}
}

type JsonpathPayload struct {
	Characters []rune
	Nodes      []JsonpathNode
	Root       int
	Lax        bool
}

func CopyJsonpathPayload(value JsonpathPayload) JsonpathPayload {
	return JsonpathPayload{Characters: langruntime.CheckedChars(value.Characters), Nodes: langruntime.CheckedStructs(value.Nodes, CopyJsonpathNode), Root: langruntime.CheckedIndex(value.Root), Lax: value.Lax}
}

type JsonpathValueKind uint8

const (
	JsonpathValueUnknown JsonpathValueKind = iota
	JsonpathValueUnimplemented
	JsonpathValueNull
	JsonpathValueValue
	JsonpathValueStoredText
	JsonpathValueError
)

type JsonpathValue struct {
	Kind       JsonpathValueKind
	Value      JsonpathPayload
	StoredText string
	Error      SqlError
}

func CopyJsonpathValue(value JsonpathValue) JsonpathValue {
	switch value.Kind {
	case JsonpathValueUnknown:
		return JsonpathValue{Kind: JsonpathValueUnknown}
	case JsonpathValueUnimplemented:
		return JsonpathValue{Kind: JsonpathValueUnimplemented}
	case JsonpathValueNull:
		return JsonpathValue{Kind: JsonpathValueNull}
	case JsonpathValueValue:
		return JsonpathValue{Kind: JsonpathValueValue, Value: CopyJsonpathPayload(value.Value)}
	case JsonpathValueStoredText:
		return JsonpathValue{Kind: JsonpathValueStoredText, StoredText: langruntime.CheckedString(value.StoredText)}
	case JsonpathValueError:
		return JsonpathValue{Kind: JsonpathValueError, Error: value.Error}
	}
	panic("unknown enum variant")
}

func jsonpathAccessorKind(kind int) bool {
	kind = langruntime.CheckedI32(kind)
	return (kind >= JsonpathNodeKey && kind <= JsonpathNodeIndex) || kind == JsonpathNodeDescendant || kind == JsonpathNodeFilter || kind >= JsonpathNodeMethod
}

func jsonpathMethodArity(kind int) int {
	kind = langruntime.CheckedI32(kind)
	if kind == 102 || kind == 108 || kind == 111 || kind == 114 || kind == 116 || kind == 123 || kind == 129 || kind == 115 || kind == 122 || kind == 104 || kind == 125 || kind == 118 || kind == 121 {
		return 0
	}
	if kind == 128 {
		return 1
	}
	if kind == 109 || kind == 126 || kind == 130 || kind == 132 {
		return 2
	}
	if kind == 124 {
		return 3
	}
	return langruntime.CheckedSignedNegate(1)
}

func jsonpathPayloadNodeValid(value *JsonpathPayload, index int) bool {
	index = langruntime.CheckedIndex(index)
	node := value.Nodes[index]
	if node.Next >= len(value.Nodes) || node.Left >= len(value.Nodes) || node.Right >= len(value.Nodes) || node.TextStart > node.TextEnd || node.TextEnd > len(value.Characters) {
		return false
	}
	kind := node.Kind
	if kind < JsonpathNodeRoot || (kind > JsonpathNodeRegex && kind < JsonpathNodeMethod) {
		return false
	}
	if kind == JsonpathNodeNumber {
		text := langruntime.NewTextBuffer("")
		position := node.TextStart
		negative := false
		if position < node.TextEnd && value.Characters[position] == '-' {
			negative = true
			text = append(text, string(langruntime.CheckedChar('-'))...)
			position = langruntime.CheckedAdd(position, 1)
		}
		begin := position
		point := false
		nonzero := false
		fraction := 0
		for position < node.TextEnd {
			character := value.Characters[position]
			if character == '.' {
				if point || position == begin || langruntime.CheckedAdd(position, 1) == node.TextEnd {
					return false
				}
				point = true
			} else if int(langruntime.CheckedChar(character)) >= 48 && int(langruntime.CheckedChar(character)) <= 57 {
				if character != '0' {
					nonzero = true
				}
				if point {
					fraction = langruntime.CheckedAdd(fraction, 1)
				}
				if position == begin && character == '0' && langruntime.CheckedAdd(position, 1) < node.TextEnd && value.Characters[langruntime.CheckedAdd(position, 1)] != '.' {
					return false
				}
			} else {
				return false
			}
			text = append(text, string(langruntime.CheckedChar(character))...)
			position = langruntime.CheckedAdd(position, 1)
		}
		if begin == node.TextEnd || (negative && nonzero == false) || fraction > 16383 {
			return false
		}
		parts := NumericParts(string(text))
		if parts.Valid == false || parts.Special != 1 || parts.Weight > 131072 {
			return false
		}
	}
	if kind == JsonpathNodeRegex {
		return node.Left > 0 && node.Right == 0 && node.Flags >= 0 && node.Flags <= 31 && (langruntime.CheckedSignedRemainder((langruntime.CheckedSignedDivide(node.Flags, 8)), 2) == 0 || node.Flags >= 16)
	}
	if kind >= JsonpathNodeMethod {
		arity := jsonpathMethodArity(kind)
		if arity < 0 {
			return false
		}
		if arity == 0 {
			return node.Left == 0 && node.Right == 0
		}
		if arity < 3 && node.Right != 0 {
			return false
		}
		if node.Left == 0 {
			return node.Right == 0
		}
		left := value.Nodes[node.Left]
		argumentKind := JsonpathNodeNumber
		if arity == 1 {
			argumentKind = langruntime.CheckedI32(JsonpathNodeString)
		}
		if left.Kind != argumentKind || left.Next != 0 {
			return false
		}
		if node.Right > 0 {
			right := value.Nodes[node.Right]
			if right.Kind != JsonpathNodeNumber || right.Next != 0 {
				return false
			}
		}
		return true
	}
	if kind >= JsonpathNodeAdd && kind <= JsonpathNodeStarts {
		return node.Left > 0 && node.Right > 0
	}
	if kind == JsonpathNodeSubscript {
		return node.Left > 0
	}
	if kind == JsonpathNodeIndex || (kind >= JsonpathNodeFilter && kind <= JsonpathNodeMinus) {
		if (kind == JsonpathNodePlus || kind == JsonpathNodeMinus) && node.Left > 0 {
			child := value.Nodes[node.Left]
			if child.Kind == JsonpathNodeNumber && child.Next == 0 {
				return false
			}
		}
		return node.Left > 0 && node.Right == 0
	}
	if kind == JsonpathNodeDescendant && (node.First < langruntime.CheckedSignedNegate(1) || node.Last < langruntime.CheckedSignedNegate(1)) {
		return false
	}
	return node.Left == 0 && node.Right == 0
}

type jsonpathBoundaryVisit struct {
	node      int
	filters   int
	subscript bool
	accessor  bool
	list      bool
}

func copyjsonpathBoundaryVisit(value jsonpathBoundaryVisit) jsonpathBoundaryVisit {
	return jsonpathBoundaryVisit{node: langruntime.CheckedIndex(value.node), filters: langruntime.CheckedIndex(value.filters), subscript: value.subscript, accessor: value.accessor, list: value.list}
}

type ArrayElementKind uint8

const (
	ArrayElementUnknown ArrayElementKind = iota
	ArrayElementUnimplemented
	ArrayElementNull
	ArrayElementError
	ArrayElementInt2
	ArrayElementInt4
	ArrayElementInt8
	ArrayElementTimestamp
	ArrayElementTimestamptz
	ArrayElementEnum
	ArrayElementDate
	ArrayElementText
	ArrayElementBool
	ArrayElementNumeric
	ArrayElementJson
	ArrayElementJsonNonNull
	ArrayElementJsonb
	ArrayElementJsonbNonNull
	ArrayElementNetwork
	ArrayElementBit
	ArrayElementBytea
	ArrayElementMacaddr
	ArrayElementMacaddr8
	ArrayElementUuid
	ArrayElementFloat4
	ArrayElementFloat8
	ArrayElementTime
	ArrayElementTimetz
	ArrayElementInterval
	ArrayElementPoint
	ArrayElementLine
	ArrayElementLseg
	ArrayElementBox
	ArrayElementPath
	ArrayElementPolygon
	ArrayElementCircle
	ArrayElementMoney
	ArrayElementInternalChar
	ArrayElementOid
	ArrayElementXid
	ArrayElementCid
	ArrayElementSnapshot
	ArrayElementXid8
	ArrayElementPgLsn
	ArrayElementTid
	ArrayElementJsonpath
	ArrayElementJsonpathStoredText
	ArrayElementArray
	ArrayElementFloat4UnspecifiedNan
	ArrayElementFloat8UnspecifiedNan
	ArrayElementByteaUnspecified
	ArrayElementBoxNonNull
	ArrayElementRange
	ArrayElementMultirange
	ArrayElementComposite
	ArrayElementXml
	ArrayElementXmlRenderedText
	ArrayElementXmlNonNull
	ArrayElementTextNonNull
	ArrayElementAclitem
	ArrayElementTsvector
	ArrayElementTsquery
	ArrayElementAclitemCatalog
)

type ArrayElement struct {
	Kind               ArrayElementKind
	Error              SqlError
	Int2               int
	Int4               int
	Int8               int64
	Timestamp          int64
	Timestamptz        int64
	Enum               EnumPayload
	Date               int
	Text               string
	Bool               bool
	Numeric            string
	Json               JsonPayload
	Jsonb              JsonbPayload
	JsonbNonNull       JsonbKnowledge
	Network            NetworkAddress
	Bit                string
	Bytea              string
	Macaddr            MacAddress
	Macaddr8           MacAddress
	Uuid               Uuid
	Float4             int
	Float8             int64
	Time               int64
	Timetz             TimetzPayload
	Interval           IntervalPayload
	Point              PointPayload
	Line               LinePayload
	Lseg               LsegPayload
	Box                BoxPayload
	Path               PathPayload
	Polygon            PolygonPayload
	Circle             CirclePayload
	Money              int64
	InternalChar       int
	Oid                int64
	Xid                int64
	Cid                int64
	Snapshot           SnapshotPayload
	Xid8               int64
	PgLsn              int64
	Tid                int64
	Jsonpath           JsonpathPayload
	JsonpathStoredText string
	Array              ArrayPayload
	ByteaUnspecified   int
	Range              RangePayload
	Multirange         MultirangePayload
	Composite          CompositePayload
	Xml                string
	XmlRenderedText    string
	XmlNonNull         XmlKnowledge
	Aclitem            AclitemPayload
	Tsvector           TsvectorPayload
	Tsquery            TsqueryPayload
	AclitemCatalog     AclitemCatalogPayload
}

func CopyArrayElement(value ArrayElement) ArrayElement {
	switch value.Kind {
	case ArrayElementUnknown:
		return ArrayElement{Kind: ArrayElementUnknown}
	case ArrayElementUnimplemented:
		return ArrayElement{Kind: ArrayElementUnimplemented}
	case ArrayElementNull:
		return ArrayElement{Kind: ArrayElementNull}
	case ArrayElementError:
		return ArrayElement{Kind: ArrayElementError, Error: value.Error}
	case ArrayElementInt2:
		return ArrayElement{Kind: ArrayElementInt2, Int2: langruntime.CheckedI32(value.Int2)}
	case ArrayElementInt4:
		return ArrayElement{Kind: ArrayElementInt4, Int4: langruntime.CheckedI32(value.Int4)}
	case ArrayElementInt8:
		return ArrayElement{Kind: ArrayElementInt8, Int8: value.Int8}
	case ArrayElementTimestamp:
		return ArrayElement{Kind: ArrayElementTimestamp, Timestamp: value.Timestamp}
	case ArrayElementTimestamptz:
		return ArrayElement{Kind: ArrayElementTimestamptz, Timestamptz: value.Timestamptz}
	case ArrayElementEnum:
		return ArrayElement{Kind: ArrayElementEnum, Enum: value.Enum}
	case ArrayElementDate:
		return ArrayElement{Kind: ArrayElementDate, Date: langruntime.CheckedI32(value.Date)}
	case ArrayElementText:
		return ArrayElement{Kind: ArrayElementText, Text: langruntime.CheckedString(value.Text)}
	case ArrayElementBool:
		return ArrayElement{Kind: ArrayElementBool, Bool: value.Bool}
	case ArrayElementNumeric:
		return ArrayElement{Kind: ArrayElementNumeric, Numeric: langruntime.CheckedString(value.Numeric)}
	case ArrayElementJson:
		return ArrayElement{Kind: ArrayElementJson, Json: value.Json}
	case ArrayElementJsonNonNull:
		return ArrayElement{Kind: ArrayElementJsonNonNull}
	case ArrayElementJsonb:
		return ArrayElement{Kind: ArrayElementJsonb, Jsonb: CopyJsonbPayload(value.Jsonb)}
	case ArrayElementJsonbNonNull:
		return ArrayElement{Kind: ArrayElementJsonbNonNull, JsonbNonNull: CopyJsonbKnowledge(value.JsonbNonNull)}
	case ArrayElementNetwork:
		return ArrayElement{Kind: ArrayElementNetwork, Network: value.Network}
	case ArrayElementBit:
		return ArrayElement{Kind: ArrayElementBit, Bit: langruntime.CheckedString(value.Bit)}
	case ArrayElementBytea:
		return ArrayElement{Kind: ArrayElementBytea, Bytea: langruntime.CheckedString(value.Bytea)}
	case ArrayElementMacaddr:
		return ArrayElement{Kind: ArrayElementMacaddr, Macaddr: value.Macaddr}
	case ArrayElementMacaddr8:
		return ArrayElement{Kind: ArrayElementMacaddr8, Macaddr8: value.Macaddr8}
	case ArrayElementUuid:
		return ArrayElement{Kind: ArrayElementUuid, Uuid: value.Uuid}
	case ArrayElementFloat4:
		return ArrayElement{Kind: ArrayElementFloat4, Float4: langruntime.CheckedI32(value.Float4)}
	case ArrayElementFloat8:
		return ArrayElement{Kind: ArrayElementFloat8, Float8: value.Float8}
	case ArrayElementTime:
		return ArrayElement{Kind: ArrayElementTime, Time: value.Time}
	case ArrayElementTimetz:
		return ArrayElement{Kind: ArrayElementTimetz, Timetz: value.Timetz}
	case ArrayElementInterval:
		return ArrayElement{Kind: ArrayElementInterval, Interval: value.Interval}
	case ArrayElementPoint:
		return ArrayElement{Kind: ArrayElementPoint, Point: value.Point}
	case ArrayElementLine:
		return ArrayElement{Kind: ArrayElementLine, Line: value.Line}
	case ArrayElementLseg:
		return ArrayElement{Kind: ArrayElementLseg, Lseg: value.Lseg}
	case ArrayElementBox:
		return ArrayElement{Kind: ArrayElementBox, Box: value.Box}
	case ArrayElementPath:
		return ArrayElement{Kind: ArrayElementPath, Path: CopyPathPayload(value.Path)}
	case ArrayElementPolygon:
		return ArrayElement{Kind: ArrayElementPolygon, Polygon: CopyPolygonPayload(value.Polygon)}
	case ArrayElementCircle:
		return ArrayElement{Kind: ArrayElementCircle, Circle: value.Circle}
	case ArrayElementMoney:
		return ArrayElement{Kind: ArrayElementMoney, Money: value.Money}
	case ArrayElementInternalChar:
		return ArrayElement{Kind: ArrayElementInternalChar, InternalChar: langruntime.CheckedI32(value.InternalChar)}
	case ArrayElementOid:
		return ArrayElement{Kind: ArrayElementOid, Oid: value.Oid}
	case ArrayElementXid:
		return ArrayElement{Kind: ArrayElementXid, Xid: value.Xid}
	case ArrayElementCid:
		return ArrayElement{Kind: ArrayElementCid, Cid: value.Cid}
	case ArrayElementSnapshot:
		return ArrayElement{Kind: ArrayElementSnapshot, Snapshot: CopySnapshotPayload(value.Snapshot)}
	case ArrayElementXid8:
		return ArrayElement{Kind: ArrayElementXid8, Xid8: value.Xid8}
	case ArrayElementPgLsn:
		return ArrayElement{Kind: ArrayElementPgLsn, PgLsn: value.PgLsn}
	case ArrayElementTid:
		return ArrayElement{Kind: ArrayElementTid, Tid: value.Tid}
	case ArrayElementJsonpath:
		return ArrayElement{Kind: ArrayElementJsonpath, Jsonpath: CopyJsonpathPayload(value.Jsonpath)}
	case ArrayElementJsonpathStoredText:
		return ArrayElement{Kind: ArrayElementJsonpathStoredText, JsonpathStoredText: langruntime.CheckedString(value.JsonpathStoredText)}
	case ArrayElementArray:
		return ArrayElement{Kind: ArrayElementArray, Array: CopyArrayPayload(value.Array)}
	case ArrayElementFloat4UnspecifiedNan:
		return ArrayElement{Kind: ArrayElementFloat4UnspecifiedNan}
	case ArrayElementFloat8UnspecifiedNan:
		return ArrayElement{Kind: ArrayElementFloat8UnspecifiedNan}
	case ArrayElementByteaUnspecified:
		return ArrayElement{Kind: ArrayElementByteaUnspecified, ByteaUnspecified: langruntime.CheckedI32(value.ByteaUnspecified)}
	case ArrayElementBoxNonNull:
		return ArrayElement{Kind: ArrayElementBoxNonNull}
	case ArrayElementRange:
		return ArrayElement{Kind: ArrayElementRange, Range: CopyRangePayload(value.Range)}
	case ArrayElementMultirange:
		return ArrayElement{Kind: ArrayElementMultirange, Multirange: CopyMultirangePayload(value.Multirange)}
	case ArrayElementComposite:
		return ArrayElement{Kind: ArrayElementComposite, Composite: CopyCompositePayload(value.Composite)}
	case ArrayElementXml:
		return ArrayElement{Kind: ArrayElementXml, Xml: langruntime.CheckedString(value.Xml)}
	case ArrayElementXmlRenderedText:
		return ArrayElement{Kind: ArrayElementXmlRenderedText, XmlRenderedText: langruntime.CheckedString(value.XmlRenderedText)}
	case ArrayElementXmlNonNull:
		return ArrayElement{Kind: ArrayElementXmlNonNull, XmlNonNull: value.XmlNonNull}
	case ArrayElementTextNonNull:
		return ArrayElement{Kind: ArrayElementTextNonNull}
	case ArrayElementAclitem:
		return ArrayElement{Kind: ArrayElementAclitem, Aclitem: value.Aclitem}
	case ArrayElementTsvector:
		return ArrayElement{Kind: ArrayElementTsvector, Tsvector: CopyTsvectorPayload(value.Tsvector)}
	case ArrayElementTsquery:
		return ArrayElement{Kind: ArrayElementTsquery, Tsquery: CopyTsqueryPayload(value.Tsquery)}
	case ArrayElementAclitemCatalog:
		return ArrayElement{Kind: ArrayElementAclitemCatalog, AclitemCatalog: value.AclitemCatalog}
	}
	panic("unknown enum variant")
}

func ArrayElementFamily(input ArrayElement) int {
	input = CopyArrayElement(input)
	if input.Kind == ArrayElementJsonbNonNull {
		maximum := CopyJsonbKnowledge(input.JsonbNonNull)
		_ = maximum
		return 12
	}
	if input.Kind == ArrayElementJsonNonNull {
		return 11
	}
	if input.Kind == ArrayElementAclitemCatalog {
		return 46
	}
	if input.Kind == ArrayElementTsquery {
		return 48
	}
	if input.Kind == ArrayElementTsvector {
		return 47
	}
	if input.Kind == ArrayElementAclitem {
		return 46
	}
	if input.Kind == ArrayElementTextNonNull {
		return 8
	}
	if input.Kind == ArrayElementXmlNonNull {
		return 45
	}
	if input.Kind == ArrayElementXml {
		return 45
	}
	if input.Kind == ArrayElementXmlRenderedText {
		return 45
	}
	if input.Kind == ArrayElementComposite {
		return 44
	}
	if input.Kind == ArrayElementMultirange {
		return 43
	}
	if input.Kind == ArrayElementRange {
		return 42
	}
	if input.Kind == ArrayElementArray {
		return 41
	}
	if input.Kind == ArrayElementInt2 {
		return 1
	}
	if input.Kind == ArrayElementInt4 {
		return 2
	}
	if input.Kind == ArrayElementInt8 {
		return 3
	}
	if input.Kind == ArrayElementTimestamp {
		return 4
	}
	if input.Kind == ArrayElementTimestamptz {
		return 5
	}
	if input.Kind == ArrayElementEnum {
		return 6
	}
	if input.Kind == ArrayElementDate {
		return 7
	}
	if input.Kind == ArrayElementText {
		return 8
	}
	if input.Kind == ArrayElementBool {
		return 9
	}
	if input.Kind == ArrayElementNumeric {
		return 10
	}
	if input.Kind == ArrayElementJson {
		return 11
	}
	if input.Kind == ArrayElementJsonb {
		return 12
	}
	if input.Kind == ArrayElementNetwork {
		return 13
	}
	if input.Kind == ArrayElementBit {
		return 14
	}
	if input.Kind == ArrayElementBytea {
		return 15
	}
	if input.Kind == ArrayElementMacaddr {
		return 16
	}
	if input.Kind == ArrayElementMacaddr8 {
		return 17
	}
	if input.Kind == ArrayElementUuid {
		return 18
	}
	if input.Kind == ArrayElementFloat4 {
		return 19
	}
	if input.Kind == ArrayElementFloat8 {
		return 20
	}
	if input.Kind == ArrayElementTime {
		return 21
	}
	if input.Kind == ArrayElementTimetz {
		return 22
	}
	if input.Kind == ArrayElementInterval {
		return 23
	}
	if input.Kind == ArrayElementPoint {
		return 24
	}
	if input.Kind == ArrayElementLine {
		return 25
	}
	if input.Kind == ArrayElementLseg {
		return 26
	}
	if input.Kind == ArrayElementBox {
		return 27
	}
	if input.Kind == ArrayElementPath {
		return 28
	}
	if input.Kind == ArrayElementPolygon {
		return 29
	}
	if input.Kind == ArrayElementCircle {
		return 30
	}
	if input.Kind == ArrayElementMoney {
		return 31
	}
	if input.Kind == ArrayElementInternalChar {
		return 32
	}
	if input.Kind == ArrayElementOid {
		return 33
	}
	if input.Kind == ArrayElementXid {
		return 34
	}
	if input.Kind == ArrayElementCid {
		return 35
	}
	if input.Kind == ArrayElementSnapshot {
		return 36
	}
	if input.Kind == ArrayElementXid8 {
		return 37
	}
	if input.Kind == ArrayElementPgLsn {
		return 38
	}
	if input.Kind == ArrayElementTid {
		return 39
	}
	if input.Kind == ArrayElementJsonpathStoredText {
		return 40
	}
	if input.Kind == ArrayElementJsonpath {
		return 40
	}
	if input.Kind == ArrayElementFloat4UnspecifiedNan {
		return 19
	}
	if input.Kind == ArrayElementFloat8UnspecifiedNan {
		return 20
	}
	if input.Kind == ArrayElementByteaUnspecified {
		return 15
	}
	if input.Kind == ArrayElementBoxNonNull {
		return 27
	}
	return 0
}

func ArrayElementFromArray(input ArrayValue) ArrayElement {
	input = CopyArrayValue(input)
	unresolvedFlavor := 0
	if input.Kind == ArrayValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == ArrayValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == ArrayValueValue {
		value := CopyArrayPayload(input.Value)
		return ArrayElement{Kind: ArrayElementArray, Array: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromInt8(input Int8Value) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == Int8ValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == Int8ValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == Int8ValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == Int8ValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == Int8ValueValue {
		value := input.Value
		return ArrayElement{Kind: ArrayElementInt8, Int8: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromTimestamp(input TimestampValue) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == TimestampValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == TimestampValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == TimestampValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == TimestampValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == TimestampValueValue {
		value := input.Value
		return ArrayElement{Kind: ArrayElementTimestamp, Timestamp: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromTimestamptz(input TimestamptzValue) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == TimestamptzValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == TimestamptzValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == TimestamptzValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == TimestamptzValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == TimestamptzValueValue {
		value := input.Value
		return ArrayElement{Kind: ArrayElementTimestamptz, Timestamptz: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromEnum(input EnumValue) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == EnumValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == EnumValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == EnumValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == EnumValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == EnumValueValue {
		value := input.Value
		return ArrayElement{Kind: ArrayElementEnum, Enum: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromDate(input DateValue) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == DateValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == DateValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == DateValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == DateValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == DateValueValue {
		value := langruntime.CheckedI32(input.Value)
		return ArrayElement{Kind: ArrayElementDate, Date: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromText(input TextValue) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == TextValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == TextValueNonNull {
		if unresolvedFlavor < 1 {
			unresolvedFlavor = langruntime.CheckedI32(1)
		}
	}
	if input.Kind == TextValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input == (TextValue{Kind: TextValueNonNull}) {
		return ArrayElement{Kind: ArrayElementTextNonNull}
	}
	if input.Kind == TextValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == TextValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == TextValueValue {
		value := langruntime.CheckedString(input.Value)
		return ArrayElement{Kind: ArrayElementText, Text: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromNumeric(input NumericValue) ArrayElement {
	input = CopyNumericValue(input)
	unresolvedFlavor := 0
	if input.Kind == NumericValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == NumericValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == NumericValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == NumericValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == NumericValueValue {
		value := CopyNumericVar(input.Value)
		return ArrayElement{Kind: ArrayElementNumeric, Numeric: NumericText(&value)}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromJsonb(input JsonbValue) ArrayElement {
	input = CopyJsonbValue(input)
	unresolvedFlavor := 0
	if input.Kind == JsonbValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == JsonbValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == JsonbValueNonNull {
		maximum := CopyJsonbKnowledge(input.NonNull)
		return ArrayElement{Kind: ArrayElementJsonbNonNull, JsonbNonNull: maximum}
	}
	if input.Kind == JsonbValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == JsonbValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == JsonbValueValue {
		value := CopyJsonbPayload(input.Value)
		return ArrayElement{Kind: ArrayElementJsonb, Jsonb: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromInterval(input IntervalValue) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == IntervalValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == IntervalValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == IntervalValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == IntervalValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == IntervalValueValue {
		value := input.Value
		return ArrayElement{Kind: ArrayElementInterval, Interval: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromPath(input PathValue) ArrayElement {
	input = CopyPathValue(input)
	unresolvedFlavor := 0
	if input.Kind == PathValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == PathValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == PathValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == PathValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == PathValueValue {
		value := CopyPathPayload(input.Value)
		return ArrayElement{Kind: ArrayElementPath, Path: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromPolygon(input PolygonValue) ArrayElement {
	input = CopyPolygonValue(input)
	unresolvedFlavor := 0
	if input.Kind == PolygonValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == PolygonValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == PolygonValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == PolygonValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == PolygonValueValue {
		value := CopyPolygonPayload(input.Value)
		return ArrayElement{Kind: ArrayElementPolygon, Polygon: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromXid(input XidValue) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == XidValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == XidValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == XidValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == XidValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == XidValueValue {
		value := input.Value
		return ArrayElement{Kind: ArrayElementXid, Xid: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromCid(input CidValue) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == CidValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == CidValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == CidValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == CidValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == CidValueValue {
		value := input.Value
		return ArrayElement{Kind: ArrayElementCid, Cid: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromSnapshot(input SnapshotValue) ArrayElement {
	input = CopySnapshotValue(input)
	unresolvedFlavor := 0
	if input.Kind == SnapshotValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == SnapshotValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == SnapshotValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == SnapshotValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == SnapshotValueValue {
		value := CopySnapshotPayload(input.Value)
		return ArrayElement{Kind: ArrayElementSnapshot, Snapshot: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromJsonpath(input JsonpathValue) ArrayElement {
	input = CopyJsonpathValue(input)
	unresolvedFlavor := 0
	if input.Kind == JsonpathValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == JsonpathValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == JsonpathValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == JsonpathValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == JsonpathValueStoredText {
		value := langruntime.CheckedString(input.StoredText)
		return ArrayElement{Kind: ArrayElementJsonpathStoredText, JsonpathStoredText: value}
	}
	if input.Kind == JsonpathValueValue {
		value := CopyJsonpathPayload(input.Value)
		return ArrayElement{Kind: ArrayElementJsonpath, Jsonpath: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromRange(input RangeValue) ArrayElement {
	input = CopyRangeValue(input)
	unresolvedFlavor := 0
	if input.Kind == RangeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == RangeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == RangeValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == RangeValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == RangeValueValue {
		value := CopyRangePayload(input.Value)
		return ArrayElement{Kind: ArrayElementRange, Range: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementToRange(input ArrayElement) RangeValue {
	input = CopyArrayElement(input)
	unresolvedFlavor := 0
	if input.Kind == ArrayElementUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayElementUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayElementError {
		error := input.Error
		return RangeValue{Kind: RangeValueError, Error: error}
	}
	if input.Kind == ArrayElementNull {
		return RangeValue{Kind: RangeValueNull}
	}
	if input.Kind == ArrayElementRange {
		value := CopyRangePayload(input.Range)
		return MakeCoercedRangeValue(value)
	}
	return RangeUnresolved(unresolvedFlavor)
}

func ArrayElementFromMultirange(input MultirangeValue) ArrayElement {
	input = CopyMultirangeValue(input)
	unresolvedFlavor := 0
	if input.Kind == MultirangeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == MultirangeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == MultirangeValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == MultirangeValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == MultirangeValueValue {
		value := CopyMultirangePayload(input.Value)
		return ArrayElement{Kind: ArrayElementMultirange, Multirange: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromXml(input XmlValue) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == XmlValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == XmlValueNonNull {
		if unresolvedFlavor < 1 {
			unresolvedFlavor = langruntime.CheckedI32(1)
		}
	}
	if input.Kind == XmlValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == XmlValueNonNull {
		knowledge := input.NonNull
		checked := MakeXmlKnowledge(knowledge.Document, knowledge.Content)
		if checked.Kind == XmlValueNonNull {
			actual := checked.NonNull
			return ArrayElement{Kind: ArrayElementXmlNonNull, XmlNonNull: actual}
		}
		return ArrayElementUnresolved(unresolvedFlavor)
	}
	if input.Kind == XmlValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == XmlValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == XmlValueValue {
		value := langruntime.CheckedString(input.Value)
		return ArrayElement{Kind: ArrayElementXml, Xml: value}
	}
	if input.Kind == XmlValueRenderedText {
		value := langruntime.CheckedString(input.RenderedText)
		return ArrayElement{Kind: ArrayElementXmlRenderedText, XmlRenderedText: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromAclitem(input AclitemValue) ArrayElement {
	unresolvedFlavor := 0
	if input.Kind == AclitemValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == AclitemValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == AclitemValueCatalog {
		value := input.Catalog
		return ArrayElement{Kind: ArrayElementAclitemCatalog, AclitemCatalog: value}
	}
	if input.Kind == AclitemValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input == (AclitemValue{Kind: AclitemValueNull}) {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == AclitemValueValue {
		value := input.Value
		return ArrayElement{Kind: ArrayElementAclitem, Aclitem: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromTsvector(input TsvectorValue) ArrayElement {
	input = CopyTsvectorValue(input)
	unresolvedFlavor := 0
	if input.Kind == TsvectorValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == TsvectorValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == TsvectorValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == TsvectorValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == TsvectorValueValue {
		value := CopyTsvectorPayload(input.Value)
		return ArrayElement{Kind: ArrayElementTsvector, Tsvector: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementFromTsquery(input TsqueryValue) ArrayElement {
	input = CopyTsqueryValue(input)
	unresolvedFlavor := 0
	if input.Kind == TsqueryValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == TsqueryValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == TsqueryValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == TsqueryValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == TsqueryValueValue {
		value := CopyTsqueryPayload(input.Value)
		return ArrayElement{Kind: ArrayElementTsquery, Tsquery: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

type CompositePayload struct {
	TypeName string
	Fields   []ArrayElement
}

func CopyCompositePayload(value CompositePayload) CompositePayload {
	return CompositePayload{TypeName: langruntime.CheckedString(value.TypeName), Fields: langruntime.CheckedStructs(value.Fields, CopyArrayElement)}
}

type CompositeValueKind uint8

const (
	CompositeValueUnknown CompositeValueKind = iota
	CompositeValueUnimplemented
	CompositeValueNull
	CompositeValueError
	CompositeValueValue
)

type CompositeValue struct {
	Kind  CompositeValueKind
	Error SqlError
	Value CompositePayload
}

func CopyCompositeValue(value CompositeValue) CompositeValue {
	switch value.Kind {
	case CompositeValueUnknown:
		return CompositeValue{Kind: CompositeValueUnknown}
	case CompositeValueUnimplemented:
		return CompositeValue{Kind: CompositeValueUnimplemented}
	case CompositeValueNull:
		return CompositeValue{Kind: CompositeValueNull}
	case CompositeValueError:
		return CompositeValue{Kind: CompositeValueError, Error: value.Error}
	case CompositeValueValue:
		return CompositeValue{Kind: CompositeValueValue, Value: CopyCompositePayload(value.Value)}
	}
	panic("unknown enum variant")
}

func CompositeUnknown() CompositeValue {
	return CompositeValue{Kind: CompositeValueUnknown}
}

func CompositeNull() CompositeValue {
	return CompositeValue{Kind: CompositeValueNull}
}

func MakeCompositeValue(input CompositePayload) CompositeValue {
	input = CopyCompositePayload(input)
	unresolvedFlavor := 0
	identity := []rune(input.TypeName)
	if len(identity) == 0 || len(input.Fields) > 2147483647 {
		return CompositeUnresolved(unresolvedFlavor)
	}
	index := 0
	for index < len(identity) {
		if identity[index] == '\x00' {
			return CompositeUnresolved(unresolvedFlavor)
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	fields := input.Fields
	index = langruntime.CheckedIndex(0)
	for index < len(fields) {
		source := CopyArrayElement(fields[index])
		checked := arrayCoercedOwnedElement(CopyArrayElement(source))
		if checked.Kind == ArrayElementError {
			error := checked.Error
			return CompositeValue{Kind: CompositeValueError, Error: error}
		}
		checkedUnresolved := false
		if checked.Kind == ArrayElementUnknown {
			checkedUnresolved = true
		}
		if checked.Kind == ArrayElementUnimplemented {
			checkedUnresolved = true
		}
		if checkedUnresolved {
			family := ArrayElementFamily(source)
			if family >= 41 && family <= 44 {
				return CompositeUnresolved(unresolvedFlavor)
			}
		}
		fields[index] = CopyArrayElement(checked)
		index = langruntime.CheckedAdd(index, 1)
	}
	return CompositeValue{Kind: CompositeValueValue, Value: CompositePayload{TypeName: input.TypeName, Fields: fields}}
}

func MakeCompositeFields(typeName string) CompositeValue {
	typeName = langruntime.CheckedString(typeName)
	fields := []ArrayElement{}
	return MakeCompositeValue(CompositePayload{TypeName: typeName, Fields: fields})
}

func AppendCompositeField(input CompositeValue, field ArrayElement) CompositeValue {
	input = CopyCompositeValue(input)
	field = CopyArrayElement(field)
	if input.Kind == CompositeValueValue {
		value := CopyCompositePayload(input.Value)
		fields := value.Fields
		langruntime.CheckedAdd(len(fields), 1)
		fields = append(fields, CopyArrayElement(field))
		return MakeCompositeValue(CompositePayload{TypeName: value.TypeName, Fields: fields})
	}
	return input
}

func ArrayElementFromComposite(input CompositeValue) ArrayElement {
	input = CopyCompositeValue(input)
	unresolvedFlavor := 0
	if input.Kind == CompositeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == CompositeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == CompositeValueError {
		error := input.Error
		return ArrayElement{Kind: ArrayElementError, Error: error}
	}
	if input.Kind == CompositeValueNull {
		return ArrayElement{Kind: ArrayElementNull}
	}
	if input.Kind == CompositeValueValue {
		value := CopyCompositePayload(input.Value)
		return ArrayElement{Kind: ArrayElementComposite, Composite: value}
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func ArrayElementToComposite(input ArrayElement) CompositeValue {
	input = CopyArrayElement(input)
	unresolvedFlavor := 0
	if input.Kind == ArrayElementUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayElementUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayElementError {
		error := input.Error
		return CompositeValue{Kind: CompositeValueError, Error: error}
	}
	if input.Kind == ArrayElementNull {
		return CompositeValue{Kind: CompositeValueNull}
	}
	if input.Kind == ArrayElementComposite {
		value := CopyCompositePayload(input.Composite)
		return CompositeValue{Kind: CompositeValueValue, Value: value}
	}
	return CompositeUnresolved(unresolvedFlavor)
}

type CompositeTypeNode struct {
	TypeName     string
	Kind         int
	ElementType  string
	Child        int
	Fields       []int
	BoundProfile RangeBoundContext
}

func CopyCompositeTypeNode(value CompositeTypeNode) CompositeTypeNode {
	return CompositeTypeNode{TypeName: langruntime.CheckedString(value.TypeName), Kind: langruntime.CheckedI32(value.Kind), ElementType: langruntime.CheckedString(value.ElementType), Child: langruntime.CheckedIndex(value.Child), Fields: langruntime.CheckedIndices(value.Fields), BoundProfile: CopyRangeBoundContext(value.BoundProfile)}
}

type CompositeTypeContext struct {
	Nodes []CompositeTypeNode
}

func CopyCompositeTypeContext(value CompositeTypeContext) CompositeTypeContext {
	return CompositeTypeContext{Nodes: langruntime.CheckedStructs(value.Nodes, CopyCompositeTypeNode)}
}

type CompositeTypePlanKind uint8

const (
	CompositeTypePlanValue CompositeTypePlanKind = iota
)

type CompositeTypePlan struct {
	Kind  CompositeTypePlanKind
	Value CompositeTypeContext
}

func CopyCompositeTypePlan(value CompositeTypePlan) CompositeTypePlan {
	switch value.Kind {
	case CompositeTypePlanValue:
		return CompositeTypePlan{Kind: CompositeTypePlanValue, Value: CopyCompositeTypeContext(value.Value)}
	}
	panic("unknown enum variant")
}

func compositeTypeContextValid(context *CompositeTypeContext) bool {
	index := 0
	for index < len(context.Nodes) {
		node := CopyCompositeTypeNode(context.Nodes[index])
		if node.TypeName == "" || node.Kind < 0 || node.Kind > 48 {
			return false
		}
		if node.Kind == 41 && (node.ElementType == "" || node.Child >= len(context.Nodes)) {
			return false
		}
		if node.Kind > 0 && node.Kind < 41 || node.Kind == 42 || node.Kind == 43 || node.Kind >= 45 {
			profile := node.BoundProfile
			if len(profile.Nodes) == 0 || RangeBoundProfileValid(&profile) == false {
				return false
			}
			if profile.Nodes[0].Kind != node.Kind {
				return false
			}
		}
		field := 0
		for field < len(node.Fields) {
			if node.Kind != 44 || node.Fields[field] >= len(context.Nodes) {
				return false
			}
			field = langruntime.CheckedAdd(field, 1)
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return len(context.Nodes) > 0
}

func compositePrepareCell(input ArrayElement, context *CompositeTypeContext, index int) ArrayElement {
	input = CopyArrayElement(input)
	index = langruntime.CheckedIndex(index)
	unresolvedFlavor := 0
	if input.Kind == ArrayElementUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayElementUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayElementNull {
		return input
	}
	if input.Kind == ArrayElementUnknown {
		return input
	}
	if input.Kind == ArrayElementUnimplemented {
		return input
	}
	if input.Kind == ArrayElementError {
		return input
	}
	if index >= len(context.Nodes) {
		return ArrayElementUnresolved(unresolvedFlavor)
	}
	node := CopyCompositeTypeNode(context.Nodes[index])
	if ArrayElementFamily(CopyArrayElement(input)) != node.Kind {
		return ArrayElementUnresolved(unresolvedFlavor)
	}
	if input.Kind == ArrayElementComposite {
		payload := CopyCompositePayload(input.Composite)
		if node.Kind != 44 || payload.TypeName != node.TypeName || len(payload.Fields) != len(node.Fields) {
			return ArrayElementUnresolved(unresolvedFlavor)
		}
		fields := []ArrayElement{}
		position := 0
		for position < len(payload.Fields) {
			original := CopyArrayElement(payload.Fields[position])
			checked := compositePrepareCell(CopyArrayElement(original), context, node.Fields[position])
			if checked.Kind == ArrayElementError {
				error := checked.Error
				return ArrayElement{Kind: ArrayElementError, Error: error}
			}
			conditionFlavor27312 := unresolvedFlavor
			if checked.Kind == ArrayElementUnknown {
				if conditionFlavor27312 < 1 {
					conditionFlavor27312 = langruntime.CheckedI32(1)
				}
			}
			if checked.Kind == ArrayElementUnknown {
				partial := false
				if original.Kind == ArrayElementUnknown {
					partial = true
				}
				if original.Kind == ArrayElementUnimplemented {
					partial = true
				}
				if partial == false {
					return ArrayElementUnresolved(conditionFlavor27312)
				}
			}
			conditionFlavor27715 := unresolvedFlavor
			if checked.Kind == ArrayElementUnimplemented {
				conditionFlavor27715 = langruntime.CheckedI32(2)
			}
			if checked.Kind == ArrayElementUnimplemented {
				partial := false
				if original.Kind == ArrayElementUnknown {
					partial = true
				}
				if partial == false {
					return ArrayElementUnresolved(conditionFlavor27715)
				}
			}
			langruntime.CheckedAdd(len(fields), 1)
			fields = append(fields, CopyArrayElement(checked))
			position = langruntime.CheckedAdd(position, 1)
		}
		return ArrayElementFromComposite(MakeCompositeValue(CompositePayload{TypeName: payload.TypeName, Fields: fields}))
	}
	if input.Kind == ArrayElementArray {
		payload := CopyArrayPayload(input.Array)
		if node.Kind != 41 || payload.ElementType != node.ElementType || payload.ElementKind != context.Nodes[node.Child].Kind {
			return ArrayElementUnresolved(unresolvedFlavor)
		}
		elements := []ArrayElement{}
		position := 0
		for position < len(payload.Elements) {
			original := CopyArrayElement(payload.Elements[position])
			checked := compositePrepareCell(CopyArrayElement(original), context, node.Child)
			conditionFlavor29412 := unresolvedFlavor
			if checked.Kind == ArrayElementUnknown {
				if conditionFlavor29412 < 1 {
					conditionFlavor29412 = langruntime.CheckedI32(1)
				}
			}
			if checked.Kind == ArrayElementUnknown {
				partial := false
				if original.Kind == ArrayElementUnknown {
					partial = true
				}
				if original.Kind == ArrayElementUnimplemented {
					partial = true
				}
				if partial == false {
					return ArrayElementUnresolved(conditionFlavor29412)
				}
			}
			conditionFlavor29815 := unresolvedFlavor
			if checked.Kind == ArrayElementUnimplemented {
				conditionFlavor29815 = langruntime.CheckedI32(2)
			}
			if checked.Kind == ArrayElementUnimplemented {
				partial := false
				if original.Kind == ArrayElementUnknown {
					partial = true
				}
				if partial == false {
					return ArrayElementUnresolved(conditionFlavor29815)
				}
			}
			langruntime.CheckedAdd(len(elements), 1)
			elements = append(elements, CopyArrayElement(checked))
			position = langruntime.CheckedAdd(position, 1)
		}
		return ArrayElementFromArray(MakeArrayValue(ArrayPayload{NullBitmap: payload.NullBitmap, ElementType: payload.ElementType, ElementKind: payload.ElementKind, Dimensions: payload.Dimensions, Elements: elements}))
	}
	profile := node.BoundProfile
	return RangePrepareProfiledBound(input, &profile)
}

func CompositePrepareScalarCell(checked ArrayElement) ArrayElement {
	unresolvedFlavor := 0
	if checked.Kind == ArrayElementUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if checked.Kind == ArrayElementUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if checked.Kind == ArrayElementTsquery {
		payload := CopyTsqueryPayload(checked.Tsquery)
		return ArrayElementFromTsquery(MakeTsqueryValue(payload))
	}
	if checked.Kind == ArrayElementTsvector {
		payload := CopyTsvectorPayload(checked.Tsvector)
		return ArrayElementFromTsvector(MakeTsvectorValue(payload))
	}
	if checked.Kind == ArrayElementEnum {
		payload := checked.Enum
		return ArrayElementFromEnum(MakeEnumValue(payload.Ordinal))
	}
	if checked.Kind == ArrayElementDate {
		value := langruntime.CheckedI32(checked.Date)
		return ArrayElementFromDate(MakeStoredDateValue(value))
	}
	if checked.Kind == ArrayElementTimestamp {
		value := checked.Timestamp
		return ArrayElementFromTimestamp(MakeStoredTimestampValue(value))
	}
	if checked.Kind == ArrayElementTimestamptz {
		value := checked.Timestamptz
		return ArrayElementFromTimestamptz(MakeStoredTimestamptzValue(value))
	}
	if checked.Kind == ArrayElementXid {
		value := checked.Xid
		return ArrayElementFromXid(MakeXidValue(value))
	}
	if checked.Kind == ArrayElementCid {
		value := checked.Cid
		return ArrayElementFromCid(MakeCidValue(value))
	}
	if checked.Kind == ArrayElementInterval {
		payload := checked.Interval
		return ArrayElementFromInterval(MakeIntervalValue(payload.Months, payload.Days, payload.Time))
	}
	if checked.Kind == ArrayElementText {
		text := langruntime.CheckedString(checked.Text)
		characters := []rune(text)
		position := 0
		for position < len(characters) {
			if characters[position] == '\x00' {
				return ArrayElementUnresolved(unresolvedFlavor)
			}
			position = langruntime.CheckedAdd(position, 1)
		}
		return ArrayElement{Kind: ArrayElementText, Text: text}
	}
	if checked.Kind == ArrayElementByteaUnspecified {
		length := langruntime.CheckedI32(checked.ByteaUnspecified)
		if length < 0 {
			return ArrayElementUnresolved(unresolvedFlavor)
		}
	}
	if checked.Kind == ArrayElementNumeric {
		text := langruntime.CheckedString(checked.Numeric)
		return ArrayElementFromNumeric(MakeNumericValue(text))
	}
	if checked.Kind == ArrayElementJson {
		payload := checked.Json
		value := MakeJsonValue(payload.Source)
		if value.Kind == JsonValueValue {
			actual := value.Value
			if actual.Kind == payload.Kind && actual.Depth == payload.Depth {
				return ArrayElement{Kind: ArrayElementJson, Json: actual}
			}
		}
		return ArrayElementUnresolved(unresolvedFlavor)
	}
	if checked.Kind == ArrayElementJsonb {
		payload := CopyJsonbPayload(checked.Jsonb)
		return ArrayElementFromJsonb(JsonbFromCoercedValue(JsonbValue{Kind: JsonbValueValue, Value: payload}))
	}
	if checked.Kind == ArrayElementXmlNonNull {
		value := checked.XmlNonNull
		return ArrayElementFromXml(MakeXmlKnowledge(value.Document, value.Content))
	}
	if checked.Kind == ArrayElementXml {
		value := langruntime.CheckedString(checked.Xml)
		return ArrayElementFromXml(MakeXmlValue(value))
	}
	if checked.Kind == ArrayElementXmlRenderedText {
		value := langruntime.CheckedString(checked.XmlRenderedText)
		return ArrayElementFromXml(XmlFromRenderedText(TextValue{Kind: TextValueValue, Value: value}))
	}
	if checked.Kind == ArrayElementJsonpath {
		payload := CopyJsonpathPayload(checked.Jsonpath)
		return ArrayElementFromJsonpath(JsonpathFromCoercedValue(JsonpathValue{Kind: JsonpathValueValue, Value: payload}))
	}
	if checked.Kind == ArrayElementJsonpathStoredText {
		text := langruntime.CheckedString(checked.JsonpathStoredText)
		return ArrayElementFromJsonpath(JsonpathFromCoercedValue(JsonpathValue{Kind: JsonpathValueStoredText, StoredText: text}))
	}
	if checked.Kind == ArrayElementSnapshot {
		payload := CopySnapshotPayload(checked.Snapshot)
		return ArrayElementFromSnapshot(MakeSnapshotValue(payload))
	}
	if checked.Kind == ArrayElementPath {
		payload := CopyPathPayload(checked.Path)
		return ArrayElementFromPath(MakePathValue(payload))
	}
	if checked.Kind == ArrayElementPolygon {
		payload := CopyPolygonPayload(checked.Polygon)
		return ArrayElementFromPolygon(MakePolygonValue(payload))
	}
	return checked
}

func CompositeFromCoercedPlan(input CompositeValue, plan CompositeTypePlan) CompositeValue {
	input = CopyCompositeValue(input)
	plan = CopyCompositeTypePlan(plan)
	unresolvedFlavor := 0
	if input.Kind == CompositeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == CompositeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == CompositeValueValue {
		payload := CopyCompositePayload(input.Value)
		if plan.Kind == CompositeTypePlanValue {
			context := CopyCompositeTypeContext(plan.Value)
			if compositeTypeContextValid(&context) == false {
				return CompositeUnresolved(unresolvedFlavor)
			}
			if context.Nodes[0].Kind != 44 {
				return CompositeUnresolved(unresolvedFlavor)
			}
			return ArrayElementToComposite(compositePrepareCell(ArrayElement{Kind: ArrayElementComposite, Composite: payload}, &context, 0))
		}
		return CompositeUnresolved(unresolvedFlavor)
	}
	return input
}

type RangeSupport struct {
	Comparison int
	Canonical  int
}

const RangeComparisonOidVector = 441

func MakeRangeSupport(comparison int, canonical int) RangeSupport {
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	return RangeSupport{Comparison: comparison, Canonical: canonical}
}

func RangeUnknownSupport() RangeSupport {
	return RangeSupport{Comparison: 0, Canonical: 0}
}

func RangeBuiltinSupport(typeName string, elementType string, kind int) RangeSupport {
	typeName = langruntime.CheckedString(typeName)
	elementType = langruntime.CheckedString(elementType)
	kind = langruntime.CheckedI32(kind)
	if typeName == "pg_catalog.int4range" && elementType == "pg_catalog.int4" && kind == 2 {
		return RangeSupport{Comparison: 2, Canonical: 2}
	}
	if typeName == "pg_catalog.int8range" && elementType == "pg_catalog.int8" && kind == 3 {
		return RangeSupport{Comparison: 3, Canonical: 3}
	}
	if typeName == "pg_catalog.daterange" && elementType == "pg_catalog.date" && kind == 7 {
		return RangeSupport{Comparison: 7, Canonical: 7}
	}
	if typeName == "pg_catalog.numrange" && elementType == "pg_catalog.\"numeric\"" && kind == 10 {
		return RangeSupport{Comparison: 10, Canonical: 1}
	}
	if typeName == "pg_catalog.tsrange" && elementType == "pg_catalog.\"timestamp\"" && kind == 4 {
		return RangeSupport{Comparison: 4, Canonical: 1}
	}
	if typeName == "pg_catalog.tstzrange" && elementType == "pg_catalog.timestamptz" && kind == 5 {
		return RangeSupport{Comparison: 5, Canonical: 1}
	}
	return RangeUnknownSupport()
}

func RangeSupportEqual(left RangeSupport, right RangeSupport) bool {
	return left.Comparison == right.Comparison && left.Canonical == right.Canonical
}

func RangeSupportValid(input RangeSupport, kind int) bool {
	kind = langruntime.CheckedI32(kind)
	comparison := input.Comparison == 0 || (kind == 41 && input.Comparison == RangeComparisonOidVector) || (kind == 12 && input.Comparison == 120) || (kind == 48 && input.Comparison == 148) || (kind == 13 && RangeSupportIsCidr(input)) || (kind == 33 && RangeOidAliasMode(input, "") > 0) || (kind == 8 && (input.Comparison == 108 || input.Comparison == 200 || input.Comparison == 208)) || (input.Comparison == kind && (kind == 2 || kind == 3 || kind == 4 || kind == 5 || kind == 6 || kind == 7 || kind == 8 || kind == 10 || kind == 1 || kind == 9 || kind == 12 || kind == 13 || kind == 14 || kind == 15 || kind == 16 || kind == 17 || kind == 18 || kind == 19 || kind == 20 || kind == 21 || kind == 22 || kind == 23 || kind == 31 || kind == 32 || kind == 33 || kind == 37 || kind == 38 || kind == 39 || kind == 41 || kind == 42 || kind == 43 || kind == 44 || kind == 47 || kind == 48))
	canonical := input.Canonical == 0 || input.Canonical == 1 || (input.Canonical == kind && (kind == 2 || kind == 3 || kind == 7))
	return comparison && canonical
}

func RangeSupportIsCidr(input RangeSupport) bool {
	return input.Comparison == 100 || input.Comparison == 113
}

func RangeOidAliasMode(input RangeSupport, elementType string) int {
	elementType = langruntime.CheckedString(elementType)
	if input.Comparison >= 331 && input.Comparison <= 336 {
		return langruntime.CheckedSignedSubtract(input.Comparison, 330)
	}
	if input.Comparison >= 301 && input.Comparison <= 306 {
		return langruntime.CheckedSignedSubtract(input.Comparison, 300)
	}
	if elementType == "pg_catalog.regoper" {
		return 2
	}
	if elementType == "pg_catalog.regoperator" {
		return 4
	}
	if elementType == "pg_catalog.regprocedure" {
		return 3
	}
	if elementType == "pg_catalog.regtype" {
		return 5
	}
	if elementType == "pg_catalog.regclass" || elementType == "pg_catalog.regcollation" || elementType == "pg_catalog.regconfig" || elementType == "pg_catalog.regdictionary" || elementType == "pg_catalog.regproc" {
		return 1
	}
	if elementType == "pg_catalog.regnamespace" || elementType == "pg_catalog.regrole" {
		return 6
	}
	return 0
}

type RangeBoundField struct {
	TypeName            string
	Child               int
	ComparisonAvailable bool
}

func CopyRangeBoundField(value RangeBoundField) RangeBoundField {
	return RangeBoundField{TypeName: langruntime.CheckedString(value.TypeName), Child: langruntime.CheckedIndex(value.Child), ComparisonAvailable: value.ComparisonAvailable}
}

type RangeBoundProfile struct {
	TypeName          string
	Kind              int
	Comparison        int
	Canonical         int
	MissingComparison bool
	ElementType       string
	Child             int
	EnumLabels        string
	EnumCount         int
	Fields            []RangeBoundField
}

func CopyRangeBoundProfile(value RangeBoundProfile) RangeBoundProfile {
	return RangeBoundProfile{TypeName: langruntime.CheckedString(value.TypeName), Kind: langruntime.CheckedI32(value.Kind), Comparison: langruntime.CheckedI32(value.Comparison), Canonical: langruntime.CheckedI32(value.Canonical), MissingComparison: value.MissingComparison, ElementType: langruntime.CheckedString(value.ElementType), Child: langruntime.CheckedIndex(value.Child), EnumLabels: langruntime.CheckedString(value.EnumLabels), EnumCount: langruntime.CheckedI32(value.EnumCount), Fields: langruntime.CheckedStructs(value.Fields, CopyRangeBoundField)}
}

type RangeBoundContext struct {
	Nodes []RangeBoundProfile
}

func CopyRangeBoundContext(value RangeBoundContext) RangeBoundContext {
	return RangeBoundContext{Nodes: langruntime.CheckedStructs(value.Nodes, CopyRangeBoundProfile)}
}

func EmptyRangeBoundContext() RangeBoundContext {
	nodes := []RangeBoundProfile{}
	return RangeBoundContext{Nodes: nodes}
}

func RangeBoundContextSnapshot(input *RangeBoundContext) RangeBoundContext {
	nodes := []RangeBoundProfile{}
	index := 0
	for index < len(input.Nodes) {
		langruntime.CheckedAdd(len(nodes), 1)
		nodes = append(nodes, CopyRangeBoundProfile(CopyRangeBoundProfile(input.Nodes[index])))
		index = langruntime.CheckedAdd(index, 1)
	}
	return RangeBoundContext{Nodes: nodes}
}

type RangePayload struct {
	TypeName       string
	ElementType    string
	ElementKind    int
	EnumLabels     string
	EnumCount      int
	BoundProfile   RangeBoundContext
	Support        RangeSupport
	Empty          bool
	LowerInclusive bool
	UpperInclusive bool
	Bounds         []ArrayElement
}

func CopyRangePayload(value RangePayload) RangePayload {
	return RangePayload{TypeName: langruntime.CheckedString(value.TypeName), ElementType: langruntime.CheckedString(value.ElementType), ElementKind: langruntime.CheckedI32(value.ElementKind), EnumLabels: langruntime.CheckedString(value.EnumLabels), EnumCount: langruntime.CheckedI32(value.EnumCount), BoundProfile: CopyRangeBoundContext(value.BoundProfile), Support: value.Support, Empty: value.Empty, LowerInclusive: value.LowerInclusive, UpperInclusive: value.UpperInclusive, Bounds: langruntime.CheckedStructs(value.Bounds, CopyArrayElement)}
}

type RangeValueKind uint8

const (
	RangeValueUnknown RangeValueKind = iota
	RangeValueUnimplemented
	RangeValueNull
	RangeValueError
	RangeValueValue
)

type RangeValue struct {
	Kind  RangeValueKind
	Error SqlError
	Value RangePayload
}

func CopyRangeValue(value RangeValue) RangeValue {
	switch value.Kind {
	case RangeValueUnknown:
		return RangeValue{Kind: RangeValueUnknown}
	case RangeValueUnimplemented:
		return RangeValue{Kind: RangeValueUnimplemented}
	case RangeValueNull:
		return RangeValue{Kind: RangeValueNull}
	case RangeValueError:
		return RangeValue{Kind: RangeValueError, Error: value.Error}
	case RangeValueValue:
		return RangeValue{Kind: RangeValueValue, Value: CopyRangePayload(value.Value)}
	}
	panic("unknown enum variant")
}

func rangePayloadWithSupport(input RangePayload, support RangeSupport) RangePayload {
	input = CopyRangePayload(input)
	return RangePayload{TypeName: input.TypeName, ElementType: input.ElementType, ElementKind: input.ElementKind, EnumLabels: input.EnumLabels, EnumCount: input.EnumCount, BoundProfile: input.BoundProfile, Support: support, Empty: input.Empty, LowerInclusive: input.LowerInclusive, UpperInclusive: input.UpperInclusive, Bounds: input.Bounds}
}

func rangePayloadWithDefinition(input RangePayload, labels string, count int) RangePayload {
	input = CopyRangePayload(input)
	labels = langruntime.CheckedString(labels)
	count = langruntime.CheckedI32(count)
	return RangePayload{TypeName: input.TypeName, ElementType: input.ElementType, ElementKind: input.ElementKind, EnumLabels: labels, EnumCount: count, BoundProfile: input.BoundProfile, Support: input.Support, Empty: input.Empty, LowerInclusive: input.LowerInclusive, UpperInclusive: input.UpperInclusive, Bounds: input.Bounds}
}

func RangeEnumDefinitionValid(labels string, count int) bool {
	labels = langruntime.CheckedString(labels)
	count = langruntime.CheckedI32(count)
	if count < 0 {
		return count == langruntime.CheckedSignedNegate(1) && labels == ""
	}
	if count == 0 {
		return labels == ""
	}
	characters := []rune(labels)
	seen := 0
	start := 0
	position := 0
	for position <= len(characters) {
		if position == len(characters) || characters[position] == '\x00' {
			earlier := 0
			for earlier < start {
				end := earlier
				for end < len(characters) && characters[end] != '\x00' {
					end = langruntime.CheckedAdd(end, 1)
				}
				if langruntime.CheckedSubtract(end, earlier) == langruntime.CheckedSubtract(position, start) {
					offset := 0
					equal := true
					for offset < langruntime.CheckedSubtract(position, start) {
						if characters[langruntime.CheckedAdd(earlier, offset)] != characters[langruntime.CheckedAdd(start, offset)] {
							equal = false
						}
						offset = langruntime.CheckedAdd(offset, 1)
					}
					if equal {
						return false
					}
				}
				earlier = langruntime.CheckedIndex(langruntime.CheckedAdd(end, 1))
			}
			if seen >= count {
				return false
			}
			seen = langruntime.CheckedI32(langruntime.CheckedSignedAdd(seen, 1))
			start = langruntime.CheckedIndex(langruntime.CheckedAdd(position, 1))
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	return seen == count
}

func RangeEnumBoundValid(input ArrayElement, count int) bool {
	input = CopyArrayElement(input)
	count = langruntime.CheckedI32(count)
	if input.Kind == ArrayElementEnum {
		payload := input.Enum
		return count >= 0 && payload.Ordinal >= 0 && payload.Ordinal < count && payload.LabelOid >= int64(0) && payload.LabelOid <= int64(4294967295)
	}
	return true
}

func RangeBoundProfileValid(profile *RangeBoundContext) bool {
	profile = langruntime.CheckedBorrowed(profile, CopyRangeBoundContext)
	index := 0
	for index < len(profile.Nodes) {
		node := CopyRangeBoundProfile(profile.Nodes[index])
		if node.TypeName == "" || node.Kind < 0 || node.Kind > 48 {
			return false
		}
		if node.Kind >= 41 && node.Kind <= 43 {
			if node.ElementType == "" || node.Child <= index || node.Child >= len(profile.Nodes) || (node.Comparison != 0 && node.Comparison != node.Kind && (node.Kind != 41 || node.Comparison != RangeComparisonOidVector)) {
				return false
			}
			if node.Comparison == RangeComparisonOidVector && (node.TypeName != "pg_catalog.oidvector" || node.ElementType != "pg_catalog.oid" || profile.Nodes[node.Child].Kind != 33) {
				return false
			}
			if node.Kind == 43 && (profile.Nodes[node.Child].Kind != 42 || node.ElementType != profile.Nodes[node.Child].TypeName) {
				return false
			}
			if node.Kind == 42 {
				child := CopyRangeBoundProfile(profile.Nodes[node.Child])
				if RangeSupportValid(MakeRangeSupport(child.Comparison, node.Canonical), child.Kind) == false {
					return false
				}
			}
		} else {
			if node.Child != 0 || node.ElementType != "" {
				return false
			}
			if node.MissingComparison {
				if node.Comparison != 0 {
					return false
				}
			} else if RangeSupportValid(MakeRangeSupport(node.Comparison, 1), node.Kind) == false {
				return false
			}
		}
		if len(node.Fields) > 2147483647 || (node.Kind != 44 && len(node.Fields) != 0) {
			return false
		}
		field := 0
		for field < len(node.Fields) {
			entry := node.Fields[field]
			if entry.TypeName == "" || entry.Child <= index || entry.Child >= len(profile.Nodes) {
				return false
			}
			field = langruntime.CheckedAdd(field, 1)
		}
		if node.MissingComparison && node.Comparison != 0 {
			return false
		}
		if node.Kind != 42 && node.Canonical != 1 {
			return false
		}
		if node.Kind == 6 {
			if RangeEnumDefinitionValid(node.EnumLabels, node.EnumCount) == false {
				return false
			}
		} else if node.EnumLabels != "" || node.EnumCount != langruntime.CheckedSignedNegate(1) {
			return false
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return true
}

func rangePayloadWithBoundProfile(input RangePayload, profile RangeBoundContext) RangePayload {
	input = CopyRangePayload(input)
	profile = CopyRangeBoundContext(profile)
	return RangePayload{TypeName: input.TypeName, ElementType: input.ElementType, ElementKind: input.ElementKind, EnumLabels: input.EnumLabels, EnumCount: input.EnumCount, BoundProfile: profile, Support: input.Support, Empty: input.Empty, LowerInclusive: input.LowerInclusive, UpperInclusive: input.UpperInclusive, Bounds: input.Bounds}
}

func RangeBoundContextBranch(profile *RangeBoundContext, start int) RangeBoundContext {
	profile = langruntime.CheckedBorrowed(profile, CopyRangeBoundContext)
	start = langruntime.CheckedIndex(start)
	if start >= len(profile.Nodes) || RangeBoundProfileValid(profile) == false {
		return EmptyRangeBoundContext()
	}
	if profile.Nodes[start].Kind < 41 || profile.Nodes[start].Kind >= 45 {
		return EmptyRangeBoundContext()
	}
	indices := []int{}
	index := 0
	for index < len(profile.Nodes) {
		langruntime.CheckedAdd(len(indices), 1)
		indices = append(indices, langruntime.CheckedIndex(len(profile.Nodes)))
		index = langruntime.CheckedAdd(index, 1)
	}
	indices[start] = langruntime.CheckedIndex(0)
	index = langruntime.CheckedIndex(start)
	count := 0
	for index < len(profile.Nodes) {
		if indices[index] < len(profile.Nodes) {
			indices[index] = langruntime.CheckedIndex(count)
			count = langruntime.CheckedAdd(count, 1)
			node := CopyRangeBoundProfile(profile.Nodes[index])
			if node.Kind >= 41 && node.Kind <= 43 {
				indices[node.Child] = langruntime.CheckedIndex(0)
			}
			field := 0
			for field < len(node.Fields) {
				indices[node.Fields[field].Child] = langruntime.CheckedIndex(0)
				field = langruntime.CheckedAdd(field, 1)
			}
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	nodes := []RangeBoundProfile{}
	index = langruntime.CheckedIndex(start)
	for index < len(profile.Nodes) {
		if indices[index] < len(profile.Nodes) {
			node := CopyRangeBoundProfile(profile.Nodes[index])
			child := 0
			if node.Kind >= 41 && node.Kind <= 43 {
				child = langruntime.CheckedIndex(indices[node.Child])
			}
			fields := []RangeBoundField{}
			field := 0
			for field < len(node.Fields) {
				entry := node.Fields[field]
				langruntime.CheckedAdd(len(fields), 1)
				fields = append(fields, RangeBoundField{TypeName: entry.TypeName, Child: indices[entry.Child], ComparisonAvailable: entry.ComparisonAvailable})
				field = langruntime.CheckedAdd(field, 1)
			}
			langruntime.CheckedAdd(len(nodes), 1)
			nodes = append(nodes, CopyRangeBoundProfile(RangeBoundProfile{TypeName: node.TypeName, Kind: node.Kind, Comparison: node.Comparison, Canonical: node.Canonical, MissingComparison: node.MissingComparison, ElementType: node.ElementType, Child: child, EnumLabels: node.EnumLabels, EnumCount: node.EnumCount, Fields: fields}))
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return RangeBoundContext{Nodes: nodes}
}

func rangeProfiledValueAt(input ArrayElement, profile *RangeBoundContext, index int) ArrayElement {
	input = CopyArrayElement(input)
	index = langruntime.CheckedIndex(index)
	unresolvedFlavor := 0
	if input.Kind == ArrayElementUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayElementUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayElementNull {
		return input
	}
	if input.Kind == ArrayElementUnknown {
		return input
	}
	if input.Kind == ArrayElementUnimplemented {
		return input
	}
	if input.Kind == ArrayElementError {
		return input
	}
	if index >= len(profile.Nodes) {
		return ArrayElementUnresolved(unresolvedFlavor)
	}
	node := CopyRangeBoundProfile(profile.Nodes[index])
	if ArrayElementFamily(CopyArrayElement(input)) != node.Kind {
		return ArrayElementUnresolved(unresolvedFlavor)
	}
	if input.Kind == ArrayElementComposite {
		payload := CopyCompositePayload(input.Composite)
		if node.Kind != 44 || payload.TypeName != node.TypeName || len(payload.Fields) != len(node.Fields) {
			return ArrayElementUnresolved(unresolvedFlavor)
		}
		fields := []ArrayElement{}
		position := 0
		for position < len(payload.Fields) {
			original := CopyArrayElement(payload.Fields[position])
			checked := rangeProfiledValueAt(CopyArrayElement(original), profile, node.Fields[position].Child)
			if checked.Kind == ArrayElementError {
				error := checked.Error
				return ArrayElement{Kind: ArrayElementError, Error: error}
			}
			conditionFlavor62612 := unresolvedFlavor
			if checked.Kind == ArrayElementUnknown {
				if conditionFlavor62612 < 1 {
					conditionFlavor62612 = langruntime.CheckedI32(1)
				}
			}
			if checked.Kind == ArrayElementUnknown {
				partial := false
				if original.Kind == ArrayElementUnknown {
					partial = true
				}
				if original.Kind == ArrayElementUnimplemented {
					partial = true
				}
				if partial == false {
					return ArrayElementUnresolved(conditionFlavor62612)
				}
			}
			conditionFlavor63615 := unresolvedFlavor
			if checked.Kind == ArrayElementUnimplemented {
				conditionFlavor63615 = langruntime.CheckedI32(2)
			}
			if checked.Kind == ArrayElementUnimplemented {
				partial := false
				if original.Kind == ArrayElementUnknown {
					partial = true
				}
				if partial == false {
					return ArrayElementUnresolved(conditionFlavor63615)
				}
			}
			langruntime.CheckedAdd(len(fields), 1)
			fields = append(fields, CopyArrayElement(checked))
			position = langruntime.CheckedAdd(position, 1)
		}
		return ArrayElementFromComposite(MakeCompositeValue(CompositePayload{TypeName: payload.TypeName, Fields: fields}))
	}
	if input.Kind == ArrayElementArray {
		payload := CopyArrayPayload(input.Array)
		if payload.ElementType != node.ElementType || payload.ElementKind != profile.Nodes[node.Child].Kind {
			return ArrayElementUnresolved(unresolvedFlavor)
		}
		elements := []ArrayElement{}
		position := 0
		for position < len(payload.Elements) {
			original := CopyArrayElement(payload.Elements[position])
			prepared := rangeProfiledValueAt(CopyArrayElement(original), profile, node.Child)
			conditionFlavor66412 := unresolvedFlavor
			if prepared.Kind == ArrayElementUnknown {
				if conditionFlavor66412 < 1 {
					conditionFlavor66412 = langruntime.CheckedI32(1)
				}
			}
			if prepared.Kind == ArrayElementUnknown {
				partial := false
				if original.Kind == ArrayElementUnknown {
					partial = true
				}
				if original.Kind == ArrayElementUnimplemented {
					partial = true
				}
				if partial == false {
					return ArrayElementUnresolved(conditionFlavor66412)
				}
			}
			conditionFlavor67415 := unresolvedFlavor
			if prepared.Kind == ArrayElementUnimplemented {
				conditionFlavor67415 = langruntime.CheckedI32(2)
			}
			if prepared.Kind == ArrayElementUnimplemented {
				partial := false
				if original.Kind == ArrayElementUnknown {
					partial = true
				}
				if partial == false {
					return ArrayElementUnresolved(conditionFlavor67415)
				}
			}
			langruntime.CheckedAdd(len(elements), 1)
			elements = append(elements, CopyArrayElement(prepared))
			position = langruntime.CheckedAdd(position, 1)
		}
		return ArrayElementFromArray(MakeArrayValue(ArrayPayload{NullBitmap: payload.NullBitmap, ElementType: payload.ElementType, ElementKind: payload.ElementKind, Dimensions: payload.Dimensions, Elements: elements}))
	}
	if input.Kind == ArrayElementRange {
		payload := CopyRangePayload(input.Range)
		child := CopyRangeBoundProfile(profile.Nodes[node.Child])
		if payload.TypeName != node.TypeName || payload.ElementType != node.ElementType || payload.ElementKind != child.Kind {
			return ArrayElementUnresolved(unresolvedFlavor)
		}
		labels := langruntime.NewTextBuffer("")
		count := langruntime.CheckedSignedNegate(1)
		if child.Kind == 6 {
			labels = langruntime.NewTextBuffer(child.EnumLabels)
			count = langruntime.CheckedI32(child.EnumCount)
		}
		context := RangeBoundContextBranch(profile, node.Child)
		value := MakeCoercedRangeValue(RangePayload{TypeName: payload.TypeName, ElementType: payload.ElementType, ElementKind: payload.ElementKind, EnumLabels: string(labels), EnumCount: count, BoundProfile: context, Support: MakeRangeSupport(child.Comparison, node.Canonical), Empty: payload.Empty, LowerInclusive: payload.LowerInclusive, UpperInclusive: payload.UpperInclusive, Bounds: payload.Bounds})
		return ArrayElementFromRange(value)
	}
	if input.Kind == ArrayElementMultirange {
		payload := CopyMultirangePayload(input.Multirange)
		member := CopyRangeBoundProfile(profile.Nodes[node.Child])
		child := CopyRangeBoundProfile(profile.Nodes[member.Child])
		if payload.TypeName != node.TypeName || payload.RangeType != node.ElementType || payload.ElementType != member.ElementType || payload.ElementKind != child.Kind {
			return ArrayElementUnresolved(unresolvedFlavor)
		}
		ranges := []RangeValue{}
		position := 0
		for position < len(payload.Ranges) {
			original := ArrayElementFromRange(CopyRangeValue(payload.Ranges[position]))
			prepared := rangeProfiledValueAt(original, profile, node.Child)
			langruntime.CheckedAdd(len(ranges), 1)
			ranges = append(ranges, CopyRangeValue(ArrayElementToRange(prepared)))
			position = langruntime.CheckedAdd(position, 1)
		}
		return ArrayElementFromMultirange(MultirangeFromProfiledRanges(payload.TypeName, payload.RangeType, payload.ElementType, payload.ElementKind, ranges, MakeRangeSupport(child.Comparison, member.Canonical)))
	}
	if rangeBoundValueValid(CopyArrayElement(input), node.TypeName == "pg_catalog.cidr") && RangeEnumBoundValid(CopyArrayElement(input), node.EnumCount) {
		return CompositePrepareScalarCell(input)
	}
	return ArrayElementUnresolved(unresolvedFlavor)
}

func RangePrepareProfiledBound(input ArrayElement, profile *RangeBoundContext) ArrayElement {
	input = CopyArrayElement(input)
	profile = langruntime.CheckedBorrowed(profile, CopyRangeBoundContext)
	unresolvedFlavor := 0
	if input.Kind == ArrayElementUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayElementUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if RangeBoundProfileValid(profile) == false {
		return ArrayElementUnresolved(unresolvedFlavor)
	}
	nested := false
	index := 0
	for index < len(profile.Nodes) {
		if profile.Nodes[index].Kind >= 42 {
			nested = true
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	prepared := input
	if nested == false {
		if prepared.Kind == ArrayElementArray {
			payload := CopyArrayPayload(prepared.Array)
			prepared = CopyArrayElement(ArrayElementFromArray(MakeArrayValue(payload)))
		}
	}
	return rangeProfiledValueAt(prepared, profile, 0)
}

func rangeBoundWordValid(value int) bool {
	value = langruntime.CheckedI32(value)
	return value >= 0 && value <= 65535
}

func rangeBoundValueValid(input ArrayElement, cidr bool) bool {
	input = CopyArrayElement(input)
	if input.Kind == ArrayElementTsquery {
		value := CopyTsqueryPayload(input.Tsquery)
		checked := MakeTsqueryValue(value)
		if checked.Kind == TsqueryValueValue {
			return true
		}
		return false
	}
	if input.Kind == ArrayElementTsvector {
		value := CopyTsvectorPayload(input.Tsvector)
		checked := MakeTsvectorValue(value)
		if checked.Kind == TsvectorValueValue {
			return true
		}
		return false
	}
	if input.Kind == ArrayElementAclitemCatalog {
		value := input.AclitemCatalog
		return MakeAclitemCatalogValue(value.Privileges, value.GrantOptions, value.PublicGrantee, value.InvalidGrantor) != (AclitemValue{Kind: AclitemValueUnknown}) && MakeAclitemCatalogValue(value.Privileges, value.GrantOptions, value.PublicGrantee, value.InvalidGrantor) != (AclitemValue{Kind: AclitemValueUnimplemented})
	}
	if input.Kind == ArrayElementAclitem {
		value := input.Aclitem
		return MakeAclitemValue(value.Grantee, value.Grantor, value.Privileges, value.GrantOptions) != (AclitemValue{Kind: AclitemValueUnknown}) && MakeAclitemValue(value.Grantee, value.Grantor, value.Privileges, value.GrantOptions) != (AclitemValue{Kind: AclitemValueUnimplemented})
	}
	if input.Kind == ArrayElementInt2 {
		value := langruntime.CheckedI32(input.Int2)
		return MakeInt2Value(value) != (Int2Value{Kind: Int2ValueUnknown}) && MakeInt2Value(value) != (Int2Value{Kind: Int2ValueUnimplemented})
	}
	if input.Kind == ArrayElementBit {
		value := langruntime.CheckedString(input.Bit)
		return MakeBitValue(value) != (BitValue{Kind: BitValueUnknown}) && MakeBitValue(value) != (BitValue{Kind: BitValueUnimplemented})
	}
	if input.Kind == ArrayElementBytea {
		value := langruntime.CheckedString(input.Bytea)
		parsed := MakeByteaValue(value)
		if parsed.Kind == ByteaValueValue {
			canonical := langruntime.CheckedString(parsed.Value)
			return canonical == value
		}
		return false
	}
	if input.Kind == ArrayElementTime {
		value := input.Time
		return MakeTimeValue(value) != (TimeValue{Kind: TimeValueUnknown}) && MakeTimeValue(value) != (TimeValue{Kind: TimeValueUnimplemented})
	}
	if input.Kind == ArrayElementTimetz {
		value := input.Timetz
		return MakeTimetzValue(value.Time, value.Zone) != (TimetzValue{Kind: TimetzValueUnknown}) && MakeTimetzValue(value.Time, value.Zone) != (TimetzValue{Kind: TimetzValueUnimplemented})
	}
	if input.Kind == ArrayElementInternalChar {
		value := langruntime.CheckedI32(input.InternalChar)
		return MakeInternalCharValue(value) != (InternalCharValue{Kind: InternalCharValueUnknown}) && MakeInternalCharValue(value) != (InternalCharValue{Kind: InternalCharValueUnimplemented})
	}
	if input.Kind == ArrayElementOid {
		value := input.Oid
		return MakeOidValue(value) != (OidValue{Kind: OidValueUnknown}) && MakeOidValue(value) != (OidValue{Kind: OidValueUnimplemented})
	}
	if input.Kind == ArrayElementTid {
		value := input.Tid
		return MakeTidValue(value) != (TidValue{Kind: TidValueUnknown}) && MakeTidValue(value) != (TidValue{Kind: TidValueUnimplemented})
	}
	if input.Kind == ArrayElementNetwork {
		value := input.Network
		if value.Family != 4 && value.Family != 6 {
			return false
		}
		if value.Prefix < 0 || value.Prefix > 128 {
			return false
		}
		if value.Family == 4 {
			if value.Prefix > 32 || value.Word2 != 0 || value.Word3 != 0 || value.Word4 != 0 || value.Word5 != 0 || value.Word6 != 0 || value.Word7 != 0 {
				return false
			}
		}
		return (cidr == false || NetworkCidrHostBitsZero(value)) && rangeBoundWordValid(value.Word0) && rangeBoundWordValid(value.Word1) && rangeBoundWordValid(value.Word2) && rangeBoundWordValid(value.Word3) && rangeBoundWordValid(value.Word4) && rangeBoundWordValid(value.Word5) && rangeBoundWordValid(value.Word6) && rangeBoundWordValid(value.Word7)
	}
	if input.Kind == ArrayElementMacaddr {
		value := input.Macaddr
		return value.Word3 == 0 && rangeBoundWordValid(value.Word0) && rangeBoundWordValid(value.Word1) && rangeBoundWordValid(value.Word2)
	}
	if input.Kind == ArrayElementMacaddr8 {
		value := input.Macaddr8
		return rangeBoundWordValid(value.Word0) && rangeBoundWordValid(value.Word1) && rangeBoundWordValid(value.Word2) && rangeBoundWordValid(value.Word3)
	}
	if input.Kind == ArrayElementUuid {
		value := input.Uuid
		return rangeBoundWordValid(value.Word0) && rangeBoundWordValid(value.Word1) && rangeBoundWordValid(value.Word2) && rangeBoundWordValid(value.Word3) && rangeBoundWordValid(value.Word4) && rangeBoundWordValid(value.Word5) && rangeBoundWordValid(value.Word6) && rangeBoundWordValid(value.Word7)
	}
	return true
}

func MakeCoercedRangeValue(input RangePayload) RangeValue {
	input = CopyRangePayload(input)
	unresolvedFlavor := 0
	value := input
	if value.ElementKind != 6 {
		value = CopyRangePayload(rangePayloadWithDefinition(value, "", langruntime.CheckedSignedNegate(1)))
	}
	if RangeEnumDefinitionValid(value.EnumLabels, value.EnumCount) == false {
		return RangeUnresolved(unresolvedFlavor)
	}
	if value.ElementKind < 41 || value.ElementKind >= 45 {
		emptyProfile := EmptyRangeBoundContext()
		value = CopyRangePayload(rangePayloadWithBoundProfile(value, emptyProfile))
	}
	boundProfile := CopyRangeBoundContext(value.BoundProfile)
	if RangeBoundProfileValid(&boundProfile) == false {
		return RangeUnresolved(unresolvedFlavor)
	}
	if len(value.BoundProfile.Nodes) > 0 && value.BoundProfile.Nodes[0].Kind != value.ElementKind {
		return RangeUnresolved(unresolvedFlavor)
	}
	support := value.Support
	if value.TypeName == "" || value.ElementType == "" || value.ElementKind < 1 {
		return RangeUnresolved(unresolvedFlavor)
	}
	if RangeSupportEqual(support, RangeUnknownSupport()) {
		support = RangeBuiltinSupport(value.TypeName, value.ElementType, value.ElementKind)
	}
	if RangeSupportValid(support, value.ElementKind) == false {
		return RangeUnresolved(unresolvedFlavor)
	}
	expected := RangeBuiltinSupport(value.TypeName, value.ElementType, value.ElementKind)
	if RangeSupportEqual(expected, RangeUnknownSupport()) == false && RangeSupportEqual(support, expected) == false {
		return RangeUnresolved(unresolvedFlavor)
	}
	if value.Empty {
		if len(value.Bounds) != 0 || value.LowerInclusive || value.UpperInclusive {
			return RangeUnresolved(unresolvedFlavor)
		}
		return RangeValue{Kind: RangeValueValue, Value: rangePayloadWithSupport(value, support)}
	}
	if len(value.Bounds) != 2 {
		return RangeUnresolved(unresolvedFlavor)
	}
	index := 0
	for index < len(value.Bounds) {
		bound := CopyArrayElement(value.Bounds[index])
		if bound.Kind == ArrayElementError {
			error := bound.Error
			return RangeValue{Kind: RangeValueError, Error: error}
		}
		kind := ArrayElementFamily(CopyArrayElement(bound))
		if kind != 0 && kind != value.ElementKind {
			return RangeUnresolved(unresolvedFlavor)
		}
		if rangeBoundValueValid(CopyArrayElement(bound), RangeSupportIsCidr(support) || value.ElementType == "pg_catalog.cidr") == false {
			return RangeUnresolved(unresolvedFlavor)
		}
		if RangeEnumBoundValid(CopyArrayElement(bound), value.EnumCount) == false {
			return RangeUnresolved(unresolvedFlavor)
		}
		if bound.Kind == ArrayElementNull {
			if (index == 0 && value.LowerInclusive) || (index == 1 && value.UpperInclusive) {
				return RangeUnresolved(unresolvedFlavor)
			}
		}
		if value.ElementKind >= 41 && value.ElementKind <= 44 && kind != 0 {
			normalized := RangePrepareProfiledBound(CopyArrayElement(bound), &boundProfile)
			if normalized.Kind == ArrayElementError {
				error := normalized.Error
				return RangeValue{Kind: RangeValueError, Error: error}
			}
			conditionFlavor93412 := unresolvedFlavor
			if normalized.Kind == ArrayElementUnknown {
				if conditionFlavor93412 < 1 {
					conditionFlavor93412 = langruntime.CheckedI32(1)
				}
			}
			if normalized.Kind == ArrayElementUnknown {
				return RangeUnresolved(conditionFlavor93412)
			}
			conditionFlavor934103 := unresolvedFlavor
			if normalized.Kind == ArrayElementUnimplemented {
				conditionFlavor934103 = langruntime.CheckedI32(2)
			}
			if normalized.Kind == ArrayElementUnimplemented {
				return RangeUnresolved(conditionFlavor934103)
			}
			value.Bounds[index] = CopyArrayElement(normalized)
		}
		if bound.Kind == ArrayElementJsonb {
			payload := CopyJsonbPayload(bound.Jsonb)
			normalized := JsonbFromCoercedValue(JsonbValue{Kind: JsonbValueValue, Value: payload})
			normalizedFlavor := unresolvedFlavor
			if normalized.Kind == JsonbValueUnknown {
				if normalizedFlavor < 1 {
					normalizedFlavor = langruntime.CheckedI32(1)
				}
			}
			if normalized.Kind == JsonbValueUnimplemented {
				normalizedFlavor = langruntime.CheckedI32(2)
			}
			known := false
			if normalized.Kind == JsonbValueValue {
				payload := CopyJsonbPayload(normalized.Value)
				value.Bounds[index] = CopyArrayElement(ArrayElement{Kind: ArrayElementJsonb, Jsonb: payload})
				known = true
			}
			if known == false {
				return RangeUnresolved(normalizedFlavor)
			}
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return RangeValue{Kind: RangeValueValue, Value: rangePayloadWithSupport(value, support)}
}

func RangeRequireType(input RangeValue, typeName string, elementType string, elementKind int) RangeValue {
	input = CopyRangeValue(input)
	typeName = langruntime.CheckedString(typeName)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	unresolvedFlavor := 0
	if input.Kind == RangeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == RangeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == RangeValueValue {
		value := CopyRangePayload(input.Value)
		if value.TypeName != typeName || value.ElementType != elementType || value.ElementKind != elementKind {
			return RangeUnresolved(unresolvedFlavor)
		}
		expected := RangeBuiltinSupport(typeName, elementType, elementKind)
		if RangeSupportEqual(expected, RangeUnknownSupport()) == false && RangeSupportEqual(value.Support, expected) == false {
			return RangeUnresolved(unresolvedFlavor)
		}
		return RangeValue{Kind: RangeValueValue, Value: value}
	}
	return input
}

func RangeFromCoercedProfile(input RangeValue, typeName string, elementType string, elementKind int, comparison int, canonical int) RangeValue {
	input = CopyRangeValue(input)
	typeName = langruntime.CheckedString(typeName)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	unresolvedFlavor := 0
	if input.Kind == RangeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == RangeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == RangeValueValue {
		payload := CopyRangePayload(input.Value)
		if payload.TypeName != typeName || payload.ElementType != elementType || payload.ElementKind != elementKind {
			return RangeUnresolved(unresolvedFlavor)
		}
		support := RangeSupport{Comparison: comparison, Canonical: canonical}
		return MakeCoercedRangeValue(rangePayloadWithSupport(payload, support))
	}
	return input
}

func RangeFromCoercedDefinedProfile(input RangeValue, typeName string, elementType string, elementKind int, comparison int, canonical int, labels string, count int) RangeValue {
	input = CopyRangeValue(input)
	typeName = langruntime.CheckedString(typeName)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	labels = langruntime.CheckedString(labels)
	count = langruntime.CheckedI32(count)
	unresolvedFlavor := 0
	if input.Kind == RangeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == RangeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == RangeValueValue {
		payload := CopyRangePayload(input.Value)
		if payload.TypeName != typeName || payload.ElementType != elementType || payload.ElementKind != elementKind {
			return RangeUnresolved(unresolvedFlavor)
		}
		defined := rangePayloadWithDefinition(payload, labels, count)
		return MakeCoercedRangeValue(rangePayloadWithSupport(defined, MakeRangeSupport(comparison, canonical)))
	}
	return input
}

func RangeFromCoercedTypedProfile(input RangeValue, typeName string, elementType string, elementKind int, comparison int, canonical int, boundProfile RangeBoundContext) RangeValue {
	input = CopyRangeValue(input)
	typeName = langruntime.CheckedString(typeName)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	boundProfile = CopyRangeBoundContext(boundProfile)
	unresolvedFlavor := 0
	if input.Kind == RangeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == RangeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == RangeValueValue {
		payload := CopyRangePayload(input.Value)
		if payload.TypeName != typeName || payload.ElementType != elementType || payload.ElementKind != elementKind {
			return RangeUnresolved(unresolvedFlavor)
		}
		typed := rangePayloadWithBoundProfile(payload, boundProfile)
		return MakeCoercedRangeValue(rangePayloadWithSupport(typed, MakeRangeSupport(comparison, canonical)))
	}
	return input
}

func RangeRequireSupport(input RangeValue, expected RangeSupport) RangeValue {
	input = CopyRangeValue(input)
	unresolvedFlavor := 0
	if input.Kind == RangeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == RangeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == RangeValueValue {
		value := CopyRangePayload(input.Value)
		if RangeSupportEqual(value.Support, expected) == false {
			return RangeUnresolved(unresolvedFlavor)
		}
		return RangeValue{Kind: RangeValueValue, Value: value}
	}
	return input
}

type MultirangePayload struct {
	TypeName    string
	RangeType   string
	ElementType string
	ElementKind int
	Support     RangeSupport
	Ranges      []RangeValue
}

func CopyMultirangePayload(value MultirangePayload) MultirangePayload {
	return MultirangePayload{TypeName: langruntime.CheckedString(value.TypeName), RangeType: langruntime.CheckedString(value.RangeType), ElementType: langruntime.CheckedString(value.ElementType), ElementKind: langruntime.CheckedI32(value.ElementKind), Support: value.Support, Ranges: langruntime.CheckedStructs(value.Ranges, CopyRangeValue)}
}

type MultirangeValueKind uint8

const (
	MultirangeValueUnknown MultirangeValueKind = iota
	MultirangeValueUnimplemented
	MultirangeValueNull
	MultirangeValueError
	MultirangeValueValue
)

type MultirangeValue struct {
	Kind  MultirangeValueKind
	Error SqlError
	Value MultirangePayload
}

func CopyMultirangeValue(value MultirangeValue) MultirangeValue {
	switch value.Kind {
	case MultirangeValueUnknown:
		return MultirangeValue{Kind: MultirangeValueUnknown}
	case MultirangeValueUnimplemented:
		return MultirangeValue{Kind: MultirangeValueUnimplemented}
	case MultirangeValueNull:
		return MultirangeValue{Kind: MultirangeValueNull}
	case MultirangeValueError:
		return MultirangeValue{Kind: MultirangeValueError, Error: value.Error}
	case MultirangeValueValue:
		return MultirangeValue{Kind: MultirangeValueValue, Value: CopyMultirangePayload(value.Value)}
	}
	panic("unknown enum variant")
}

func multirangeComponent(input *MultirangePayload, position int, support RangeSupport) RangeValue {
	position = langruntime.CheckedIndex(position)
	unresolvedFlavor := 0
	span := CopyRangeValue(input.Ranges[position])
	if span.Kind == RangeValueValue {
		payload := CopyRangePayload(span.Value)
		span = CopyRangeValue(MakeCoercedRangeValue(payload))
	}
	typed := RangeRequireType(span, input.RangeType, input.ElementType, input.ElementKind)
	supported := RangeRequireSupport(typed, support)
	if supported.Kind == RangeValueError {
		error := supported.Error
		return RangeValue{Kind: RangeValueError, Error: error}
	}
	memberFlavor := unresolvedFlavor
	if supported.Kind == RangeValueUnknown {
		memberFlavor = langruntime.CheckedI32(1)
	}
	if supported.Kind == RangeValueValue {
		payload := CopyRangePayload(supported.Value)
		if payload.Empty {
			return RangeUnresolved(unresolvedFlavor)
		}
		return RangeValue{Kind: RangeValueValue, Value: payload}
	}
	return RangeUnresolved(memberFlavor)
}

func MakeCoercedMultirangeValue(input MultirangePayload) MultirangeValue {
	input = CopyMultirangePayload(input)
	unresolvedFlavor := 0
	payload := input
	support := payload.Support
	if payload.TypeName == "" || payload.RangeType == "" || payload.ElementType == "" || payload.ElementKind < 1 {
		return MultirangeUnresolved(unresolvedFlavor)
	}
	expected := RangeBuiltinSupport(payload.RangeType, payload.ElementType, payload.ElementKind)
	if RangeSupportEqual(support, RangeUnknownSupport()) {
		support = expected
	}
	if RangeSupportValid(support, payload.ElementKind) == false {
		return MultirangeUnresolved(unresolvedFlavor)
	}
	if RangeSupportEqual(expected, RangeUnknownSupport()) == false && RangeSupportEqual(support, expected) == false {
		return MultirangeUnresolved(unresolvedFlavor)
	}
	ranges := []RangeValue{}
	index := 0
	for index < len(payload.Ranges) {
		member := multirangeComponent(&payload, index, support)
		if member.Kind == RangeValueError {
			error := member.Error
			return MultirangeValue{Kind: MultirangeValueError, Error: error}
		}
		memberFlavor := unresolvedFlavor
		if member.Kind == RangeValueUnknown {
			if memberFlavor < 1 {
				memberFlavor = langruntime.CheckedI32(1)
			}
		}
		if member.Kind == RangeValueUnimplemented {
			memberFlavor = langruntime.CheckedI32(2)
		}
		known := false
		if member.Kind == RangeValueValue {
			span := CopyRangePayload(member.Value)
			langruntime.CheckedAdd(len(ranges), 1)
			ranges = append(ranges, CopyRangeValue(RangeValue{Kind: RangeValueValue, Value: span}))
			known = true
		}
		if known == false {
			return MultirangeUnresolved(memberFlavor)
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return MultirangeValue{Kind: MultirangeValueValue, Value: MultirangePayload{TypeName: payload.TypeName, RangeType: payload.RangeType, ElementType: payload.ElementType, ElementKind: payload.ElementKind, Support: support, Ranges: ranges}}
}

func MultirangeFromProfiledRanges(typeName string, rangeType string, elementType string, elementKind int, ranges []RangeValue, support RangeSupport) MultirangeValue {
	typeName = langruntime.CheckedString(typeName)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	ranges = langruntime.CheckedStructs(ranges, CopyRangeValue)
	return MakeCoercedMultirangeValue(MultirangePayload{TypeName: typeName, RangeType: rangeType, ElementType: elementType, ElementKind: elementKind, Support: support, Ranges: ranges})
}

func MultirangeFromCoercedProfile(input MultirangeValue, typeName string, rangeType string, elementType string, elementKind int, comparison int, canonical int) MultirangeValue {
	input = CopyMultirangeValue(input)
	typeName = langruntime.CheckedString(typeName)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	return MultirangeFromCoercedDefinedProfile(input, typeName, rangeType, elementType, elementKind, comparison, canonical, "", langruntime.CheckedSignedNegate(1))
}

func MultirangeFromCoercedDefinedProfile(input MultirangeValue, typeName string, rangeType string, elementType string, elementKind int, comparison int, canonical int, labels string, count int) MultirangeValue {
	input = CopyMultirangeValue(input)
	typeName = langruntime.CheckedString(typeName)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	labels = langruntime.CheckedString(labels)
	count = langruntime.CheckedI32(count)
	unresolvedFlavor := 0
	if input.Kind == MultirangeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == MultirangeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == MultirangeValueValue {
		payload := CopyMultirangePayload(input.Value)
		if payload.TypeName != typeName || payload.RangeType != rangeType || payload.ElementType != elementType || payload.ElementKind != elementKind {
			return MultirangeUnresolved(unresolvedFlavor)
		}
		ranges := payload.Ranges
		index := 0
		for index < len(ranges) {
			if count >= 0 {
				ranges[index] = CopyRangeValue(RangeFromCoercedDefinedProfile(CopyRangeValue(ranges[index]), rangeType, elementType, elementKind, comparison, canonical, labels, count))
			} else {
				ranges[index] = CopyRangeValue(RangeFromCoercedProfile(CopyRangeValue(ranges[index]), rangeType, elementType, elementKind, comparison, canonical))
			}
			index = langruntime.CheckedAdd(index, 1)
		}
		return MultirangeFromProfiledRanges(typeName, rangeType, elementType, elementKind, ranges, RangeSupport{Comparison: comparison, Canonical: canonical})
	}
	return input
}

func MultirangeFromCoercedTypedProfile(input MultirangeValue, typeName string, rangeType string, elementType string, elementKind int, comparison int, canonical int, boundProfile RangeBoundContext) MultirangeValue {
	input = CopyMultirangeValue(input)
	typeName = langruntime.CheckedString(typeName)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	boundProfile = CopyRangeBoundContext(boundProfile)
	unresolvedFlavor := 0
	if input.Kind == MultirangeValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == MultirangeValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == MultirangeValueValue {
		payload := CopyMultirangePayload(input.Value)
		if payload.TypeName != typeName || payload.RangeType != rangeType || payload.ElementType != elementType || payload.ElementKind != elementKind {
			return MultirangeUnresolved(unresolvedFlavor)
		}
		ranges := payload.Ranges
		index := 0
		for index < len(ranges) {
			ranges[index] = CopyRangeValue(RangeFromCoercedTypedProfile(CopyRangeValue(ranges[index]), rangeType, elementType, elementKind, comparison, canonical, CopyRangeBoundContext(boundProfile)))
			index = langruntime.CheckedAdd(index, 1)
		}
		return MultirangeFromProfiledRanges(typeName, rangeType, elementType, elementKind, ranges, MakeRangeSupport(comparison, canonical))
	}
	return input
}

type ArrayDimension struct {
	Lower  int
	Length int
}

func CopyArrayDimension(value ArrayDimension) ArrayDimension {
	return ArrayDimension{Lower: langruntime.CheckedI32(value.Lower), Length: langruntime.CheckedI32(value.Length)}
}

type ArrayPayload struct {
	NullBitmap  BoolValue
	ElementType string
	ElementKind int
	Dimensions  []ArrayDimension
	Elements    []ArrayElement
}

func CopyArrayPayload(value ArrayPayload) ArrayPayload {
	return ArrayPayload{NullBitmap: value.NullBitmap, ElementType: langruntime.CheckedString(value.ElementType), ElementKind: langruntime.CheckedI32(value.ElementKind), Dimensions: langruntime.CheckedStructs(value.Dimensions, CopyArrayDimension), Elements: langruntime.CheckedStructs(value.Elements, CopyArrayElement)}
}

type ArrayValueKind uint8

const (
	ArrayValueUnknown ArrayValueKind = iota
	ArrayValueUnimplemented
	ArrayValueNull
	ArrayValueError
	ArrayValueValue
)

type ArrayValue struct {
	Kind  ArrayValueKind
	Error SqlError
	Value ArrayPayload
}

func CopyArrayValue(value ArrayValue) ArrayValue {
	switch value.Kind {
	case ArrayValueUnknown:
		return ArrayValue{Kind: ArrayValueUnknown}
	case ArrayValueUnimplemented:
		return ArrayValue{Kind: ArrayValueUnimplemented}
	case ArrayValueNull:
		return ArrayValue{Kind: ArrayValueNull}
	case ArrayValueError:
		return ArrayValue{Kind: ArrayValueError, Error: value.Error}
	case ArrayValueValue:
		return ArrayValue{Kind: ArrayValueValue, Value: CopyArrayPayload(value.Value)}
	}
	panic("unknown enum variant")
}

type ArrayArgumentsKind uint8

const (
	ArrayArgumentsUnknown ArrayArgumentsKind = iota
	ArrayArgumentsUnimplemented
	ArrayArgumentsError
	ArrayArgumentsValue
)

type ArrayArguments struct {
	Kind  ArrayArgumentsKind
	Error SqlError
	Value ArrayPayload
}

func CopyArrayArguments(value ArrayArguments) ArrayArguments {
	switch value.Kind {
	case ArrayArgumentsUnknown:
		return ArrayArguments{Kind: ArrayArgumentsUnknown}
	case ArrayArgumentsUnimplemented:
		return ArrayArguments{Kind: ArrayArgumentsUnimplemented}
	case ArrayArgumentsError:
		return ArrayArguments{Kind: ArrayArgumentsError, Error: value.Error}
	case ArrayArgumentsValue:
		return ArrayArguments{Kind: ArrayArgumentsValue, Value: CopyArrayPayload(value.Value)}
	}
	panic("unknown enum variant")
}

func ArrayValueValidity(input BoolValue, unknownValid bool) CheckOutcome {
	unresolvedFlavor := 0
	if input.Kind == BoolValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == BoolValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == BoolValueError {
		error := input.Error
		return CheckOutcome{Kind: CheckOutcomeError, Error: error}
	}
	conditionFlavor544 := unresolvedFlavor
	if input.Kind == BoolValueUnknown {
		if conditionFlavor544 < 1 {
			conditionFlavor544 = langruntime.CheckedI32(1)
		}
	}
	if input.Kind == BoolValueUnimplemented {
		conditionFlavor544 = langruntime.CheckedI32(2)
	}
	if (input == (BoolValue{Kind: BoolValueUnknown}) || input == (BoolValue{Kind: BoolValueUnimplemented})) && unknownValid == false {
		return CheckUnresolved(conditionFlavor544)
	}
	return CheckOutcome{Kind: CheckOutcomeTrue}
}

func ArrayValidityFinish(left CheckOutcome, right CheckOutcome) CheckOutcome {
	if left == (CheckOutcome{Kind: CheckOutcomeUnknown}) && right == (CheckOutcome{Kind: CheckOutcomeUnimplemented}) {
		return right
	}
	if left == (CheckOutcome{Kind: CheckOutcomeUnknown}) || left == (CheckOutcome{Kind: CheckOutcomeUnimplemented}) {
		return left
	}
	if left.Kind == CheckOutcomeError {
		return left
	}
	return right
}

func ArrayValidityResult(validity CheckOutcome, result CheckOutcome) CheckOutcome {
	if validity == (CheckOutcome{Kind: CheckOutcomeUnknown}) && result == (CheckOutcome{Kind: CheckOutcomeUnimplemented}) {
		return result
	}
	if CaseGuardStops(validity) {
		return validity
	}
	return result
}

func ArrayUnknown() ArrayValue {
	return ArrayValue{Kind: ArrayValueUnknown}
}

func ArrayNull() ArrayValue {
	return ArrayValue{Kind: ArrayValueNull}
}

func arrayCoercedOwnedElement(element ArrayElement) ArrayElement {
	element = CopyArrayElement(element)
	if element.Kind == ArrayElementTsquery {
		value := CopyTsqueryPayload(element.Tsquery)
		return ArrayElementFromTsquery(MakeTsqueryValue(value))
	}
	if element.Kind == ArrayElementTsvector {
		value := CopyTsvectorPayload(element.Tsvector)
		return ArrayElementFromTsvector(MakeTsvectorValue(value))
	}
	if element.Kind == ArrayElementAclitemCatalog {
		value := element.AclitemCatalog
		return ArrayElementFromAclitem(MakeAclitemCatalogValue(value.Privileges, value.GrantOptions, value.PublicGrantee, value.InvalidGrantor))
	}
	if element.Kind == ArrayElementAclitem {
		value := element.Aclitem
		return ArrayElementFromAclitem(MakeAclitemValue(value.Grantee, value.Grantor, value.Privileges, value.GrantOptions))
	}
	if element.Kind == ArrayElementXmlNonNull {
		value := element.XmlNonNull
		return ArrayElementFromXml(MakeXmlKnowledge(value.Document, value.Content))
	}
	if element.Kind == ArrayElementXml {
		value := langruntime.CheckedString(element.Xml)
		return ArrayElementFromXml(MakeXmlValue(value))
	}
	if element.Kind == ArrayElementXmlRenderedText {
		value := langruntime.CheckedString(element.XmlRenderedText)
		return ArrayElementFromXml(XmlFromRenderedText(TextValue{Kind: TextValueValue, Value: value}))
	}
	if element.Kind == ArrayElementComposite {
		payload := CopyCompositePayload(element.Composite)
		return ArrayElementFromComposite(MakeCompositeValue(payload))
	}
	if element.Kind == ArrayElementArray {
		nested := CopyArrayPayload(element.Array)
		return ArrayElementFromArray(MakeArrayValue(nested))
	}
	if element.Kind == ArrayElementRange {
		payload := CopyRangePayload(element.Range)
		return ArrayElementFromRange(MakeCoercedRangeValue(payload))
	}
	if element.Kind == ArrayElementMultirange {
		payload := CopyMultirangePayload(element.Multirange)
		return ArrayElementFromMultirange(MakeCoercedMultirangeValue(payload))
	}
	return element
}

func ArrayDimensionsValid(dimensions []ArrayDimension, cells int) bool {
	dimensions = langruntime.CheckedStructs(dimensions, CopyArrayDimension)
	cells = langruntime.CheckedIndex(cells)
	if len(dimensions) > 6 {
		return false
	}
	count := int64(0)
	if len(dimensions) > 0 {
		count = int64(1)
	}
	position := 0
	for position < len(dimensions) {
		dimension := dimensions[position]
		if dimension.Length < 0 {
			return false
		}
		length := int64(langruntime.CheckedI32(dimension.Length))
		end := langruntime.CheckedI64Add((int64(langruntime.CheckedI32(dimension.Lower))), length)
		if end > int64(2147483648) || (length > int64(0) && count > langruntime.CheckedI64Divide(int64(2147483647), length)) {
			return false
		}
		if length == int64(0) && dimension.Lower == langruntime.CheckedSignedSubtract(langruntime.CheckedSignedNegate(2147483647), 1) {
			return false
		}
		count = langruntime.CheckedI64Multiply(count, length)
		position = langruntime.CheckedAdd(position, 1)
	}
	return count == int64(langruntime.CheckedI32((int(int32(cells)))))
}

func MakeArrayValue(input ArrayPayload) ArrayValue {
	input = CopyArrayPayload(input)
	unresolvedFlavor := 0
	elements := input.Elements
	position := 0
	for position < len(elements) {
		checked := arrayCoercedOwnedElement(CopyArrayElement(elements[position]))
		if checked.Kind == ArrayElementError {
			error := checked.Error
			return ArrayValue{Kind: ArrayValueError, Error: error}
		}
		conditionFlavor3748 := unresolvedFlavor
		if checked.Kind == ArrayElementUnknown {
			if conditionFlavor3748 < 1 {
				conditionFlavor3748 = langruntime.CheckedI32(1)
			}
		}
		if checked.Kind == ArrayElementUnknown {
			family := ArrayElementFamily(CopyArrayElement(elements[position]))
			if (family >= 41 && family <= 44) || family == 46 || family == 47 || family == 48 {
				return ArrayUnresolved(conditionFlavor3748)
			}
		}
		conditionFlavor37911 := unresolvedFlavor
		if checked.Kind == ArrayElementUnimplemented {
			conditionFlavor37911 = langruntime.CheckedI32(2)
		}
		if checked.Kind == ArrayElementUnimplemented {
			family := ArrayElementFamily(CopyArrayElement(elements[position]))
			if (family >= 41 && family <= 44) || family == 46 || family == 47 || family == 48 {
				return ArrayUnresolved(conditionFlavor37911)
			}
		}
		elements[position] = CopyArrayElement(checked)
		position = langruntime.CheckedAdd(position, 1)
	}
	identity := []rune(input.ElementType)
	if len(identity) == 0 || input.ElementKind < 1 || input.ElementKind > 48 {
		return ArrayUnresolved(unresolvedFlavor)
	}
	position = langruntime.CheckedIndex(0)
	for position < len(identity) {
		if identity[position] == '\x00' {
			return ArrayUnresolved(unresolvedFlavor)
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	if len(input.Dimensions) > 6 {
		return ArrayUnresolved(unresolvedFlavor)
	}
	count := int64(0)
	if len(input.Dimensions) > 0 {
		count = int64(1)
	}
	position = langruntime.CheckedIndex(0)
	for position < len(input.Dimensions) {
		dimension := input.Dimensions[position]
		if dimension.Length < 0 {
			return ArrayUnresolved(unresolvedFlavor)
		}
		length := int64(langruntime.CheckedI32(dimension.Length))
		end := langruntime.CheckedI64Add((int64(langruntime.CheckedI32(dimension.Lower))), length)
		if end > int64(2147483648) || (length > int64(0) && count > langruntime.CheckedI64Divide(int64(2147483647), length)) {
			return ArrayUnresolved(unresolvedFlavor)
		}
		if length == int64(0) && dimension.Lower == langruntime.CheckedSignedSubtract(langruntime.CheckedSignedNegate(2147483647), 1) {
			return ArrayUnresolved(unresolvedFlavor)
		}
		count = langruntime.CheckedI64Multiply(count, length)
		position = langruntime.CheckedAdd(position, 1)
	}
	if count != int64(langruntime.CheckedI32((int(int32(len(elements)))))) {
		return ArrayUnresolved(unresolvedFlavor)
	}
	position = langruntime.CheckedIndex(0)
	for position < len(elements) {
		kind := ArrayElementFamily(CopyArrayElement(elements[position]))
		if kind != 0 && kind != input.ElementKind {
			return ArrayUnresolved(unresolvedFlavor)
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	nullBitmap := input.NullBitmap
	if nullBitmap == (BoolValue{Kind: BoolValueNull}) {
		return ArrayUnresolved(unresolvedFlavor)
	}
	if nullBitmap.Kind == BoolValueError {
		return ArrayUnresolved(unresolvedFlavor)
	}
	position = langruntime.CheckedIndex(0)
	for position < len(elements) {
		element := CopyArrayElement(elements[position])
		if element.Kind == ArrayElementNull {
			if nullBitmap == (BoolValue{Kind: BoolValueValue, Value: false}) {
				return ArrayUnresolved(unresolvedFlavor)
			}
			nullBitmap = BoolValue{Kind: BoolValueValue, Value: true}
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	return ArrayValue{Kind: ArrayValueValue, Value: ArrayPayload{ElementType: input.ElementType, ElementKind: input.ElementKind, Dimensions: input.Dimensions, Elements: elements, NullBitmap: nullBitmap}}
}

func ArrayFromCoercedValue(input ArrayValue, elementType string, elementKind int) ArrayValue {
	input = CopyArrayValue(input)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	unresolvedFlavor := 0
	if input.Kind == ArrayValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayValueValue {
		value := CopyArrayPayload(input.Value)
		if value.ElementType != elementType || value.ElementKind != elementKind {
			return ArrayUnresolved(unresolvedFlavor)
		}
		return MakeArrayValue(value)
	}
	return input
}

func arrayTreeTypeAt(types string, level int) string {
	types = langruntime.CheckedString(types)
	level = langruntime.CheckedIndex(level)
	characters := []rune(types)
	current := 0
	position := 0
	result := langruntime.NewTextBuffer("")
	for position < len(characters) {
		character := characters[position]
		if character == '\x00' {
			if current == level {
				return string(result)
			}
			current = langruntime.CheckedAdd(current, 1)
		} else if current == level {
			result = append(result, string(langruntime.CheckedChar(character))...)
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	return string(result)
}

func arrayTreeIdentityValid(input *ArrayPayload, types string, kinds string, level int) bool {
	types = langruntime.CheckedString(types)
	kinds = langruntime.CheckedString(kinds)
	level = langruntime.CheckedIndex(level)
	families := []rune(kinds)
	if level >= len(families) {
		return false
	}
	family := int(langruntime.CheckedChar(families[level]))
	expectedType := arrayTreeTypeAt(types, level)
	if input.ElementType != expectedType || input.ElementKind != family {
		return false
	}
	if family != 41 {
		return langruntime.CheckedAdd(level, 1) == len(families)
	}
	if langruntime.CheckedAdd(level, 1) >= len(families) {
		return false
	}
	index := 0
	for index < len(input.Elements) {
		element := CopyArrayElement(input.Elements[index])
		if element.Kind == ArrayElementArray {
			nested := CopyArrayPayload(element.Array)
			if arrayTreeIdentityValid(&nested, types, kinds, langruntime.CheckedAdd(level, 1)) == false {
				return false
			}
		}
		index = langruntime.CheckedAdd(index, 1)
	}
	return true
}

func ArrayFromCoercedTree(input ArrayValue, types string, kinds string) ArrayValue {
	input = CopyArrayValue(input)
	types = langruntime.CheckedString(types)
	kinds = langruntime.CheckedString(kinds)
	unresolvedFlavor := 0
	if input.Kind == ArrayValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayValueValue {
		value := CopyArrayPayload(input.Value)
		if arrayTreeIdentityValid(&value, types, kinds, 0) == false {
			return ArrayUnresolved(unresolvedFlavor)
		}
		return MakeArrayValue(value)
	}
	return input
}

func arrayRangeElementIdentity(input *ArrayPayload, position int, typeName string, elementType string, elementKind int) bool {
	position = langruntime.CheckedIndex(position)
	typeName = langruntime.CheckedString(typeName)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	element := CopyArrayElement(input.Elements[position])
	if element.Kind == ArrayElementArray {
		nested := CopyArrayPayload(element.Array)
		return arrayRangeIdentityValid(&nested, typeName, elementType, elementKind)
	}
	if element.Kind == ArrayElementRange {
		payload := CopyRangePayload(element.Range)
		return payload.TypeName == typeName && payload.ElementType == elementType && payload.ElementKind == elementKind
	}
	return true
}

func arrayRangeIdentityValid(input *ArrayPayload, typeName string, elementType string, elementKind int) bool {
	typeName = langruntime.CheckedString(typeName)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	position := 0
	for position < len(input.Elements) {
		if arrayRangeElementIdentity(input, position, typeName, elementType, elementKind) == false {
			return false
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	return true
}

func arrayMultirangeElementIdentity(input *ArrayPayload, position int, typeName string, rangeType string, elementType string, elementKind int) bool {
	position = langruntime.CheckedIndex(position)
	typeName = langruntime.CheckedString(typeName)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	element := CopyArrayElement(input.Elements[position])
	if element.Kind == ArrayElementArray {
		nested := CopyArrayPayload(element.Array)
		return arrayMultirangeIdentityValid(&nested, typeName, rangeType, elementType, elementKind)
	}
	if element.Kind == ArrayElementMultirange {
		payload := CopyMultirangePayload(element.Multirange)
		if payload.TypeName != typeName || payload.RangeType != rangeType || payload.ElementType != elementType || payload.ElementKind != elementKind {
			return false
		}
		member := 0
		for member < len(payload.Ranges) {
			span := CopyRangeValue(payload.Ranges[member])
			if span.Kind == RangeValueValue {
				value := CopyRangePayload(span.Value)
				if value.TypeName != rangeType || value.ElementType != elementType || value.ElementKind != elementKind {
					return false
				}
			}
			member = langruntime.CheckedAdd(member, 1)
		}
	}
	return true
}

func arrayMultirangeIdentityValid(input *ArrayPayload, typeName string, rangeType string, elementType string, elementKind int) bool {
	typeName = langruntime.CheckedString(typeName)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	position := 0
	for position < len(input.Elements) {
		if arrayMultirangeElementIdentity(input, position, typeName, rangeType, elementType, elementKind) == false {
			return false
		}
		position = langruntime.CheckedAdd(position, 1)
	}
	return true
}

func arrayElementWithTypedRangeProfile(input ArrayElement, multirangeType string, rangeType string, elementType string, elementKind int, comparison int, canonical int, labels string, count int, boundProfile *RangeBoundContext) ArrayElement {
	input = CopyArrayElement(input)
	multirangeType = langruntime.CheckedString(multirangeType)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	labels = langruntime.CheckedString(labels)
	count = langruntime.CheckedI32(count)
	if input.Kind == ArrayElementArray {
		nested := CopyArrayPayload(input.Array)
		converted := arrayWithTypedRangeProfile(ArrayValue{Kind: ArrayValueValue, Value: nested}, multirangeType, rangeType, elementType, elementKind, comparison, canonical, labels, count, boundProfile)
		return ArrayElementFromArray(converted)
	}
	if input.Kind == ArrayElementRange {
		span := CopyRangePayload(input.Range)
		if len(boundProfile.Nodes) > 0 {
			return ArrayElementFromRange(RangeFromCoercedTypedProfile(RangeValue{Kind: RangeValueValue, Value: span}, rangeType, elementType, elementKind, comparison, canonical, RangeBoundContextSnapshot(boundProfile)))
		}
		if count >= 0 {
			return ArrayElementFromRange(RangeFromCoercedDefinedProfile(RangeValue{Kind: RangeValueValue, Value: span}, rangeType, elementType, elementKind, comparison, canonical, labels, count))
		}
		converted := RangeFromCoercedProfile(RangeValue{Kind: RangeValueValue, Value: span}, rangeType, elementType, elementKind, comparison, canonical)
		return ArrayElementFromRange(converted)
	}
	if input.Kind == ArrayElementMultirange {
		spans := CopyMultirangePayload(input.Multirange)
		if len(boundProfile.Nodes) > 0 {
			return ArrayElementFromMultirange(MultirangeFromCoercedTypedProfile(MultirangeValue{Kind: MultirangeValueValue, Value: spans}, multirangeType, rangeType, elementType, elementKind, comparison, canonical, RangeBoundContextSnapshot(boundProfile)))
		}
		if count >= 0 {
			return ArrayElementFromMultirange(MultirangeFromCoercedDefinedProfile(MultirangeValue{Kind: MultirangeValueValue, Value: spans}, multirangeType, rangeType, elementType, elementKind, comparison, canonical, labels, count))
		}
		converted := MultirangeFromCoercedProfile(MultirangeValue{Kind: MultirangeValueValue, Value: spans}, multirangeType, rangeType, elementType, elementKind, comparison, canonical)
		return ArrayElementFromMultirange(converted)
	}
	return input
}

func arrayWithTypedRangeProfile(input ArrayValue, multirangeType string, rangeType string, elementType string, elementKind int, comparison int, canonical int, labels string, count int, boundProfile *RangeBoundContext) ArrayValue {
	input = CopyArrayValue(input)
	multirangeType = langruntime.CheckedString(multirangeType)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	labels = langruntime.CheckedString(labels)
	count = langruntime.CheckedI32(count)
	unresolvedFlavor := 0
	if input.Kind == ArrayValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayValueValue {
		payload := CopyArrayPayload(input.Value)
		elements := payload.Elements
		position := 0
		for position < len(elements) {
			element := CopyArrayElement(elements[position])
			convert := true
			if element.Kind == ArrayElementUnknown {
				convert = false
			}
			if element.Kind == ArrayElementUnimplemented {
				convert = false
			}
			if convert {
				converted := arrayElementWithTypedRangeProfile(element, multirangeType, rangeType, elementType, elementKind, comparison, canonical, labels, count, boundProfile)
				if converted.Kind == ArrayElementError {
					error := converted.Error
					return ArrayValue{Kind: ArrayValueError, Error: error}
				}
				conditionFlavor81916 := unresolvedFlavor
				if converted.Kind == ArrayElementUnknown {
					if conditionFlavor81916 < 1 {
						conditionFlavor81916 = langruntime.CheckedI32(1)
					}
				}
				if converted.Kind == ArrayElementUnknown {
					return ArrayUnresolved(conditionFlavor81916)
				}
				conditionFlavor82119 := unresolvedFlavor
				if converted.Kind == ArrayElementUnimplemented {
					conditionFlavor82119 = langruntime.CheckedI32(2)
				}
				if converted.Kind == ArrayElementUnimplemented {
					return ArrayUnresolved(conditionFlavor82119)
				}
				elements[position] = CopyArrayElement(converted)
			}
			position = langruntime.CheckedAdd(position, 1)
		}
		return MakeArrayValue(ArrayPayload{NullBitmap: payload.NullBitmap, ElementType: payload.ElementType, ElementKind: payload.ElementKind, Dimensions: payload.Dimensions, Elements: elements})
	}
	return input
}

func arrayWithRangeProfile(input ArrayValue, multirangeType string, rangeType string, elementType string, elementKind int, comparison int, canonical int, labels string, count int) ArrayValue {
	input = CopyArrayValue(input)
	multirangeType = langruntime.CheckedString(multirangeType)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	labels = langruntime.CheckedString(labels)
	count = langruntime.CheckedI32(count)
	profile := EmptyRangeBoundContext()
	return arrayWithTypedRangeProfile(input, multirangeType, rangeType, elementType, elementKind, comparison, canonical, labels, count, &profile)
}

func ArrayFromCoercedRangeProfileTree(input ArrayValue, types string, kinds string, typeName string, elementType string, elementKind int, comparison int, canonical int) ArrayValue {
	input = CopyArrayValue(input)
	types = langruntime.CheckedString(types)
	kinds = langruntime.CheckedString(kinds)
	typeName = langruntime.CheckedString(typeName)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	return ArrayFromCoercedRangeDefinedProfileTree(input, types, kinds, typeName, elementType, elementKind, comparison, canonical, "", langruntime.CheckedSignedNegate(1))
}

func ArrayFromCoercedRangeDefinedProfileTree(input ArrayValue, types string, kinds string, typeName string, elementType string, elementKind int, comparison int, canonical int, labels string, count int) ArrayValue {
	input = CopyArrayValue(input)
	types = langruntime.CheckedString(types)
	kinds = langruntime.CheckedString(kinds)
	typeName = langruntime.CheckedString(typeName)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	labels = langruntime.CheckedString(labels)
	count = langruntime.CheckedI32(count)
	unresolvedFlavor := 0
	if input.Kind == ArrayValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayValueValue {
		payload := CopyArrayPayload(input.Value)
		if arrayTreeIdentityValid(&payload, types, kinds, 0) == false || arrayRangeIdentityValid(&payload, typeName, elementType, elementKind) == false {
			return ArrayUnresolved(unresolvedFlavor)
		}
		return arrayWithRangeProfile(ArrayValue{Kind: ArrayValueValue, Value: payload}, "", typeName, elementType, elementKind, comparison, canonical, labels, count)
	}
	return input
}

func ArrayFromCoercedMultirangeProfileTree(input ArrayValue, types string, kinds string, typeName string, rangeType string, elementType string, elementKind int, comparison int, canonical int) ArrayValue {
	input = CopyArrayValue(input)
	types = langruntime.CheckedString(types)
	kinds = langruntime.CheckedString(kinds)
	typeName = langruntime.CheckedString(typeName)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	return ArrayFromCoercedMultirangeDefinedProfileTree(input, types, kinds, typeName, rangeType, elementType, elementKind, comparison, canonical, "", langruntime.CheckedSignedNegate(1))
}

func ArrayFromCoercedMultirangeDefinedProfileTree(input ArrayValue, types string, kinds string, typeName string, rangeType string, elementType string, elementKind int, comparison int, canonical int, labels string, count int) ArrayValue {
	input = CopyArrayValue(input)
	types = langruntime.CheckedString(types)
	kinds = langruntime.CheckedString(kinds)
	typeName = langruntime.CheckedString(typeName)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	labels = langruntime.CheckedString(labels)
	count = langruntime.CheckedI32(count)
	unresolvedFlavor := 0
	if input.Kind == ArrayValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayValueValue {
		payload := CopyArrayPayload(input.Value)
		if arrayTreeIdentityValid(&payload, types, kinds, 0) == false || arrayMultirangeIdentityValid(&payload, typeName, rangeType, elementType, elementKind) == false {
			return ArrayUnresolved(unresolvedFlavor)
		}
		return arrayWithRangeProfile(ArrayValue{Kind: ArrayValueValue, Value: payload}, typeName, rangeType, elementType, elementKind, comparison, canonical, labels, count)
	}
	return input
}

func ArrayFromCoercedRangeTypedProfileTree(input ArrayValue, types string, kinds string, typeName string, elementType string, elementKind int, comparison int, canonical int, boundProfile RangeBoundContext) ArrayValue {
	input = CopyArrayValue(input)
	types = langruntime.CheckedString(types)
	kinds = langruntime.CheckedString(kinds)
	typeName = langruntime.CheckedString(typeName)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	boundProfile = CopyRangeBoundContext(boundProfile)
	unresolvedFlavor := 0
	if input.Kind == ArrayValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayValueValue {
		payload := CopyArrayPayload(input.Value)
		if arrayTreeIdentityValid(&payload, types, kinds, 0) == false || arrayRangeIdentityValid(&payload, typeName, elementType, elementKind) == false {
			return ArrayUnresolved(unresolvedFlavor)
		}
		return arrayWithTypedRangeProfile(ArrayValue{Kind: ArrayValueValue, Value: payload}, "", typeName, elementType, elementKind, comparison, canonical, "", langruntime.CheckedSignedNegate(1), &boundProfile)
	}
	return input
}

func ArrayFromCoercedMultirangeTypedProfileTree(input ArrayValue, types string, kinds string, typeName string, rangeType string, elementType string, elementKind int, comparison int, canonical int, boundProfile RangeBoundContext) ArrayValue {
	input = CopyArrayValue(input)
	types = langruntime.CheckedString(types)
	kinds = langruntime.CheckedString(kinds)
	typeName = langruntime.CheckedString(typeName)
	rangeType = langruntime.CheckedString(rangeType)
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	comparison = langruntime.CheckedI32(comparison)
	canonical = langruntime.CheckedI32(canonical)
	boundProfile = CopyRangeBoundContext(boundProfile)
	unresolvedFlavor := 0
	if input.Kind == ArrayValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayValueValue {
		payload := CopyArrayPayload(input.Value)
		if arrayTreeIdentityValid(&payload, types, kinds, 0) == false || arrayMultirangeIdentityValid(&payload, typeName, rangeType, elementType, elementKind) == false {
			return ArrayUnresolved(unresolvedFlavor)
		}
		return arrayWithTypedRangeProfile(ArrayValue{Kind: ArrayValueValue, Value: payload}, typeName, rangeType, elementType, elementKind, comparison, canonical, "", langruntime.CheckedSignedNegate(1), &boundProfile)
	}
	return input
}

func MakeArrayArguments(elementType string, elementKind int) ArrayArguments {
	elementType = langruntime.CheckedString(elementType)
	elementKind = langruntime.CheckedI32(elementKind)
	dimensions := []ArrayDimension{}
	elements := []ArrayElement{}
	return ArrayArguments{Kind: ArrayArgumentsValue, Value: ArrayPayload{NullBitmap: BoolValue{Kind: BoolValueValue, Value: false}, ElementType: elementType, ElementKind: elementKind, Dimensions: dimensions, Elements: elements}}
}

func AppendArrayDimension(input ArrayArguments, lower int, length int) ArrayArguments {
	input = CopyArrayArguments(input)
	lower = langruntime.CheckedI32(lower)
	length = langruntime.CheckedI32(length)
	if input.Kind == ArrayArgumentsValue {
		value := CopyArrayPayload(input.Value)
		dimensions := value.Dimensions
		langruntime.CheckedAdd(len(dimensions), 1)
		dimensions = append(dimensions, ArrayDimension{Lower: lower, Length: length})
		return ArrayArguments{Kind: ArrayArgumentsValue, Value: ArrayPayload{NullBitmap: value.NullBitmap, ElementType: value.ElementType, ElementKind: value.ElementKind, Dimensions: dimensions, Elements: value.Elements}}
	}
	return input
}

func AppendArrayArgument(input ArrayArguments, element ArrayElement) ArrayArguments {
	input = CopyArrayArguments(input)
	element = CopyArrayElement(element)
	if input.Kind == ArrayArgumentsError {
		return input
	}
	if element.Kind == ArrayElementError {
		error := element.Error
		return ArrayArguments{Kind: ArrayArgumentsError, Error: error}
	}
	if input.Kind == ArrayArgumentsValue {
		value := CopyArrayPayload(input.Value)
		nullBitmap := ArrayBitmapUnion(value.NullBitmap, ArrayElementBitmap(CopyArrayElement(element)))
		elements := value.Elements
		langruntime.CheckedAdd(len(elements), 1)
		elements = append(elements, CopyArrayElement(element))
		return ArrayArguments{Kind: ArrayArgumentsValue, Value: ArrayPayload{NullBitmap: nullBitmap, ElementType: value.ElementType, ElementKind: value.ElementKind, Dimensions: value.Dimensions, Elements: elements}}
	}
	return input
}

func FinishArrayArguments(input ArrayArguments) ArrayValue {
	input = CopyArrayArguments(input)
	unresolvedFlavor := 0
	if input.Kind == ArrayArgumentsUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayArgumentsUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayArgumentsError {
		error := input.Error
		return ArrayValue{Kind: ArrayValueError, Error: error}
	}
	if input.Kind == ArrayArgumentsValue {
		value := CopyArrayPayload(input.Value)
		return MakeArrayValue(value)
	}
	return ArrayUnresolved(unresolvedFlavor)
}

func ArrayBitmapUnion(left BoolValue, right BoolValue) BoolValue {
	unresolvedFlavor := 0
	if left.Kind == BoolValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if right.Kind == BoolValueUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if left.Kind == BoolValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if right.Kind == BoolValueUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if left == (BoolValue{Kind: BoolValueValue, Value: true}) || right == (BoolValue{Kind: BoolValueValue, Value: true}) {
		return BoolValue{Kind: BoolValueValue, Value: true}
	}
	if left == (BoolValue{Kind: BoolValueValue, Value: false}) && right == (BoolValue{Kind: BoolValueValue, Value: false}) {
		return BoolValue{Kind: BoolValueValue, Value: false}
	}
	return BoolUnresolved(unresolvedFlavor)
}

func ArrayElementBitmap(input ArrayElement) BoolValue {
	input = CopyArrayElement(input)
	unresolvedFlavor := 0
	if input.Kind == ArrayElementUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if input.Kind == ArrayElementUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	conditionFlavor204 := unresolvedFlavor
	if input.Kind == ArrayElementUnknown {
		if conditionFlavor204 < 1 {
			conditionFlavor204 = langruntime.CheckedI32(1)
		}
	}
	if input.Kind == ArrayElementUnknown {
		return BoolUnresolved(conditionFlavor204)
	}
	conditionFlavor227 := unresolvedFlavor
	if input.Kind == ArrayElementUnimplemented {
		conditionFlavor227 = langruntime.CheckedI32(2)
	}
	if input.Kind == ArrayElementUnimplemented {
		return BoolUnresolved(conditionFlavor227)
	}
	if input.Kind == ArrayElementNull {
		return BoolValue{Kind: BoolValueValue, Value: true}
	}
	if input.Kind == ArrayElementError {
		error := input.Error
		return BoolValue{Kind: BoolValueError, Error: error}
	}
	return BoolValue{Kind: BoolValueValue, Value: false}
}

const dateFieldOverflow = 3452552

func OrFinish(left CheckOutcome, right CheckOutcome) CheckOutcome {
	unresolvedFlavor := 0
	if left.Kind == CheckOutcomeUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if right.Kind == CheckOutcomeUnknown {
		unresolvedFlavor = langruntime.CheckedI32(1)
	}
	if left.Kind == CheckOutcomeUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if right.Kind == CheckOutcomeUnimplemented {
		unresolvedFlavor = langruntime.CheckedI32(2)
	}
	if left.Kind == CheckOutcomeError {
		error := left.Error
		return CheckOutcome{Kind: CheckOutcomeError, Error: error}
	}
	if right.Kind == CheckOutcomeError {
		error := right.Error
		return CheckOutcome{Kind: CheckOutcomeError, Error: error}
	}
	if left == (CheckOutcome{Kind: CheckOutcomeTrue}) || right == (CheckOutcome{Kind: CheckOutcomeTrue}) {
		return CheckOutcome{Kind: CheckOutcomeTrue}
	}
	conditionFlavor604 := unresolvedFlavor
	if left.Kind == CheckOutcomeUnknown {
		if conditionFlavor604 < 1 {
			conditionFlavor604 = langruntime.CheckedI32(1)
		}
	}
	if left.Kind == CheckOutcomeUnimplemented {
		conditionFlavor604 = langruntime.CheckedI32(2)
	}
	if right.Kind == CheckOutcomeUnknown {
		if conditionFlavor604 < 1 {
			conditionFlavor604 = langruntime.CheckedI32(1)
		}
	}
	if right.Kind == CheckOutcomeUnimplemented {
		conditionFlavor604 = langruntime.CheckedI32(2)
	}
	if (left == (CheckOutcome{Kind: CheckOutcomeUnknown}) || left == (CheckOutcome{Kind: CheckOutcomeUnimplemented})) || (right == (CheckOutcome{Kind: CheckOutcomeUnknown}) || right == (CheckOutcome{Kind: CheckOutcomeUnimplemented})) {
		return CheckUnresolved(conditionFlavor604)
	}
	if left == (CheckOutcome{Kind: CheckOutcomeNull}) || right == (CheckOutcome{Kind: CheckOutcomeNull}) {
		return CheckOutcome{Kind: CheckOutcomeNull}
	}
	return CheckOutcome{Kind: CheckOutcomeFalse}
}

func CaseGuardStops(value CheckOutcome) bool {
	if value == (CheckOutcome{Kind: CheckOutcomeUnknown}) || value == (CheckOutcome{Kind: CheckOutcomeUnimplemented}) {
		return true
	}
	if value.Kind == CheckOutcomeError {
		return true
	}
	return false
}

func CaseGuardTakes(value CheckOutcome) bool {
	return value == (CheckOutcome{Kind: CheckOutcomeTrue})
}

package checkruntime

import langruntime "example.com/pgsid-fixture/generated/go/pgsid/checkrust/langruntime"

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

type EnumPayload struct {
	Ordinal  int
	LabelOid int64
}

type XmlKnowledge struct {
	Document BoolValue
	Content  BoolValue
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

type JsonPayload struct {
	Source string
	Kind   int
	Depth  int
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

type JsonbPayload struct {
	Characters []rune
	Nodes      []JsonbNode
	Root       int
}

type JsonbKnowledge struct {
	Maximum int64
	Kind    int
	Length  int
	Shape   JsonbPayload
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

type TimetzPayload struct {
	Time int64
	Zone int
}

type IntervalPayload struct {
	Months int
	Days   int
	Time   int64
}

type PointPayload struct {
	X         int64
	Y         int64
	WireKnown bool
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

type PolygonPayload struct {
	Points []PointPayload
	Bounds BoxValue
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

type SnapshotXid struct {
	Bits int64
}

type SnapshotPayload struct {
	Xmin int64
	Xmax int64
	Xip  []SnapshotXid
}

type TsvectorPosition struct {
	Position int
	Weight   int
}

type TsvectorLexeme struct {
	Text      string
	Positions []TsvectorPosition
}

type TsvectorPayload struct {
	Lexemes     []TsvectorLexeme
	NativeBytes int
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

type TsqueryPayload struct {
	Nodes       []TsqueryNode
	Root        int
	NativeBytes int
}

func BoolUnresolved(flavor int) BoolValue {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return BoolValue{Kind: BoolValueUnknown}
	}
	return BoolValue{Kind: BoolValueUnimplemented}
}

func Int8Unresolved(flavor int) Int8Value {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return Int8Value{Kind: Int8ValueUnknown}
	}
	return Int8Value{Kind: Int8ValueUnimplemented}
}

func CheckUnresolved(flavor int) CheckOutcome {
	flavor = langruntime.CheckedI32(flavor)
	if flavor == 1 {
		return CheckOutcome{Kind: CheckOutcomeUnknown}
	}
	return CheckOutcome{Kind: CheckOutcomeUnimplemented}
}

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

type JsonpathPayload struct {
	Characters []rune
	Nodes      []JsonpathNode
	Root       int
	Lax        bool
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

type CompositePayload struct {
	TypeName string
	Fields   []ArrayElement
}

type RangeSupport struct {
	Comparison int
	Canonical  int
}

type RangeBoundField struct {
	TypeName            string
	Child               int
	ComparisonAvailable bool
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

type RangeBoundContext struct {
	Nodes []RangeBoundProfile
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

type RangeValueKind uint8

type RangeValue struct {
	Kind  RangeValueKind
	Error SqlError
	Value RangePayload
}

type MultirangePayload struct {
	TypeName    string
	RangeType   string
	ElementType string
	ElementKind int
	Support     RangeSupport
	Ranges      []RangeValue
}

type ArrayDimension struct {
	Lower  int
	Length int
}

type ArrayPayload struct {
	NullBitmap  BoolValue
	ElementType string
	ElementKind int
	Dimensions  []ArrayDimension
	Elements    []ArrayElement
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

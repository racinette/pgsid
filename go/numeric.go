package pgsid

import (
	"bytes"
	"database/sql/driver"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/big"

	"github.com/jackc/pgx/v5/pgtype"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
	pg_catalog "github.com/racinette/pgsid/go/pg_catalog"
)

// Numeric is a PostgreSQL numeric: exact, keeping its display scale, NaN and the infinities, with
// PostgreSQL's own arithmetic from the CHECK evaluator. It is made from text, read as numeric input
// reads it, from an integer or from a double. Its field is unexported, and two values are compared
// with Equal: == does not compile. The zero value is 0.
//
// A column's precision and scale are no part of a value: the server rounds what is written to a
// numeric(5,2) column, or refuses it.
type Numeric struct{ value checkruntime.NumericVar }

// ParseNumeric reads text as numeric input does, so it accepts what the server accepts, keeps the
// scale written, and refuses the rest with the server's error, a *SQLError.
func ParseNumeric(text string) (Numeric, error) {
	return numericResult(pg_catalog.ScalarNumericFromText(WrapText(text)))
}

// MustParseNumeric is ParseNumeric for text known to be a numeric; it panics on any other.
func MustParseNumeric(text string) Numeric {
	value, err := ParseNumeric(text)
	if err != nil {
		panic(err)
	}
	return value
}

// NumericFromInt64 is the integer, at scale 0.
func NumericFromInt64(value int64) Numeric {
	return numericPresent(pg_catalog.Numeric11bc(WrapInt8(value)))
}

// NumericFromBigInt is the integer, at scale 0. One of more than 131072 digits is refused with the
// server's error, a *SQLError, and nil is refused too.
func NumericFromBigInt(value *big.Int) (Numeric, error) {
	if value == nil {
		return Numeric{}, errors.New("pgsid: a nil *big.Int is no numeric")
	}
	return ParseNumeric(value.String())
}

// MustNumericFromBigInt is NumericFromBigInt for an integer known to fit; it panics on any other.
func MustNumericFromBigInt(value *big.Int) Numeric {
	result, err := NumericFromBigInt(value)
	if err != nil {
		panic(err)
	}
	return result
}

// NumericFromFloat8 is the server's cast from double precision, which keeps 15 significant digits:
// the double 0.1 + 0.2 becomes 0.3.
func NumericFromFloat8(value float64) Numeric {
	return numericPresent(pg_catalog.NumericEv2s(WrapFloat8(value)))
}

// String is the server's text, which shows the value's scale: 19.90.
func (n Numeric) String() string {
	value := n.payload()
	return checkruntime.NumericText(&value)
}

// Float64 is the server's cast to double precision: the nearest double, which keeps neither the
// scale nor the digits beyond a double's. A finite value too large or too small for one is refused.
func (n Numeric) Float64() (float64, error) {
	value := pg_catalog.Float8Bkfn(WrapNumeric(n))
	switch value.Kind {
	case checkruntime.Float8ValueValue:
		return UnwrapFloat8(value.Value), nil
	case checkruntime.Float8ValueUnspecifiedNan:
		return math.NaN(), nil
	case checkruntime.Float8ValueError:
		return 0, refusal(value.Error)
	}
	panic(numericUndecided)
}

// BigInt is the whole number the value is. It never rounds: a value with a fraction is refused, as
// are NaN and the infinities.
func (n Numeric) BigInt() (*big.Int, error) {
	whole, err := numericResult(pg_catalog.NumericExactInteger(n.payload()))
	if err != nil {
		return nil, err
	}
	value, ok := new(big.Int).SetString(whole.String(), 10)
	if !ok {
		panic("pgsid: a whole numeric has the text of an integer")
	}
	return value, nil
}

// Int64 is BigInt for a number a bigint holds, and refuses any other.
func (n Numeric) Int64() (int64, error) {
	whole, err := numericResult(pg_catalog.NumericExactInteger(n.payload()))
	if err != nil {
		return 0, err
	}
	value := pg_catalog.Int8Xy54(WrapNumeric(whole))
	switch value.Kind {
	case checkruntime.Int8ValueValue:
		return value.Value, nil
	case checkruntime.Int8ValueError:
		return 0, refusal(value.Error)
	}
	panic(numericUndecided)
}

// Scale is the number of digits after the decimal point its text shows; ok is false for NaN and the
// infinities.
func (n Numeric) Scale() (scale int32, ok bool) {
	value := pg_catalog.ScaleSvql(WrapNumeric(n))
	if value.Kind != checkruntime.Int4ValueValue {
		return 0, false
	}
	return int32(value.Value), true
}

// IsInteger reports whether the value is a finite whole number, whatever its scale: 1.00 is one.
func (n Numeric) IsInteger() bool {
	value := n.payload()
	return pg_catalog.NumericIsInteger(&value)
}

func (n Numeric) IsNaN() bool { return n.value.Sign == checkruntime.NumericSignNan }

func (n Numeric) IsInfinite() bool {
	return n.value.Sign == checkruntime.NumericSignPinf || n.value.Sign == checkruntime.NumericSignNinf
}

// Sign is -1, 0 or 1; ok is false for NaN.
func (n Numeric) Sign() (sign int, ok bool) {
	switch {
	case n.IsNaN():
		return 0, false
	case n.value.Sign == checkruntime.NumericSignPinf:
		return 1, true
	case n.value.Sign == checkruntime.NumericSignNinf:
		return -1, true
	case len(n.value.Digits) == 0:
		return 0, true
	}
	return n.value.Sign, true
}

// Equal reports whether the values are equal as PostgreSQL has it: scales do not count, and NaN
// equals itself.
func (n Numeric) Equal(other Numeric) bool {
	result := pg_catalog.NumericEqFw7r(WrapNumeric(n), WrapNumeric(other))
	if result.Kind != checkruntime.BoolValueValue {
		panic(numericUndecided)
	}
	return result.Value
}

// Compare orders values as PostgreSQL does, NaN equal to itself and after every other value: -1, 0
// or 1.
func (n Numeric) Compare(other Numeric) int {
	result := pg_catalog.NumericCmp6h4s(WrapNumeric(n), WrapNumeric(other))
	if result.Kind != checkruntime.Int4ValueValue {
		panic(numericUndecided)
	}
	switch {
	case result.Value < 0:
		return -1
	case result.Value > 0:
		return 1
	}
	return 0
}

// IsIdentical reports whether the other is the same value at the same scale, so that both have one
// text: 1.50 is not identical to 1.5.
func (n Numeric) IsIdentical(other Numeric) bool {
	return checkruntime.NumericValueIdentical(WrapNumeric(n), WrapNumeric(other))
}

// Key is a text two values share exactly when they are equal, for a map: the value's without the
// zeros that end its fraction.
func (n Numeric) Key() string {
	return numericPresent(pg_catalog.TrimScale3rbp(WrapNumeric(n))).String()
}

func (n Numeric) Add(other Numeric) (Numeric, error) {
	return numericResult(pg_catalog.NumericAddO3d7(WrapNumeric(n), WrapNumeric(other)))
}

func (n Numeric) Sub(other Numeric) (Numeric, error) {
	return numericResult(pg_catalog.NumericSubYs09(WrapNumeric(n), WrapNumeric(other)))
}

func (n Numeric) Mul(other Numeric) (Numeric, error) {
	return numericResult(pg_catalog.NumericMulBj4l(WrapNumeric(n), WrapNumeric(other)))
}

func (n Numeric) Div(other Numeric) (Numeric, error) {
	return numericResult(pg_catalog.NumericDivPnzm(WrapNumeric(n), WrapNumeric(other)))
}

// Mod is the remainder of the division, with the sign of this value.
func (n Numeric) Mod(other Numeric) (Numeric, error) {
	return numericResult(pg_catalog.NumericMod8ywz(WrapNumeric(n), WrapNumeric(other)))
}

// Round rounds half away from zero to scale digits after the decimal point, before it where scale
// is negative.
func (n Numeric) Round(scale int32) (Numeric, error) {
	return numericResult(pg_catalog.RoundOtcq(WrapNumeric(n), WrapInt4(scale)))
}

// Trunc truncates to scale digits after the decimal point, before it where scale is negative.
func (n Numeric) Trunc(scale int32) Numeric {
	return numericPresent(pg_catalog.TruncHay3(WrapNumeric(n), WrapInt4(scale)))
}

func (n Numeric) Neg() Numeric {
	return numericPresent(pg_catalog.NumericUminusWcmy(WrapNumeric(n)))
}

func (n Numeric) Abs() Numeric {
	return numericPresent(pg_catalog.NumericAbs6g5e(WrapNumeric(n)))
}

// The evaluator's payload. That of a Numeric nothing made has no sign, where a zero's is 1.
func (n Numeric) payload() checkruntime.NumericVar {
	if n.value.Sign == 0 {
		n.value.Sign = 1
	}
	return n.value
}

const numericUndecided = "pgsid: the evaluator left a numeric operation undecided"

func numericResult(value checkruntime.NumericValue) (Numeric, error) {
	switch value.Kind {
	case checkruntime.NumericValueValue:
		return Numeric{value.Value}, nil
	case checkruntime.NumericValueError:
		return Numeric{}, refusal(value.Error)
	}
	panic(numericUndecided)
}

// The value of an operation the server refuses for no numeric.
func numericPresent(value checkruntime.NumericValue) Numeric {
	result, err := numericResult(value)
	if err != nil {
		panic(err)
	}
	return result
}

// MarshalJSON writes the exact text as a JSON string; a JSON number would round it.
func (n Numeric) MarshalJSON() ([]byte, error) { return json.Marshal(n.String()) }

// UnmarshalJSON reads a JSON string or number as ParseNumeric reads text.
func (n *Numeric) UnmarshalJSON(data []byte) error {
	text := string(data)
	if bytes.HasPrefix(data, []byte{'"'}) {
		if err := json.Unmarshal(data, &text); err != nil {
			return err
		}
	}
	return n.UnmarshalText([]byte(text))
}

func (n Numeric) MarshalText() ([]byte, error) { return []byte(n.String()), nil }

func (n *Numeric) UnmarshalText(data []byte) error {
	value, err := ParseNumeric(string(data))
	if err != nil {
		return err
	}
	*n = value
	return nil
}

// TextValue is what pgx sends where a parameter goes as text, as each does in the simple protocol.
func (n Numeric) TextValue() (pgtype.Text, error) {
	return pgtype.Text{String: n.String(), Valid: true}, nil
}

// Value gives the text to database/sql, and to pgx on a connection without this package's codec.
func (n Numeric) Value() (driver.Value, error) { return n.String(), nil }

// Scan reads the text database/sql gives, and pgx on a connection without this package's codec.
func (n *Numeric) Scan(from any) error {
	switch from := from.(type) {
	case nil:
		return numericNull()
	case string:
		return n.scanText(from)
	case []byte:
		return n.scanText(string(from))
	case int64:
		*n = NumericFromInt64(from)
		return nil
	}
	return fmt.Errorf("cannot scan %T into pgsid.Numeric", from)
}

func numericNull() error { return errors.New("cannot scan NULL into pgsid.Numeric") }

// The text the server writes a numeric as.
func (n *Numeric) scanText(text string) error {
	value := checkruntime.MakeNumericValue(text)
	if value.Kind != checkruntime.NumericValueValue {
		return errors.New("pgsid: the server sent an invalid numeric")
	}
	n.value = value.Value
	return nil
}

func (n Numeric) numericSource() Numeric   { return n }
func (n *Numeric) numericTarget() *Numeric { return n }

// numericCodec reads and writes a Numeric, or a struct that embeds one, as the server's own form of
// it. Every other Go type is the codec's it stands in for.
type numericCodec struct{ pgtype.Codec }

func (c numericCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	if _, ok := target.(interface{ numericTarget() *Numeric }); ok {
		switch format {
		case pgtype.BinaryFormatCode:
			return numericBinaryPlan{}
		case pgtype.TextFormatCode:
			return numericTextPlan{}
		}
	}
	return c.Codec.PlanScan(m, oid, format, target)
}

func (c numericCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	if _, ok := value.(interface{ numericSource() Numeric }); ok {
		switch format {
		case pgtype.BinaryFormatCode:
			return numericBinaryPlan{}
		case pgtype.TextFormatCode:
			return numericTextPlan{}
		}
	}
	return c.Codec.PlanEncode(m, oid, format, value)
}

type numericTextPlan struct{}

func (numericTextPlan) Scan(from []byte, target any) error {
	if from == nil {
		return numericNull()
	}
	return target.(interface{ numericTarget() *Numeric }).numericTarget().scanText(string(from))
}

func (numericTextPlan) Encode(value any, to []byte) ([]byte, error) {
	return append(to, value.(interface{ numericSource() Numeric }).numericSource().String()...), nil
}

// The binary form: how many base-10000 digits follow, the weight of the first, a sign word and the
// display scale, each of two bytes, then the digits, of two bytes each.
type numericBinaryPlan struct{}

func (numericBinaryPlan) Scan(from []byte, target any) error {
	if from == nil {
		return numericNull()
	}
	word := func(index int) int { return int(binary.BigEndian.Uint16(from[2*index:])) }
	if len(from) < 8 || len(from) != 8+2*word(0) {
		return fmt.Errorf("pgsid: the server sent an invalid numeric of %d bytes", len(from))
	}
	digits := make([]int, word(0))
	for index := range digits {
		digits[index] = word(4 + index)
	}
	value, err := numericResult(pg_catalog.NumericFromWire(int(int16(word(1))), word(2), word(3), digits))
	if err != nil {
		return err
	}
	*target.(interface{ numericTarget() *Numeric }).numericTarget() = value
	return nil
}

func (numericBinaryPlan) Encode(value any, to []byte) ([]byte, error) {
	number := value.(interface{ numericSource() Numeric }).numericSource().payload()
	// The evaluator keeps the digits, the weight and the scale of a value in the ranges of these
	// words.
	to = binary.BigEndian.AppendUint16(to, uint16(len(number.Digits)))
	to = binary.BigEndian.AppendUint16(to, uint16(int16(number.Weight)))
	to = binary.BigEndian.AppendUint16(to, uint16(pg_catalog.NumericWireSign(&number)))
	to = binary.BigEndian.AppendUint16(to, uint16(pg_catalog.NumericWireDscale(&number)))
	for _, digit := range number.Digits {
		to = binary.BigEndian.AppendUint16(to, uint16(digit))
	}
	return to, nil
}

// RegisterCodecs has a type map read and write this package's values as the server's own form of
// them. A map without its codecs exchanges a Numeric as text. It changes how no other Go type is
// read or written, and registering again changes nothing.
func RegisterCodecs(m *pgtype.Map) {
	known, ok := m.TypeForOID(pgtype.NumericOID)
	if !ok {
		return
	}
	if _, ok := known.Codec.(numericCodec); ok {
		return
	}
	m.RegisterType(&pgtype.Type{Name: known.Name, OID: known.OID, Codec: numericCodec{known.Codec}})
}

package pgsid_test

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"math/big"
	"runtime"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
	checkruntime "github.com/racinette/pgsid/go/checkruntime"
)

const numericOverflow = "22003 value overflows numeric format"

func shownNumeric[T interface{ String() string }](value T, err error) string {
	if err != nil {
		return refusedNumeric(err)
	}
	return "ok " + value.String()
}

func refusedNumeric(err error) string {
	var refused *pgsid.SQLError
	if !errors.As(err, &refused) {
		return "not a SQLError: " + err.Error()
	}
	return refused.SQLState() + " " + refused.Message()
}

func check[T comparable](t *testing.T, what string, got, want T) {
	t.Helper()
	if got != want {
		t.Errorf("%s: got %v, want %v", what, got, want)
	}
}

// Each answer is PostgreSQL 18.1's for the same text read as numeric.
func TestNumericTextIsReadAsTheServerReadsIt(t *testing.T) {
	for _, item := range [][2]string{
		{"19.90", "19.90"}, {"-0.00", "0.00"}, {" 1e3 ", "1000"}, {"0x1F", "31"}, {"1_000", "1000"},
		{".5", "0.5"}, {"nan", "NaN"}, {"-infinity", "-Infinity"},
	} {
		check(t, item[0], shownNumeric(pgsid.ParseNumeric(item[0])), "ok "+item[1])
		check(t, item[0], pgsid.MustParseNumeric(item[0]).String(), item[1])
	}
	for _, text := range []string{"", "1 000", "1e", "0x", "x"} {
		check(t, text, shownNumeric(pgsid.ParseNumeric(text)), `22P02 invalid input syntax for type numeric: "`+text+`"`)
	}
	check(t, "largest", pgsid.MustParseNumeric("1e131071").String(), "1"+strings.Repeat("0", 131071))
	check(t, "too large", shownNumeric(pgsid.ParseNumeric("1e131072")), numericOverflow)
	fraction := "0." + strings.Repeat("0", 16382) + "1"
	check(t, "longest fraction", pgsid.MustParseNumeric(fraction).String(), fraction)
	check(t, "longer fraction", shownNumeric(pgsid.ParseNumeric(fraction+"1")), numericOverflow)
	zeros := strings.Repeat("0", 1_100_000)
	check(t, "long text", pgsid.MustParseNumeric(zeros+"7").String(), "7")
	check(t, "long number", shownNumeric(pgsid.ParseNumeric("1"+zeros)), numericOverflow)
	check(t, "a NUL", shownNumeric(pgsid.ParseNumeric("1\x00")), `22021 invalid byte sequence for encoding "UTF8": 0x00`)
	mustPanic(t, func() { pgsid.MustParseNumeric("x") })
}

func mustPanic(t *testing.T, call func()) {
	t.Helper()
	defer func() {
		if recover() == nil {
			t.Error("did not panic")
		}
	}()
	call()
}

func mustBeUnanswered(t *testing.T, function string, call func()) {
	t.Helper()
	defer func() {
		if failure, ok := recover().(pgsid.UnansweredError); !ok || failure.Function != function {
			t.Errorf("%s is answered", function)
		}
	}()
	call()
}

func TestNumericFromIntegersAndDoubles(t *testing.T) {
	for _, value := range []int64{math.MinInt64, -1, 0, 5, 10_000, math.MaxInt64} {
		made := pgsid.NumericFromInt64(value)
		check(t, "text", made.String(), big.NewInt(value).String())
		back, err := made.Int64()
		check(t, "int64", back, value)
		check(t, "error", err, nil)
		scale, ok := made.Scale()
		check(t, "scale", scale, 0)
		check(t, "scale", ok, true)
	}
	power := func(exponent int64) *big.Int { return new(big.Int).Exp(big.NewInt(10), big.NewInt(exponent), nil) }
	check(t, "largest", pgsid.MustNumericFromBigInt(power(131071)).String(), power(131071).String())
	check(t, "too large", shownNumeric(pgsid.NumericFromBigInt(power(131072))), numericOverflow)
	mustPanic(t, func() { pgsid.MustNumericFromBigInt(power(131072)) })
	if _, err := pgsid.NumericFromBigInt(nil); err == nil {
		t.Error("nil was taken as an integer")
	}
	tenth := 0.1
	for _, item := range []struct {
		value float64
		text  string
	}{
		{tenth + 0.2, "0.3"}, {123456789012345678, "123456789012346000"}, {math.NaN(), "NaN"},
		{math.Inf(1), "Infinity"}, {math.Inf(-1), "-Infinity"},
	} {
		check(t, "float8", pgsid.NumericFromFloat8(item.value).String(), item.text)
	}
}

func TestNumericZeroValueIsZero(t *testing.T) {
	var zero pgsid.Numeric
	check(t, "text", zero.String(), "0")
	sign, ok := zero.Sign()
	check(t, "sign", sign, 0)
	check(t, "sign", ok, true)
	check(t, "whole", zero.IsInteger(), true)
	check(t, "equal", zero.Equal(pgsid.MustParseNumeric("0.00")), true)
	check(t, "identical", zero.IsIdentical(pgsid.NumericFromInt64(0)), true)
	check(t, "key", zero.Key(), "0")
	check(t, "sum", shownNumeric(zero.Add(pgsid.MustParseNumeric("1.5"))), "ok 1.5")
	check(t, "wire", numericWire(t, numericMap(), zero), "0000000000000000")
	check(t, "valid", checkruntime.NumericVarValid(&[]checkruntime.NumericValue{pgsid.WrapNumeric(zero)}[0].Value), true)
}

func TestNumericAccessorsReadTheValue(t *testing.T) {
	double, err := pgsid.MustParseNumeric("1.5").Float64()
	check(t, "double", double, 1.5)
	check(t, "error", err, nil)
	double, err = pgsid.MustParseNumeric("NaN").Float64()
	check(t, "NaN", math.IsNaN(double) && err == nil, true)
	double, err = pgsid.MustParseNumeric("-Infinity").Float64()
	check(t, "infinity", math.IsInf(double, -1) && err == nil, true)
	for _, text := range []string{"1e400", "1e-400"} {
		value := pgsid.MustParseNumeric(text)
		_, err := value.Float64()
		check(t, text, refusedNumeric(err), `22003 "`+value.String()+`" is out of range for type double precision`)
	}
	check(t, "whole", shownNumeric(pgsid.MustParseNumeric("5.00").BigInt()), "ok 5")
	check(t, "largest", shownNumeric(pgsid.MustParseNumeric("1e131071").BigInt()), "ok 1"+strings.Repeat("0", 131071))
	for text, refusal := range map[string]string{
		"2.5":      "22023 cannot convert a value with a fraction to bigint",
		"NaN":      "0A000 cannot convert NaN to bigint",
		"Infinity": "0A000 cannot convert infinity to bigint",
	} {
		check(t, text, shownNumeric(pgsid.MustParseNumeric(text).BigInt()), refusal)
		_, err := pgsid.MustParseNumeric(text).Int64()
		check(t, text, refusedNumeric(err), refusal)
	}
	_, err = pgsid.MustParseNumeric("9223372036854775808").Int64()
	check(t, "out of range", refusedNumeric(err), "22003 bigint out of range")
	for _, item := range []struct {
		text     string
		scale    int32
		finite   bool
		whole    bool
		sign     int
		signed   bool
		infinite bool
	}{
		{"1.00", 2, true, true, 1, true, false},
		{"1.50", 2, true, false, 1, true, false},
		{"-0.5", 1, true, false, -1, true, false},
		{"0.00", 2, true, true, 0, true, false},
		{"NaN", 0, false, false, 0, false, false},
		{"Infinity", 0, false, false, 1, true, true},
		{"-Infinity", 0, false, false, -1, true, true},
	} {
		value := pgsid.MustParseNumeric(item.text)
		scale, finite := value.Scale()
		sign, signed := value.Sign()
		check(t, item.text, scale, item.scale)
		check(t, item.text, finite, item.finite)
		check(t, item.text, value.IsInteger(), item.whole)
		check(t, item.text, sign, item.sign)
		check(t, item.text, signed, item.signed)
		check(t, item.text, value.IsInfinite(), item.infinite)
		check(t, item.text, value.IsNaN(), item.text == "NaN")
	}
}

func TestNumericEqualityOrderIdentityAndKeyAreTheServers(t *testing.T) {
	number := pgsid.MustParseNumeric
	long, short := number("1.50"), number("1.5")
	check(t, "equal", long.Equal(short), true)
	check(t, "compare", long.Compare(short), 0)
	check(t, "identical", long.IsIdentical(short), false)
	check(t, "identical", long.IsIdentical(number("1.50")), true)
	check(t, "NaN", number("NaN").Equal(number("NaN")) && number("NaN").IsIdentical(number("NaN")), true)
	check(t, "NaN last", number("NaN").Compare(number("Infinity")), 1)
	check(t, "first", number("-Infinity").Compare(number("-1e131071")), -1)
	for text, key := range map[string]string{
		"1.5": "1.5", "1.50": "1.5", "100.000": "100", "0.00": "0", "-0.0010": "-0.001", "1e3": "1000",
		"NaN": "NaN", "Infinity": "Infinity", "-Infinity": "-Infinity",
	} {
		check(t, text, number(text).Key(), key)
	}
}

func TestNumericArithmeticIsTheServersAndLeavesItsOperands(t *testing.T) {
	number := pgsid.MustParseNumeric
	a, b := number("1.10"), number("-7")
	check(t, "mul", shownNumeric(a.Mul(a)), "ok 1.2100")
	check(t, "add", shownNumeric(a.Add(number("1.1"))), "ok 2.20")
	check(t, "sub", shownNumeric(a.Sub(number("1.1"))), "ok 0.00")
	check(t, "div", shownNumeric(number("1").Div(number("3"))), "ok 0.33333333333333333333")
	check(t, "div 0", shownNumeric(number("1").Div(pgsid.Numeric{})), "22012 division by zero")
	check(t, "overflow", shownNumeric(number("1e131071").Mul(number("1e10"))), numericOverflow)
	check(t, "mod", shownNumeric(b.Mod(number("3"))), "ok -1")
	check(t, "round", shownNumeric(number("2.5").Round(0)), "ok 3")
	check(t, "round", shownNumeric(number("-2.5").Round(0)), "ok -3")
	check(t, "round", shownNumeric(number("1234.5678").Round(-2)), "ok 1200")
	nines := number(strings.Repeat("9", 131072))
	check(t, "round", shownNumeric(nines.Round(-131071)), numericOverflow)
	check(t, "trunc", nines.Trunc(-131071).String(), "9"+strings.Repeat("0", 131071))
	price := number("1234.5678")
	check(t, "trunc", price.Trunc(2).String(), "1234.56")
	check(t, "round", shownNumeric(price.Round(2)), "ok 1234.57")
	check(t, "operand", price.String(), "1234.5678")
	check(t, "infinity", shownNumeric(number("Infinity").Sub(number("Infinity"))), "ok NaN")
	check(t, "neg", number("NaN").Neg().String(), "NaN")
	check(t, "abs", number("-Infinity").Abs().String(), "Infinity")
	check(t, "abs", number("-0.00").Abs().String(), "0.00")
	check(t, "operands", a.String()+" "+b.String(), "1.10 -7")
}

func TestNumericJSON(t *testing.T) {
	written, err := json.Marshal(pgsid.MustParseNumeric("19.90"))
	check(t, "error", err, nil)
	check(t, "json", string(written), `"19.90"`)
	for text, value := range map[string]string{`"19.90"`: "19.90", `5`: "5", `1e3`: "1000", `"NaN"`: "NaN", `"\u0031"`: "1"} {
		var read pgsid.Numeric
		if err := json.Unmarshal([]byte(text), &read); err != nil {
			t.Error(err)
		}
		check(t, text, read.String(), value)
	}
	var read pgsid.Numeric
	check(t, "refused", refusedNumeric(json.Unmarshal([]byte(`"x"`), &read)), `22P02 invalid input syntax for type numeric: "x"`)
}

func numericMap() *pgtype.Map {
	m := pgtype.NewMap()
	pgsid.RegisterCodecs(m)
	pgsid.RegisterCodecs(m)
	return m
}

func numericWire(t *testing.T, m *pgtype.Map, value any) string {
	t.Helper()
	bytes, err := m.Encode(pgtype.NumericOID, pgtype.BinaryFormatCode, value, []byte{})
	if err != nil {
		t.Error(err)
	}
	return hex.EncodeToString(bytes)
}

// PostgreSQL 18.1's numeric_send of each value.
var numericSent = map[string]string{
	"0": "0000000000000000", "0.00": "0000000000000002", "1.50": "000200000000000200011388",
	"-10000.5": "0003000140000001000100001388", "NaN": "00000000c0000000",
	"Infinity": "00000000d0000020", "-Infinity": "00000000f0000020",
}

func TestNumericWireHoldsWhatTheServerSends(t *testing.T) {
	m := numericMap()
	for text, wire := range numericSent {
		value := pgsid.MustParseNumeric(text)
		check(t, text, numericWire(t, m, value), wire)
		check(t, text, numericWire(t, m, &value), wire)
		bytes, _ := hex.DecodeString(wire)
		var read pgsid.Numeric
		if err := m.Scan(pgtype.NumericOID, pgtype.BinaryFormatCode, bytes, &read); err != nil {
			t.Error(err)
		}
		check(t, text, read.IsIdentical(value), true)
		check(t, text, read.String(), text)
	}
	for _, value := range []pgsid.Numeric{
		pgsid.MustParseNumeric("1e131071"),
		pgsid.MustParseNumeric("-0." + strings.Repeat("0", 16382) + "9"),
		pgsid.MustParseNumeric(strings.Repeat("9", 131072) + "." + strings.Repeat("9", 16383)),
	} {
		for _, format := range []int16{pgtype.BinaryFormatCode, pgtype.TextFormatCode} {
			sent, err := m.Encode(pgtype.NumericOID, format, value, nil)
			check(t, "error", err, nil)
			var read pgsid.Numeric
			check(t, "error", m.Scan(pgtype.NumericOID, format, sent, &read), nil)
			check(t, "text", read.String() == value.String(), true)
		}
	}
}

func TestNumericMalformedWireIsRefused(t *testing.T) {
	m := numericMap()
	for wire, message := range map[string]string{
		"0001000012340000":     "pgsid: the server sent an invalid numeric of 8 bytes",
		"000000000000":         "pgsid: the server sent an invalid numeric of 6 bytes",
		"000000000000000000":   "pgsid: the server sent an invalid numeric of 9 bytes",
		"0000000012340000":     `invalid sign in external "numeric" value`,
		"0000000000004000":     `invalid scale in external "numeric" value`,
		"00010000000000002710": `invalid digit in external "numeric" value`,
	} {
		bytes, _ := hex.DecodeString(wire)
		read := pgsid.NumericFromInt64(7)
		err := m.Scan(pgtype.NumericOID, pgtype.BinaryFormatCode, bytes, &read)
		if err == nil || !strings.Contains(err.Error(), message) {
			t.Errorf("%s: %v", wire, err)
		}
		check(t, "target", read.String(), "7")
	}
	var read pgsid.Numeric
	for _, format := range []int16{pgtype.BinaryFormatCode, pgtype.TextFormatCode} {
		if err := m.Scan(pgtype.NumericOID, format, nil, &read); err == nil {
			t.Error("NULL was read as a numeric")
		}
	}
	if err := m.Scan(pgtype.NumericOID, pgtype.TextFormatCode, []byte("12x.5"), &read); err == nil {
		t.Error("malformed text was read")
	}
}

type embeddingNumeric struct{ pgsid.Numeric }

// The codec this one stands in for is not asked for a Numeric, so no value goes through pgx's own
// numeric.
func TestNumericCodecDoesNotGoThroughAnotherForm(t *testing.T) {
	m := numericMap()
	exploding := pgtype.Type{Name: "numeric", OID: pgtype.NumericOID, Codec: explodingCodec{}}
	m.RegisterType(&exploding)
	pgsid.RegisterCodecs(m)
	bytes, _ := hex.DecodeString(numericSent["1.50"])
	var plain pgsid.Numeric
	var embedded embeddingNumeric
	for _, target := range []any{&plain, &embedded} {
		check(t, "error", m.Scan(pgtype.NumericOID, pgtype.BinaryFormatCode, bytes, target), nil)
	}
	check(t, "plain", plain.String(), "1.50")
	check(t, "embedded", embedded.String(), "1.50")
	check(t, "plain", numericWire(t, m, plain), numericSent["1.50"])
	check(t, "embedded", numericWire(t, m, embedded), numericSent["1.50"])
}

// The text of 1e131071 has 131072 characters and its wire form ten bytes, so a step that built or
// read the text would allocate many times what these may.
func TestNumericDecodingWrappingAndEncodingBuildNoText(t *testing.T) {
	m := numericMap()
	largest := pgsid.MustParseNumeric("1e131071")
	sent, err := m.Encode(pgtype.NumericOID, pgtype.BinaryFormatCode, largest, nil)
	check(t, "error", err, nil)
	check(t, "wire", hex.EncodeToString(sent), "00017fff00000000"+"03e8")
	var read pgsid.Numeric
	steps := map[string]func(){
		"decode": func() { _ = m.Scan(pgtype.NumericOID, pgtype.BinaryFormatCode, sent, &read) },
		"encode": func() { _, _ = m.Encode(pgtype.NumericOID, pgtype.BinaryFormatCode, read, nil) },
		"wrap":   func() { read = pgsid.UnwrapNumeric(pgsid.WrapNumeric(read).Value) },
		"read":   func() { _, _ = read.Sign(); _, _ = read.Scale(); _ = read.IsInteger(); _ = read.IsNaN() },
		"order":  func() { _ = read.Compare(largest); _ = read.Equal(largest) },
	}
	for _, name := range []string{"decode", "encode", "wrap", "read", "order"} {
		steps[name]()
		if bytes := allocatedBytes(steps[name]); bytes > 8192 {
			t.Errorf("%s allocated %d bytes", name, bytes)
		}
	}
	if bytes := allocatedBytes(func() { _ = read.String() }); bytes < 131072 {
		t.Errorf("a text of 131072 characters allocated %d bytes", bytes)
	}
}

func allocatedBytes(step func()) uint64 {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	step()
	runtime.ReadMemStats(&after)
	return after.TotalAlloc - before.TotalAlloc
}

type explodingCodec struct{ pgtype.NumericCodec }

func (explodingCodec) PlanScan(*pgtype.Map, uint32, int16, any) pgtype.ScanPlan {
	panic("read through another codec")
}
func (explodingCodec) PlanEncode(*pgtype.Map, uint32, int16, any) pgtype.EncodePlan {
	panic("sent through another codec")
}

// Arrays, ranges and multiranges of numerics, on a map with the codec and on one without it.
func TestNumericInsideContainers(t *testing.T) {
	number := pgsid.MustParseNumeric
	for name, m := range map[string]*pgtype.Map{"codec": numericMap(), "none": pgtype.NewMap()} {
		for _, format := range []int16{pgtype.BinaryFormatCode, pgtype.TextFormatCode} {
			trip := func(oid uint32, value, target any) {
				t.Helper()
				sent, err := m.Encode(oid, format, value, nil)
				if err != nil {
					t.Errorf("%s: %v", name, err)
					return
				}
				if err := m.Scan(oid, format, sent, target); err != nil {
					t.Errorf("%s: %v", name, err)
				}
			}
			var scalar pgsid.Numeric
			for text := range numericSent {
				trip(pgtype.NumericOID, number(text), &scalar)
				check(t, name, scalar.String(), text)
			}
			value := number("-1.50")
			var list []*pgsid.Numeric
			trip(pgtype.NumericArrayOID, []*pgsid.Numeric{&value, nil}, &list)
			check(t, name, len(list) == 2 && list[1] == nil && list[0].String() == "-1.50", true)
			var span pgtype.Range[pgsid.Numeric]
			trip(pgtype.NumrangeOID, pgtype.Range[pgsid.Numeric]{Lower: value, Upper: number("NaN"), LowerType: pgtype.Inclusive, UpperType: pgtype.Exclusive, Valid: true}, &span)
			check(t, name, span.Lower.String()+span.Upper.String(), "-1.50NaN")
			var spans pgtype.Multirange[pgtype.Range[pgsid.Numeric]]
			trip(pgtype.NummultirangeOID, pgtype.Multirange[pgtype.Range[pgsid.Numeric]]{span}, &spans)
			check(t, name, len(spans) == 1 && spans[0].Lower.String() == "-1.50", true)
		}
	}
}

// Another Go type is read and written as before the codec was registered.
func TestNumericCodecLeavesOtherTypes(t *testing.T) {
	m := numericMap()
	bytes, _ := hex.DecodeString(numericSent["1.50"])
	var double float64
	check(t, "error", m.Scan(pgtype.NumericOID, pgtype.BinaryFormatCode, bytes, &double), nil)
	check(t, "double", double, 1.5)
	check(t, "sent", numericWire(t, m, pgtype.Numeric{Int: big.NewInt(150), Exp: -2, Valid: true}), numericSent["1.50"])
}

func TestNumericWrapHoldsThePayload(t *testing.T) {
	value := pgsid.MustParseNumeric("-10000.50")
	wrapped := pgsid.WrapNumeric(value)
	check(t, "kind", wrapped.Kind, checkruntime.NumericValueValue)
	check(t, "digits", len(wrapped.Value.Digits) == 3 && wrapped.Value.Digits[2] == 5000, true)
	check(t, "scale", wrapped.Value.Dscale, 2)
	check(t, "unwrap", pgsid.UnwrapNumeric(wrapped.Value).IsIdentical(value), true)
}

package pgsid_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
	pgsid "github.com/racinette/pgsid/go"
)

// Domains as generated code declares them: an email, one over it, a varchar(3) whose constraints the server
// fails to plan, an array of varchar(3), and one of the enum.
type (
	email_held       = pgsid.Domain[email, string]
	email            struct{ email_held }
	workEmail_held   = pgsid.Domain[workEmail, email]
	workEmail        struct{ workEmail_held }
	planned_held     = pgsid.Domain[planned, string]
	planned          struct{ planned_held }
	codes_held       = pgsid.Domain[codes, pgsid.Array1[string]]
	codes            struct{ codes_held }
	good_held        = pgsid.Domain[good, mood]
	good             struct{ good_held }
	price_held       = pgsid.Domain[price, pgsid.Numeric]
	price            struct{ price_held }
	blob_held        = pgsid.Domain[blob, []byte]
	blob             struct{ blob_held }
	page_held        = pgsid.Domain[page, pgsid.JSONB[any]]
	page             struct{ page_held }
	anything_held    = pgsid.Domain[anything, any]
	anything         struct{ anything_held }
	filled_held      = pgsid.Domain[filled, labelled]
	filled           struct{ filled_held }
	settledName_held = pgsid.Domain[settledName, string]
	settledName      struct{ settledName_held }
)

// checkedBy is the constraints of a domain of which each value refuses those its function does.
func checkedBy[D any](owner string, checks ...func(D) bool) func(pgsid.Settings, pgsid.CheckValue[D]) ([]pgsid.CheckEvaluation, error) {
	return func(_ pgsid.Settings, value pgsid.CheckValue[D]) (evaluations []pgsid.CheckEvaluation, _ error) {
		for index, check := range checks {
			given, present := value.Value()
			evaluations = append(evaluations, pgsid.NewCheckEvaluation(owner, fmt.Sprintf("c%d", index), pgsid.Null[bool]{V: present && check(given), Valid: present}))
		}
		return evaluations, nil
	}
}
func domainOf[D, V any](name string, beneath pgsid.FieldType[V], checks ...func(D) bool) pgsid.DomainType {
	parts := pgsid.DomainParts[D, V]{Schema: "public", Name: name, Message: name, Quoted: `"` + name + `"`, Beneath: beneath}
	if len(checks) > 0 {
		parts.Constraints, parts.Null = checkedBy("public."+name, checks...), pgsid.DomainChecksNull
	}
	return pgsid.DomainTypeOf(parts)
}
func isEmail(text string) bool { return strings.Contains(text, "@") }

func (email) Domain_type() pgsid.DomainType {
	return domainOf("email", pgsid.FieldOf[string]("email").Text("text", pgsid.CollationC()), func(value email) bool { return isEmail(value.Base()) })
}
func (workEmail) Domain_type() pgsid.DomainType {
	return domainOf("work_email", pgsid.FieldOf[string]("work_email").Text("text", pgsid.CollationC()),
		func(value workEmail) bool { return isEmail(value.Base().Base()) },
		func(value workEmail) bool { return strings.HasSuffix(value.Base().Base(), ".corp") })
}
func (codes) Domain_type() pgsid.DomainType {
	return domainOf("codes", pgsid.FieldOf[pgsid.Array1[string]]("codes").Text("varchar", pgsid.CollationC()).Modified(7),
		func(value codes) bool { return value.Base().DimensionCount() < 2 })
}
func (planned) Domain_type() pgsid.DomainType {
	return pgsid.DomainTypeOf(pgsid.DomainParts[planned, string]{
		Schema: "public", Name: "planned", Message: "planned", Quoted: `"planned"`,
		Beneath: pgsid.FieldOf[string]("planned").Text("varchar", pgsid.CollationDefault()).Modified(7),
		Null:    pgsid.DomainChecksNull, Planned: true,
		Constraints: func(settings pgsid.Settings, value pgsid.CheckValue[planned]) ([]pgsid.CheckEvaluation, error) {
			if settings.ClientEncoding.Valid {
				return []pgsid.CheckEvaluation{pgsid.NewFailedCheckEvaluation("public.planned", "planned_check", pgsid.NewSQLError("22012", "division by zero"))}, nil
			}
			return []pgsid.CheckEvaluation{pgsid.NewFailedCheckEvaluation("public.planned", "planned_check", pgsid.NewUnsupported("it is not decided here"))}, nil
		},
	})
}
func (good) Domain_type() pgsid.DomainType {
	return domainOf("good", pgsid.FieldOf[mood]("good"), func(value good) bool { return value.Base() == happy })
}
func (price) Domain_type() pgsid.DomainType {
	return domainOf[price]("price", pgsid.FieldOf[pgsid.Numeric]("price").Modified((5<<16|2)+4))
}
func (blob) Domain_type() pgsid.DomainType {
	return domainOf[blob]("blob", pgsid.FieldOf[[]byte]("blob"))
}
func (page) Domain_type() pgsid.DomainType {
	return domainOf[page]("page", pgsid.FieldOf[pgsid.JSONB[any]]("page"))
}
func (anything) Domain_type() pgsid.DomainType {
	return domainOf[anything]("anything", pgsid.FieldOf[any]("anything"))
}
func (filled) Domain_type() pgsid.DomainType {
	return domainOf("filled", pgsid.FieldOf[labelled]("filled"), func(value filled) bool {
		return pgsid.CompositeField[string](value.Base().labelled_held, 0).Valid
	})
}
func (settledName) Domain_type() pgsid.DomainType {
	return domainOf[settledName]("settled_name", pgsid.FieldOf[string]("settled_name").Text("name", pgsid.CollationC()))
}

func made[D, V any](t *testing.T, value V) D {
	t.Helper()
	return answered[D](t)(pgsid.NewDomain[D](arraySettings(), value))
}
func refusedDomain[D, V any](t *testing.T, value V, message string) {
	t.Helper()
	refused, err := pgsid.NewDomain[D](arraySettings(), value)
	expect(t, fmt.Sprint(err), message)
	expect(t, reflect.ValueOf(refused).IsZero(), true)
	var sql *pgsid.SQLError
	expect(t, errors.As(err, &sql), true)
}

func TestDomains(t *testing.T) {
	first := made[email](t, "a@b")
	expect(t, []string{first.Base(), first.String(), fmt.Sprint(first), email{}.String()}, []string{"a@b", "a@b", "a@b", ""})
	expect(t, []bool{first == made[email](t, "a@b"), first == made[email](t, "b@b"), first == email{}}, []bool{true, false, false})
	expect(t, map[email]int{first: 1}[made[email](t, "a@b")], 1)
	refusedDomain[email](t, "nope", `value for domain email violates check constraint "c0" (SQLSTATE 23514)`)
	refusedDomain[workEmail](t, "nope", `value for domain work_email violates check constraint "c0" (SQLSTATE 23514)`)
	refusedDomain[workEmail](t, "a@b", `value for domain work_email violates check constraint "c1" (SQLSTATE 23514)`)
	work := made[workEmail](t, "a@b.corp")
	expect(t, work.Base(), made[email](t, "a@b.corp"))
	expect(t, made[price](t, pgsid.MustParseNumeric("1.005")).String(), "1.01")
	refusedDomain[price](t, pgsid.MustParseNumeric("1000"), "numeric field overflow (SQLSTATE 22003)")
	refusedDomain[good](t, sad, `value for domain good violates check constraint "c0" (SQLSTATE 23514)`)
	// A name is cut to the bytes the server keeps.
	expect(t, len(made[settledName](t, strings.Repeat("é", 40)).Base()), 62)
	refusedDomain[codes](t, textsC("abcd"), "value too long for type character varying(3) (SQLSTATE 22001)")
	expect(t, made[codes](t, textsC("abc  ", nil)).String(), "{abc,NULL}")
	// Nothing done to the bytes given, or to those a domain gives, changes it.
	bytes := []byte("ab")
	held := made[blob](t, bytes)
	bytes[0], held.Base()[1] = 'x', 'x'
	expect(t, string(held.Base()), "ab")
}

func TestDomainsWhoseConstraintsAreNotDecided(t *testing.T) {
	// Text of ASCII alone is alike in every encoding.
	expect(t, panicOf(t, func() { _, _ = pgsid.NewDomain[planned](pgsid.Settings{}, "abc") }), `pgsid: the check "planned_check" of public.planned is unanswered: it is not decided here`)
	expect(t, panicOf(t, func() { _, _ = pgsid.NewDomain[planned](pgsid.Settings{}, "é") }), "pgsid: varchar is unanswered: The server's encoding is not known. (waits on serverEncoding)")
	refusedDomain[planned](t, "abcd", "value too long for type character varying(3) (SQLSTATE 22001)")
	// The server plans the constraints before it reads the value.
	settings := arraySettings()
	settings.ClientEncoding = given(pgsid.ClientEncodingUTF8)
	for _, value := range []string{"abc", "abcd"} {
		_, err := pgsid.NewDomain[planned](settings, value)
		expect(t, fmt.Sprint(err), "division by zero (SQLSTATE 22012)")
	}
	_, err := pgsid.ParseArray1[planned](settings, "{abcd}")
	expect(t, fmt.Sprint(err), "division by zero (SQLSTATE 22012)")
}

const zeroEmail = "pgsid: the zero value of public.email is no value of it"

func TestDomainsInContainers(t *testing.T) {
	first, second := made[email](t, "a@b"), made[email](t, "b@b")
	array := pgsid.MustNewArray1WithSettings(arraySettings(), nulls[email](first, nil))
	expect(t, array.String(), "{a@b,NULL}")
	expect(t, array.At(1).V, first)
	other := pgsid.MustNewArray1WithSettings(arraySettings(), nulls[email](second))
	expect(t, answered[int](t)(array.Compare(other)), -1)
	_, err := pgsid.NewArray1WithSettings(arraySettings(), nulls[email](first, email{}))
	expect(t, fmt.Sprint(err), zeroEmail)
	_, err = pgsid.NewArray1WithSettings(arraySettings(), nulls[workEmail](workEmail{}))
	expect(t, fmt.Sprint(err), "pgsid: the zero value of public.work_email is no value of it")
	_, err = pgsid.NewArray1(nulls[codes](codes{}))
	expect(t, fmt.Sprint(err), "pgsid: the zero value of public.codes is no value of it")
	// An element is read as a value of the domain, under its type modifier and its constraints.
	_, err = pgsid.ParseArray1[email](arraySettings(), "{a@b,nope}")
	expect(t, fmt.Sprint(err), `value for domain email violates check constraint "c0" (SQLSTATE 23514)`)
	_, err = pgsid.ParseArray1[codes](arraySettings(), `{"{abcd}"}`)
	expect(t, fmt.Sprint(err), "value too long for type character varying(3) (SQLSTATE 22001)")
	expect(t, pgsid.MustParseArray1[price](arraySettings(), "{1.005}").String(), "{1.01}")
	expect(t, pgsid.MustParseArray1[workEmail](arraySettings(), "{a@b.corp}").At(1).V, made[workEmail](t, "a@b.corp"))
	expect(t, pgsid.MustParseArray1[filled](arraySettings(), `{"(a,)"}`).String(), `{"(a,)"}`)
}

// domainMap reads and writes the domains, whose own types it does not know.
func domainMap() *pgtype.Map {
	m := arrayMap(arraySettings())
	m.TryWrapScanPlanFuncs = append([]pgtype.TryWrapScanPlanFunc{scanNull}, m.TryWrapScanPlanFuncs...)
	return m
}

func exchanged[D any](t *testing.T, m *pgtype.Map, oid uint32, value D, same func(left, right D) bool) {
	t.Helper()
	for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
		sent, err := m.Encode(oid, format, value, nil)
		if err != nil {
			t.Fatal(err)
		}
		pointed, err := m.Encode(oid, format, &value, nil)
		expect(t, err, nil)
		expect(t, string(pointed), string(sent))
		var read D
		var pointer *D
		var null pgsid.Null[D]
		expect(t, m.Scan(oid, format, sent, &read), nil)
		expect(t, m.Scan(oid, format, sent, &pointer), nil)
		expect(t, m.Scan(oid, format, sent, &null), nil)
		if !same(read, value) || !same(*pointer, value) || !null.Valid || !same(null.V, value) {
			t.Fatal(read, pointer, null, value)
		}
		expect(t, m.Scan(oid, format, nil, &pointer), nil)
		expect(t, m.Scan(oid, format, nil, &null), nil)
		expect(t, []bool{pointer == nil, null.Valid}, []bool{true, false})
		if err := m.Scan(oid, format, nil, &read); err == nil || !strings.Contains(err.Error(), "cannot scan NULL into public.") {
			t.Fatal(err)
		}
		var zero D
		if _, err := m.Encode(oid, format, zero, nil); err == nil || !strings.Contains(err.Error(), "is no value of it") {
			t.Fatal(err)
		}
	}
}
func plainly[D comparable](left, right D) bool { return left == right }
func sameText[D fmt.Stringer](left, right D) bool {
	return left.String() == right.String()
}

func TestDomainsOfAConnection(t *testing.T) {
	m := domainMap()
	enum := &pgtype.Type{Name: "mood", OID: 90020, Codec: pgtype.TextCodec{}}
	m.RegisterType(enum)
	exchanged(t, m, pgtype.TextOID, made[email](t, "a@b"), plainly)
	exchanged(t, m, pgtype.TextOID, made[workEmail](t, "a@b.corp"), plainly)
	exchanged(t, m, pgtype.NumericOID, made[price](t, pgsid.MustParseNumeric("1.5")), sameText)
	exchanged(t, m, pgtype.ByteaOID, made[blob](t, []byte("ab")), sameText)
	exchanged(t, m, pgtype.JSONBOID, made[page](t, pgsid.MustParseJSONB[any](arraySettings(), `{"a": 1}`)), sameText)
	exchanged(t, m, enum.OID, made[good](t, happy), plainly)
	exchanged(t, m, pgtype.VarcharArrayOID, made[codes](t, textsC("abc")), sameText)
	m.RegisterType(&pgtype.Type{Name: "_email", OID: 90031, Codec: pgsid.ArrayCodec(m, &pgtype.Type{Name: "email", OID: 90030, Codec: pgtype.TextCodec{}}, pgtype.TextOID, ",")})
	array := pgsid.MustNewArray1WithSettings(arraySettings(), nulls[email](made[email](t, "a@b"), nil))
	for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
		sent := answered[[]byte](t)(m.Encode(90031, format, array, nil))
		var read pgsid.Array1[email]
		expect(t, m.Scan(90031, format, sent, &read), nil)
		expect(t, read.List(), array.List())
	}
	// Values of one domain over any type are sent each as its own.
	for _, value := range []any{"a", []byte("a"), int32(1)} {
		sent := answered[[]byte](t)(m.Encode(90099, pgtype.TextFormatCode, made[anything](t, value), nil))
		expect(t, string(sent), string(answered[[]byte](t)(m.Encode(90099, pgtype.TextFormatCode, value, nil))))
	}
	_, err := m.Encode(90099, pgtype.TextFormatCode, made[anything](t, any(nil)), nil)
	if err == nil || !strings.Contains(err.Error(), "a value of public.anything cannot be nil") {
		t.Fatal(err)
	}
	if _, err := m.Encode(pgtype.ByteaOID, pgtype.BinaryFormatCode, made[blob](t, []byte(nil)), nil); err == nil || !strings.Contains(err.Error(), "a value of public.blob cannot be nil") {
		t.Fatal(err)
	}
}

func TestDomainsOfATypeMapWithoutCodecs(t *testing.T) {
	m := pgtype.NewMap()
	for oid, value := range map[uint32]any{
		pgtype.TextOID: made[workEmail](t, "a@b.corp"), pgtype.NumericOID: made[price](t, pgsid.MustParseNumeric("1.5")),
		pgtype.VarcharOID: made[good](t, happy), pgtype.ByteaOID: made[blob](t, []byte("ab")),
	} {
		for _, format := range []int16{pgtype.TextFormatCode, pgtype.BinaryFormatCode} {
			if _, err := m.Encode(oid, format, value, nil); err != nil {
				t.Fatal(err)
			}
		}
	}
	_, err := email{}.Value()
	expect(t, fmt.Sprint(err), zeroEmail)
}

func TestCollationsOfArraysInDomains(t *testing.T) {
	m := domainMap()
	sent := answered[[]byte](t)(m.Encode(pgtype.VarcharArrayOID, pgtype.BinaryFormatCode, textsC("abc"), nil))
	var element codes
	expect(t, m.Scan(pgtype.VarcharArrayOID, 1, sent, &element), nil)
	expect(t, answered[int](t)(element.Base().Compare(element.Base())), 0)
	// A column's own collation comes before that of its domain, and one that is not known is not taken for it.
	for _, column := range []struct {
		collation pgsid.Collation
		reason    string
	}{{pgsid.Collation{}, "The collation of an array the server sent is not known."}, {pgsid.MustNewCollation(pgsid.CollationParts{Name: "loose"}), "is not deterministic"}} {
		var read pgsid.Null[codes]
		expect(t, m.Scan(pgtype.VarcharArrayOID, 1, sent, pgsid.ArrayTarget(&read, pgsid.ArrayColumn{Query: "Q", Column: "c", Collation: column.collation})), nil)
		expect(t, read.V.String(), "{abc}")
		if message := panicOf(t, func() { _, _ = read.V.Base().Compare(read.V.Base()) }); !strings.Contains(message, column.reason) {
			t.Fatal(message)
		}
	}
	var none codes
	if err := m.Scan(pgtype.VarcharArrayOID, 1, nil, pgsid.ArrayTarget(&none, pgsid.ArrayColumn{Query: "Q", Column: "c"})); err == nil {
		t.Fatal("a NULL was read")
	}
}

func TestDomainsInJSON(t *testing.T) {
	written, err := json.Marshal([]any{
		made[email](t, "a@b"), made[workEmail](t, "a@b.corp"), made[price](t, pgsid.MustParseNumeric("1.5")), made[good](t, happy), made[codes](t, textsC("abc")),
	})
	expect(t, err, nil)
	plain, err := json.Marshal([]any{"a@b", "a@b.corp", pgsid.MustParseNumeric("1.50"), happy, textsC("abc")})
	expect(t, err, nil)
	expect(t, string(written), string(plain))
	_, err = json.Marshal(struct{ E email }{})
	expect(t, strings.HasSuffix(fmt.Sprint(err), zeroEmail), true)
	text, err := pgsid.DomainText(made[workEmail](t, "a@b.corp"))
	expect(t, []any{string(text), err}, []any{"a@b.corp", nil})
	_, err = pgsid.DomainText(email{})
	expect(t, fmt.Sprint(err), zeroEmail)
	// Reading makes no value of a domain: a constructor does.
	var read email
	if err := json.Unmarshal([]byte(`"a@b"`), &read); err == nil {
		t.Fatal(read)
	}
}

func TestValuesBeneathDomains(t *testing.T) {
	label, enum := pgsid.EnumLabelOf(made[good](t, happy))
	expect(t, []any{label, enum}, []any{given("happy"), true})
	for _, item := range []struct {
		value        any
		held         any
		made, domain bool
	}{{made[workEmail](t, "a@b.corp"), "a@b.corp", true, true}, {workEmail{}, "", false, true}, {"a", "a", true, false}} {
		held, made, domain := pgsid.DomainHeld(item.value)
		expect(t, []any{held, made, domain}, []any{item.held, item.made, item.domain})
	}
}

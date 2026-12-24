package pgsid

import (
	"cmp"
	"database/sql/driver"
	"encoding/binary"
	"errors"
	"fmt"
	"strconv"
	"sync/atomic"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// Money is a PostgreSQL money amount: a count of the currency's smallest unit, in an unexported
// field. == compares the counts, as the server's = does. The zero value is an amount of nothing.
type Money struct{ units int64 }

// NewMoney is the amount of a count of the currency's smallest unit, such as cents. For a decimal
// amount, cast one to money in the query: $1::numeric::money.
func NewMoney(units int64) Money { return Money{units} }

// Units is the count of the currency's smallest unit.
func (m Money) Units() int64 { return m.units }

// String is the count's digits. The server's text depends on the session's monetary locale: this is
// not that text, and is never sent.
func (m Money) String() string { return strconv.FormatInt(m.units, 10) }

// Key is a string two amounts share exactly when they are equal: the count's digits.
func (m Money) Key() string { return m.String() }

// Equal is whether the counts are the same.
func (m Money) Equal(other Money) bool { return m == other }

// Compare is -1, 0 or 1, by the order of the counts.
func (m Money) Compare(other Money) int { return cmp.Compare(m.units, other.units) }

func (m Money) MarshalText() ([]byte, error) { return []byte(m.String()), nil }

// UnmarshalText reads the count's digits.
func (m *Money) UnmarshalText(text []byte) error {
	units, err := strconv.ParseInt(string(text), 10, 64)
	if err != nil {
		return fmt.Errorf("pgsid: a Money is read from a count of units: %w", err)
	}
	*m = NewMoney(units)
	return nil
}

func (m Money) moneySource() Money   { return m }
func (m *Money) moneyTarget() *Money { return m }

type moneySource interface{ moneySource() Money }
type moneyTarget interface{ moneyTarget() *Money }

// WrapMoney is the evaluator's value of an amount.
func WrapMoney(value Money) checkruntime.MoneyValue { return checkruntime.MakeMoneyValue(value.units) }

// UnwrapMoney is the amount of the evaluator's payload.
func UnwrapMoney(units int64) Money { return NewMoney(units) }

func moneyLocaleError() error {
	return errors.New(`pgsid: the text of money depends on the setting moneyLocale, which is not known to be "C" with 2 fraction digits; the binary format needs no setting, and neither does an amount exchanged as numeric, as in amount::numeric`)
}

func moneyNullError() error { return errors.New("cannot scan NULL into pgsid.Money") }

// Value fails: pgx asks for it where no codec of this package is registered, and an amount alone
// does not know the session's monetary locale, which its text depends on.
func (m Money) Value() (driver.Value, error) { return nil, moneyLocaleError() }

// moneyCodec exchanges an amount as its count in binary, and as the text of the C locale where the
// settings of its type map's session say that is the session's. A Go string is exchanged as the
// server's text. The types that hold money keep a pointer to the codec, so the settings given to it
// later are theirs too.
type moneyCodec struct{ cLocale atomic.Bool }

// The OIDs of money and its array, which pgx has no names for.
const (
	moneyOID      = 790
	moneyArrayOID = 791
)

func registerMoney(m *pgtype.Map) {
	money, ok := m.TypeForOID(moneyOID)
	if !ok {
		money = &pgtype.Type{Name: "money", OID: moneyOID, Codec: &moneyCodec{}}
		m.RegisterType(money)
		m.RegisterDefaultPgType(Money{}, "money")
	}
	if _, ok := m.TypeForOID(moneyArrayOID); !ok {
		m.RegisterType(&pgtype.Type{Name: "_money", OID: moneyArrayOID, Codec: &pgtype.ArrayCodec{ElementType: money}})
	}
}

func (*moneyCodec) FormatSupported(format int16) bool {
	return format == pgtype.TextFormatCode || format == pgtype.BinaryFormatCode
}
func (*moneyCodec) PreferredFormat() int16 { return pgtype.BinaryFormatCode }

func (c *moneyCodec) PlanEncode(m *pgtype.Map, oid uint32, format int16, value any) pgtype.EncodePlan {
	_, amount := value.(moneySource)
	switch {
	case amount && format == pgtype.BinaryFormatCode:
		return moneyBinaryPlan{}
	case amount:
		return moneyTextPlan{c}
	case format == pgtype.TextFormatCode:
		return pgtype.TextCodec{}.PlanEncode(m, oid, format, value)
	}
	return nil
}

func (c *moneyCodec) PlanScan(m *pgtype.Map, oid uint32, format int16, target any) pgtype.ScanPlan {
	_, amount := target.(moneyTarget)
	switch {
	case amount && format == pgtype.BinaryFormatCode:
		return moneyBinaryPlan{}
	case amount:
		return moneyTextPlan{c}
	case format == pgtype.TextFormatCode:
		return pgtype.TextCodec{}.PlanScan(m, oid, format, target)
	}
	if _, text := target.(*string); text {
		return moneyStringPlan{c}
	}
	return nil
}

func (c *moneyCodec) DecodeDatabaseSQLValue(m *pgtype.Map, oid uint32, format int16, src []byte) (driver.Value, error) {
	if src == nil {
		return nil, nil
	}
	if format == pgtype.TextFormatCode {
		return string(src), nil
	}
	var value Money
	if err := (moneyBinaryPlan{}).Scan(src, &value); err != nil {
		return nil, err
	}
	return c.text(value)
}

func (c *moneyCodec) DecodeValue(m *pgtype.Map, oid uint32, format int16, src []byte) (any, error) {
	if src == nil {
		return nil, nil
	}
	var value Money
	if err := c.PlanScan(m, oid, format, &value).Scan(src, &value); err != nil {
		return nil, err
	}
	return value, nil
}

func (c *moneyCodec) text(value Money) (string, error) {
	text := pg_catalog.MoneyToTextContext(WrapMoney(value), c.cLocale.Load())
	if text.Kind != checkruntime.TextValueValue {
		return "", moneyLocaleError()
	}
	return text.Value, nil
}

type moneyBinaryPlan struct{}

func (moneyBinaryPlan) Encode(value any, to []byte) ([]byte, error) {
	return binary.BigEndian.AppendUint64(to, uint64(value.(moneySource).moneySource().units)), nil
}

func (moneyBinaryPlan) Scan(from []byte, target any) error {
	if from == nil {
		return moneyNullError()
	}
	if len(from) != 8 {
		return fmt.Errorf("pgsid: the server sent an invalid money of %d bytes", len(from))
	}
	*target.(moneyTarget).moneyTarget() = NewMoney(int64(binary.BigEndian.Uint64(from)))
	return nil
}

type moneyTextPlan struct{ codec *moneyCodec }

func (p moneyTextPlan) Encode(value any, to []byte) ([]byte, error) {
	text, err := p.codec.text(value.(moneySource).moneySource())
	return append(to, text...), err
}

func (p moneyTextPlan) Scan(from []byte, target any) error {
	if from == nil {
		return moneyNullError()
	}
	read := pg_catalog.MoneyFromTextContext(checkruntime.MakeTextValue(string(from)), p.codec.cLocale.Load())
	if !p.codec.cLocale.Load() || read.Kind != checkruntime.MoneyValueValue {
		return moneyLocaleError()
	}
	*target.(moneyTarget).moneyTarget() = NewMoney(read.Value)
	return nil
}

// moneyStringPlan reads the binary format into a string as the server's text.
type moneyStringPlan struct{ codec *moneyCodec }

func (p moneyStringPlan) Scan(from []byte, target any) error {
	var value Money
	if err := (moneyBinaryPlan{}).Scan(from, &value); err != nil {
		return err
	}
	text, err := p.codec.text(value)
	if err == nil {
		*target.(*string) = text
	}
	return err
}

// RegisterSettings gives the codecs of a type map the settings of its connection's session: the
// text of money depends on its locale, a text search, xml, json or jsonb value carries its server's
// encoding, and jsonb the default collation too. Connect does it for a pgx connection or transaction.
// The connections of a pool need it where they are made, or exchange money in binary alone and give
// those values without what they carry; generated queries give them that themselves.
func RegisterSettings(m *pgtype.Map, settings Settings) {
	registerMoney(m)
	RegisterCarriedSettings(m, settings)
	if known, ok := m.TypeForOID(moneyOID); ok {
		if codec, ok := known.Codec.(*moneyCodec); ok {
			codec.cLocale.Store(MoneyLocaleCArgument(settings))
		}
	}
}

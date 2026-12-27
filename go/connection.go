package pgsid

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

// DBTX is what a Connection sends its statements through: a pgx connection, pool or transaction.
type DBTX interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// SettingGap is a setting neither the application nor the server gives, and why.
type SettingGap struct{ Setting, Reason string }

// SettingContradiction is a setting the application gives another value than the server has.
type SettingContradiction struct{ Setting, Given, Server string }

// ConnectionSettingsError says why settings do not hold for a server: those given that contradict
// it, and, where the settings are strict, those that stay empty.
type ConnectionSettingsError struct {
	Contradictions []SettingContradiction
	Gaps           []SettingGap
}

func (e *ConnectionSettingsError) Error() string {
	problems := make([]string, 0, len(e.Contradictions)+len(e.Gaps))
	for _, item := range e.Contradictions {
		problems = append(problems, item.Setting+` is given as "`+item.Given+`" and the server has "`+item.Server+`"`)
	}
	for _, item := range e.Gaps {
		problems = append(problems, item.Setting+" is not known: "+item.Reason)
	}
	return "pgsid: the settings do not hold for the server: " + strings.Join(problems, "; ")
}

// Connection is what generated queries run through: a pgx connection, pool or transaction, with
// the settings of its server and session, which their checks read. Connect makes one.
type Connection struct {
	db       DBTX
	settings Settings
	gaps     []SettingGap
	version  Null[int]
}

// Connect asks the server for its settings, in one query, and gives the connection generated
// queries take. A setting given is compared with the server's, and holds where the server does
// not report it; one left out is filled in. One that contradicts the server fails, and so does
// one that stays empty where the settings are strict, each with a *ConnectionSettingsError;
// otherwise the connection's Gaps say which do and why. A given value the setting cannot have is a
// *SettingError. The codecs of a pgx connection or transaction are given the settings, which the
// text of money depends on; those of a pool's connections are not.
func Connect(ctx context.Context, db DBTX, given Settings) (*Connection, error) {
	row := make([]*string, len(connectionSettings()))
	targets := make([]any, len(row))
	for index := range row {
		targets[index] = &row[index]
	}
	if err := db.QueryRow(ctx, connectionQuery).Scan(targets...); err != nil {
		return nil, err
	}
	settings, gaps, err := knownSettings(row, given)
	if err != nil {
		return nil, err
	}
	registerConnection(db, settings)
	return &Connection{db: db, settings: settings, gaps: gaps, version: knownVersion(row)}, nil
}

// DB is the pgx connection, pool or transaction the statements are sent through.
func (c *Connection) DB() DBTX { return c.db }

// Settings are those the application gave and the server filled in; one that is a gap is not
// Valid.
func (c *Connection) Settings() Settings { return c.settings }

// Gaps are the settings that are absent, and why.
func (c *Connection) Gaps() []SettingGap { return slices.Clone(c.gaps) }

// ServerVersion is the server's version, as the number its server_version_num is, such as 180006;
// ok is false where the server does not report one. No version is refused.
func (c *Connection) ServerVersion() (version int, ok bool) { return c.version.V, c.version.Valid }

// DefaultCollation is the database's default collation, whose parts that are gaps are not Valid.
func (c *Connection) DefaultCollation() Collation {
	return CollationDefault().within(c.settings)
}

// With is the same settings over another connection whose session has them, such as a transaction
// or a connection of the same pool, whose codecs are given them. Nothing is sent.
func (c *Connection) With(db DBTX) *Connection {
	registerConnection(db, c.settings)
	return &Connection{db: db, settings: c.settings, gaps: c.gaps, version: c.version}
}

// registerConnection gives the settings to the codecs of a connection or a transaction; a pool has no
// type map of its own.
func registerConnection(db DBTX, settings Settings) {
	switch db := db.(type) {
	case interface{ TypeMap() *pgtype.Map }:
		RegisterSettings(db.TypeMap(), settings)
	case interface{ Conn() *pgx.Conn }:
		if conn := db.Conn(); conn != nil {
			RegisterSettings(conn.TypeMap(), settings)
		}
	}
}

type connectionSetting struct {
	name string
	// take fills the setting in from the server's text where it is empty, and is false where the
	// text is no value it can have.
	take func(settings *Settings, server string) bool
	// given is the text the server has where it has the setting, which is the server's own where that
	// says nothing of the setting; false where the setting is empty.
	given func(settings *Settings, server string) (text string, valid, ok bool)
}

func readSetting[T interface{ Valid() bool }](
	name string,
	of func(*Settings) *Null[T],
	read func(string) (T, error),
	text func(T) string,
) connectionSetting {
	return connectionSetting{
		name: name,
		take: func(settings *Settings, server string) bool {
			value, err := read(server)
			if err != nil {
				return false
			}
			*of(settings) = Null[T]{V: value, Valid: true}
			return true
		},
		given: func(settings *Settings, _ string) (string, bool, bool) {
			own := of(settings)
			if !own.Valid {
				return "", true, false
			}
			if !own.V.Valid() {
				return "", false, true
			}
			return text(own.V), true, true
		},
	}
}

func readInteger[T ~int32](make func(int32) (T, error)) func(string) (T, error) {
	return func(text string) (T, error) {
		value, err := strconv.ParseInt(text, 10, 32)
		if err != nil {
			return 0, err
		}
		return make(int32(value))
	}
}

func integerText[T ~int32](value T) string { return strconv.FormatInt(int64(value), 10) }

func readToggle[T ~bool](name string, of func(*Settings) *Null[T]) connectionSetting {
	return connectionSetting{
		name: name,
		take: func(settings *Settings, server string) bool {
			*of(settings) = Null[T]{V: server == "on", Valid: server == "on" || server == "off"}
			return of(settings).Valid
		},
		given: func(settings *Settings, _ string) (string, bool, bool) {
			own := of(settings)
			if own.V {
				return "on", true, own.Valid
			}
			return "off", true, own.Valid
		},
	}
}

func readDateStyle(text string) (DateStyle, error) {
	format, order, _ := strings.Cut(text, ", ")
	style := DateStyle{}
	var err error
	if style.Format, err = ParseDateStyleFormat(format); err != nil {
		return style, err
	}
	style.Order, err = ParseDateStyleOrder(order)
	return style, err
}

func identifierInputText(value IdentifierInput) string {
	toggle := map[bool]string{true: "on", false: "off"}
	return fmt.Sprintf("binaryPrefix %s, bareHexPrefix %s, longBits %d", toggle[value.BinaryPrefix], toggle[value.BareHexPrefix], value.LongBits)
}

func readIdentifierInput(text string) (IdentifierInput, error) {
	for _, bits := range []int32{64, 32} {
		for _, binary := range []bool{false, true} {
			for _, bareHex := range []bool{false, true} {
				value := IdentifierInput{BinaryPrefix: binary, BareHexPrefix: bareHex, LongBits: bits}
				if identifierInputText(value) == text {
					return value, nil
				}
			}
		}
	}
	return IdentifierInput{}, &SettingError{Setting: "IdentifierInput", Expected: "the reading of each form"}
}

// The server's answer is the name of the library, with its version where that is told, which one whose
// version is not held is without. It says nothing of a captured profile.
func readRegexProfile(text string) (RegexCharacterProfile, error) {
	profile, err := ParseRegexCharacterProfile(text)
	if err != nil {
		library, _, _ := strings.Cut(text, " ")
		return ParseRegexCharacterProfile(library)
	}
	return profile, err
}

func regexProfileText(value RegexCharacterProfile, server string) string {
	own, _, versioned := strings.Cut(value.library, " ")
	answered, _, told := strings.Cut(server, " ")
	if own == "" || own == answered && !(versioned && told) {
		return server
	}
	return value.library
}

func regexProfileSetting() connectionSetting {
	setting := readSetting("regexCharacterProfile", func(s *Settings) *Null[RegexCharacterProfile] { return &s.RegexCharacterProfile }, readRegexProfile, RegexCharacterProfile.Library)
	given := setting.given
	setting.given = func(settings *Settings, server string) (string, bool, bool) {
		_, valid, ok := given(settings, server)
		return regexProfileText(settings.RegexCharacterProfile.V, server), valid, ok
	}
	return setting
}

// An order that no setting before this one tells is one not implemented here.
func orderSetting() connectionSetting {
	setting := readSetting("defaultCollation", func(s *Settings) *Null[DefaultCollation] { return &s.DefaultCollation }, ParseDefaultCollation, DefaultCollation.String)
	take := setting.take
	setting.take = func(settings *Settings, server string) bool {
		taken := take(settings, server) && DefaultOrderCodepointArgument(*settings)
		if !taken {
			settings.DefaultCollation = Null[DefaultCollation]{}
		}
		return taken
	}
	return setting
}

// Each setting, in the order of the query's columns.
func connectionSettings() []connectionSetting {
	return []connectionSetting{
		readSetting("serverEncoding", func(s *Settings) *Null[ServerEncoding] { return &s.ServerEncoding }, ParseServerEncoding, ServerEncoding.String),
		readSetting("clientEncoding", func(s *Settings) *Null[ClientEncoding] { return &s.ClientEncoding }, ParseClientEncoding, ClientEncoding.String),
		readSetting("defaultCtype", func(s *Settings) *Null[DefaultCtype] { return &s.DefaultCtype }, ParseDefaultCtype, DefaultCtype.String),
		regexProfileSetting(),
		orderSetting(),
		readSetting("nativeByteOrder", func(s *Settings) *Null[NativeByteOrder] { return &s.NativeByteOrder }, ParseNativeByteOrder, NativeByteOrder.String),
		readSetting("maxIdentifierBytes", func(s *Settings) *Null[MaxIdentifierBytes] { return &s.MaxIdentifierBytes }, readInteger(NewMaxIdentifierBytes), integerText[MaxIdentifierBytes]),
		readSetting("trigonometry", func(s *Settings) *Null[Trigonometry] { return &s.Trigonometry }, ParseTrigonometry, Trigonometry.String),
		readSetting("mathLibrary", func(s *Settings) *Null[MathLibrary] { return &s.MathLibrary }, ParseMathLibrary, MathLibrary.String),
		readSetting("identifierInput", func(s *Settings) *Null[IdentifierInput] { return &s.IdentifierInput }, readIdentifierInput, identifierInputText),
		readToggle("arrayNulls", func(s *Settings) *Null[ArrayNulls] { return &s.ArrayNulls }),
		readToggle("quoteAllIdentifiers", func(s *Settings) *Null[QuoteAllIdentifiers] { return &s.QuoteAllIdentifiers }),
		readSetting("byteaOutput", func(s *Settings) *Null[ByteaOutput] { return &s.ByteaOutput }, ParseByteaOutput, ByteaOutput.String),
		readSetting("timeZoneAbbreviations", func(s *Settings) *Null[TimeZoneAbbreviations] { return &s.TimeZoneAbbreviations }, ParseTimeZoneAbbreviations, TimeZoneAbbreviations.String),
		readSetting("timeZone", func(s *Settings) *Null[TimeZone] { return &s.TimeZone }, NewTimeZone, func(value TimeZone) string { return string(value) }),
		readSetting("intervalStyle", func(s *Settings) *Null[IntervalStyle] { return &s.IntervalStyle }, ParseIntervalStyle, IntervalStyle.String),
		readSetting("dateStyle", func(s *Settings) *Null[DateStyle] { return &s.DateStyle }, readDateStyle, func(value DateStyle) string {
			return value.Format.String() + ", " + value.Order.String()
		}),
		readSetting("xmlOption", func(s *Settings) *Null[XMLOption] { return &s.XMLOption }, ParseXMLOption, XMLOption.String),
		readSetting("xmlBinary", func(s *Settings) *Null[XMLBinary] { return &s.XMLBinary }, ParseXMLBinary, XMLBinary.String),
		readSetting("timeLocale", func(s *Settings) *Null[TimeLocale] { return &s.TimeLocale }, ParseTimeLocale, TimeLocale.String),
		readSetting("moneyLocale", func(s *Settings) *Null[MoneyLocale] { return &s.MoneyLocale }, ParseMoneyLocale, MoneyLocale.String),
		readSetting("numericLocale", func(s *Settings) *Null[NumericLocale] { return &s.NumericLocale }, ParseNumericLocale, NumericLocale.String),
		readSetting("moneyFractionDigits", func(s *Settings) *Null[MoneyFractionDigits] { return &s.MoneyFractionDigits }, readInteger(NewMoneyFractionDigits), integerText[MoneyFractionDigits]),
		readSetting("extraFloatDigits", func(s *Settings) *Null[ExtraFloatDigits] { return &s.ExtraFloatDigits }, readInteger(NewExtraFloatDigits), integerText[ExtraFloatDigits]),
		readSetting("xpathRecursionLimit", func(s *Settings) *Null[XPathRecursionLimit] { return &s.XPathRecursionLimit }, readInteger(NewXPathRecursionLimit), integerText[XPathRecursionLimit]),
		// The server's answer has none.
		readSetting("xpathPowerOfTenBits", func(s *Settings) *Null[XPathPowerOfTenBits] { return &s.XPathPowerOfTenBits }, func(string) (XPathPowerOfTenBits, error) {
			return XPathPowerOfTenBits{}, &SettingError{Setting: "XPathPowerOfTenBits", Expected: "given"}
		}, func(XPathPowerOfTenBits) string { return "given" }),
		readSetting("serverVersion", func(s *Settings) *Null[ServerVersion] { return &s.ServerVersion }, readInteger(NewServerVersion), integerText[ServerVersion]),
	}
}

// The server's version, which the settings query's row has last.
func knownVersion(row []*string) Null[int] {
	text := row[len(connectionSettings())-1]
	if text == nil {
		return Null[int]{}
	}
	version, err := strconv.ParseUint(*text, 10, 31)
	if err != nil {
		return Null[int]{}
	}
	return Null[int]{V: int(version), Valid: true}
}

// asksNoLibrary is whether a character type is C, which asks the C library nothing, or a locale of the
// builtin provider, which does not either.
func asksNoLibrary(ctype Null[DefaultCtype]) bool {
	return ctype.Valid && (ctype.V == DefaultCtypeC || ctype.V.builtin())
}

// What the settings query's row and the settings given come to.
func knownSettings(row []*string, settings Settings) (Settings, []SettingGap, error) {
	var refused ConnectionSettingsError
	gaps := []SettingGap{}
	for index, setting := range connectionSettings() {
		server := row[index]
		answer := ""
		if server != nil {
			answer = *server
		}
		given, valid, ok := setting.given(&settings, answer)
		switch {
		case !valid:
			return Settings{}, nil, &SettingError{Setting: setting.name, Expected: "a value it can have where the settings hold it"}
		case ok:
			if server != nil && given != *server {
				refused.Contradictions = append(refused.Contradictions, SettingContradiction{setting.name, given, *server})
			}
		case server == nil && setting.name == "regexCharacterProfile" && asksNoLibrary(settings.DefaultCtype):
		case server == nil:
			gaps = append(gaps, SettingGap{setting.name, "the server does not report it"})
		case !setting.take(&settings, *server):
			gaps = append(gaps, SettingGap{setting.name, fmt.Sprintf(`the server has "%s", which pgsid does not implement`, *server)})
		}
	}
	if settings.Strict {
		refused.Gaps = gaps
	}
	if len(refused.Contradictions)+len(refused.Gaps) > 0 {
		return Settings{}, nil, &refused
	}
	return settings, gaps, nil
}

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	pgsid "github.com/racinette/pgsid/go"
)

func profile(value pgsid.RegexCharacterProfile) any {
	if library := value.Library(); library != "" {
		return library
	}
	return len(value.Ranges())
}

func text[T fmt.Stringer](value pgsid.Null[T]) any {
	if !value.Valid {
		return nil
	}
	return value.V.String()
}
func plain[T any](value pgsid.Null[T], valid any) any {
	if !value.Valid {
		return nil
	}
	return valid
}
func settings(s pgsid.Settings) map[string]any {
	return map[string]any{
		"serverEncoding":        text(s.ServerEncoding),
		"clientEncoding":        text(s.ClientEncoding),
		"defaultCollation":      text(s.DefaultCollation),
		"defaultCtype":          text(s.DefaultCtype),
		"regexCharacterProfile": plain(s.RegexCharacterProfile, profile(s.RegexCharacterProfile.V)),
		"nativeByteOrder":       text(s.NativeByteOrder),
		"maxIdentifierBytes":    plain(s.MaxIdentifierBytes, s.MaxIdentifierBytes.V),
		"trigonometry":          text(s.Trigonometry),
		"mathLibrary":           text(s.MathLibrary),
		"identifierInput":       plain(s.IdentifierInput, map[string]any{"binaryPrefix": s.IdentifierInput.V.BinaryPrefix, "bareHexPrefix": s.IdentifierInput.V.BareHexPrefix, "longBits": s.IdentifierInput.V.LongBits}),
		"arrayNulls":            plain(s.ArrayNulls, s.ArrayNulls.V),
		"quoteAllIdentifiers":   plain(s.QuoteAllIdentifiers, s.QuoteAllIdentifiers.V),
		"byteaOutput":           text(s.ByteaOutput),
		"timeZoneAbbreviations": text(s.TimeZoneAbbreviations),
		"timeZone":              plain(s.TimeZone, s.TimeZone.V),
		"intervalStyle":         text(s.IntervalStyle),
		"dateStyle":             plain(s.DateStyle, s.DateStyle.V.Format.String()+", "+s.DateStyle.V.Order.String()),
		"xmlOption":             text(s.XMLOption),
		"xmlBinary":             text(s.XMLBinary),
		"timeLocale":            text(s.TimeLocale),
		"moneyLocale":           text(s.MoneyLocale),
		"numericLocale":         text(s.NumericLocale),
		"moneyFractionDigits":   plain(s.MoneyFractionDigits, s.MoneyFractionDigits.V),
		"extraFloatDigits":      plain(s.ExtraFloatDigits, s.ExtraFloatDigits.V),
		"xpathRecursionLimit":   plain(s.XPathRecursionLimit, s.XPathRecursionLimit.V),
		"serverVersion":         plain(s.ServerVersion, s.ServerVersion.V),
		"xpathPowerOfTenBits":   plain(s.XPathPowerOfTenBits, len(s.XPathPowerOfTenBits.V.Words())),
	}
}
func gaps(items []pgsid.SettingGap) [][]string {
	out := [][]string{}
	for _, item := range items {
		out = append(out, []string{item.Setting, item.Reason})
	}
	return out
}
func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

func main() {
	ctx := context.Background()
	zone := pgsid.Null[pgsid.TimeZone]{V: pgsid.MustNewTimeZone("Pacific/Chatham"), Valid: true}
	given := []pgsid.Settings{
		{},
		{Strict: true},
		{TimeZone: zone},
		{TimeZone: zone, Strict: true},
		{
			MathLibrary:         pgsid.Null[pgsid.MathLibrary]{V: pgsid.MathLibraryMusl, Valid: true},
			XPathRecursionLimit: pgsid.Null[pgsid.XPathRecursionLimit]{V: 100, Valid: true},
			ArrayNulls:          pgsid.Null[pgsid.ArrayNulls]{V: true, Valid: true},
		},
		{IdentifierInput: pgsid.Null[pgsid.IdentifierInput]{V: pgsid.IdentifierInput{BinaryPrefix: true, BareHexPrefix: true, LongBits: 32}, Valid: true}},
	}
	reports := map[string]any{}
	for _, url := range strings.Fields(os.Getenv("PGSID_CONNECTION_URLS")) {
		pool := must(pgxpool.New(ctx, url))
		reported := []any{}
		// Connects through the pool, or in a transaction it then goes on with.
		report := func(db interface {
			pgsid.DBTX
			Begin(context.Context) (pgx.Tx, error)
		}, item pgsid.Settings) {
			connection, err := pgsid.Connect(ctx, db, item)
			var refused *pgsid.ConnectionSettingsError
			if errors.As(err, &refused) {
				contradictions := [][]string{}
				for _, item := range refused.Contradictions {
					contradictions = append(contradictions, []string{item.Setting, item.Given, item.Server})
				}
				reported = append(reported, map[string]any{"error": err.Error(), "contradictions": contradictions, "gaps": gaps(refused.Gaps)})
				return
			}
			if err != nil {
				panic(err)
			}
			tx := must(db.Begin(ctx))
			shared := connection.With(tx)
			collation := shared.DefaultCollation()
			_, ordered := collation.Order()
			version, versioned := shared.ServerVersion()
			reported = append(reported, map[string]any{
				"settings": settings(shared.Settings()), "gaps": gaps(shared.Gaps()),
				"collation": []any{collation.Name(), collation.IsDefault(), ordered},
				"version":   plain(pgsid.Null[int]{V: version, Valid: versioned}, version),
			})
			if err := tx.Rollback(ctx); err != nil {
				panic(err)
			}
		}
		for _, item := range given {
			report(pool, item)
		}
		tx := must(pool.Begin(ctx))
		report(tx, given[0])
		if err := tx.Commit(ctx); err != nil {
			panic(err)
		}
		pool.Close()
		reports[url] = reported
	}
	if err := json.NewEncoder(os.Stdout).Encode(reports); err != nil {
		panic(err)
	}
}

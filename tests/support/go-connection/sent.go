package pgsidtest

import (
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go"
)

// Sent is the value read of the text a server sends for a type. Reading evaluates no check of a domain, so that
// a value a domain's constructor refuses is there for a CHECK or the server to refuse.
func Sent[T any](oid uint32, text string) T {
	types := pgtype.NewMap()
	pgsid.RegisterCodecs(types)
	pgsid.RegisterSettings(types, pgsid.Settings{ServerEncoding: pgsid.Null[pgsid.ServerEncoding]{V: pgsid.ServerEncodingUTF8, Valid: true}})
	var value T
	if err := types.Scan(oid, pgtype.TextFormatCode, []byte(text), &value); err != nil {
		panic(err)
	}
	return value
}

// SentText is Sent for a domain over text.
func SentText[T any](text string) T { return Sent[T](pgtype.TextOID, text) }

// SentInteger is Sent for a domain over an integer.
func SentInteger[T any](value int64) T { return Sent[T](pgtype.Int8OID, fmt.Sprint(value)) }

// Violated is the constraint that a constructor's refusal names, or nothing where it names none.
func Violated(refused *pgsid.SQLError) string {
	_, constraint, _ := strings.Cut(refused.Message(), ` violates check constraint "`)
	return strings.TrimSuffix(constraint, `"`)
}

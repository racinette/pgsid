// Answers the cases on standard input, one string each: what the runtime's text values come to.
package main

import (
	"cmp"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"

	pgsid "github.com/racinette/pgsid/go"
	"github.com/racinette/pgsid/go/pg_catalog"
)

type testCase struct {
	Op, Encoding, Type, A, B string
}

func settings(encoding string) pgsid.Settings {
	return pgsid.Settings{
		ServerEncoding:     pgsid.Null[pgsid.ServerEncoding]{V: pgsid.MustParseServerEncoding(encoding), Valid: true},
		MaxIdentifierBytes: pgsid.Null[pgsid.MaxIdentifierBytes]{V: pgsid.MustNewMaxIdentifierBytes(63), Valid: true},
	}
}

func text(value string) string {
	bytes, err := hex.DecodeString(value)
	if err != nil {
		panic(err)
	}
	return string(bytes)
}

func argument[T pgsid.TextArgument](value T, err error) (pgsid.TextArgument, error) {
	return value, err
}

func made(item testCase) (pgsid.TextArgument, error) {
	known, value := settings(item.Encoding), text(item.A)
	switch item.Type {
	case "text":
		return argument(pgsid.NewText(known, value))
	case "varchar":
		return argument(pgsid.NewVarchar(known, value))
	case "bpchar":
		return argument(pgsid.NewBpchar(known, value))
	}
	return argument(pgsid.NewName(known, value))
}

func collated(settings pgsid.Settings, collation string) pgsid.TextArgument {
	switch collation {
	case "C":
		return pgsid.MustNewTextWithCollation(settings, "a", pgsid.CollationC())
	case "POSIX":
		return pgsid.MustNewTextWithCollation(settings, "a", pgsid.CollationPOSIX())
	}
	return pgsid.MustNewText(settings, "a")
}

func refused(err error) string {
	var refusal *pgsid.SQLError
	if !errors.As(err, &refusal) {
		panic(err)
	}
	return refusal.SQLState() + " " + refusal.Message()
}

func answer(item testCase) (answer string) {
	defer func() {
		switch failure := recover().(type) {
		case nil:
		case pgsid.UnansweredError:
			answer = "unanswered"
		case *pgsid.SQLError:
			answer = refused(failure)
		default:
			panic(failure)
		}
	}()
	known := settings(item.Encoding)
	switch item.Op {
	case "make":
		value, err := made(item)
		if err != nil {
			return refused(err)
		}
		return "ok " + hex.EncodeToString([]byte(value.String()))
	case "collation":
		derived, _ := pgsid.ArgumentCollation("string comparison", collated(known, item.A), collated(known, item.B))
		return derived.Name()
	}
	left := pgsid.WrapTextValue(pgsid.MustNewText(known, text(item.A)))
	right := pgsid.WrapTextValue(pgsid.MustNewText(known, text(item.B)))
	if item.Op == "textcat" {
		return hex.EncodeToString([]byte(pg_catalog.TextcatS76e(left, right).Value))
	}
	if item.Op == "bttextcmp" {
		return fmt.Sprint(cmp.Compare(pg_catalog.BttextcmpPuxw(left, right, true, false).Value, 0))
	}
	operation := pg_catalog.TexteqAet8
	if item.Op == "text_lt" {
		operation = pg_catalog.TextLtZinq
	}
	return fmt.Sprint(operation(left, right).Value)
}

func main() {
	var cases []testCase
	if err := json.NewDecoder(os.Stdin).Decode(&cases); err != nil {
		panic(err)
	}
	answers := make([]string, len(cases))
	for index, item := range cases {
		answers[index] = answer(item)
	}
	if err := json.NewEncoder(os.Stdout).Encode(answers); err != nil {
		panic(err)
	}
}

package pgsid

import (
	"strconv"
	"strings"

	checkruntime "github.com/racinette/pgsid/go/checkruntime"
)

// The server's encoding as the evaluator takes it.
func encodingArgument(encoding ServerEncoding) int {
	switch encoding {
	case ServerEncodingUTF8:
		return checkruntime.TextEncodingUtf8
	case ServerEncodingSQLASCII:
		return checkruntime.TextEncodingSqlAscii
	case ServerEncodingLATIN1:
		return checkruntime.TextEncodingLatin1
	}
	return checkruntime.TextEncodingUnknown
}

// convertText is what the server makes of a string as it converts it from UTF8 to its encoding,
// before any input function reads it. Every encoding keeps ASCII but for a NUL, so such a string
// is not read.
func convertText(value string, encoding ServerEncoding) checkruntime.TextConversion {
	for index := 0; index < len(value); index++ {
		if value[index] == 0 || value[index] >= 0x80 {
			return checkruntime.ConvertClientText([]byte(value), encodingArgument(encoding))
		}
	}
	return checkruntime.TextConversion{Kind: checkruntime.TextConversionConverted}
}

// TextRefusal is the error the server refuses a string with as it converts it from UTF8 to its
// encoding, nil where it takes it, and decided false where the settings lack the encoding and it
// turns on it. It is for generated code.
func TextRefusal(value string, settings Settings) (refused *SQLError, decided bool) {
	converted := convertText(value, knownSetting(settings.ServerEncoding))
	switch converted.Kind {
	case checkruntime.TextConversionRefused:
		return refusal(converted.Refused), true
	case checkruntime.TextConversionConverted:
		return nil, true
	}
	return nil, false
}

// refusal is the SQL error the evaluator refused a value with, as the server reports it.
func refusal(failure checkruntime.SqlError) *SQLError {
	code := strings.ToUpper(strconv.FormatInt(int64(failure.State), 36))
	return NewSQLError(strings.Repeat("0", 5-len(code))+code, checkruntime.SqlErrorMessage(failure).Message)
}

// beyondASCII is whether a text has a character an encoding may hold in bytes of its own.
func beyondASCII(value string) bool {
	return strings.IndexFunc(value, func(character rune) bool { return character >= 0x80 }) >= 0
}

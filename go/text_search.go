package pgsid

import (
	"fmt"
	"sync"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/racinette/pgsid/go/checkruntime"
	"github.com/racinette/pgsid/go/pg_catalog"
)

// TsWeight is the weight of a position in a Tsvector, or of a term of a Tsquery. TsWeightD is the one
// a position has where none is written. The zero value is none of them.
type TsWeight uint8

const (
	TsWeightA TsWeight = iota + 1
	TsWeightB
	TsWeightC
	TsWeightD
)

// String is the weight's letter.
func (w TsWeight) String() string { return settingText(uint8(w), []string{"A", "B", "C", "D"}) }

// textSearchType is what the evaluator does for one of the two types, whose payload P is.
type textSearchType[P any] struct {
	name string
	// input reads text as the type's input does, and output any text the type's output writes, which
	// the input refuses in part: the server holds a lexeme a byte too long for its input. received
	// reads the binary form. Each takes whether the server's encoding is UTF8.
	input, output func(checkruntime.TextValue, bool) textSearchRead[P]
	received      func(checkruntime.ByteaValue, bool) textSearchRead[P]
	// The text of a payload and of the binary form, and the binary form of a payload.
	text         func(P) checkruntime.TextValue
	receivedText func(checkruntime.ByteaValue) checkruntime.TextValue
	// The text of each that reads back as the same value, where the server's own may not.
	inputText         func(P) checkruntime.TextValue
	receivedInputText func(checkruntime.ByteaValue) checkruntime.TextValue
	sent              func(P) checkruntime.ByteaValue
}

// textSearchRead is what the evaluator made of a text or a binary form.
type textSearchRead[P any] struct {
	state   uint8
	payload P
	refused checkruntime.SqlError
}

// The bytes the server's empty vector and empty query take, which their payloads count.
const emptyTextSearchBytes = 8

const (
	textSearchMalformed uint8 = iota
	textSearchValue
	textSearchRefused
	textSearchUndecided
)

func readTsvector(value checkruntime.TsvectorValue) textSearchRead[checkruntime.TsvectorPayload] {
	switch value.Kind {
	case checkruntime.TsvectorValueValue:
		return textSearchRead[checkruntime.TsvectorPayload]{state: textSearchValue, payload: value.Value}
	case checkruntime.TsvectorValueError:
		return textSearchRead[checkruntime.TsvectorPayload]{state: textSearchRefused, refused: value.Error}
	case checkruntime.TsvectorValueUnknown:
		return textSearchRead[checkruntime.TsvectorPayload]{state: textSearchUndecided}
	}
	return textSearchRead[checkruntime.TsvectorPayload]{}
}

func readTsquery(value checkruntime.TsqueryValue) textSearchRead[checkruntime.TsqueryPayload] {
	switch value.Kind {
	case checkruntime.TsqueryValueValue:
		return textSearchRead[checkruntime.TsqueryPayload]{state: textSearchValue, payload: value.Value}
	case checkruntime.TsqueryValueError:
		return textSearchRead[checkruntime.TsqueryPayload]{state: textSearchRefused, refused: value.Error}
	case checkruntime.TsqueryValueUnknown:
		return textSearchRead[checkruntime.TsqueryPayload]{state: textSearchUndecided}
	}
	return textSearchRead[checkruntime.TsqueryPayload]{}
}

var tsvectorType = textSearchType[checkruntime.TsvectorPayload]{
	name: "tsvector",
	input: func(text checkruntime.TextValue, utf8 bool) textSearchRead[checkruntime.TsvectorPayload] {
		return readTsvector(pg_catalog.TsvectorFromTextContext(text, utf8))
	},
	output: func(text checkruntime.TextValue, utf8 bool) textSearchRead[checkruntime.TsvectorPayload] {
		return readTsvector(pg_catalog.TsvectorFromOutputText(text, utf8))
	},
	received: func(sent checkruntime.ByteaValue, utf8 bool) textSearchRead[checkruntime.TsvectorPayload] {
		return readTsvector(pg_catalog.TsvectorrecvC6pt(sent, true, utf8, true))
	},
	text: func(payload checkruntime.TsvectorPayload) checkruntime.TextValue {
		return pg_catalog.TsvectorToText(checkruntime.MakeTsvectorValue(payload))
	},
	receivedText: pg_catalog.TsvectorSentToText,
	sent: func(payload checkruntime.TsvectorPayload) checkruntime.ByteaValue {
		return pg_catalog.Tsvectorsend37x7(checkruntime.MakeTsvectorValue(payload), true)
	},
}

var tsqueryType = textSearchType[checkruntime.TsqueryPayload]{
	name: "tsquery",
	input: func(text checkruntime.TextValue, utf8 bool) textSearchRead[checkruntime.TsqueryPayload] {
		return readTsquery(pg_catalog.TsqueryFromTextContext(text, utf8))
	},
	output: func(text checkruntime.TextValue, utf8 bool) textSearchRead[checkruntime.TsqueryPayload] {
		return readTsquery(pg_catalog.TsqueryFromOutputText(text, utf8))
	},
	received: func(sent checkruntime.ByteaValue, utf8 bool) textSearchRead[checkruntime.TsqueryPayload] {
		return readTsquery(pg_catalog.TsqueryrecvRyrp(sent, true, utf8, true))
	},
	text: func(payload checkruntime.TsqueryPayload) checkruntime.TextValue {
		return pg_catalog.TsqueryToText(checkruntime.MakeTsqueryValue(payload))
	},
	receivedText: pg_catalog.TsquerySentToText,
	inputText: func(payload checkruntime.TsqueryPayload) checkruntime.TextValue {
		return pg_catalog.TsqueryToInputText(checkruntime.MakeTsqueryValue(payload))
	},
	receivedInputText: pg_catalog.TsquerySentToInputText,
	sent: func(payload checkruntime.TsqueryPayload) checkruntime.ByteaValue {
		return pg_catalog.Tsquerysend0660(checkruntime.MakeTsqueryValue(payload), true)
	},
}

// textSearchState is what the copies of a value share: the form the server sent, where it was read
// from one, and its payload, which the first operation that needs it reads.
type textSearchState[P any] struct {
	encoding ServerEncoding
	// The form the server sent and its format; nil of a value made here.
	raw    []byte
	format int16
	once   sync.Once
	read   textSearchRead[P]
	// The error the type's input raises for the text sent, where the server holds the value all the
	// same.
	refused *checkruntime.SqlError
}

func madeTextSearch[P any](encoding ServerEncoding, payload P) *textSearchState[P] {
	return &textSearchState[P]{encoding: encoding, read: textSearchRead[P]{state: textSearchValue, payload: payload}}
}

func receivedTextSearch[P any](encoding ServerEncoding, format int16, raw []byte) *textSearchState[P] {
	return &textSearchState[P]{encoding: encoding, raw: append([]byte{}, raw...), format: format}
}

// parseTextSearch is the state of a text the type's input takes, or the error it refuses it with. It
// panics where the server's encoding is not known or leaves the text undecided.
func parseTextSearch[P any](of *textSearchType[P], settings Settings, value string) (*textSearchState[P], error) {
	encoding, err := settledEncoding(of.name, settings, value)
	if err != nil {
		return nil, err
	}
	text := checkruntime.MakeTextValue(value)
	read := of.input(text, encoding == ServerEncodingUTF8)
	switch read.state {
	case textSearchValue:
		return madeTextSearch(encoding, read.payload), nil
	case textSearchRefused:
		return nil, refusal(read.refused)
	}
	if under := of.input(text, true).state; under == textSearchValue || under == textSearchRefused {
		panic(undecidedEncoding(of.name, encoding))
	}
	panic(UnansweredError{Function: of.name, Reason: "The server's C library decides how a position past 32 bits is read."})
}

// decide reads the payload once.
func (s *textSearchState[P]) decide(of *textSearchType[P]) *textSearchRead[P] {
	s.once.Do(func() {
		if s.raw == nil {
			return
		}
		utf8 := s.encoding == ServerEncodingUTF8
		if s.format == pgtype.BinaryFormatCode {
			s.read = of.received(checkruntime.ByteaValue{Kind: checkruntime.ByteaValueValue, Value: s.raw}, utf8)
		} else {
			text := WrapText(string(s.raw))
			s.read = of.input(text, utf8)
			if input := s.read; input.state != textSearchValue {
				s.read = of.output(text, utf8)
				if input.state == textSearchRefused {
					s.refused = &input.refused
				}
			}
		}
		if s.read.state == textSearchRefused {
			s.read.state = textSearchMalformed
		}
	})
	return &s.read
}

func (s *textSearchState[P]) payload(of *textSearchType[P]) *P {
	read := s.decide(of)
	switch read.state {
	case textSearchValue:
		return &read.payload
	case textSearchUndecided:
		panic(undecidedEncoding(of.name, s.encoding))
	}
	panic("pgsid: the server sent an invalid " + of.name)
}

// text is the server's text, which needs no payload where the server sent the value.
func (s *textSearchState[P]) text(of *textSearchType[P]) string {
	return s.written(of, of.text, of.receivedText)
}

func (s *textSearchState[P]) written(of *textSearchType[P], made func(P) checkruntime.TextValue, received func(checkruntime.ByteaValue) checkruntime.TextValue) string {
	if s.raw != nil && s.format == pgtype.TextFormatCode {
		return string(s.raw)
	}
	var text checkruntime.TextValue
	if s.raw != nil {
		text = received(checkruntime.ByteaValue{Kind: checkruntime.ByteaValueValue, Value: s.raw})
	} else {
		text = made(s.read.payload)
	}
	if text.Kind != checkruntime.TextValueValue {
		panic("pgsid: the server sent an invalid " + of.name)
	}
	return text.Value
}

// append writes the value in a format: as it was sent where it was sent in that one.
func (s *textSearchState[P]) append(of *textSearchType[P], format int16, to []byte) ([]byte, error) {
	if s.raw != nil && s.format == format {
		return append(to, s.raw...), nil
	}
	if format == pgtype.TextFormatCode {
		if of.inputText == nil {
			return append(to, s.text(of)...), nil
		}
		return append(to, s.written(of, of.inputText, of.receivedInputText)...), nil
	}
	read := textSearchRead[P]{state: textSearchValue, payload: s.read.payload}
	if s.raw != nil {
		// The client's encoding is UTF8, so the text's binary form is one whatever the server's is.
		read = of.output(WrapText(string(s.raw)), true)
	}
	if read.state == textSearchValue {
		if sent := of.sent(read.payload); sent.Kind == checkruntime.ByteaValueValue {
			return append(to, sent.Value...), nil
		}
	}
	return nil, fmt.Errorf("pgsid: the %s has no binary form", of.name)
}

// input is the value as the server reads it from a parameter in the format its codec prefers, for the
// checks: the state is that of a refusal where the type's input refuses its text.
func (s *textSearchState[P]) input(of *textSearchType[P], text bool) textSearchRead[P] {
	read := *s.decide(of)
	if read.state == textSearchMalformed {
		s.payload(of)
	}
	if text && s.refused != nil {
		return textSearchRead[P]{state: textSearchRefused, refused: *s.refused}
	}
	return read
}

// The OIDs of tsquery and its array, which pgx has no names for.
const (
	tsqueryOID      = 3615
	tsqueryArrayOID = 3645
)

func registerTextSearch(m *pgtype.Map) {
	wrapCodec(m, pgtype.TSVectorOID, [][2]uint32{{pgtype.TSVectorArrayOID, pgtype.TSVectorOID}}, func(codec pgtype.Codec) pgtype.Codec {
		return &encodedCodec{Codec: codec}
	})
	tsquery, ok := m.TypeForOID(tsqueryOID)
	if !ok {
		tsquery = &pgtype.Type{
			Name:  "tsquery",
			OID:   tsqueryOID,
			Codec: &encodedCodec{Codec: &pgtype.TextFormatOnlyCodec{Codec: pgtype.TextCodec{}}},
		}
		m.RegisterType(tsquery)
	}
	if _, ok := m.TypeForOID(tsqueryArrayOID); !ok {
		m.RegisterType(&pgtype.Type{Name: "_tsquery", OID: tsqueryArrayOID, Codec: &pgtype.ArrayCodec{ElementType: tsquery}})
	}
}

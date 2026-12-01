package pgsid

import "strings"

type CheckFailure interface {
	error
	isCheckFailure()
}
type ExpressionFailure interface {
	error
	isExpressionFailure()
}
type SQLError struct{ code, message string }

func NewSQLError(code, message string) *SQLError {
	if len(code) != 5 || strings.Trim(code, "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") != "" {
		panic("pgsid: not a SQLSTATE: " + code)
	}
	return &SQLError{code: code, message: message}
}
func (e *SQLError) Error() string {
	return e.message + " (SQLSTATE " + e.code + ")"
}
func (e *SQLError) SQLState() string {
	return e.code
}
func (e *SQLError) Message() string {
	return e.message
}
func (e *SQLError) isCheckFailure() {
}
func (e *SQLError) isExpressionFailure() {
}

type UndecidedDatabase struct {
	reason string
	waits  []string
}

func NewUndecidedDatabase(reason string, waits []string) *UndecidedDatabase {
	if reason == "" {
		panic("pgsid: an undecided value without a reason")
	}
	return &UndecidedDatabase{reason: reason, waits: append([]string(nil), waits...)}
}
func (e *UndecidedDatabase) Error() string {
	if len(e.waits) == 0 {
		return "pgsid: " + e.reason
	}
	return "pgsid: " + e.reason + " (waits on " + strings.Join(e.waits, ", ") + ")"
}
func (e *UndecidedDatabase) Reason() string {
	return e.reason
}
func (e *UndecidedDatabase) Waits() []string {
	return append([]string(nil), e.waits...)
}
func (e *UndecidedDatabase) isCheckFailure() {
}
func (e *UndecidedDatabase) isExpressionFailure() {
}

type Unsupported struct{ reason string }

func NewUnsupported(reason string) *Unsupported {
	if reason == "" {
		panic("pgsid: an unsupported value without a reason")
	}
	return &Unsupported{reason: reason}
}
func (e *Unsupported) Error() string {
	return "pgsid: " + e.reason
}
func (e *Unsupported) Reason() string {
	return e.reason
}
func (e *Unsupported) isCheckFailure() {
}
func (e *Unsupported) isExpressionFailure() {
}

type ConversionError struct{ err error }

func NewConversionError(err error) *ConversionError {
	if err == nil {
		panic("pgsid: a conversion error without its cause")
	}
	return &ConversionError{err: err}
}
func (e *ConversionError) Error() string {
	return e.err.Error()
}
func (e *ConversionError) Unwrap() error {
	return e.err
}
func (e *ConversionError) isExpressionFailure() {
}

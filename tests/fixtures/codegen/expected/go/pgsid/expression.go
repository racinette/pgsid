package pgsid

import "strings"
//sumtype:decl
type CheckFailure interface {
	error
	isCheckFailure()
}
//sumtype:decl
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
func (e *ConversionError) isCheckValidationFailure() {
}
//sumtype:decl
type CheckValidationFailure interface {
	error
	isCheckValidationFailure()
}
type CheckViolation struct {
	owner, constraint, message string
	unnamed                    bool
}

func NewCheckViolation(owner, constraint, message string) *CheckViolation {
	if owner == "" || constraint == "" || message == "" {
		panic("pgsid: a check violation without its owner, constraint or message")
	}
	return &CheckViolation{owner: owner, constraint: constraint, message: message}
}
func NewUnnamedCheckViolation(owner, constraint string) *CheckViolation {
	if owner == "" || constraint == "" {
		panic("pgsid: a check violation without its owner or constraint")
	}
	return &CheckViolation{owner: owner, constraint: constraint, message: "new row violates check constraint \"" + constraint + "\"", unnamed: true}
}
func (e *CheckViolation) Error() string {
	return e.message
}
func (e *CheckViolation) SQLState() string {
	return "23514"
}
func (e *CheckViolation) Owner() string {
	return e.owner
}
func (e *CheckViolation) Constraint() string {
	return e.constraint
}
func (e *CheckViolation) Named() bool {
	return !e.unnamed
}
func (e *CheckViolation) isCheckValidationFailure() {
}

type CheckPartitionFailure struct{ owner, message string }

func NewCheckPartitionFailure(owner, message string) *CheckPartitionFailure {
	if owner == "" || message == "" {
		panic("pgsid: a partition failure without its owner or message")
	}
	return &CheckPartitionFailure{owner: owner, message: message}
}
func (e *CheckPartitionFailure) Error() string {
	return e.message
}
func (e *CheckPartitionFailure) SQLState() string {
	return "23514"
}
func (e *CheckPartitionFailure) Owner() string {
	return e.owner
}
func (e *CheckPartitionFailure) isCheckValidationFailure() {
}

type CheckPartitionKeyFailure struct {
	owner string
	err   *SQLError
}

func NewCheckPartitionKeyFailure(owner string, err *SQLError) *CheckPartitionKeyFailure {
	if owner == "" {
		panic("pgsid: a partition key failure without its owner")
	}
	if err == nil {
		panic("pgsid: a partition key failure without its error")
	}
	return &CheckPartitionKeyFailure{owner: owner, err: err}
}
func (e *CheckPartitionKeyFailure) Error() string {
	return e.err.message
}
func (e *CheckPartitionKeyFailure) SQLState() string {
	return e.err.code
}
func (e *CheckPartitionKeyFailure) Owner() string {
	return e.owner
}
func (e *CheckPartitionKeyFailure) Unwrap() error {
	return e.err
}
func (e *CheckPartitionKeyFailure) isCheckValidationFailure() {
}

type NotNullViolation struct{ owner, column, message string }

func NewNotNullViolation(owner, column, message string) *NotNullViolation {
	if owner == "" || message == "" {
		panic("pgsid: a NOT NULL violation without its owner or message")
	}
	return &NotNullViolation{owner: owner, column: column, message: message}
}
func (e *NotNullViolation) Error() string {
	return e.message
}
func (e *NotNullViolation) SQLState() string {
	return "23502"
}
func (e *NotNullViolation) Owner() string {
	return e.owner
}
func (e *NotNullViolation) Column() string {
	return e.column
}
func (e *NotNullViolation) isCheckValidationFailure() {
}

type CheckEvaluationFailure struct {
	owner, constraint string
	err               *SQLError
}

func NewCheckEvaluationFailure(owner, constraint string, err *SQLError) *CheckEvaluationFailure {
	if owner == "" || constraint == "" {
		panic("pgsid: a check evaluation failure without its owner or constraint")
	}
	if err == nil {
		panic("pgsid: a check evaluation failure without its error")
	}
	return &CheckEvaluationFailure{owner: owner, constraint: constraint, err: err}
}
func (e *CheckEvaluationFailure) Error() string {
	return "check constraint " + e.constraint + " evaluation failed: " + e.err.message + " (SQLSTATE " + e.err.code + ")"
}
func (e *CheckEvaluationFailure) SQLState() string {
	return e.err.code
}
func (e *CheckEvaluationFailure) Owner() string {
	return e.owner
}
func (e *CheckEvaluationFailure) Constraint() string {
	return e.constraint
}
func (e *CheckEvaluationFailure) Unwrap() error {
	return e.err
}
func (e *CheckEvaluationFailure) isCheckValidationFailure() {
}

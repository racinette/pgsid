package pgsid

import "strings"

// CheckFailure is why a CHECK has no value here: *SQLError, *UndecidedDatabase or *Unsupported.
//
//sumtype:decl
type CheckFailure interface {
	error
	isCheckFailure()
}

// ExpressionFailure is why an expression function returns no value: *SQLError or *ConversionError.
// Where the value cannot be computed here, the function panics with an UnansweredError.
//
//sumtype:decl
type ExpressionFailure interface {
	error
	isExpressionFailure()
}

// SQLError is the error PostgreSQL would raise, such as division by zero: its SQLSTATE and
// message.
type SQLError struct{ code, message string }

// NewSQLError panics unless code is a SQLSTATE, five digits or upper-case letters, since only a
// defect produces another.
func NewSQLError(code, message string) *SQLError {
	if len(code) != 5 || strings.Trim(code, "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ") != "" {
		panic("pgsid: not a SQLSTATE: " + code)
	}
	return &SQLError{code: code, message: message}
}

func (e *SQLError) Error() string        { return e.message + " (SQLSTATE " + e.code + ")" }
func (e *SQLError) SQLState() string     { return e.code }
func (e *SQLError) Message() string      { return e.message }
func (e *SQLError) isCheckFailure()      {}
func (e *SQLError) isExpressionFailure() {}

// UnansweredError is what a function panics with for a value that cannot be computed here:
// PostgreSQL has an answer, or an error, that this module cannot give.
type UnansweredError struct {
	// The SQL function, or the expression.
	Function string
	Reason   string
	// The settings the answer waits on, if any.
	Settings []string
	// The collation whose part the answer waits on, and the part, if any: "order", "character
	// type" or "regex character profile".
	Collation, CollationPart string
}

func (e UnansweredError) Error() string {
	waits := append([]string(nil), e.Settings...)
	if e.CollationPart != "" {
		waits = append(waits, "the "+e.CollationPart+" of collation \""+e.Collation+"\"")
	}
	text := "pgsid: " + e.Function + " is unanswered: " + e.Reason
	if len(waits) > 0 {
		text += " (waits on " + strings.Join(waits, ", ") + ")"
	}
	return text
}

// UndecidedDatabase is a CHECK's value that only the database can compute, because it depends on the
// database or the session, such as the collation's order of texts: why, and the declarable settings it
// waits on, if any.
type UndecidedDatabase struct {
	reason string
	waits  []string
}

// NewUndecidedDatabase panics on an empty reason, since every such value says why.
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
func (e *UndecidedDatabase) Reason() string { return e.reason }

// Waits returns a copy, so a caller cannot change the failure it was given.
func (e *UndecidedDatabase) Waits() []string { return append([]string(nil), e.waits...) }
func (e *UndecidedDatabase) isCheckFailure() {}

// Unsupported is a CHECK's value the evaluator does not support computing, saying what. Only the
// database can then compute it.
type Unsupported struct{ reason string }

// NewUnsupported panics on an empty reason, since every such value says what.
func NewUnsupported(reason string) *Unsupported {
	if reason == "" {
		panic("pgsid: an unsupported value without a reason")
	}
	return &Unsupported{reason: reason}
}

func (e *Unsupported) Error() string   { return "pgsid: " + e.reason }
func (e *Unsupported) Reason() string  { return e.reason }
func (e *Unsupported) isCheckFailure() {}

// ConversionError is a parameter or value its Go type cannot carry, failing as pgx would fail
// it, with the error that refused it.
type ConversionError struct{ err error }

// NewConversionError panics on a nil error, since a conversion fails only by one.
func NewConversionError(err error) *ConversionError {
	if err == nil {
		panic("pgsid: a conversion error without its cause")
	}
	return &ConversionError{err: err}
}

func (e *ConversionError) Error() string             { return e.err.Error() }
func (e *ConversionError) Unwrap() error             { return e.err }
func (e *ConversionError) isExpressionFailure()      {}
func (e *ConversionError) isCheckValidationFailure() {}

// CheckValidationFailure is why the server rejects a value or a row before storing it:
// *CheckViolation, *CheckEvaluationFailure, *NotNullViolation, *CheckPartitionFailure for a row no
// partition takes, *CheckPartitionKeyFailure for a row whose partition key fails to compute, or
// *ConversionError for a value its Go type holds but PostgreSQL cannot.
//
//sumtype:decl
type CheckValidationFailure interface {
	error
	isCheckValidationFailure()
}

// CheckViolation is a CHECK that is false: the table or domain that owns it, its name, and the
// message reporting it, which for a value read as a domain names that domain and for a row the
// relation it is checked in.
type CheckViolation struct {
	owner, constraint, message string
	unnamed                    bool
}

// NewCheckViolation panics on an empty owner, constraint or message, since every CHECK has the
// first two and the server reports each violation with a message.
func NewCheckViolation(owner, constraint, message string) *CheckViolation {
	if owner == "" || constraint == "" || message == "" {
		panic("pgsid: a check violation without its owner, constraint or message")
	}
	return &CheckViolation{owner: owner, constraint: constraint, message: message}
}

// NewUnnamedCheckViolation is a CHECK false for a row whose relation, which the server's message
// names, is not decided here, as for a row written through a partitioned table whose key is not
// given. It panics on an empty owner or constraint.
func NewUnnamedCheckViolation(owner, constraint string) *CheckViolation {
	if owner == "" || constraint == "" {
		panic("pgsid: a check violation without its owner or constraint")
	}
	return &CheckViolation{
		owner:      owner,
		constraint: constraint,
		message:    "new row violates check constraint \"" + constraint + "\"",
		unnamed:    true,
	}
}

func (e *CheckViolation) Error() string      { return e.message }
func (e *CheckViolation) SQLState() string   { return "23514" }
func (e *CheckViolation) Owner() string      { return e.owner }
func (e *CheckViolation) Constraint() string { return e.constraint }

// Named reports whether the message is the server's, naming the domain or the relation; it is
// not where the relation is undecided.
func (e *CheckViolation) Named() bool               { return !e.unnamed }
func (e *CheckViolation) isCheckValidationFailure() {}

// CheckPartitionFailure is a row written through a partitioned table that no partition takes, or
// that the bound of a partition written to refuses, which the server rejects before any CHECK: the
// table its message names, qualified, and the message.
type CheckPartitionFailure struct{ owner, message string }

// NewCheckPartitionFailure panics on an empty owner or message.
func NewCheckPartitionFailure(owner, message string) *CheckPartitionFailure {
	if owner == "" || message == "" {
		panic("pgsid: a partition failure without its owner or message")
	}
	return &CheckPartitionFailure{owner: owner, message: message}
}

func (e *CheckPartitionFailure) Error() string             { return e.message }
func (e *CheckPartitionFailure) SQLState() string          { return "23514" }
func (e *CheckPartitionFailure) Owner() string             { return e.owner }
func (e *CheckPartitionFailure) isCheckValidationFailure() {}

// CheckPartitionKeyFailure is a row written through a partitioned table whose expression key
// raises an error as tuple routing computes it, which fails the row before any CHECK: the table
// whose key it is, qualified, and the error.
type CheckPartitionKeyFailure struct {
	owner string
	err   *SQLError
}

// NewCheckPartitionKeyFailure panics on an empty owner or a nil error, since such a failure is a
// table's key's error.
func NewCheckPartitionKeyFailure(owner string, err *SQLError) *CheckPartitionKeyFailure {
	if owner == "" {
		panic("pgsid: a partition key failure without its owner")
	}
	if err == nil {
		panic("pgsid: a partition key failure without its error")
	}
	return &CheckPartitionKeyFailure{owner: owner, err: err}
}

func (e *CheckPartitionKeyFailure) Error() string    { return e.err.message }
func (e *CheckPartitionKeyFailure) SQLState() string { return e.err.code }
func (e *CheckPartitionKeyFailure) Owner() string    { return e.owner }

// Unwrap returns the *SQLError computing the key raised.
func (e *CheckPartitionKeyFailure) Unwrap() error             { return e.err }
func (e *CheckPartitionKeyFailure) isCheckValidationFailure() {}

// NotNullViolation is a NULL a NOT NULL constraint refuses, which the server reports before any
// CHECK of the row: the relation whose column holds it, or the domain the value is read as,
// qualified; the column, none for a domain; and the message reporting it.
type NotNullViolation struct{ owner, column, message string }

// NewNotNullViolation panics on an empty owner or message, since the server names the relation or
// the domain in each such message.
func NewNotNullViolation(owner, column, message string) *NotNullViolation {
	if owner == "" || message == "" {
		panic("pgsid: a NOT NULL violation without its owner or message")
	}
	return &NotNullViolation{owner: owner, column: column, message: message}
}

func (e *NotNullViolation) Error() string             { return e.message }
func (e *NotNullViolation) SQLState() string          { return "23502" }
func (e *NotNullViolation) Owner() string             { return e.owner }
func (e *NotNullViolation) Column() string            { return e.column }
func (e *NotNullViolation) isCheckValidationFailure() {}

// CheckEvaluationFailure is a CHECK whose evaluation raises an error: the table or domain that
// owns it, its name, and the error.
type CheckEvaluationFailure struct {
	owner, constraint string
	err               *SQLError
}

// NewCheckEvaluationFailure panics on an empty owner or constraint or a nil error, since every
// CHECK has both and such a failure is its error.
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
func (e *CheckEvaluationFailure) SQLState() string   { return e.err.code }
func (e *CheckEvaluationFailure) Owner() string      { return e.owner }
func (e *CheckEvaluationFailure) Constraint() string { return e.constraint }

// Unwrap returns the *SQLError the evaluation raised.
func (e *CheckEvaluationFailure) Unwrap() error             { return e.err }
func (e *CheckEvaluationFailure) isCheckValidationFailure() {}

package pgsid

// SQLError is the error PostgreSQL would raise computing an expression, such as division by zero.
type SQLError struct{ Code, Message string }

func (e *SQLError) Error() string    { return e.Message + " (SQLSTATE " + e.Code + ")" }
func (e *SQLError) SQLState() string { return e.Code }

// UndecidedReason says what kept the generated code from computing a value.
type UndecidedReason string

const (
	// UndecidedDatabase: the value depends on the database or the session, such as the
	// collation's order of texts.
	UndecidedDatabase UndecidedReason = "database"
	// UndecidedUnsupported: the evaluator does not implement the behaviour the value needs.
	UndecidedUnsupported UndecidedReason = "unsupported"
)

// UndecidedError reports an expression only the database can compute.
type UndecidedError struct{ Reason UndecidedReason }

func (e *UndecidedError) Error() string {
	if e.Reason == UndecidedDatabase {
		return "pgsid: the value depends on the database or the session"
	}
	return "pgsid: the evaluator does not implement this value"
}

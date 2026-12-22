// Package pgsidtest makes the connection generated queries take over what a test sends them
// through, whose server reports no setting: only those the test gives are known.
package pgsidtest

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/racinette/pgsid/go"
)

// Connection has the settings given and no others.
func Connection(db pgsid.DBTX, settings pgsid.Settings) *pgsid.Connection {
	connection, err := pgsid.Connect(context.Background(), silent{}, settings)
	if err != nil {
		panic(err)
	}
	return connection.With(db)
}

// A server that answers the settings query with nothing but NULLs.
type silent struct{}

func (silent) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	return pgconn.CommandTag{}, errors.New("pgsidtest: nothing is sent through a silent server")
}
func (silent) Query(context.Context, string, ...any) (pgx.Rows, error) {
	return nil, errors.New("pgsidtest: nothing is sent through a silent server")
}
func (silent) QueryRow(context.Context, string, ...any) pgx.Row { return silent{} }
func (silent) Scan(...any) error                                { return nil }

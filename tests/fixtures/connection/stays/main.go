package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"example.com/stays/generated/go/expressions/days"
	"example.com/stays/generated/go/queries/stays"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	pgsid "github.com/racinette/pgsid/go"
)

func must[T any](value T, err error) T {
	if err != nil {
		panic(err)
	}
	return value
}

func outcome(err error) string {
	var refused *pgsid.CheckViolation
	var server *pgconn.PgError
	switch {
	case err == nil:
		return "accepted"
	case errors.As(err, &refused):
		return "unsent " + refused.Constraint()
	case errors.As(err, &server):
		return "sent " + server.ConstraintName
	}
	panic(err)
}

// The day the instant falls on by the settings, or what the call panics with.
func day(settings pgsid.Settings, at pgsid.Timestamptz) (said string) {
	defer func() {
		if recovered := recover(); recovered != nil {
			said = fmt.Sprint(recovered)
		}
	}()
	start, _ := must(days.Day(settings, days.DayParams{At: pgsid.Null[pgsid.Timestamptz]{V: at, Valid: true}})).V.Time()
	return fmt.Sprint(start.Unix())
}

func main() {
	ctx := context.Background()
	var input struct {
		Sessions []struct{ URL, Setup string }
		Cases    []struct{ At, Label string }
	}
	if err := json.Unmarshal([]byte(os.Getenv("PGSID_STAYS")), &input); err != nil {
		panic(err)
	}
	type session struct {
		conn *pgx.Conn
		own  *pgsid.Connection
	}
	sessions := []session{}
	for _, item := range input.Sessions {
		conn := must(pgx.Connect(ctx, item.URL))
		defer conn.Close(ctx)
		must(conn.Exec(ctx, item.Setup))
		sessions = append(sessions, session{conn, must(pgsid.Connect(ctx, conn, pgsid.Settings{}))})
	}
	outcomes, starts := [][]string{}, [][]string{}
	for _, item := range sessions {
		own := []string{}
		for _, given := range input.Cases {
			tx := must(item.conn.Begin(ctx))
			queries := stays.New(item.own.With(tx))
			at := pgsid.TimestamptzOf(must(time.Parse(time.RFC3339, given.At)))
			said := outcome(queries.InsertStay(ctx, stays.InsertStayParams{Id: 1, At: at, Label: pgsid.NullFromPtr(&given.Label)}))
			if said == "accepted" {
				read := must(queries.GetStay(ctx, stays.GetStayParams{Id: pgsid.Null[int32]{V: 1, Valid: true}}))
				back, _ := read.At.Time()
				said += fmt.Sprint(" ", back.Unix())
			}
			own = append(own, said)
			if err := tx.Rollback(ctx); err != nil {
				panic(err)
			}
		}
		outcomes = append(outcomes, own)
		at := pgsid.TimestamptzOf(must(time.Parse(time.RFC3339, input.Cases[0].At)))
		copied, lacking := item.own.Settings(), item.own.Settings()
		copied.TimeZone.V, lacking.TimeZone = pgsid.MustNewTimeZone("Asia/Kolkata"), pgsid.Null[pgsid.TimeZone]{}
		starts = append(starts, []string{day(item.own.Settings(), at), day(copied, at), day(lacking, at)})
	}
	fmt.Println(string(must(json.Marshal(map[string]any{"outcomes": outcomes, "days": starts}))))
}

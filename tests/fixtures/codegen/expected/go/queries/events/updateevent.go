package events

import (
	"context"
	pgsidpgx "example.com/pgsid-fixture/generated/go/queries/pgsid/pgx"
	jsonschemas "example.com/pgsid-fixture/generated/go/schema/jsonschemas"
	pgsid "example.com/pgsid-fixture/generated/go/schema/pgsid"
	public "example.com/pgsid-fixture/generated/go/schema/public"
)

const UpdateEventSQL = "UPDATE public.events\nSET payload = $1, note = $2\nWHERE id = $3\nRETURNING id, payload, payload ->> 'score' AS score, note;"

type UpdateEventParams struct {
	Payload pgsid.JSON[jsonschemas.EventPayload] `db:"payload"`
	Note    *string                              `db:"note"`
	Id      *int64                               `db:"id"`
}
type UpdateEventRow struct {
	Id      public.EventId                       `db:"id"`
	Payload pgsid.JSON[jsonschemas.EventPayload] `db:"payload"`
	Score   *string                              `db:"score"`
	Note    *string                              `db:"note"`
}

func (q *Queries) UpdateEvent(ctx context.Context, params UpdateEventParams) (UpdateEventRow, error) {
	var reading pgsidpgx.ParameterReading
	if err := reading.Check(pgsidpgx.CheckParameterParts("payload", params.Payload, pgsidpgx.ParameterJson(true), true, false, "")); err != nil {
		return UpdateEventRow{}, err
	}
	if err := reading.Check(pgsidpgx.CheckParameterParts("note", params.Note, pgsidpgx.ParameterText(-1), true, false, "")); err != nil {
		return UpdateEventRow{}, err
	}
	if err := reading.Check(pgsidpgx.CheckParameterParts("id", params.Id, pgsidpgx.ParameterFixed(), true, false, "")); err != nil {
		return UpdateEventRow{}, err
	}
	if err := reading.Check(pgsidpgx.ReadPublicEventsChecks(pgsidpgx.PublicEventsCheckInput{Payload: pgsidpgx.NullCheckValueWhen(params.Payload, pgsidpgx.PublicEventsCheckInput{}.Payload)}, pgsidpgx.CheckFilledWhen([]string{"id", "state", "created_at"}, "payload", params.Payload), "id", "default_id", "account_id", "state", "states", "audit", "metadata", "created_at")); err != nil {
		return UpdateEventRow{}, err
	}
	var row UpdateEventRow
	err := q.db.QueryRow(ctx, UpdateEventSQL, params.Payload, params.Note, params.Id).Scan(&row.Id, &row.Payload, &row.Score, &row.Note)
	return row, err
}

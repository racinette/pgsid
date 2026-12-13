package items

import (
	"context"
	pgsidpgx "example.com/pgsid-validation/generated/queries/pgsid/pgx"
	jsonschemas "example.com/pgsid-validation/generated/schema/jsonschemas"
	pgsid "example.com/pgsid-validation/generated/schema/pgsid"
)

const InsertPayloadSQL = "INSERT INTO items (payload) VALUES ($1);"

type InsertPayloadParams struct {
	Payload pgsid.JSON[jsonschemas.Event] `db:"payload"`
}

func (q *Queries) InsertPayload(ctx context.Context, params InsertPayloadParams) error {
	jsonInput1, err := pgsidpgx.ValidateJSONInput(params.Payload, "pgsid:///jsonschemas/Event.json#", "InsertPayload", "payload", false)
	if err != nil {
		return err
	}
	_, err = q.db.Exec(ctx, InsertPayloadSQL, jsonInput1)
	return err
}

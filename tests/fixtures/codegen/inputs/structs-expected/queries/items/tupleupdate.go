package items

import (
	"context"
	pgsidpgx "example.com/pgsid-validation/generated/queries/pgsid/pgx"
	jsonschemas "example.com/pgsid-validation/generated/schema/jsonschemas"
	pgsid "example.com/pgsid-validation/generated/schema/pgsid"
)

const TupleUpdateSQL = "UPDATE items SET (payload, unchecked) = ($1, $2);"

type TupleUpdateParams struct {
	First  pgsid.JSON[jsonschemas.Event]             `db:"first"`
	Second pgsid.Null[pgsid.JSON[jsonschemas.Event]] `db:"second"`
}

func (q *Queries) TupleUpdate(ctx context.Context, params TupleUpdateParams) error {
	jsonInput1, err := pgsidpgx.ValidateJSONInput(params.First, "pgsid:///jsonschemas/Event.json#", "TupleUpdate", "first", false)
	if err != nil {
		return err
	}
	_, err = q.db.Exec(ctx, TupleUpdateSQL, jsonInput1, pgsidpgx.JSONValue(params.Second))
	return err
}

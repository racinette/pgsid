package documents

import (
	"context"
	pgsidpgx "example.com/pgsid-validation/generated/queries/pgsid/pgx"
	jsonschemas "example.com/pgsid-validation/generated/schema/jsonschemas"
	pgsid "example.com/pgsid-validation/generated/schema/pgsid"
)

const UpdateDocumentSQL = "UPDATE documents SET payload = $1 RETURNING payload;"

type UpdateDocumentParams struct {
	Payload pgsid.JSON[jsonschemas.Document] `db:"payload"`
}
type UpdateDocumentRow struct {
	Payload pgsid.JSON[jsonschemas.Document] `db:"payload"`
}

func (q *Queries) UpdateDocument(ctx context.Context, params UpdateDocumentParams) (UpdateDocumentRow, error) {
	jsonInput1, err := pgsidpgx.ValidateJSONInput(params.Payload, "pgsid:///jsonschemas/Document.json#", "UpdateDocument", "payload", false)
	if err != nil {
		return UpdateDocumentRow{}, err
	}
	var row UpdateDocumentRow
	err = q.db.QueryRow(ctx, UpdateDocumentSQL, jsonInput1).Scan(pgsidpgx.ScanTargets(pgsidpgx.ValidatedJSON(&row.Payload, "pgsid:///jsonschemas/Document.json#", "UpdateDocument", "payload", false)))
	return row, err
}

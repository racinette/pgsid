package documents

import (
	"context"
	pgsidpgx "example.com/pgsid-validation/generated/queries/pgsid/pgx"
	jsonschemas "example.com/pgsid-validation/generated/schema/jsonschemas"
	pgsid "example.com/pgsid-validation/generated/schema/pgsid"
)

const ListDocumentsSQL = "SELECT payload FROM documents;"

type ListDocumentsParams struct {
}
type ListDocumentsRow struct {
	Payload pgsid.JSON[jsonschemas.Document] `db:"payload"`
}

func (q *Queries) ListDocuments(ctx context.Context) ([]ListDocumentsRow, error) {
	rows, err := q.db.Query(ctx, ListDocumentsSQL)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]ListDocumentsRow, 0)
	for rows.Next() {
		var row ListDocumentsRow
		if err := rows.Scan(pgsidpgx.ScanTargets(pgsidpgx.ValidatedJSON(&row.Payload, "pgsid:///jsonschemas/Document.json#", "ListDocuments", "payload", false))); err != nil {
			return nil, err
		}
		items = append(items, row)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

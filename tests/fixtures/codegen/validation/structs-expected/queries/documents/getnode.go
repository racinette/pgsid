package documents

import (
	"context"
	pgsidpgx "example.com/pgsid-validation/generated/queries/pgsid/pgx"
	jsonschemas "example.com/pgsid-validation/generated/schema/jsonschemas"
	pgsid "example.com/pgsid-validation/generated/schema/pgsid"
)

const GetNodeSQL = "SELECT payload -> 'node' AS node FROM documents;"

type GetNodeParams struct {
}
type GetNodeRow struct {
	Node pgsid.Null[pgsid.JSON[jsonschemas.DocumentNode]] `db:"node"`
}

func (q *Queries) GetNode(ctx context.Context) (GetNodeRow, error) {
	var row GetNodeRow
	err := q.db.QueryRow(ctx, GetNodeSQL).Scan(pgsidpgx.ScanTargets(pgsidpgx.ValidatedJSON(&row.Node, "pgsid:///jsonschemas/Document.json#/properties/node", "GetNode", "node", true)))
	return row, err
}

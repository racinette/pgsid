package documents

import (
	"context"
	pgsidpgx "example.com/pgsid-validation/generated/queries/pgsid/pgx"
	jsonschemas "example.com/pgsid-validation/generated/schema/jsonschemas"
	pgsid "example.com/pgsid-validation/generated/schema/pgsid"
)

const GetDocumentSQL = "WITH selected AS (SELECT * FROM documents)\nSELECT payload, payload -> 'node' AS node, unchecked, forced, maybe, strict FROM selected;"

type GetDocumentParams struct {
}
type GetDocumentRow struct {
	Payload   pgsid.JSON[jsonschemas.Document]                  `db:"payload"`
	Node      pgsid.Null[pgsid.JSON[jsonschemas.DocumentNode]]  `db:"node"`
	Unchecked pgsid.JSON[jsonschemas.Document]                  `db:"unchecked"`
	Forced    pgsid.JSON[jsonschemas.Document]                  `db:"forced"`
	Maybe     pgsid.Null[pgsid.JSON[jsonschemas.MaybeDocument]] `db:"maybe"`
	Strict    pgsid.Null[pgsid.JSON[jsonschemas.Document]]      `db:"strict"`
}

func (q *Queries) GetDocument(ctx context.Context) (GetDocumentRow, error) {
	var row GetDocumentRow
	err := q.db.QueryRow(ctx, GetDocumentSQL).Scan(pgsidpgx.ScanTargets(pgsidpgx.ValidatedJSON(&row.Payload, "pgsid:///jsonschemas/Document.json#", "GetDocument", "payload", false), pgsidpgx.ValidatedJSON(&row.Node, "pgsid:///jsonschemas/Document.json#/properties/node", "GetDocument", "node", true), &row.Unchecked, pgsidpgx.ValidatedJSON(&row.Forced, "pgsid:///jsonschemas/Document.json#", "GetDocument", "forced", false), pgsidpgx.ValidatedJSON(&row.Maybe, "pgsid:///jsonschemas/MaybeDocument.json#", "GetDocument", "maybe", true), pgsidpgx.ValidatedJSON(&row.Strict, "pgsid:///jsonschemas/Document.json#", "GetDocument", "strict", true)))
	return row, err
}

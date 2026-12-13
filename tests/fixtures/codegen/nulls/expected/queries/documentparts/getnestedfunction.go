package documentparts

import (
	"context"
	pgsidpgx "example.com/pgsid-nulls/generated/queries/pgsid/pgx"
	jsonschemas "example.com/pgsid-nulls/generated/schema/jsonschemas"
	pgsid "example.com/pgsid-nulls/generated/schema/pgsid"
)

const GetNestedFunctionSQL = "SELECT jsonb_extract_path(payload, 'nested') AS nested FROM public.items WHERE id = $1;"

type GetNestedFunctionParams struct {
	Id pgsid.Null[int64] `db:"id"`
}
type GetNestedFunctionRow struct {
	Nested pgsid.Null[pgsid.JSON[jsonschemas.DocumentNested]] `db:"nested"`
}

func (q *Queries) GetNestedFunction(ctx context.Context, params GetNestedFunctionParams) (GetNestedFunctionRow, error) {
	var row GetNestedFunctionRow
	err := q.db.QueryRow(ctx, GetNestedFunctionSQL, pgsidpgx.Value(params.Id)).Scan(pgsidpgx.ScanTargets(pgsidpgx.Nullable(&row.Nested)))
	return row, err
}

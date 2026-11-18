import type { HiddenParams, HiddenRow } from "../../../../types/queries/admin/events/_Hidden.js";
export type { HiddenParams, HiddenRow } from "../../../../types/queries/admin/events/_Hidden.js";
import * as pgsid from "./pgsid/queryable.js";
function decodeInt(value: string | null): number | null {
    return value === null ? null : Number(value);
}
export const hiddenSql = "SELECT 3 AS value;";
export async function hidden(db: pgsid.Queryable): Promise<pgsid.Result<HiddenRow | undefined, pgsid.QueryError>> {
    const result = await pgsid.queryResult(db, hiddenSql, []);
    if (!result.ok)
        return result;
    const values = result.value.rows[0];
    if (values === undefined)
        return { ok: true, value: undefined };
    const row = { "value": decodeInt(values[0]) };
    return { ok: true, value: row as HiddenRow };
}

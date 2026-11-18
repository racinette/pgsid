import type { GetAliasesParams, GetAliasesRow } from "../../../../types/queries/admin/events/GetAliases.js";
export type { GetAliasesParams, GetAliasesRow } from "../../../../types/queries/admin/events/GetAliases.js";
import * as pgsid from "./pgsid/queryable.js";
function decodeBigint(value: string | null): bigint | null {
    return value === null ? null : BigInt(value);
}
export const getAliasesSql = "SELECT p.id AS public_id, q.id AS dotted_id, r.id AS underscored_id\nFROM public.events p, \"billing.extra\".events q, billing_extra.events r;";
export async function getAliases(db: pgsid.Queryable): Promise<pgsid.Result<GetAliasesRow | undefined, pgsid.QueryError>> {
    const result = await pgsid.queryResult(db, getAliasesSql, []);
    if (!result.ok)
        return result;
    const values = result.value.rows[0];
    if (values === undefined)
        return { ok: true, value: undefined };
    const row = { "public_id": decodeBigint(values[0]), "dotted_id": decodeBigint(values[1]), "underscored_id": decodeBigint(values[2]) };
    return { ok: true, value: row as GetAliasesRow };
}

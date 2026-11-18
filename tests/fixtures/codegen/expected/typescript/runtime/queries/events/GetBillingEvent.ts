import type { GetBillingEventParams, GetBillingEventRow } from "../../../types/queries/events/GetBillingEvent.js";
export type { GetBillingEventParams, GetBillingEventRow } from "../../../types/queries/events/GetBillingEvent.js";
import * as pgsid from "./pgsid/queryable.js";
function encodeInvalid(name: string, type: string): never {
    throw new TypeError("Parameter " + name + " holds a malformed " + type + " value");
}
function decodeBigint(value: string | null): bigint | null {
    return value === null ? null : BigInt(value);
}
function encodeBigint(value: unknown, name: string): string | null {
    if (value === null || value === undefined)
        return null;
    if (typeof value !== "bigint")
        return encodeInvalid(name, "bigint");
    return String(value);
}
function decodeText(value: string | null): string | null {
    return value;
}
export const getBillingEventSql = "SELECT id, source_id, state FROM billing.events WHERE id = $1;";
export async function getBillingEvent(db: pgsid.Queryable, params: GetBillingEventParams): Promise<pgsid.Result<GetBillingEventRow | undefined, pgsid.QueryError>> {
    const result = await pgsid.queryResult(db, getBillingEventSql, [encodeBigint(params["id"], "id")]);
    if (!result.ok)
        return result;
    const values = result.value.rows[0];
    if (values === undefined)
        return { ok: true, value: undefined };
    const row = { "id": decodeBigint(values[0]), "source_id": decodeBigint(values[1]), "state": decodeText(values[2]) };
    return { ok: true, value: row as GetBillingEventRow };
}

import type { GetEventLinuxParams, GetEventLinuxRow } from "../../../../types/queries/admin/events/GetEvent_linux.js";
export type { GetEventLinuxParams, GetEventLinuxRow } from "../../../../types/queries/admin/events/GetEvent_linux.js";
import * as pgsid from "./pgsid/queryable.js";
function decodeInt(value: string | null): number | null {
    return value === null ? null : Number(value);
}
export const getEventLinuxSql = "SELECT 1 AS value;";
export async function getEventLinux(db: pgsid.Queryable): Promise<pgsid.Result<GetEventLinuxRow | undefined, pgsid.QueryError>> {
    const result = await pgsid.queryResult(db, getEventLinuxSql, []);
    if (!result.ok)
        return result;
    const values = result.value.rows[0];
    if (values === undefined)
        return { ok: true, value: undefined };
    const row = { "value": decodeInt(values[0]) };
    return { ok: true, value: row as GetEventLinuxRow };
}

import type { GetEventTestParams, GetEventTestRow } from "../../../../types/queries/admin/events/GetEvent_test.js";
export type { GetEventTestParams, GetEventTestRow } from "../../../../types/queries/admin/events/GetEvent_test.js";
import * as pgsid from "./pgsid/queryable.js";
function decodeInt(value: string | null): number | null {
    return value === null ? null : Number(value);
}
export const getEventTestSql = "SELECT 2 AS value;";
export async function getEventTest(db: pgsid.Queryable): Promise<pgsid.Result<GetEventTestRow | undefined, pgsid.QueryError>> {
    const result = await pgsid.queryResult(db, getEventTestSql, []);
    if (!result.ok)
        return result;
    const values = result.value.rows[0];
    if (values === undefined)
        return { ok: true, value: undefined };
    const row = { "value": decodeInt(values[0]) };
    return { ok: true, value: row as GetEventTestRow };
}

import type { DeleteFinishedEventsParams } from "../../../types/queries/events/DeleteFinishedEvents.js";
export type { DeleteFinishedEventsParams } from "../../../types/queries/events/DeleteFinishedEvents.js";
import * as pgsid from "./pgsid/queryable.js";
function encodeInvalid(name: string, type: string): never {
    throw new TypeError("Parameter " + name + " holds a malformed " + type + " value");
}
function encodeRefused(name: string, type: string): {
    readonly refused: string;
} {
    return { refused: "Parameter " + name + " holds a malformed " + type + " value" };
}
function encodeText(value: unknown, name: string): string | null | {
    readonly refused: string;
} {
    if (value === null || value === undefined)
        return null;
    if (typeof value !== "string")
        return encodeInvalid(name, "text");
    if (/[\uD800-\uDFFF]/u.test(value))
        return encodeRefused(name, "text");
    return value;
}
export const deleteFinishedEventsSql = "DELETE FROM public.events\nWHERE state = $1;";
export async function deleteFinishedEvents(db: pgsid.Queryable, params: DeleteFinishedEventsParams): Promise<pgsid.Result<number, pgsid.QueryError>> {
    const input1 = encodeText(params["state"], "state");
    if (input1 !== null && typeof input1 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input1.refused) };
    const result = await pgsid.queryResult(db, deleteFinishedEventsSql, [input1]);
    if (!result.ok)
        return result;
    return { ok: true, value: result.value.rowCount ?? 0 };
}

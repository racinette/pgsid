import type { RenameEventParams } from "../../../types/queries/events/RenameEvent.js";
export type { RenameEventParams } from "../../../types/queries/events/RenameEvent.js";
import * as pgsid from "./pgsid/queryable.js";
function encodeInvalid(name: string, type: string): never {
    throw new TypeError("Parameter " + name + " holds a malformed " + type + " value");
}
function encodeRefused(name: string, type: string): {
    readonly refused: string;
} {
    return { refused: "Parameter " + name + " holds a malformed " + type + " value" };
}
function encodeBigint(value: unknown, name: string): string | null {
    if (value === null || value === undefined)
        return null;
    if (typeof value !== "bigint")
        return encodeInvalid(name, "bigint");
    return String(value);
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
export const renameEventSql = "UPDATE public.events SET note = $1 WHERE id = $2;";
export async function renameEvent(db: pgsid.Queryable, params: RenameEventParams): Promise<pgsid.Result<void, pgsid.QueryError>> {
    const input1 = encodeText(params["note"], "note");
    if (input1 !== null && typeof input1 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input1.refused) };
    const result = await pgsid.queryResult(db, renameEventSql, [input1, encodeBigint(params["id"], "id")]);
    if (!result.ok)
        return result;
    return { ok: true, value: undefined };
}

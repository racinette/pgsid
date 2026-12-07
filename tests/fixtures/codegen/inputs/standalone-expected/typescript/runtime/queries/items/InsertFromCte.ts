type PgsidJsonValue = null | boolean | number | string | PgsidJsonValue[] | { [key: string]: PgsidJsonValue };
interface PgsidJson<T = PgsidJsonValue> { readonly text: string; value(): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error } }
import type { InsertFromCteParams } from "../../../types/queries/items/InsertFromCte.js";
export type { InsertFromCteParams } from "../../../types/queries/items/InsertFromCte.js";
import * as pgsid from "./pgsid/queryable.js";
export { QueryValidationError } from "./pgsid/queryable.js";
import * as _jsonSchemas from "../../jsonschemas/index.js";
function encodeInvalid(name: string, type: string): never {
    throw new TypeError("Parameter " + name + " holds a malformed " + type + " value");
}
function encodeRefused(name: string, type: string): {
    readonly refused: string;
} {
    return { refused: "Parameter " + name + " holds a malformed " + type + " value" };
}
function isJson(value: unknown): value is PgsidJson<unknown> {
    return typeof value === "object" && value !== null && (value as Record<symbol, unknown>)[Symbol.for("pgsid.json")] === true && typeof (value as {
        text?: unknown;
    }).text === "string";
}
function encodeJson(value: unknown, name: string): string | null | {
    readonly refused: string;
} {
    if (value === null || value === undefined)
        return null;
    if (!isJson(value))
        return encodeInvalid(name, "JSON");
    if (/[\uD800-\uDFFF]/u.test(value.text))
        return encodeRefused(name, "JSON");
    return value.text;
}
export const insertFromCteSql = "WITH a AS (SELECT $1::jsonb AS payload), b AS (SELECT payload FROM a)\nINSERT INTO items (payload) SELECT payload FROM b;";
export function isInsertFromCteParamsPayloadPublicItemsPayload(value: unknown): value is NonNullable<InsertFromCteParams["payload"]> extends PgsidJson<infer T> ? T : never {
    return _jsonSchemas.isEvent(value);
}
export function validateInsertFromCteParamsPayloadPublicItemsPayload(value: unknown): {
    valid: boolean;
    issues: {
        path: readonly (string | number)[];
        keyword: string;
        expected: unknown;
        received: string;
        message: string;
    }[];
} {
    return _jsonSchemas.validateEvent(value);
}
export async function insertFromCte(db: pgsid.Queryable, params: InsertFromCteParams): Promise<pgsid.Result<void, pgsid.QueryError>> {
    const jsonInput1 = params["payload"] === null ? null : encodeJson(params["payload"], "payload");
    if (jsonInput1 !== null && typeof jsonInput1 !== "string")
        return { ok: false, error: new pgsid.ConversionError(jsonInput1.refused) };
    const jsonInput1Value = jsonInput1 === null ? null : JSON.parse(jsonInput1);
    if (jsonInput1 !== null) {
        if (!isInsertFromCteParamsPayloadPublicItemsPayload(jsonInput1Value))
            return { ok: false, error: new pgsid.QueryValidationError("InsertFromCte", "payload", validateInsertFromCteParamsPayloadPublicItemsPayload(jsonInput1Value).issues) };
    }
    const result = await pgsid.queryResult(db, insertFromCteSql, [jsonInput1]);
    if (!result.ok)
        return result;
    return { ok: true, value: undefined };
}

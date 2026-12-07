import type { InsertFromCteParams } from "../../../types/queries/arrays/InsertFromCte.js";
export type { InsertFromCteParams } from "../../../types/queries/arrays/InsertFromCte.js";
import * as pgsid from "./pgsid/queryable.js";
function encodeInvalid(name: string, type: string): never {
    throw new TypeError("Parameter " + name + " holds a malformed " + type + " value");
}
function encodeRefused(name: string, type: string): {
    readonly refused: string;
} {
    return { refused: "Parameter " + name + " holds a malformed " + type + " value" };
}
function encodeInt(value: unknown, name: string): string | null | {
    readonly refused: string;
} {
    if (value === null || value === undefined)
        return null;
    if (typeof value !== "number")
        return encodeInvalid(name, "integer");
    if (!Number.isSafeInteger(value))
        return encodeRefused(name, "integer");
    return String(value);
}
function encodeArray(value: unknown, element: (item: unknown, name: string) => string | null | {
    readonly refused: string;
}, delimiter: string, dimensions: readonly number[], name: string): string | null | {
    readonly refused: string;
} {
    if (value === null || value === undefined)
        return null;
    let depth = dimensions[0]!;
    if (dimensions.length > 1) {
        if (!value || typeof value !== "object" || !("dimensions" in value) || !("elements" in value) || typeof value.dimensions !== "number" || !dimensions.includes(value.dimensions))
            return encodeInvalid(name, "array");
        depth = value.dimensions;
        value = value.elements;
    }
    const list = (items: unknown, level: number): string | {
        readonly refused: string;
    } => {
        if (!Array.isArray(items))
            return encodeInvalid(name, "array");
        const parts: string[] = [];
        for (const item of items) {
            const text = level > 1 ? list(item, level - 1) : item === null ? null : element(item, name);
            if (text !== null && typeof text !== "string")
                return text;
            parts.push(level > 1 ? text! : text === null ? "NULL" : "\"" + text.replace(/[\\"]/gu, "\\$&") + "\"");
        }
        return "{" + parts.join(delimiter) + "}";
    };
    return list(value, depth);
}
export const insertFromCteSql = "WITH input AS (SELECT $1::integer[] AS matrix, $2::integer[] AS flexible)\nINSERT INTO arrays (id, ordinary, matrix, flexible, owners)\nSELECT 1, ARRAY[1], matrix, flexible, ARRAY[1]::user_id[] FROM input;";
export async function insertFromCte(db: pgsid.Queryable, params: InsertFromCteParams): Promise<pgsid.Result<void, pgsid.QueryError>> {
    const input1 = encodeArray(params["matrix"], encodeInt, ",", [2], "matrix");
    if (input1 !== null && typeof input1 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input1.refused) };
    const input2 = encodeArray(params["flexible"], encodeInt, ",", [1, 2], "flexible");
    if (input2 !== null && typeof input2 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input2.refused) };
    const result = await pgsid.queryResult(db, insertFromCteSql, [input1, input2]);
    if (!result.ok)
        return result;
    return { ok: true, value: undefined };
}

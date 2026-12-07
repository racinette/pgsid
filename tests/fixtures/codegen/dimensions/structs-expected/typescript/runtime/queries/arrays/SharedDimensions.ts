import type { SharedDimensionsParams } from "../../../types/queries/arrays/SharedDimensions.js";
export type { SharedDimensionsParams } from "../../../types/queries/arrays/SharedDimensions.js";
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
export const sharedDimensionsSql = "INSERT INTO arrays (id, ordinary, matrix, flexible, owners)\nVALUES (1, ARRAY[1], $1, $1, ARRAY[1]::user_id[]);";
export async function sharedDimensions(db: pgsid.Queryable, params: SharedDimensionsParams): Promise<pgsid.Result<void, pgsid.QueryError>> {
    const input1 = encodeArray(params["shared"], encodeInt, ",", [2], "shared");
    if (input1 !== null && typeof input1 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input1.refused) };
    const result = await pgsid.queryResult(db, sharedDimensionsSql, [input1]);
    if (!result.ok)
        return result;
    return { ok: true, value: undefined };
}

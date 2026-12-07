import type { UpdateFlexibleParams } from "../../../types/queries/arrays/UpdateFlexible.js";
export type { UpdateFlexibleParams } from "../../../types/queries/arrays/UpdateFlexible.js";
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
export const updateFlexibleSql = "UPDATE arrays SET flexible = $1, optional_flexible = $2 WHERE id = $3;";
export async function updateFlexible(db: pgsid.Queryable, params: UpdateFlexibleParams): Promise<pgsid.Result<number, pgsid.QueryError>> {
    const input1 = encodeArray(params["flexible"], encodeInt, ",", [1, 2], "flexible");
    if (input1 !== null && typeof input1 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input1.refused) };
    const input2 = encodeArray(params["optional"], encodeInt, ",", [1, 2], "optional");
    if (input2 !== null && typeof input2 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input2.refused) };
    const input3 = encodeInt(params["id"], "id");
    if (input3 !== null && typeof input3 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input3.refused) };
    const result = await pgsid.queryResult(db, updateFlexibleSql, [input1, input2, input3]);
    if (!result.ok)
        return result;
    return { ok: true, value: result.value.rowCount ?? 0 };
}

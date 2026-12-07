import type { ReturnFlexibleParams, ReturnFlexibleRow } from "../../../types/queries/arrays/ReturnFlexible.js";
export type { ReturnFlexibleParams, ReturnFlexibleRow } from "../../../types/queries/arrays/ReturnFlexible.js";
import * as pgsid from "./pgsid/queryable.js";
function encodeInvalid(name: string, type: string): never {
    throw new TypeError("Parameter " + name + " holds a malformed " + type + " value");
}
function encodeRefused(name: string, type: string): {
    readonly refused: string;
} {
    return { refused: "Parameter " + name + " holds a malformed " + type + " value" };
}
function decodeInt(value: string | null): number | null {
    return value === null ? null : Number(value);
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
function arrayDimensionError(depth: number, dimensions: readonly number[], setting: string): never {
    throw new Error("The server returned an array of " + depth + " dimensions where " + setting + " allows " + dimensions.join(" or "));
}
function decodeArray(value: string | null, element: (item: string | null) => unknown, delimiter: string, dimensions: readonly number[], setting: string): unknown {
    if (value === null)
        return null;
    const malformed = (): never => {
        throw new TypeError("Malformed array text: " + JSON.stringify(value));
    };
    let index = value.startsWith("[") ? value.indexOf("=") + 1 : 0;
    if (value[index] !== "{")
        malformed();
    let depth = 0;
    while (value[index + depth] === "{")
        depth++;
    if (value[index + depth] === "}" && depth === 1)
        depth = 0;
    if (depth && !dimensions.includes(depth))
        arrayDimensionError(depth, dimensions, setting);
    const list = (): unknown[] => {
        index++;
        const items: unknown[] = [];
        if (value[index] === "}") {
            index++;
            return items;
        }
        for (;;) {
            if (value[index] === "{")
                items.push(list());
            else if (value[index] === "\"") {
                let text = "";
                for (index++; value[index] !== "\""; index++) {
                    if (index >= value.length)
                        malformed();
                    text += value[index] === "\\" ? value[++index] : value[index];
                }
                index++;
                items.push(element(text));
            }
            else {
                const start = index;
                while (value[index] !== delimiter && value[index] !== "}")
                    if (++index > value.length)
                        malformed();
                const text = value.slice(start, index);
                items.push(element(text === "NULL" ? null : text));
            }
            if (value[index] !== delimiter && value[index] !== "}")
                malformed();
            if (value[index++] === "}")
                return items;
        }
    };
    const elements = list();
    return dimensions.length === 1 ? elements : { dimensions: depth || dimensions[0], elements };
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
export const returnFlexibleSql = "UPDATE arrays SET flexible = $1 WHERE id = $2 RETURNING flexible;";
export async function returnFlexible(db: pgsid.Queryable, params: ReturnFlexibleParams): Promise<pgsid.Result<ReturnFlexibleRow | undefined, pgsid.QueryError>> {
    const input1 = encodeArray(params["flexible"], encodeInt, ",", [1, 2], "flexible");
    if (input1 !== null && typeof input1 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input1.refused) };
    const input2 = encodeInt(params["id"], "id");
    if (input2 !== null && typeof input2 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input2.refused) };
    const result = await pgsid.queryResult(db, returnFlexibleSql, [input1, input2]);
    if (!result.ok)
        return result;
    const values = result.value.rows[0];
    if (values === undefined)
        return { ok: true, value: undefined };
    const row = { "flexible": decodeArray(values[0], decodeInt, ",", [1, 2], "sql.codegen.typescript.mappings.column[\"public.arrays.flexible\"].dimensions") };
    return { ok: true, value: row as ReturnFlexibleRow };
}

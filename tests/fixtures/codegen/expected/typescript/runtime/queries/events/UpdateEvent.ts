type PgsidJsonValue = null | boolean | number | string | PgsidJsonValue[] | { [key: string]: PgsidJsonValue };
interface PgsidJson<T = PgsidJsonValue> { readonly text: string; value(): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error } }
import type { UpdateEventParams, UpdateEventRow } from "../../../types/queries/events/UpdateEvent.js";
export type { UpdateEventParams, UpdateEventRow } from "../../../types/queries/events/UpdateEvent.js";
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
function jsonContainer(text: string, validate?: (value: unknown) => Error | null): PgsidJson<unknown> {
    let read: {
        value: unknown;
    } | {
        error: Error;
    } | undefined;
    const parsed = () => {
        if (!read)
            try {
                const value: unknown = JSON.parse(text);
                const error = validate?.(value) ?? null;
                read = error ? { error } : { value };
            }
            catch (error) {
                read = { error: error instanceof Error ? error : new Error(String(error)) };
            }
        return read;
    };
    return Object.assign(Object.create(null), {
        [Symbol.for("pgsid.json")]: true,
        text,
        value() {
            const result = parsed();
            return "error" in result ? { ok: false, error: result.error } : { ok: true, value: result.value };
        },
    }) as PgsidJson<unknown>;
}
function isJson(value: unknown): value is PgsidJson<unknown> {
    return typeof value === "object" && value !== null && (value as Record<symbol, unknown>)[Symbol.for("pgsid.json")] === true && typeof (value as {
        text?: unknown;
    }).text === "string";
}
function decodeJson(value: string | null): unknown {
    return value === null ? null : jsonContainer(value);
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
function checkedJson(value: unknown, validate: (value: unknown) => Error | null): unknown {
    return isJson(value) ? jsonContainer(value.text, validate) : value;
}
export const updateEventSql = "UPDATE public.events\nSET payload = $1, note = $2\nWHERE id = $3\nRETURNING id, payload, payload ->> 'score' AS score, note;";
export function isUpdateEventPayload(value: unknown): value is NonNullable<UpdateEventRow["payload"]> extends PgsidJson<infer T> ? T : never {
    return _jsonSchemas.isEventPayload(value);
}
export function validateUpdateEventPayload(value: unknown): {
    valid: boolean;
    issues: {
        path: readonly (string | number)[];
        keyword: string;
        expected: unknown;
        received: string;
        message: string;
    }[];
} {
    return _jsonSchemas.validateEventPayload(value);
}
export function isUpdateEventScore(value: unknown): value is UpdateEventRow["score"] {
    return value === null || typeof value === "string";
}
export function validateUpdateEventScore(value: unknown): {
    valid: boolean;
    issues: {
        path: readonly (string | number)[];
        keyword: string;
        expected: unknown;
        received: string;
        message: string;
    }[];
} {
    const _issues: {
        path: readonly (string | number)[];
        keyword: string;
        expected: unknown;
        received: string;
        message: string;
    }[] = [];
    const valid = value === null || _jsonSchemas.jsonSchemaHelpers._check(typeof value === "string", value, [], "type", "string", _issues);
    return { valid, issues: _issues };
}
export function isUpdateEventParamsPayloadPublicEventsPayload(value: unknown): value is NonNullable<UpdateEventParams["payload"]> extends PgsidJson<infer T> ? T : never {
    return _jsonSchemas.isEventPayload(value);
}
export function validateUpdateEventParamsPayloadPublicEventsPayload(value: unknown): {
    valid: boolean;
    issues: {
        path: readonly (string | number)[];
        keyword: string;
        expected: unknown;
        received: string;
        message: string;
    }[];
} {
    return _jsonSchemas.validateEventPayload(value);
}
export async function updateEvent(db: pgsid.Queryable, params: UpdateEventParams): Promise<pgsid.Result<UpdateEventRow | undefined, pgsid.QueryError>> {
    const jsonInput1 = encodeJson(params["payload"], "payload");
    if (jsonInput1 !== null && typeof jsonInput1 !== "string")
        return { ok: false, error: new pgsid.ConversionError(jsonInput1.refused) };
    const jsonInput1Value = jsonInput1 === null ? null : JSON.parse(jsonInput1);
    if (jsonInput1 !== null) {
        if (!isUpdateEventParamsPayloadPublicEventsPayload(jsonInput1Value))
            return { ok: false, error: new pgsid.QueryValidationError("UpdateEvent", "payload", validateUpdateEventParamsPayloadPublicEventsPayload(jsonInput1Value).issues) };
    }
    const input2 = encodeText(params["note"], "note");
    if (input2 !== null && typeof input2 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input2.refused) };
    const result = await pgsid.queryResult(db, updateEventSql, [jsonInput1, input2, encodeBigint(params["id"], "id")]);
    if (!result.ok)
        return result;
    const values = result.value.rows[0];
    if (values === undefined)
        return { ok: true, value: undefined };
    const row = { "id": decodeBigint(values[0]), "payload": decodeJson(values[1]), "score": decodeText(values[2]), "note": decodeText(values[3]) };
    row["payload"] = checkedJson(row["payload"], (value: unknown) => isUpdateEventPayload(value) ? null : new pgsid.QueryValidationError("UpdateEvent", "payload", validateUpdateEventPayload(value).issues));
    if (!isUpdateEventScore(row["score"]))
        return { ok: false, error: new pgsid.QueryValidationError("UpdateEvent", "score", validateUpdateEventScore(row["score"]).issues) };
    return { ok: true, value: row as UpdateEventRow };
}

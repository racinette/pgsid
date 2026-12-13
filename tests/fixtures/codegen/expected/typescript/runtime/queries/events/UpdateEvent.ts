type PgsidJsonValue = null | boolean | number | string | PgsidJsonValue[] | { [key: string]: PgsidJsonValue };
interface PgsidJson<T = PgsidJsonValue> { readonly text: string; value(): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: Error } }
import type { UpdateEventParams, UpdateEventRow } from "../../../types/queries/events/UpdateEvent.js";
export type { UpdateEventParams, UpdateEventRow } from "../../../types/queries/events/UpdateEvent.js";
import * as pgsid from "./pgsid/queryable.js";
export { QueryValidationError } from "./pgsid/queryable.js";
import * as _jsonSchemas from "../../jsonschemas/index.js";
import * as _checkRust from "./pgsid/check-rust/checks.js";
type EvalValue<T> = {
    readonly certain: false;
} | {
    readonly certain: true;
    readonly value: T | null;
};
function checkRawInput(row: object, name: string): unknown {
    return Object.hasOwn(row, name) ? Reflect.get(row, name) : undefined;
}
function checkInputInt8(row: object, name: string): EvalValue<bigint> {
    const value = checkRawInput(row, name);
    if (value === null)
        return { certain: true, value: null };
    return typeof value === "bigint" ? { certain: true, value } : { certain: false };
}
export type CheckFailure = {
    readonly kind: "sql";
    readonly code: string;
    readonly message: string;
} | {
    readonly kind: "database";
    readonly waits: readonly string[];
    readonly message: string;
} | {
    readonly kind: "unsupported";
    readonly message: string;
};
type CheckResult = {
    readonly ok: true;
    readonly value: boolean | null;
} | {
    readonly ok: false;
    readonly error: CheckFailure;
};
type CheckEvaluated = {
    readonly owner: string;
    readonly constraint: string;
    readonly result: CheckResult;
    readonly read?: string;
    readonly readCheck?: {
        readonly owner: string;
        readonly constraint: string;
        readonly domain: string;
    };
    readonly column?: string;
};
export type CheckEvaluation = CheckEvaluated & ({
    readonly domain: string;
} | {
    readonly relation: string | null;
});
function checkUnsupported(owner: string, constraint: string, reason: string): CheckEvaluated {
    return { owner, constraint, result: { ok: false, error: { kind: "unsupported", message: reason } } };
}
export type CheckInputError = {
    readonly kind: "conversion";
    readonly input: string;
    readonly message: string;
};
export type CheckPartitionFailure = {
    readonly kind: "partition";
    readonly owner: string;
    readonly message: string;
};
export type CheckPartitionKeyFailure = {
    readonly kind: "partition-key";
    readonly owner: string;
    readonly error: Extract<CheckFailure, {
        readonly kind: "sql";
    }>;
};
export type CheckEvaluations = {
    readonly ok: true;
    readonly value: readonly CheckEvaluation[];
} | {
    readonly ok: false;
    readonly error: CheckInputError | CheckPartitionFailure | CheckPartitionKeyFailure;
};
function checkEvaluations(items: readonly (CheckEvaluated | CheckInputError | CheckEvaluations)[], label: {
    readonly domain: string;
} | {
    readonly relation: string | null;
}): CheckEvaluations {
    const evaluations: CheckEvaluation[] = [];
    for (const item of items) {
        if ("ok" in item) {
            if (!item.ok)
                return item;
            evaluations.push(...item.value);
        }
        else if ("kind" in item)
            return { ok: false, error: item };
        else
            evaluations.push({ ...item, ...label });
    }
    return { ok: true, value: evaluations };
}
export type CheckValidationFailure = {
    readonly kind: "violation";
    readonly owner: string;
    readonly constraint: string;
    readonly domain: string;
} | {
    readonly kind: "violation";
    readonly owner: string;
    readonly constraint: string;
    readonly relation: string | null;
} | {
    readonly kind: "evaluation";
    readonly owner: string;
    readonly constraint: string;
    readonly error: Extract<CheckFailure, {
        readonly kind: "sql";
    }>;
    readonly read?: string;
    readonly column?: string;
} | CheckPartitionFailure | CheckPartitionKeyFailure | CheckInputError;
export type CheckValidationResult = {
    readonly ok: true;
    readonly value: void;
} | {
    readonly ok: false;
    readonly error: CheckValidationFailure;
};
function checkFirstFailure(evaluated: CheckEvaluations): CheckValidationResult {
    if (!evaluated.ok)
        return evaluated;
    for (const evaluation of evaluated.value) {
        const { owner, constraint, result, read, readCheck, column } = evaluation;
        if (result.ok) {
            if (result.value === false)
                return { ok: false, error: "domain" in evaluation ? { kind: "violation", owner, constraint, domain: evaluation.domain } : { kind: "violation", owner, constraint, relation: evaluation.relation } };
        }
        else if (result.error.kind === "sql" && readCheck !== undefined)
            return { ok: false, error: { kind: "violation", owner: readCheck.owner, constraint: readCheck.constraint, domain: readCheck.domain } };
        else if (result.error.kind === "sql")
            return { ok: false, error: { kind: "evaluation", owner, constraint, error: result.error, ...(read === undefined ? {} : { read }), ...(column === undefined ? {} : { column }) } };
        else
            return { ok: true, value: undefined };
    }
    return { ok: true, value: undefined };
}
function checkReadFirst(before: CheckEvaluations, columns: readonly (readonly [
    string,
    CheckEvaluations | null
])[], after: CheckEvaluations): CheckEvaluations {
    const stages = columns.flatMap(([, stage]) => (stage === null ? [] : [stage]));
    for (const evaluated of [before, ...stages, after])
        if (!evaluated.ok && evaluated.error.kind === "conversion")
            return evaluated;
    const results = [before, ...stages, after].flatMap(evaluated => (evaluated.ok ? evaluated.value : []));
    const names = new Set(columns.map(([name]) => name));
    const reading = ({ read, result }: CheckEvaluation, name?: string) => read !== undefined && !result.ok && (name === undefined ? names.has(read) : read === name);
    const unread = (evaluated: CheckEvaluations) => (evaluated.ok ? evaluated.value.filter(evaluation => !reading(evaluation)) : []);
    const ordered = unread(before);
    for (const [name, stage] of columns) {
        const failed = results.filter(evaluation => reading(evaluation, name));
        ordered.push(...failed.filter(({ result }) => !result.ok && result.error.kind !== "sql"), ...failed.filter(({ result }) => !result.ok && result.error.kind === "sql"));
        if (stage !== null)
            ordered.push(...unread(stage));
    }
    if (!after.ok)
        return ordered.some(({ result }) => !result.ok || result.value === false) ? { ok: true, value: ordered } : after;
    return { ok: true, value: [...ordered, ...unread(after)] };
}
function checkChecksAlone(evaluated: CheckEvaluations): CheckEvaluations {
    return evaluated.ok ? { ok: true, value: evaluated.value.filter(({ column }) => column === undefined) } : evaluated;
}
function checkNotNull(row: object, owner: string, constraint: string, name: string, message: string, filled: boolean): CheckEvaluated {
    const value = Object.hasOwn(row, name) ? Reflect.get(row, name) : undefined;
    const result: CheckResult = value === null ? { ok: false, error: { kind: "sql", code: "23502", message } } : value !== undefined || filled ? { ok: true, value: true } : { ok: false, error: { kind: "database", waits: [], message: "The value of " + name + " is left to the database, which may hold NULL." } };
    return { owner, constraint, result, column: name };
}
function checkColumnDomain(row: object, name: string, evaluate: (value: never) => CheckEvaluations): CheckEvaluations {
    const evaluated = evaluate((Object.hasOwn(row, name) ? { value: Reflect.get(row, name) } : {}) as never);
    if (!evaluated.ok)
        return { ok: false, error: { kind: "conversion", input: name, message: "CHECK input " + name + " holds a malformed value" } };
    return { ok: true, value: evaluated.value.map(evaluation => (evaluation.read === undefined ? evaluation : { ...evaluation, read: name })) };
}
function checkUnsent(evaluated: CheckEvaluations): CheckInputError | undefined {
    return !evaluated.ok && evaluated.error.kind === "conversion" ? evaluated.error : undefined;
}
type CheckReadFailure = Exclude<CheckFailure, {
    readonly kind: "sql";
}> | (Extract<CheckFailure, {
    readonly kind: "sql";
}> & {
    readonly owner?: string;
    readonly constraint?: string;
});
function checkReading(evaluated: CheckEvaluations): CheckReadFailure | undefined {
    let failed: CheckReadFailure | undefined;
    if (evaluated.ok)
        for (const { result, read, readCheck } of evaluated.value)
            if (read !== undefined && !result.ok) {
                if (result.error.kind !== "sql")
                    return result.error;
                failed ??= readCheck === undefined ? result.error : { ...result.error, owner: readCheck.owner, constraint: readCheck.constraint };
            }
    return failed;
}
function checkUndecided(evaluated: CheckEvaluations): boolean {
    if (evaluated.ok)
        for (const { result } of evaluated.value) {
            if (result.ok ? result.value === false : result.error.kind === "sql")
                return false;
            if (!result.ok)
                return true;
        }
    return false;
}
function checkRustInvalid(name?: string): never { throw new TypeError(name === undefined ? "CHECK input holds a malformed value" : "CHECK input " + name + " holds a malformed value"); }
class CheckReadFault {
    constructor(readonly failure: CheckFailure | CheckInputError, readonly input?: string, readonly check?: {
        readonly owner: string;
        readonly constraint: string;
        readonly domain: string;
    }) { }
}
function checkRustSqlFault(code: string, message: string): CheckReadFault {
    return new CheckReadFault({ kind: "sql", code, message });
}
function checkRustErrorFault(error: _checkRust.SqlError): CheckReadFault {
    return checkRustSqlFault(error.state.toString(36).toUpperCase().padStart(5, "0"), _checkRust.sqlErrorMessage(error).message);
}
function checkRustUndecidedFault(name: string, kind: "database" | "unsupported"): CheckReadFault {
    return new CheckReadFault(kind === "database" ? { kind: "database", waits: [], message: "How the server reads the value given for " + name + " depends on the database or the session." } : { kind: "unsupported", message: "The evaluator does not read the value given for " + name + "." });
}
function checkRustRead<T extends {
    kind: string;
}>(row: object, name: string, value: T | CheckReadFault): T | CheckReadFault {
    if (value instanceof CheckReadFault)
        return value.input === undefined ? new CheckReadFault(value.failure, name, value.check) : value;
    if (value.kind === "Error")
        return new CheckReadFault(checkRustErrorFault((value as unknown as {
            value: _checkRust.SqlError;
        }).value).failure, name);
    if ((value.kind === "Unknown" || value.kind === "Unimplemented") && Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined)
        return new CheckReadFault(checkRustUndecidedFault(name, value.kind === "Unknown" ? "database" : "unsupported").failure, name);
    return value;
}
function checkRustOutOfRange(value: bigint, type: string): CheckReadFault {
    return checkRustSqlFault("22003", "value \"" + value + "\" is out of range for type " + type);
}
function checkRustInt8(row: object, name: string): _checkRust.Int8Value | CheckReadFault {
    const input = checkInputInt8(row, name);
    if (!input.certain)
        return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInvalid(name) : _checkRust.int8Unknown();
    if (input.value === null)
        return _checkRust.int8Null();
    if (input.value < -9223372036854775808n || input.value > 9223372036854775807n)
        return checkRustOutOfRange(input.value, "bigint");
    return _checkRust.makeInt8Value(input.value);
}
const checkUnsupportedReason = "An evaluated expression is not supported by the evaluator.";
const checkDatabaseReason = "The check depends on the database or the session.";
function checkDatabaseReasonFor(row: object, inputs: readonly string[], hint: string): string {
    const omitted = [...new Set(inputs)].filter(name => !Object.hasOwn(row, name) || Reflect.get(row, name) === undefined);
    if (omitted.length === 0)
        return hint || checkDatabaseReason;
    return "The check reads the omitted " + (omitted.length === 1 ? "input " : "inputs ") + omitted.join(", ") + ".";
}
function checkRustOutcome(value: _checkRust.CheckOutcome, row: object, inputs: readonly string[], hint: string, reason?: string, waits: readonly string[] = []): CheckResult {
    switch (value.kind) {
        case "True": return { ok: true, value: true };
        case "False": return { ok: true, value: false };
        case "Null": return { ok: true, value: null };
        case "Unknown": return { ok: false, error: { kind: "database", waits, message: reason ?? checkDatabaseReasonFor(row, inputs, hint) } };
        case "Unimplemented": return { ok: false, error: { kind: "unsupported", message: reason ?? checkUnsupportedReason } };
        case "Error": return {
            ok: false,
            error: { kind: "sql", code: value.value.state.toString(36).toUpperCase().padStart(5, "0"), message: _checkRust.sqlErrorMessage(value.value).message },
        };
    }
    throw new Error("invalid Rust CHECK outcome");
}
function checkRustLengthReason(outcome: _checkRust.CheckOutcome, refused: number): string | undefined {
    if (outcome.kind !== "Unknown" || _checkRust.engineLengthRefused() === refused)
        return undefined;
    const description = _checkRust.checkRequirementMessage(_checkRust.checkEngineLengthRequirement());
    return description.kind === "Value" ? description.value.trimEnd() : undefined;
}
function checkRustEvaluate(owner: string, constraint: string, row: object, inputs: readonly string[], evaluate: () => _checkRust.CheckOutcome | CheckReadFault, hint = ""): CheckEvaluated | CheckInputError {
    const refused = _checkRust.engineLengthRefused();
    const value = evaluate();
    if (value instanceof CheckReadFault)
        return value.failure.kind === "conversion" ? value.failure : { owner, constraint, result: { ok: false, error: value.failure }, ...(value.input === undefined ? {} : { read: value.input }), ...(value.check === undefined ? {} : { readCheck: value.check }) };
    return { owner, constraint, result: checkRustOutcome(value, row, inputs, hint, checkRustLengthReason(value, refused)) };
}
function evaluatePublicEventsChecksFilled(row: object, filled: readonly string[], kept: readonly string[] = []): CheckEvaluations {
    return checkReadFirst(checkEvaluations([], { relation: "events" }), [
        ["id", kept.includes("id") ? null : checkColumnDomain(row, "id", evaluatePublicEventIdDomainConstraints)],
        ["default_id", kept.includes("default_id") ? null : checkColumnDomain(row, "default_id", evaluatePublicDefaultEventIdDomainConstraints)],
        ["account_id", null],
        ["state", null],
        ["states", null],
        ["payload", null],
        ["audit", null],
        ["metadata", null],
        ["note", null],
        ["created_at", null]
    ], checkEvaluations([
        checkNotNull(row, "public.events", "events_id_not_null", "id", "null value in column \"id\" of relation \"events\" violates not-null constraint", filled.includes("id")),
        checkNotNull(row, "public.events", "events_state_not_null", "state", "null value in column \"state\" of relation \"events\" violates not-null constraint", filled.includes("state")),
        checkNotNull(row, "public.events", "events_payload_not_null", "payload", "null value in column \"payload\" of relation \"events\" violates not-null constraint", filled.includes("payload")),
        checkNotNull(row, "public.events", "events_created_at_not_null", "created_at", "null value in column \"created_at\" of relation \"events\" violates not-null constraint", filled.includes("created_at"))
    ], { relation: "events" }));
}
export function evaluatePublicEventsConstraints(row: object): CheckEvaluations {
    return evaluatePublicEventsChecksFilled(row, ["state", "created_at"]);
}
export function evaluatePublicEventsChecks(row: object): CheckEvaluations {
    return checkChecksAlone(evaluatePublicEventsConstraints(row));
}
export function validatePublicEventsChecks(row: object): CheckValidationResult {
    return checkFirstFailure(evaluatePublicEventsConstraints(row));
}
export function evaluatePublicEventIdDomainConstraints(row: object): CheckEvaluations {
    return checkReadFirst(checkEvaluations([], { domain: "event_id" }), [["value", null]], checkEvaluations([
        checkNotNull(row, "public.event_id", "NOT NULL", "value", "domain event_id does not allow null values", false),
        checkRustEvaluate("public.event_id", "event_id_check", row, ["value"], () => {
            const read0 = checkRustRead(row, "value", checkRustInt8(row, "value"));
            if (read0 instanceof CheckReadFault)
                return read0;
            return _checkRust.evaluateCheckPublicDomainEventIdEventIdCheckHcydw(read0);
        })
    ], { domain: "event_id" }));
}
export function evaluatePublicEventIdDomainChecks(row: object): CheckEvaluations {
    return checkChecksAlone(evaluatePublicEventIdDomainConstraints(row));
}
export function validatePublicEventIdDomainChecks(row: object): CheckValidationResult {
    return checkFirstFailure(evaluatePublicEventIdDomainConstraints(row));
}
export function evaluatePublicDefaultEventIdDomainConstraints(row: object): CheckEvaluations {
    return checkReadFirst(checkEvaluations([], { domain: "default_event_id" }), [["value", null]], checkEvaluations([
        checkNotNull(row, "public.default_event_id", "NOT NULL", "value", "domain default_event_id does not allow null values", false),
        checkRustEvaluate("public.event_id", "event_id_check", row, ["value"], () => {
            const read0 = checkRustRead(row, "value", checkRustInt8(row, "value"));
            if (read0 instanceof CheckReadFault)
                return read0;
            return _checkRust.evaluateCheckPublicDomainDefaultEventIdFromPublicEventIdEventIdCheckH7azw(read0);
        })
    ], { domain: "default_event_id" }));
}
export function evaluatePublicDefaultEventIdDomainChecks(row: object): CheckEvaluations {
    return checkChecksAlone(evaluatePublicDefaultEventIdDomainConstraints(row));
}
export function validatePublicDefaultEventIdDomainChecks(row: object): CheckValidationResult {
    return checkFirstFailure(evaluatePublicDefaultEventIdDomainConstraints(row));
}
function encodeInvalid(name: string, type: string): never {
    throw new TypeError("Parameter " + name + " holds a malformed " + type + " value");
}
function encodeRefused(name: string, type: string): {
    readonly refused: string;
} {
    return { refused: "Parameter " + name + " holds a malformed " + type + " value" };
}
function encodedBytesRefusal(text: string | null, clientUtf8: boolean, serverEncoding: boolean | "SQL_ASCII" | "LATIN1"): string | {
    readonly code: string;
    readonly message: string;
} | null | undefined {
    if (text === null)
        return null;
    if (serverEncoding === "SQL_ASCII" || serverEncoding === "LATIN1") {
        const nul = text.indexOf(String.fromCharCode(0));
        if (!clientUtf8)
            return nul >= 0 || /[^\u0000-\u007f]/u.test(text) ? undefined : null;
        if (serverEncoding === "SQL_ASCII")
            return nul < 0 ? null : "invalid byte sequence for encoding \"UTF8\": 0x00";
        for (let i = 0; i < text.length; i++) {
            const cp = text.codePointAt(i)!;
            if (cp === 0)
                return "invalid byte sequence for encoding \"UTF8\": 0x00";
            if (cp > 255) {
                const bytes = cp <= 2047 ? [192 | (cp >> 6), 128 | (cp & 63)] : cp <= 65535 ? [224 | (cp >> 12), 128 | ((cp >> 6) & 63), 128 | (cp & 63)] : [240 | (cp >> 18), 128 | ((cp >> 12) & 63), 128 | ((cp >> 6) & 63), 128 | (cp & 63)];
                return {
                    code: "22P05",
                    message: "character with byte sequence " + bytes.map(b => "0x" + b.toString(16).padStart(2, "0")).join(" ") + " in encoding \"UTF8\" has no equivalent in encoding \"LATIN1\"",
                };
            }
            if (cp > 65535)
                i++;
        }
        return null;
    }
    const nul = text.indexOf(String.fromCharCode(0));
    if (!(clientUtf8 && serverEncoding) && /[^\u0000-\u007f]/u.test(nul < 0 ? text : text.slice(0, nul)))
        return undefined;
    if (nul < 0)
        return null;
    return clientUtf8 ? "invalid byte sequence for encoding \"UTF8\": 0x00" : undefined;
}
function encodedIntegerRefusal(text: string | null, low: bigint, high: bigint, type: string): string | null | undefined {
    if (text === null)
        return null;
    if (!/^-?[0-9]+$/u.test(text))
        return undefined;
    const value = BigInt(text);
    return value < low || value > high ? "value \"" + text + "\" is out of range for type " + type : null;
}
function jsonNestingDepth(text: string): number {
    let depth = 0, max = 0, inString = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (inString) {
            if (ch === "\\")
                i++;
            else if (ch === "\"")
                inString = false;
        }
        else if (ch === "\"")
            inString = true;
        else if (ch === "[" || ch === "{") {
            if (++depth > max)
                max = depth;
        }
        else if (ch === "]" || ch === "}")
            depth--;
    }
    return max;
}
function encodedJsonbRefusal(text: string | null, serverUtf8: boolean): {
    readonly code: string;
    readonly message: string;
} | null | undefined {
    if (text === null)
        return null;
    if (jsonNestingDepth(text) > 1000)
        return undefined;
    try {
        JSON.parse(text);
    }
    catch {
        return /\\u0000/iu.test(text) ? undefined : { code: "22P02", message: "invalid input syntax for type json" };
    }
    for (let i = 0; i < text.length; i++) {
        const ch = text[i]!;
        if (ch === "\"") {
            for (i++; i < text.length && text[i] !== "\""; i++) {
                if (text[i] === "\\") {
                    i++;
                    if (text[i] === "u") {
                        const code = parseInt(text.slice(i + 1, i + 5), 16);
                        i += 4;
                        if (code === 0)
                            return { code: "22P05", message: "unsupported Unicode escape sequence" };
                        if (code >= 55296 && code <= 56319) {
                            if (text[i + 1] !== "\\" || text[i + 2] !== "u")
                                return { code: "22P02", message: "invalid input syntax for type json" };
                            const low = parseInt(text.slice(i + 3, i + 7), 16);
                            if (low < 56320 || low > 57343)
                                return { code: "22P02", message: "invalid input syntax for type json" };
                            i += 6;
                            if (!serverUtf8)
                                return undefined;
                        }
                        else if (code >= 56320 && code <= 57343) {
                            return { code: "22P02", message: "invalid input syntax for type json" };
                        }
                        else if (code >= 128 && !serverUtf8) {
                            return undefined;
                        }
                    }
                }
            }
        }
        else if (ch === "-" || (ch >= "0" && ch <= "9")) {
            const start = i;
            while (i < text.length && /[0-9eE.+-]/u.test(text[i]!))
                i++;
            const token = text.slice(start, i);
            i--;
            const parts = /^-?([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/u.exec(token);
            if (!parts)
                return undefined;
            const intPart = parts[1]!.replace(/^0+/u, ""), fracPart = parts[2] ?? "";
            const exp = parts[3] ? Number(parts[3]) : 0;
            if (!Number.isSafeInteger(exp) || Math.abs(exp) > 16000 || intPart.length > 131072 || fracPart.length > 16383) {
                const nonzero = intPart.length > 0 || /[1-9]/u.test(fracPart);
                if (!nonzero && Math.abs(exp) <= 16383)
                    continue;
                if (nonzero && (intPart.length > 0 ? intPart.length - 1 + exp : -(fracPart.search(/[1-9]/u) + 1) + exp) >= 131072)
                    return { code: "22003", message: "value overflows numeric format" };
                return undefined;
            }
        }
    }
    return null;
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
export async function updateEvent(db: pgsid.Queryable, params: UpdateEventParams): Promise<pgsid.Result<UpdateEventRow | undefined, pgsid.QueryError> | pgsid.ParameterReadingFailure> {
    const jsonInput1 = encodeJson(params["payload"], "payload");
    if (jsonInput1 !== null && typeof jsonInput1 !== "string")
        return { ok: false, error: new pgsid.ConversionError(jsonInput1.refused) };
    const jsonInput1Value = jsonInput1 === null ? null : JSON.parse(jsonInput1);
    const input2 = encodeText(params["note"], "note");
    if (input2 !== null && typeof input2 !== "string")
        return { ok: false, error: new pgsid.ConversionError(input2.refused) };
    const input3 = encodeBigint(params["id"], "id");
    reading: {
        const refused1 = encodedBytesRefusal(jsonInput1, false, false);
        if (refused1 === undefined)
            break reading;
        if (refused1 !== null)
            return { ok: false, error: new pgsid.SqlError("22021", refused1 as string), parameter: "payload" };
        const input1Refused = encodedJsonbRefusal(jsonInput1, false);
        if (input1Refused === undefined)
            break reading;
        if (input1Refused !== null)
            return { ok: false, error: new pgsid.SqlError(input1Refused.code, input1Refused.message), parameter: "payload" };
        const refused2 = encodedBytesRefusal(input2, false, false);
        if (refused2 === undefined)
            break reading;
        if (refused2 !== null)
            return { ok: false, error: new pgsid.SqlError("22021", refused2 as string), parameter: "note" };
        const refused3 = encodedBytesRefusal(input3, false, false);
        if (refused3 === undefined)
            break reading;
        if (refused3 !== null)
            return { ok: false, error: new pgsid.SqlError("22021", refused3 as string), parameter: "id" };
        const input3Refused = encodedIntegerRefusal(input3, -9223372036854775808n, 9223372036854775807n, "bigint");
        if (input3Refused === undefined)
            break reading;
        if (input3Refused !== null)
            return { ok: false, error: new pgsid.SqlError("22003", input3Refused), parameter: "id" };
        const checked1 = evaluatePublicEventsChecksFilled({ "payload": params["payload"] === null || params["payload"] === undefined ? null : undefined }, ["id", "state", "created_at", ...params["payload"] === null || params["payload"] === undefined ? [] : ["payload"]], ["id", "default_id", "account_id", "state", "states", "audit", "metadata", "created_at"]);
        if (checkUndecided(checked1))
            break reading;
        {
            const validation = checkFirstFailure(checked1);
            if (!validation.ok) {
                const failed = validation.error;
                if (failed.kind === "conversion")
                    return { ok: false, error: new pgsid.ConversionError(failed.message, failed) };
                if (failed.kind === "evaluation")
                    return { ok: false, error: failed.read === undefined ? failed.column === undefined ? new pgsid.SqlError(failed.error.code, failed.error.message, failed.owner, failed.constraint) : new pgsid.SqlError(failed.error.code, failed.error.message, failed.owner) : new pgsid.SqlError(failed.error.code, failed.error.message) };
                if (failed.kind === "partition")
                    return { ok: false, error: new pgsid.SqlError("23514", failed.message, failed.owner) };
                if (failed.kind === "partition-key")
                    return { ok: false, error: new pgsid.SqlError(failed.error.code, failed.error.message, failed.owner) };
                if ("domain" in failed)
                    return { ok: false, error: new pgsid.SqlError("23514", "value for domain " + failed.domain + " violates check constraint \"" + failed.constraint + "\"", failed.owner, failed.constraint) };
                if (failed.relation !== null)
                    return { ok: false, error: new pgsid.SqlError("23514", "new row for relation \"" + failed.relation + "\" violates check constraint \"" + failed.constraint + "\"", failed.owner, failed.constraint) };
                break reading;
            }
        }
    }
    if (jsonInput1 !== null) {
        if (!isUpdateEventParamsPayloadPublicEventsPayload(jsonInput1Value))
            return { ok: false, error: new pgsid.QueryValidationError("UpdateEvent", "payload", validateUpdateEventParamsPayloadPublicEventsPayload(jsonInput1Value).issues) };
    }
    const result = await pgsid.queryResult(db, updateEventSql, [jsonInput1, input2, input3]);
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

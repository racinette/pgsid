import * as _checkRust from "./checks-rust/checks.js";
import type { DefaultEventId, EventId } from "./domains.js";
type EvalValue<T> = {
    readonly certain: false;
    readonly unimplemented?: true;
} | {
    readonly certain: true;
    readonly value: T | null;
};
type EvalBool = EvalValue<boolean>;
function evalBoolCertain(value: boolean | null): EvalBool { return { certain: true, value }; }
function evalBoolUncertain(): EvalBool { return { certain: false }; }
function evalBoolUnimplemented(): EvalBool { return { certain: false, unimplemented: true }; }
function checkRawInput(row: object, name: string): unknown {
    return Object.hasOwn(row, name) ? Reflect.get(row, name) : undefined;
}
function checkInputInt8(row: object, name: string): EvalValue<bigint> {
    const value = checkRawInput(row, name);
    if (value === null)
        return { certain: true, value: null };
    return typeof value === "bigint" ? { certain: true, value } : { certain: false };
}
type CheckResult = EvalBool | {
    readonly certain: true;
    readonly error: string;
    readonly message?: string;
    readonly value?: never;
};
type CheckEvaluation = {
    readonly owner: string;
    readonly constraint: string;
    readonly result: CheckResult;
    readonly message?: string;
};
const checkUndecidedInput = new Error("undecided CHECK input");
const checkUnsupportedInput = new Error("unsupported CHECK input");
function checkEvaluation(owner: string, constraint: string, evaluate: () => CheckResult, unknownMessage: string): CheckEvaluation {
    let result: CheckResult;
    try {
        result = evaluate();
    }
    catch (error) {
        if (error === checkUndecidedInput)
            result = { certain: false };
        else if (error === checkUnsupportedInput)
            result = { certain: false, unimplemented: true };
        else if (!(error instanceof Error) || !("code" in error) || typeof error.code !== "string" || !/^[A-Z0-9]{5}$/.test(error.code))
            throw error;
        else
            result = { certain: true, error: error.code, message: error.message };
    }
    if (!result.certain)
        return { owner, constraint, result, message: unknownMessage };
    if ("error" in result)
        return {
            owner,
            constraint,
            result: { certain: true, error: result.error },
            message: result.message ?? "SQL evaluation failed",
        };
    return { owner, constraint, result };
}
function checkRustInvalid(name?: string): never { throw new TypeError(name === undefined ? "CHECK input holds a malformed value" : "CHECK input " + name + " holds a malformed value"); }
function checkRustRead<T extends {
    kind: string;
}>(row: object, name: string, value: T): T {
    if (value.kind === "Error")
        throw checkRustSqlError((value as unknown as {
            value: _checkRust.SqlError;
        }).value);
    if ((value.kind === "Unknown" || value.kind === "Unimplemented") && Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined)
        throw value.kind === "Unknown" ? checkUndecidedInput : checkUnsupportedInput;
    return value;
}
function checkRustSqlError(error: _checkRust.SqlError): Error {
    return Object.assign(new Error(_checkRust.sqlErrorMessage(error).message), { code: error.state.toString(36).toUpperCase().padStart(5, "0") });
}
function checkRustOutOfRange(value: bigint, type: string): never {
    throw Object.assign(new Error("value \"" + value + "\" is out of range for type " + type), { code: "22003" });
}
function checkRustInt8(row: object, name: string): _checkRust.Int8Value {
    const input = checkInputInt8(row, name);
    if (!input.certain)
        return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInvalid(name) : _checkRust.int8Unknown();
    if (input.value === null)
        return _checkRust.int8Null();
    if (input.value < -9223372036854775808n || input.value > 9223372036854775807n)
        return checkRustOutOfRange(input.value, "bigint");
    return _checkRust.makeInt8Value(input.value);
}
function checkRustOutcome(value: _checkRust.CheckOutcome): CheckResult {
    switch (value.kind) {
        case "True": return evalBoolCertain(true);
        case "False": return evalBoolCertain(false);
        case "Null": return evalBoolCertain(null);
        case "Unknown": return evalBoolUncertain();
        case "Unimplemented": return evalBoolUnimplemented();
        case "Error": return {
            certain: true,
            error: value.value.state.toString(36).toUpperCase().padStart(5, "0"),
            message: _checkRust.sqlErrorMessage(value.value).message,
        };
    }
    throw new Error("invalid Rust CHECK outcome");
}
export type PublicDefaultEventIdCheckInput = {
    value?: DefaultEventId | null;
};
export type PublicEventIdCheckInput = {
    value?: EventId | null;
};
export function evaluatePublicDefaultEventIdDomainChecks(row: PublicDefaultEventIdCheckInput) {
    return [
        checkEvaluation("public.event_id", "event_id_check", () => checkRustOutcome(_checkRust.evaluateCheckPublicDomainDefaultEventIdFromPublicEventIdEventIdCheckH7azw(checkRustRead(row, "value", checkRustInt8(row, "value")))), "A required input is unavailable, or its value or an evaluated expression is not supported.")
    ];
}
export function evaluatePublicEventIdDomainChecks(row: PublicEventIdCheckInput) {
    return [
        checkEvaluation("public.event_id", "event_id_check", () => checkRustOutcome(_checkRust.evaluateCheckPublicDomainEventIdEventIdCheckHcydw(checkRustRead(row, "value", checkRustInt8(row, "value")))), "A required input is unavailable, or its value or an evaluated expression is not supported.")
    ];
}

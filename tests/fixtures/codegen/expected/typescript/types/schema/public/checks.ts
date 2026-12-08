import * as _checkRust from "./checks-rust/checks.js";
import type { InferSelect } from "../helpers.js";
import type { Events } from "./tables.js";
import type { DefaultEventId, EventId } from "./domains.js";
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
export type CheckEvaluations = {
    readonly ok: true;
    readonly value: readonly CheckEvaluation[];
} | {
    readonly ok: false;
    readonly error: CheckInputError | CheckPartitionFailure;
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
} | CheckPartitionFailure | CheckInputError;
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
    const failed = (evaluation: CheckEvaluation): CheckValidationResult | undefined => {
        const { owner, constraint, result, read } = evaluation;
        if (result.ok)
            return result.value === false ? { ok: false, error: "domain" in evaluation ? { kind: "violation", owner, constraint, domain: evaluation.domain } : { kind: "violation", owner, constraint, relation: evaluation.relation } } : undefined;
        return result.error.kind === "sql" ? { ok: false, error: { kind: "evaluation", owner, constraint, error: result.error, ...(read === undefined ? {} : { read }) } } : { ok: true, value: undefined };
    };
    for (const [index, evaluation] of evaluated.value.entries()) {
        const failure = failed(evaluation);
        if (failure === undefined)
            continue;
        if (evaluation.read !== undefined || "domain" in evaluation)
            return failure;
        const reads = evaluated.value.slice(index + 1).filter(later => later.read !== undefined && !later.result.ok);
        return reads.length > 0 && reads.every(later => !later.result.ok && later.result.error.kind === "sql") ? failed(reads[0]!)! : failure;
    }
    return { ok: true, value: undefined };
}
function checkColumnDomain(row: object, name: string, evaluate: (value: never) => CheckEvaluations): CheckEvaluations {
    const evaluated = evaluate((Object.hasOwn(row, name) ? { value: Reflect.get(row, name) } : {}) as never);
    if (!evaluated.ok)
        return { ok: false, error: { kind: "conversion", input: name, message: "CHECK input " + name + " holds a malformed value" } };
    return { ok: true, value: evaluated.value.map(evaluation => (evaluation.read === undefined ? evaluation : { ...evaluation, read: name })) };
}
function checkRustInvalid(name?: string): never { throw new TypeError(name === undefined ? "CHECK input holds a malformed value" : "CHECK input " + name + " holds a malformed value"); }
class CheckReadFault {
    constructor(readonly failure: CheckFailure | CheckInputError, readonly input?: string) { }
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
        return value.input === undefined ? new CheckReadFault(value.failure, name) : value;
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
        return value.failure.kind === "conversion" ? value.failure : { owner, constraint, result: { ok: false, error: value.failure }, ...(value.input === undefined ? {} : { read: value.input }) };
    return { owner, constraint, result: checkRustOutcome(value, row, inputs, hint, checkRustLengthReason(value, refused)) };
}
export type PublicEventsCheckInput = {
    [K in keyof InferSelect<Events>]?: InferSelect<Events>[K] | null;
};
export type PublicDefaultEventIdCheckInput = {
    value?: DefaultEventId | null;
};
export type PublicEventIdCheckInput = {
    value?: EventId | null;
};
export function evaluatePublicEventsChecks(row: PublicEventsCheckInput): CheckEvaluations {
    return checkEvaluations([
        checkColumnDomain(row, "id", evaluatePublicEventIdDomainChecks),
        checkColumnDomain(row, "default_id", evaluatePublicDefaultEventIdDomainChecks)
    ], { relation: "events" });
}
export function validatePublicEventsChecks(row: PublicEventsCheckInput): CheckValidationResult {
    return checkFirstFailure(evaluatePublicEventsChecks(row));
}
export type PublicEventsCheckRow = {
    [K in keyof PublicEventsCheckInput]-?: Exclude<PublicEventsCheckInput[K], undefined>;
};
export function validatePublicEventsRow(row: PublicEventsCheckRow): CheckValidationResult {
    return validatePublicEventsChecks(row);
}
export function evaluatePublicDefaultEventIdDomainChecks(row: PublicDefaultEventIdCheckInput): CheckEvaluations {
    return checkEvaluations([
        checkRustEvaluate("public.event_id", "event_id_check", row, ["value"], () => {
            const read0 = checkRustRead(row, "value", checkRustInt8(row, "value"));
            if (read0 instanceof CheckReadFault)
                return read0;
            return _checkRust.evaluateCheckPublicDomainDefaultEventIdFromPublicEventIdEventIdCheckH7azw(read0);
        })
    ], { domain: "default_event_id" });
}
export function validatePublicDefaultEventIdDomainChecks(row: PublicDefaultEventIdCheckInput): CheckValidationResult {
    return checkFirstFailure(evaluatePublicDefaultEventIdDomainChecks(row));
}
export function evaluatePublicEventIdDomainChecks(row: PublicEventIdCheckInput): CheckEvaluations {
    return checkEvaluations([
        checkRustEvaluate("public.event_id", "event_id_check", row, ["value"], () => {
            const read0 = checkRustRead(row, "value", checkRustInt8(row, "value"));
            if (read0 instanceof CheckReadFault)
                return read0;
            return _checkRust.evaluateCheckPublicDomainEventIdEventIdCheckHcydw(read0);
        })
    ], { domain: "event_id" });
}
export function validatePublicEventIdDomainChecks(row: PublicEventIdCheckInput): CheckValidationResult {
    return checkFirstFailure(evaluatePublicEventIdDomainChecks(row));
}

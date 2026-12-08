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
        const { owner, constraint, result, read, column } = evaluation;
        if (result.ok) {
            if (result.value === false)
                return { ok: false, error: "domain" in evaluation ? { kind: "violation", owner, constraint, domain: evaluation.domain } : { kind: "violation", owner, constraint, relation: evaluation.relation } };
        }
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
function evaluatePublicEventsChecksFilled(row: PublicEventsCheckInput, filled: readonly string[]): CheckEvaluations {
    return checkReadFirst(checkEvaluations([], { relation: "events" }), [
        ["id", checkColumnDomain(row, "id", evaluatePublicEventIdDomainConstraints)],
        ["default_id", checkColumnDomain(row, "default_id", evaluatePublicDefaultEventIdDomainConstraints)]
    ], checkEvaluations([
        checkNotNull(row, "public.events", "events_id_not_null", "id", "null value in column \"id\" of relation \"events\" violates not-null constraint", filled.includes("id")),
        checkNotNull(row, "public.events", "events_state_not_null", "state", "null value in column \"state\" of relation \"events\" violates not-null constraint", filled.includes("state")),
        checkNotNull(row, "public.events", "events_payload_not_null", "payload", "null value in column \"payload\" of relation \"events\" violates not-null constraint", filled.includes("payload")),
        checkNotNull(row, "public.events", "events_created_at_not_null", "created_at", "null value in column \"created_at\" of relation \"events\" violates not-null constraint", filled.includes("created_at"))
    ], { relation: "events" }));
}
export function evaluatePublicEventsConstraints(row: PublicEventsCheckInput): CheckEvaluations {
    return evaluatePublicEventsChecksFilled(row, ["state", "created_at"]);
}
export function evaluatePublicEventsChecks(row: PublicEventsCheckInput): CheckEvaluations {
    return checkChecksAlone(evaluatePublicEventsConstraints(row));
}
export function validatePublicEventsChecks(row: PublicEventsCheckInput): CheckValidationResult {
    return checkFirstFailure(evaluatePublicEventsConstraints(row));
}
export type PublicEventsCheckRow = {
    [K in keyof PublicEventsCheckInput]-?: Exclude<PublicEventsCheckInput[K], undefined>;
};
export function validatePublicEventsRow(row: PublicEventsCheckRow): CheckValidationResult {
    return validatePublicEventsChecks(row);
}
export function evaluatePublicDefaultEventIdDomainConstraints(row: PublicDefaultEventIdCheckInput): CheckEvaluations {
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
export function evaluatePublicDefaultEventIdDomainChecks(row: PublicDefaultEventIdCheckInput): CheckEvaluations {
    return checkChecksAlone(evaluatePublicDefaultEventIdDomainConstraints(row));
}
export function validatePublicDefaultEventIdDomainChecks(row: PublicDefaultEventIdCheckInput): CheckValidationResult {
    return checkFirstFailure(evaluatePublicDefaultEventIdDomainConstraints(row));
}
export function evaluatePublicEventIdDomainConstraints(row: PublicEventIdCheckInput): CheckEvaluations {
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
export function evaluatePublicEventIdDomainChecks(row: PublicEventIdCheckInput): CheckEvaluations {
    return checkChecksAlone(evaluatePublicEventIdDomainConstraints(row));
}
export function validatePublicEventIdDomainChecks(row: PublicEventIdCheckInput): CheckValidationResult {
    return checkFirstFailure(evaluatePublicEventIdDomainConstraints(row));
}

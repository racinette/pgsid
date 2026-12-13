import * as _checkRust from "./checks-rust/checks.js";
import type { InferSelect } from "../helpers.js";
import type { Events } from "./tables.js";
import type { EventId as PublicEventId } from "../public/domains.js";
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
function checkTextKnown(row: object, name: string): boolean {
    const value = checkRawInput(row, name);
    return value === null || typeof value === "string";
}
function checkTextValue(row: object, name: string): string | null {
    const value = checkRawInput(row, name);
    return typeof value === "string" ? value : null;
}
function checkInputText(row: object, name: string): EvalValue<string> {
    return checkTextKnown(row, name) ? { certain: true, value: checkTextValue(row, name) } : { certain: false };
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
function checkRustInvalid(name?: string): never { throw new TypeError(name === undefined ? "CHECK input holds a malformed value" : "CHECK input " + name + " holds a malformed value"); }
class CheckReadFault {
    constructor(readonly failure: CheckFailure | CheckInputError, readonly input?: string, readonly check?: {
        readonly owner: string;
        readonly constraint: string;
        readonly domain: string;
    }) { }
}
function checkRustMalformed(name: string): CheckReadFault {
    return new CheckReadFault({ kind: "conversion", input: name, message: "CHECK input " + name + " holds a malformed value" });
}
function checkRustSqlFault(code: string, message: string): CheckReadFault {
    return new CheckReadFault({ kind: "sql", code, message });
}
function checkRustDomainViolation(domain: string, owner: string, constraint: string): CheckReadFault {
    return new CheckReadFault({ kind: "sql", code: "23514", message: "value for domain " + domain + " violates check constraint \"" + constraint + "\"" }, undefined, { owner, constraint, domain });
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
function checkRustUnreadRead(row: object, owner: string, relation: string | null, name: string, read: () => {
    readonly kind: string;
} | CheckReadFault): CheckEvaluations {
    if (!Object.hasOwn(row, name))
        return { ok: true, value: [] };
    const raw = Reflect.get(row, name);
    if (raw === undefined || raw === null)
        return { ok: true, value: [] };
    const checked = checkRustRead(row, name, read());
    if (!(checked instanceof CheckReadFault))
        return { ok: true, value: [] };
    if (checked.failure.kind === "conversion")
        return { ok: false, error: checked.failure };
    return { ok: true, value: [{ owner, constraint: "", result: { ok: false, error: checked.failure }, read: name, relation }] };
}
function checkRustParts(name: string) {
    let failure: CheckReadFault | undefined;
    const fail = (fault: CheckReadFault) => {
        if (failure === undefined || (fault.failure.kind === "conversion" && failure.failure.kind !== "conversion"))
            failure = fault;
    };
    return {
        fail,
        read(part: _checkRust.ArrayElement | CheckReadFault): _checkRust.ArrayElement {
            if (part instanceof CheckReadFault) {
                fail(part);
                return { kind: "Unknown" };
            }
            if (part.kind === "Error")
                fail(checkRustErrorFault(part.value));
            else if (part.kind === "Unknown")
                fail(checkRustUndecidedFault(name, "database"));
            else if (part.kind === "Unimplemented")
                fail(checkRustUndecidedFault(name, "unsupported"));
            return part;
        },
        done(): CheckReadFault | undefined {
            return failure;
        },
    };
}
function checkRustDomainCell(value: unknown, name: string, domain: string, notNull: boolean, base: (value: unknown, name: string) => _checkRust.ArrayElement | CheckReadFault, evaluate: (() => CheckEvaluations) | null, planned: number, plan?: () => CheckEvaluations): _checkRust.ArrayElement | CheckReadFault {
    const element = base(value, name);
    if (element instanceof CheckReadFault && element.failure.kind === "conversion")
        return element;
    if (plan !== undefined) {
        const plannedEval = plan();
        if (!plannedEval.ok)
            return checkRustMalformed(name);
        for (const { owner, constraint, result } of plannedEval.value) {
            if (!result.ok)
                return result.error.kind === "sql" ? new CheckReadFault(result.error) : checkRustUndecidedFault(name, result.error.kind);
            if (result.value === false)
                return checkRustDomainViolation(domain, owner, constraint);
        }
    }
    let results: readonly CheckEvaluation[] | undefined;
    const first = (from: number, to: number): CheckReadFault | undefined => {
        if (results === undefined) {
            const evaluated = evaluate?.() ?? { ok: true, value: [] };
            if (!evaluated.ok)
                return checkRustMalformed(name);
            results = evaluated.value;
        }
        for (const { owner, constraint, result } of results.slice(from, to)) {
            if (!result.ok)
                return result.error.kind === "sql" ? new CheckReadFault(result.error) : checkRustUndecidedFault(name, result.error.kind);
            if (result.value === false)
                return checkRustDomainViolation(domain, owner, constraint);
        }
        return undefined;
    };
    const failedPlanning = plan === undefined && planned > 0 ? first(0, planned) : undefined;
    if (failedPlanning)
        return failedPlanning;
    if (element instanceof CheckReadFault)
        return element;
    if (value === null && notNull)
        return checkRustSqlFault("23502", "domain " + domain + " does not allow null values");
    return first(plan === undefined ? planned : 0, Infinity) ?? element;
}
function checkRustCompositeColumn(row: object, name: string, convert: (value: unknown, name: string) => _checkRust.CompositeValue | CheckReadFault): _checkRust.CompositeValue | CheckReadFault {
    const value = Reflect.get(row, name);
    if (!Object.hasOwn(row, name) || value === undefined)
        return _checkRust.compositeUnknown();
    if (value === null)
        return _checkRust.compositeNull();
    return convert(value, name);
}
function checkRustPublicComposite(value: unknown, name: string, typeName: string, fields: readonly string[], convert: readonly ((value: unknown, name: string) => _checkRust.ArrayElement | CheckReadFault)[]): _checkRust.CompositeValue | CheckReadFault {
    if (!value || typeof value !== "object" || Array.isArray(value))
        return checkRustInvalid(name);
    let composite = _checkRust.makeCompositeFields(typeName);
    const parts = checkRustParts(name);
    fields.forEach((field, index) => {
        const item = Reflect.get(value, field);
        composite = _checkRust.appendCompositeField(composite, parts.read(convert[index]!(item === undefined ? null : item, name)));
    });
    return parts.done() ?? composite;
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
function checkRustTextRefusal(value: string, name: string, clientUtf8: boolean, serverEncoding: boolean | "SQL_ASCII" | "LATIN1"): CheckReadFault | undefined {
    if (serverEncoding === "SQL_ASCII" || serverEncoding === "LATIN1") {
        const nul = value.indexOf(String.fromCharCode(0));
        const beyond = /[^\u0000-\u007f]/u.test(nul < 0 ? value : value.slice(0, nul));
        if (!clientUtf8)
            return beyond || nul >= 0 ? checkRustEncodingFault(name, false, true) : undefined;
        if (serverEncoding === "LATIN1") {
            let hasNonAscii = false;
            for (let i = 0; i < value.length; i++) {
                const cp = value.codePointAt(i)!;
                if (cp === 0)
                    return checkRustSqlFault("22021", "invalid byte sequence for encoding \"UTF8\": 0x00");
                if (cp > 255) {
                    const bytes = cp <= 2047 ? [192 | (cp >> 6), 128 | (cp & 63)] : cp <= 65535 ? [224 | (cp >> 12), 128 | ((cp >> 6) & 63), 128 | (cp & 63)] : [240 | (cp >> 18), 128 | ((cp >> 12) & 63), 128 | ((cp >> 6) & 63), 128 | (cp & 63)];
                    return checkRustSqlFault("22P05", "character with byte sequence " + bytes.map(b => "0x" + b.toString(16).padStart(2, "0")).join(" ") + " in encoding \"UTF8\" has no equivalent in encoding \"LATIN1\"");
                }
                if (cp >= 128)
                    hasNonAscii = true;
                if (cp > 65535)
                    i++;
            }
            return hasNonAscii ? new CheckReadFault({ kind: "unsupported", message: "The evaluator does not evaluate non-ASCII text under server encoding LATIN1." }, name) : undefined;
        }
        if (nul >= 0)
            return checkRustSqlFault("22021", "invalid byte sequence for encoding \"UTF8\": 0x00");
        return beyond ? new CheckReadFault({ kind: "unsupported", message: "The evaluator does not evaluate non-ASCII text under server encoding SQL_ASCII." }, name) : undefined;
    }
    const nul = value.indexOf(String.fromCharCode(0));
    const beyond = /[^\u0000-\u007f]/u.test(nul < 0 ? value : value.slice(0, nul));
    if ((beyond && !(clientUtf8 && serverEncoding)) || (nul >= 0 && !clientUtf8))
        return checkRustEncodingFault(name, clientUtf8, serverEncoding || !beyond);
    return nul < 0 ? undefined : checkRustSqlFault("22021", "invalid byte sequence for encoding \"UTF8\": 0x00");
}
function checkRustEncodingFault(name: string, clientUtf8: boolean, serverUtf8: boolean): CheckReadFault {
    const waits = [...(clientUtf8 ? [] : ["sql.codegen.checks.clientEncoding"]), ...(serverUtf8 ? [] : ["sql.codegen.checks.serverEncoding"])];
    return new CheckReadFault({ kind: "database", waits, message: "How the server converts the text given for " + name + " depends on the " + (clientUtf8 ? "server encoding" : serverUtf8 ? "client encoding" : "client and server encodings") + ", which " + (clientUtf8 || serverUtf8 ? "is" : "are") + " not declared UTF8." }, name);
}
function checkRustEnum(row: object, name: string, clientUtf8: boolean, serverUtf8: boolean | "SQL_ASCII" | "LATIN1", labels: readonly string[]): _checkRust.EnumValue | CheckReadFault {
    const input = checkInputText(row, name);
    if (!input.certain)
        return Object.hasOwn(row, name) && Reflect.get(row, name) !== undefined ? checkRustInvalid(name) : _checkRust.enumUnknown();
    if (input.value === null)
        return _checkRust.enumNull();
    const order = labels.indexOf(input.value);
    if (order < 0)
        return _checkRust.enumUnknown();
    return checkRustTextRefusal(input.value, name, clientUtf8, true) ?? _checkRust.makeEnumValue(order);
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
function checkRustComposite0(value: unknown, name: string): _checkRust.CompositeValue | CheckReadFault {
    const read0 = checkRustPublicComposite(value, name, "billing.event_metadata", ["event"], [checkRustDomain2]);
    if (read0 instanceof CheckReadFault)
        return read0;
    return _checkRust.compositeFromCoercedPlan(read0, { kind: "Value", value: { nodes: [{ typeName: "billing.event_metadata", kind: 44, elementType: "", child: 0, fields: [1], boundProfile: { nodes: [] } }, { typeName: "pg_catalog.int8", kind: 3, elementType: "", child: 0, fields: [], boundProfile: { nodes: [{ typeName: "pg_catalog.int8", kind: 3, comparison: 0, canonical: 1, missingComparison: true, elementType: "", child: 0, enumLabels: "", enumCount: -1, fields: [] }] } }] } });
}
function checkRustElement1(value: unknown, name: string): _checkRust.ArrayElement | CheckReadFault {
    if (value === null)
        return { kind: "Null" };
    const read0 = checkRustInt8({ [name]: value }, name);
    if (read0 instanceof CheckReadFault)
        return read0;
    return _checkRust.arrayElementFromInt8(read0);
}
function checkRustDomain2(value: unknown, name: string): _checkRust.ArrayElement | CheckReadFault {
    return checkRustDomainCell(value, name, "event_id", true, checkRustElement1, () => evaluatePublicEventIdDomainChecks({ value } as never), 0);
}
export type BillingEventsCheckInput = {
    [K in keyof InferSelect<Events>]?: InferSelect<Events>[K] | null;
};
export type PublicEventIdCheckInput = {
    value?: PublicEventId | null;
};
function evaluateBillingEventsChecksFilled(row: BillingEventsCheckInput, filled: readonly string[]): CheckEvaluations {
    return checkReadFirst(checkEvaluations([], { relation: "events" }), [
        ["id", checkRustUnreadRead(row, "billing.events", "events", "id", () => checkRustInt8(row, "id"))],
        ["source_id", checkColumnDomain(row, "source_id", evaluatePublicEventIdDomainConstraints)],
        ["state", checkRustUnreadRead(row, "billing.events", "events", "state", () => checkRustEnum(row, "state", false, false, ["pending", "paid"]))],
        ["metadata", checkRustUnreadRead(row, "billing.events", "events", "metadata", () => checkRustCompositeColumn(row, "metadata", checkRustComposite0))]
    ], checkEvaluations([
        checkNotNull(row, "billing.events", "events_id_not_null", "id", "null value in column \"id\" of relation \"events\" violates not-null constraint", filled.includes("id")),
        checkNotNull(row, "billing.events", "events_source_id_not_null", "source_id", "null value in column \"source_id\" of relation \"events\" violates not-null constraint", filled.includes("source_id")),
        checkNotNull(row, "billing.events", "events_state_not_null", "state", "null value in column \"state\" of relation \"events\" violates not-null constraint", filled.includes("state"))
    ], { relation: "events" }));
}
export function evaluateBillingEventsConstraints(row: BillingEventsCheckInput): CheckEvaluations {
    return evaluateBillingEventsChecksFilled(row, []);
}
export function evaluateBillingEventsChecks(row: BillingEventsCheckInput): CheckEvaluations {
    return checkChecksAlone(evaluateBillingEventsConstraints(row));
}
export function validateBillingEventsChecks(row: BillingEventsCheckInput): CheckValidationResult {
    return checkFirstFailure(evaluateBillingEventsConstraints(row));
}
export type BillingEventsCheckRow = {
    [K in keyof BillingEventsCheckInput]-?: Exclude<BillingEventsCheckInput[K], undefined>;
};
export function validateBillingEventsRow(row: BillingEventsCheckRow): CheckValidationResult {
    return validateBillingEventsChecks(row);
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

export type PgsidJsonValue = null | boolean | number | string | PgsidJsonValue[] | {
    [key: string]: PgsidJsonValue;
};
export interface PgsidJson<T = PgsidJsonValue> {
    readonly text: string;
    value(): Result<T, Error>;
}
export type Result<T, E> = {
    readonly ok: true;
    readonly value: T;
} | {
    readonly ok: false;
    readonly error: E;
};
export function json<T = PgsidJsonValue>(value: T): PgsidJson<T> {
    const text = JSON.stringify(value);
    if (typeof text !== "string")
        throw new TypeError("A JSON value cannot be undefined, a function or a symbol");
    return jsonText<T>(text);
}
export function jsonText<T = PgsidJsonValue>(text: string): PgsidJson<T> {
    if (typeof text !== "string")
        throw new TypeError("JSON text must be a string");
    let read: {
        value: T;
    } | {
        error: Error;
    } | undefined;
    const parsed = () => {
        if (!read)
            try {
                read = { value: JSON.parse(text) as T };
            }
            catch (error) {
                read = { error: error instanceof Error ? error : new Error(String(error)) };
            }
        return read;
    };
    return Object.assign(Object.create(null), {
        [Symbol.for("pgsid.json")]: true,
        text,
        value(): Result<T, Error> {
            const result = parsed();
            return "error" in result ? { ok: false, error: result.error } : { ok: true, value: result.value };
        },
    }) as PgsidJson<T>;
}
export interface Queryable {
    queryText(sql: string, values: readonly (string | null)[]): Promise<QueryText>;
}
export type QueryText = {
    rows: readonly (readonly (string | null)[])[];
    rowCount?: number | null;
};
export class SqlError<Code extends string = string> extends Error {
    readonly kind = "sql";
    constructor(readonly code: Code, message: string, readonly owner?: string, readonly constraint?: string, readonly cause?: unknown) {
        super(message);
        this.name = "SqlError";
    }
}
export class DriverError extends Error {
    readonly kind = "driver";
    constructor(readonly cause: unknown) {
        super(cause instanceof Error ? cause.message : String(cause));
        this.name = "DriverError";
    }
}
export type QueryError = QueryValidationError | SqlError | DriverError | ConversionError;
export type ParameterReadingFailure = {
    readonly ok: false;
    readonly error: SqlError;
    readonly parameter: string;
};
export class UndecidedDatabaseError extends Error {
    readonly kind = "database";
    constructor(reason: string, readonly waits: readonly string[] = []) {
        super(reason);
        this.name = "UndecidedDatabaseError";
    }
}
export class UnsupportedError extends Error {
    readonly kind = "unsupported";
    constructor(reason: string) {
        super(reason);
        this.name = "UnsupportedError";
    }
}
export class ConversionError extends Error {
    readonly kind = "conversion";
    constructor(message: string, readonly cause?: unknown) {
        super(message);
        this.name = "ConversionError";
    }
}
export type ExpressionError = SqlError | UndecidedDatabaseError | UnsupportedError | ConversionError;
export async function queryResult(db: Queryable, sql: string, values: readonly (string | null)[]): Promise<Result<QueryText, SqlError | DriverError>> {
    try {
        return { ok: true, value: await db.queryText(sql, values) };
    }
    catch (error) {
        return { ok: false, error: queryFailure(error) };
    }
}
function queryFailure(error: unknown): SqlError | DriverError {
    if (typeof error !== "object" || error === null)
        return new DriverError(error);
    const fields = error as {
        code?: unknown;
        message?: unknown;
        schema?: unknown;
        table?: unknown;
        dataType?: unknown;
        constraint?: unknown;
    };
    if (typeof fields.code !== "string" || !/^[0-9A-Z]{5}$/u.test(fields.code))
        return new DriverError(error);
    const name = typeof fields.table === "string" ? fields.table : typeof fields.dataType === "string" ? fields.dataType : undefined;
    const owner = name === undefined ? undefined : typeof fields.schema === "string" ? fields.schema + "." + name : name;
    return new SqlError(fields.code, typeof fields.message === "string" ? fields.message : "SQL error " + fields.code, owner, typeof fields.constraint === "string" ? fields.constraint : undefined, error);
}
const textParser = (value: string): string => value;
export function fromPg(client: {
    query(config: {
        text: string;
        values: (string | null)[];
        rowMode: "array";
        types: {
            getTypeParser: (...args: never[]) => (value: string) => string;
        };
    }): Promise<{
        rows: unknown[];
        rowCount: number | null;
    }>;
}): Queryable {
    const types = { getTypeParser: () => textParser };
    return {
        async queryText(text, values) {
            const result = await client.query({ text, values: [...values], rowMode: "array", types });
            return { rows: result.rows as (string | null)[][], rowCount: result.rowCount };
        },
    };
}
function pgliteText(converted: object): Record<string, (value: string) => string> {
    const text: Record<string, (value: string) => string> = {};
    for (const type of Object.keys(converted))
        text[type] = textParser;
    return text;
}
type PgliteText = {
    parsers: Record<string, (value: string) => string>;
    serializers: Record<string, (value: string) => string>;
};
const pgliteTransactionText = new WeakMap<object, PgliteText>();
async function pgliteTypesText(db: Parameters<typeof fromPglite>[0]): Promise<PgliteText> {
    const known = pgliteTransactionText.get(db);
    if (known !== undefined)
        return known;
    const types = await db.query("SELECT oid FROM pg_catalog.pg_type", [], { rowMode: "array", parsers: { 26: textParser }, serializers: {} });
    const text: Record<string, (value: string) => string> = {};
    for (const row of types.rows as (string | null)[][])
        text[row[0]!] = textParser;
    const read = { parsers: text, serializers: text };
    pgliteTransactionText.set(db, read);
    return read;
}
export function fromPglite(db: {
    readonly parsers?: object;
    readonly serializers?: object;
    query(sql: string, params: unknown[], options: {
        rowMode: "array";
        parsers: Record<number, (value: string) => string>;
        serializers: Record<number, (value: unknown) => string>;
    }): Promise<{
        rows: unknown[];
        affectedRows?: number;
    }>;
}): Queryable {
    return {
        async queryText(sql, values) {
            const { parsers, serializers } = db.parsers !== undefined && db.serializers !== undefined ? { parsers: pgliteText(db.parsers), serializers: pgliteText(db.serializers) } : await pgliteTypesText(db);
            const result = await db.query(sql, [...values], { rowMode: "array", parsers, serializers: serializers as Record<number, (value: unknown) => string> });
            return { rows: result.rows as (string | null)[][], rowCount: result.affectedRows ?? null };
        },
    };
}
export type ValidationIssue = {
    path: readonly (string | number)[];
    keyword: string;
    expected: unknown;
    received: string;
    message: string;
};
export type ValidationResult = {
    valid: boolean;
    issues: {
        path: readonly (string | number)[];
        keyword: string;
        expected: unknown;
        received: string;
        message: string;
    }[];
};
export class QueryValidationError extends Error {
    readonly kind = "validation";
    constructor(readonly query: string, readonly column: string, readonly issues: readonly ValidationIssue[]) {
        super("Invalid " + query + "." + column + ": " + issues.map(issue => (issue.path.length ? issue.path.join(".") + ": " : "") + issue.message).join("; "));
        this.name = "QueryValidationError";
    }
}

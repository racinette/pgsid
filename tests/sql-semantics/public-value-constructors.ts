import { typescriptRuntimeModule } from '../support/typescript-runtime.js'

export type PublicNumeric = { toString(): string }
export type PublicJson = { readonly text: string; value(): unknown }
export type PublicUuid = { toString(): string }
export type PublicDate = { toString(): string }
export type PublicTime = { readonly microseconds: bigint; toString(): string }
export type PublicTimetz = {
  readonly microseconds: bigint
  readonly offsetSeconds: number
  toString(): string
}

// The constructors of the public values that are not plain data: numerics, uuids, dates, times and
// JSON containers, from the runtime package generated code imports, for suites that call the generated CHECK API
// without building a project.
export async function publicValueConstructors(): Promise<{
  numeric(value: string | bigint): PublicNumeric
  json(value: unknown): PublicJson
  jsonText(text: string): PublicJson
  uuid(text: string): PublicUuid
  date(text: string): PublicDate
  time(microseconds: bigint): PublicTime
  timetz(microseconds: bigint, offsetSeconds: number): PublicTimetz
}> {
  const generated = (await import(typescriptRuntimeModule('pg/numeric'))) as {
    numeric: { must(value: string | bigint): PublicNumeric }
  }
  const { json, jsonText } = (await import(typescriptRuntimeModule('queryable'))) as {
    json(value: unknown): PublicJson
    jsonText(text: string): PublicJson
  }
  const { uuid } = (await import(typescriptRuntimeModule('pg/uuid'))) as {
    uuid: { must(text: string): PublicUuid }
  }
  const { date } = (await import(typescriptRuntimeModule('pg/date'))) as {
    date: { parse: { must(text: string): PublicDate } }
  }
  const { time } = (await import(typescriptRuntimeModule('pg/time'))) as {
    time: { fromMicroseconds: { must(microseconds: bigint): PublicTime } }
  }
  const { timetz } = (await import(typescriptRuntimeModule('pg/timetz'))) as {
    timetz: { of: { must(time: PublicTime, offsetSeconds: number): PublicTimetz } }
  }
  // Suites build these from what PostgreSQL already accepted, so a rejected value is a
  // defect of the suite rather than an outcome it asserts.
  return {
    numeric: (value) => generated.numeric.must(value),
    json,
    jsonText,
    uuid: (text) => uuid.must(text),
    date: (text) => date.parse.must(text),
    time: (microseconds) => time.fromMicroseconds.must(microseconds),
    timetz: (microseconds, offsetSeconds) =>
      timetz.of.must(time.fromMicroseconds.must(microseconds), offsetSeconds),
  }
}

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { plannedExpressionFunction } from '../../src/query/expression-functions.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { checkRustValueEntryNames } from '../../src/codegen/shared/check-rust-names.js'
import type { EvalExpression } from '../../src/sql-semantics/eval-expressions.js'
import { prepareCheckRustValueGroup } from '../../src/codegen/shared/check-rust-source.js'
import {
  createExpressionModuleOutcomeAnalyzer,
  evaluatorFunctionOutcome,
  hasSqlError,
  isFallibleOutcome,
  unwrapDomainBaseType,
  type BinaryParameterInputFact,
  type EncodedTextFact,
  type ExpressionOutcomeSummary,
  type SupportedExpressionEntry,
  type TextParameterInputFact,
} from '../../src/codegen/shared/expression-outcomes.js'

const schema = `CREATE DOMAIN positive AS integer CHECK (VALUE > 0);
`

const pilotExpressions: Record<string, string> = {
  Sum: '@a::integer + @b::integer',
  Quotient: '@a::integer / @b::integer',
  Modulo: '@a::integer % @b::integer',
  Halved: '@a::integer / 2',
  Positive: '@n::integer > 0',
  Both: '@a::boolean AND @b::boolean',
  Checked: '@n::positive',
  Single: '(SELECT x * @n::integer FROM (VALUES (1), (2)) v(x) WHERE x > @m::integer)',
  Guarded: 'CASE WHEN @n::integer > 0 THEN 1 ELSE 1 / 0 END',
  Unread: 'CASE WHEN true THEN 1 ELSE @n::positive END',
  Unplanned: 'CASE WHEN @n::positive > 0 THEN 1 ELSE 1 / 0 END',
  Collated: "CASE WHEN ROW(1, 2) < ROW(1, 3) THEN @n::integer ELSE 1 / ('a' < 'B')::int END",
  AbsInt: 'abs(@n::integer)',
  Int2ToInt4: '@a::smallint::integer',
  Int4ToInt2: '@a::integer::smallint',
  ConstBool: 'true',
  Parsed: '@text::text::integer',
  Later: '@day::date + @days::integer',
  Same: '@id::uuid = @other::uuid',
  Bytes: 'length(@data::bytea)',
}

const context: CheckExecutionContext = {
  extraFloatDigits: 1,
  dateStyle: { format: 'ISO', order: 'MDY' },
  intervalStyle: 'postgres',
  timeZone: 'UTC',
  byteaOutput: 'hex',
  moneyLocale: 'C',
  moneyFractionDigits: 2,
  arrayNulls: true,
  clientEncoding: 'UTF8',
  serverEncoding: 'UTF8',
  rowOrder: 'sorted',
}

// Functions analyzed beside the evaluator, each returning a SqlError with state 1 ("00001") only
// on a path the analysis must not lose.
describe('expression outcome analysis of evaluator functions', () => {
  const error = 'Int4Value::Error(make_sql_error_message(1, "x"))'

  it('joins a value stored through an index into the vector it is stored in', () => {
    expect(
      evaluatorFunctionOutcome(
        `pub fn t(n: i32) -> Int4Value {
    let mut v: Vec<Int4Value> = Vec::new();
    v.push(Int4Value::Null);
    v[0] = ${error};
    v[0].clone()
}`,
        't',
      ),
    ).toMatchObject({ null: true, sqlCodes: ['00001'], openSqlError: false })
    expect(
      evaluatorFunctionOutcome(
        `struct Holder { items: Vec<Int4Value> }
pub fn t(n: i32) -> Int4Value {
    let mut v: Vec<Int4Value> = Vec::new();
    v.push(Int4Value::Null);
    let mut holder = Holder { items: v };
    holder.items[0] = ${error};
    holder.items[0].clone()
}`,
        't',
      ),
    ).toMatchObject({ null: true, sqlCodes: ['00001'], openSqlError: false })
  })

  it('reuses no result computed from an approximation that has since grown', () => {
    expect(
      evaluatorFunctionOutcome(
        `pub fn t(n: i32) -> Int4Value {
    let first = t_a(n);
    t_c(n)
}
pub fn t_a(n: i32) -> Int4Value {
    if n > 0 { return Int4Value::Value(1); };
    t_c(n)
}
pub fn t_c(n: i32) -> Int4Value {
    if n < -5 { return Int4Value::Null; };
    t_a((n + 1) as i32)
}`,
        't',
      ),
    ).toMatchObject({ value: true, null: true })
  })

  it('iterates a recursive call inside a cycle through an enclosing call', () => {
    expect(
      evaluatorFunctionOutcome(
        `pub fn t(n: i32) -> Int4Value { t_member(n) }
pub fn t_member(n: i32) -> Int4Value {
    if n > 100 { return t((n - 1) as i32); };
    if n > 0 { return t_flip(t_member((n - 1) as i32)); };
    Int4Value::Value(1)
}
pub fn t_flip(v: Int4Value) -> Int4Value {
    if let Int4Value::Value(x) = v { return ${error}; };
    v
}`,
        't',
      ),
    ).toMatchObject({ value: true, sqlCodes: ['00001'], openSqlError: false })
  })

  it('keeps every value a loop can leave after its passes are cut short', () => {
    expect(
      hasSqlError(
        evaluatorFunctionOutcome(
          `pub fn t(n: i32) -> Int4Value {
    let mut a = Int4Value::Null;
    let mut b = Int4Value::Null;
    let mut c = Int4Value::Null;
    let mut d = Int4Value::Null;
    let mut e = Int4Value::Null;
    let mut f = Int4Value::Null;
    let mut g = Int4Value::Null;
    let mut h = Int4Value::Null;
    let mut i: i32 = 0;
    while i < 10 {
        h = g.clone(); g = f.clone(); f = e.clone(); e = d.clone();
        d = c.clone(); c = b.clone(); b = a.clone();
        a = ${error};
        i = i + 1;
    }
    h
}`,
          't',
        ),
      ),
    ).toBe(true)
  })

  it('forgets what the encoder proved of a text once it is appended to', () => {
    const parsed = (append: string) =>
      evaluatorFunctionOutcome(
        `pub fn t(input: TextValue) -> BoolValue {
    if let TextValue::Value(text) = input {
        let mut s = text;
        ${append}
        return scalar_boolean_from_text(TextValue::Value(s));
    };
    BoolValue::Null
}`,
        't',
        [{ text: 'ascii-bool', nullable: false }],
      )
    expect(parsed('')).toMatchObject({ sqlCodes: [], openSqlError: false })
    expect(parsed('s.push_str("x");')).toMatchObject({ sqlCodes: ['22P02'] })
    expect(parsed("s.push('x');")).toMatchObject({ sqlCodes: ['22P02'] })
  })

  it('reads a name a block shadowed as it was before the block', () => {
    expect(
      evaluatorFunctionOutcome(
        `pub fn t(n: i32) -> Int4Value {
    let x = ${error};
    if true { let x = Int4Value::Null; };
    x
}`,
        't',
      ),
    ).toMatchObject({ null: false, sqlCodes: ['00001'] })
  })

  it('leaves every outcome open for a result in no variant', () => {
    expect(
      evaluatorFunctionOutcome('pub fn t(x: CheckOutcome) -> CheckOutcome { x }', 't', [
        { text: 'any', nullable: false },
      ]),
    ).toMatchObject({
      value: true,
      null: true,
      database: true,
      unsupported: true,
      openSqlError: true,
    })
  })

  // Runs before any other analysis of sublink_cardinality_violation, whose cached result would
  // otherwise hide what a replaced evaluator function leaves in the shared cache.
  it('keeps results computed with a replaced evaluator function out of the shared cache', () => {
    expect(
      evaluatorFunctionOutcome(
        `pub fn make_sql_error_message(state: u32, message: &str) -> SqlError {
    SqlError { state: 1, message: message.to_owned() }
}
pub fn t() -> CheckOutcome {
    let replaced = make_sql_error_message(3405888, "x");
    sublink_cardinality_violation()
}`,
        't',
      ),
    ).toMatchObject({ sqlCodes: ['00001'] })
    expect(
      evaluatorFunctionOutcome(
        'pub fn t() -> CheckOutcome { sublink_cardinality_violation() }',
        't',
      ),
    ).toMatchObject({ sqlCodes: ['21000'] })
  })
})

describe('expression outcome analysis', () => {
  it('derives exact narrowed outcomes and closed SQLSTATE sets across Go, TypeScript, and Rust', async () => {
    const root = await mkdtemp(join(tmpdir(), 'pgsid-outcomes-unit-'))
    try {
      await mkdir(join(root, 'expressions'), { recursive: true })
      await writeFile(join(root, 'schema.sql'), schema)
      await writeFile(
        join(root, 'expressions/values.sql'),
        Object.entries(pilotExpressions)
          .map(([name, expr]) => `-- name: ${name}\nSELECT ${expr} AS value;`)
          .join('\n'),
      )
      await writeFile(
        join(root, 'pgsid.yaml'),
        `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  expressions: [expressions/**/*.sql]
  codegen:
    checks:
      extraFloatDigits: 1
      dateStyle: { format: ISO, order: MDY }
      intervalStyle: postgres
      timeZone: UTC
      byteaOutput: hex
      moneyLocale: C
      moneyFractionDigits: 2
      arrayNulls: true
      clientEncoding: UTF8
      serverEncoding: UTF8
`,
      )
      const built = await buildProject({ baseDirectory: root })
      const ordered = Object.values(built.state.queryAnalysis.analyses).sort(
        (a, b) => a.query.definition.sourceStart - b.query.definition.sourceStart,
      )

      // 1. Text-exchanging (Go and TypeScript)
      const textPlanned = ordered.map((a) => {
        const b = a.expressionBindings?.text
        if (b?.kind !== 'bound') throw new Error(`${a.query.name} did not bind in text`)
        const planned = plannedExpressionFunction(b.function.planning)
        if (planned.kind === 'refused')
          throw new Error(`${a.query.name} was refused: ${planned.reason}`)
        return planned
      })
      const textReads = textPlanned.flatMap((p, i) => p.reads.map((bind, at) => ({ i, at, bind })))
      const textGroup = prepareCheckRustValueGroup(
        [
          ...ordered.map((a, i) => ({
            expression: textPlanned[i]!.value,
            type: 'pg_catalog.text',
            ...checkRustValueEntryNames('expression', a.query.name),
          })),
          ...textReads.map(({ i, at, bind }) => ({
            expression: bind,
            type: 'pg_catalog.text',
            ...checkRustValueEntryNames('bind', ordered[i]!.query.name, String(at)),
          })),
        ],
        context,
      )
      const textBindMap = new Map<number, SupportedExpressionEntry[]>()
      for (const [at, { i }] of textReads.entries()) {
        const read = textGroup.values[ordered.length + at]!
        if (read.kind === 'supported') textBindMap.set(i, [...(textBindMap.get(i) ?? []), read])
      }
      const textAnalyzer = createExpressionModuleOutcomeAnalyzer(textGroup.parts!)

      const goFactForBase = (name: string): EncodedTextFact =>
        name === 'pg_catalog.bool'
          ? 'ascii-bool'
          : name === 'pg_catalog.int2'
            ? 'ascii-int2'
            : name === 'pg_catalog.int4'
              ? 'ascii-int4'
              : name === 'pg_catalog.int8'
                ? 'ascii-int8'
                : 'any'

      const tsFactForBase = (
        name: string,
      ): { fact: EncodedTextFact; conv: boolean; unsup: boolean } => {
        if (name === 'pg_catalog.bool') return { fact: 'ascii-bool', conv: false, unsup: false }
        if (name === 'pg_catalog.int2' || name === 'pg_catalog.int4') {
          return { fact: 'ascii-safe-int', conv: true, unsup: false }
        }
        if (name === 'pg_catalog.int8') return { fact: 'ascii-bigint', conv: false, unsup: true }
        return { fact: 'utf8', conv: true, unsup: true }
      }

      const goOutcomes = new Map<string, ExpressionOutcomeSummary>()
      const tsOutcomes = new Map<string, ExpressionOutcomeSummary>()
      for (const [i, a] of ordered.entries()) {
        const entry = textGroup.values[i]!
        const bind = textBindMap.get(i)
        if (entry.kind !== 'supported') throw new Error(`${a.query.name} unsupported`)
        const types = new Map((a.description?.types ?? []).map((t) => [t.oid, t]))
        const outputNullness = a.contract.outputs[0]?.alwaysNull
          ? 'null'
          : a.contract.outputs[0]?.notNull
            ? 'value'
            : 'nullable'

        const goParams: TextParameterInputFact[] = a.contract.params.map((p, idx) => {
          const base = unwrapDomainBaseType(a.description?.parameterTypeOids?.[idx] ?? 0, types)
          const name = base?.name ?? ''
          const primitive = [
            'pg_catalog.bool',
            'pg_catalog.int2',
            'pg_catalog.int4',
            'pg_catalog.int8',
            'pg_catalog.text',
          ].includes(name)
          return {
            nullable: !p.notNull,
            textFact: goFactForBase(name),
            canInputConversion: !primitive,
            canInputUnsupported: false,
          }
        })
        goOutcomes.set(
          a.query.name,
          textAnalyzer.analyzeTextExpression({
            entry,
            bindEntries: bind ?? [],
            parameters: goParams,
            outputNullness,
            canOutputDecodeConversion: false,
          }),
        )

        const tsParams: TextParameterInputFact[] = a.contract.params.map((p, idx) => {
          const base = unwrapDomainBaseType(a.description?.parameterTypeOids?.[idx] ?? 0, types)
          const info = tsFactForBase(base?.name ?? '')
          return {
            nullable: !p.notNull,
            textFact: info.fact,
            canInputConversion: info.conv,
            canInputUnsupported: info.unsup,
          }
        })
        tsOutcomes.set(
          a.query.name,
          textAnalyzer.analyzeTextExpression({
            entry,
            bindEntries: bind ?? [],
            parameters: tsParams,
            outputNullness,
            canOutputDecodeConversion: false,
          }),
        )
      }

      // Go checks
      expect(isFallibleOutcome(goOutcomes.get('Both')!)).toBe(false)
      expect(isFallibleOutcome(goOutcomes.get('Positive')!)).toBe(false)
      expect(isFallibleOutcome(goOutcomes.get('Halved')!)).toBe(false)
      expect(isFallibleOutcome(goOutcomes.get('Int2ToInt4')!)).toBe(false)
      expect(isFallibleOutcome(goOutcomes.get('ConstBool')!)).toBe(false)
      expect(goOutcomes.get('Sum')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: false,
        openSqlError: false,
        sqlCodes: ['22003'],
      })
      expect(goOutcomes.get('Quotient')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: false,
        openSqlError: false,
        sqlCodes: ['22003', '22012'],
      })
      expect(goOutcomes.get('Modulo')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: false,
        openSqlError: false,
        sqlCodes: ['22012'],
      })
      expect(goOutcomes.get('Checked')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: false,
        openSqlError: false,
        sqlCodes: ['23514'],
      })
      expect(goOutcomes.get('Unread')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: false,
        openSqlError: false,
        sqlCodes: ['23514'],
      })
      expect(goOutcomes.get('Unplanned')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: false,
        openSqlError: false,
        sqlCodes: ['22012', '23514'],
      })
      expect(goOutcomes.get('Single')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: false,
        openSqlError: false,
        sqlCodes: ['21000', '22003'],
      })
      expect(goOutcomes.get('Collated')).toMatchObject({
        database: true,
        // The comparison of the two constants runs in the entry, and its own arm for a text it does
        // not compute is not told apart from the texts it is given.
        unsupported: true,
        conversion: false,
        openSqlError: false,
        // The collation of the context orders the constants, and one order divides by zero.
        sqlCodes: ['22012'],
      })
      expect(goOutcomes.get('Parsed')).toMatchObject({
        // The context gives the encodings, and one other than UTF8 leaves a text that is not ASCII
        // to the server, whose arm is not told apart from that of a text not computed.
        database: true,
        unsupported: true,
        conversion: false,
        openSqlError: false,
        sqlCodes: ['22003', '22021', '22P02'],
      })

      // TypeScript checks: boolean is infallible, int4 has ConversionError + 22003 (from JS number range)
      expect(isFallibleOutcome(tsOutcomes.get('Both')!)).toBe(false)
      expect(isFallibleOutcome(tsOutcomes.get('ConstBool')!)).toBe(false)
      expect(tsOutcomes.get('Positive')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: true,
        openSqlError: false,
        sqlCodes: ['22003'],
      })
      expect(tsOutcomes.get('Quotient')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: true,
        openSqlError: false,
        sqlCodes: ['22003', '22012'],
      })

      // 2. Binary-exchanging (Rust)
      const binPlanned = ordered.map((a) => {
        const b = a.expressionBindings?.binary
        if (b?.kind !== 'bound') throw new Error(`${a.query.name} did not bind in binary`)
        const planned = plannedExpressionFunction(b.function.planning)
        if (planned.kind === 'refused')
          throw new Error(`${a.query.name} was refused: ${planned.reason}`)
        return planned
      })
      const binReads = binPlanned.flatMap((p, i) => p.reads.map((bind, at) => ({ i, at, bind })))
      // Each domain a parameter is or holds, checked by an entry of its own, as Rust generates it.
      const domainReads = new Map<number, { read: EvalExpression; type: string }>()
      for (const a of ordered) {
        const b = a.expressionBindings?.binary
        if (b?.kind === 'bound')
          for (const { oid, read, type } of b.function.domainReads)
            if (!domainReads.has(oid)) domainReads.set(oid, { read, type })
      }
      const binGroup = prepareCheckRustValueGroup(
        [
          ...ordered.map((a, i) => ({
            expression: binPlanned[i]!.value,
            type: 'pg_catalog.bytea',
            ...checkRustValueEntryNames('expression', a.query.name),
          })),
          ...binReads.map(({ i, at, bind }) => ({
            expression: bind,
            type: 'pg_catalog.bytea',
            ...checkRustValueEntryNames('bind', ordered[i]!.query.name, String(at)),
          })),
          ...[...domainReads].map(([oid, { read, type }]) => ({
            expression: { kind: 'eval-scalar' as const, expression: read },
            type,
            ...checkRustValueEntryNames('domain', String(oid)),
          })),
        ],
        context,
      )
      const domainEntries = new Map(
        [...domainReads.keys()].map((oid, at) => {
          const item = binGroup.values[ordered.length + binReads.length + at]!
          return [oid, item.kind === 'supported' ? item : undefined] as const
        }),
      )
      const binBindMap = new Map<number, SupportedExpressionEntry[]>()
      for (const [at, { i }] of binReads.entries()) {
        const read = binGroup.values[ordered.length + at]!
        if (read.kind === 'supported') binBindMap.set(i, [...(binBindMap.get(i) ?? []), read])
      }
      const binAnalyzer = createExpressionModuleOutcomeAnalyzer(binGroup.parts!)

      const rustOutcomes = new Map<string, ExpressionOutcomeSummary>()
      for (const [i, a] of ordered.entries()) {
        const entry = binGroup.values[i]!
        const bind = binBindMap.get(i)
        if (entry.kind !== 'supported') throw new Error(`${a.query.name} unsupported`)
        const types = new Map((a.description?.types ?? []).map((t) => [t.oid, t]))
        const params: BinaryParameterInputFact[] = a.contract.params.map((p, idx) => {
          const base = unwrapDomainBaseType(a.description?.parameterTypeOids?.[idx] ?? 0, types)
          const name = base?.name ?? ''
          const infallScalar = [
            'pg_catalog.bool',
            'pg_catalog.int2',
            'pg_catalog.int4',
            'pg_catalog.int8',
            'pg_catalog.bytea',
            'pg_catalog.uuid',
          ].includes(name)
          return {
            nullable: !p.notNull,
            canInputConversion: !infallScalar && name !== 'pg_catalog.text',
            canInputUnsupported: false,
            infallibleScalarReceive: infallScalar,
            receiveCallable:
              name === 'pg_catalog.text'
                ? {
                    rustName: 'sql__pg_catalog__textrecv__df5v',
                    extraArgs: [
                      { kind: 'setting' as const, name: 'client_utf8' as const },
                      { kind: 'setting' as const, name: 'server_utf8' as const },
                    ],
                  }
                : undefined,
            describedType: base,
            ...(domainEntries.get(a.description?.parameterTypeOids?.[idx] ?? 0)
              ? {
                  domainEntry: domainEntries.get(a.description?.parameterTypeOids?.[idx] ?? 0)!,
                }
              : {}),
          }
        })
        rustOutcomes.set(
          a.query.name,
          binAnalyzer.analyzeBinaryExpression({
            entry,
            bindEntries: bind ?? [],
            parameters: params,
            outputNullable: !(a.contract.outputs[0]?.notNull ?? false),
            canOutputDecodeConversion: false,
          }),
        )
      }

      expect(isFallibleOutcome(rustOutcomes.get('Both')!)).toBe(false)
      expect(isFallibleOutcome(rustOutcomes.get('Positive')!)).toBe(false)
      expect(isFallibleOutcome(rustOutcomes.get('Halved')!)).toBe(false)
      expect(isFallibleOutcome(rustOutcomes.get('Same')!)).toBe(false)
      expect(isFallibleOutcome(rustOutcomes.get('Bytes')!)).toBe(false)
      expect(rustOutcomes.get('Quotient')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: false,
        openSqlError: false,
        sqlCodes: ['22003', '22012'],
      })
      expect(rustOutcomes.get('Checked')).toMatchObject({
        database: false,
        unsupported: false,
        conversion: false,
        openSqlError: false,
        sqlCodes: ['23514'],
      })
      expect(hasSqlError(rustOutcomes.get('Positive')!)).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('planned expression functions', () => {
  // A function over a value the evaluator could not bind over its parameters could only say it
  // does not support it, whatever the arguments, so the generator refuses it.
  it('refuses an entry whose value is not planned over its parameters', () => {
    expect(
      plannedExpressionFunction({
        kind: 'unplanned',
        renderedType: 'pg_catalog.text',
        reason: 'some reason',
      }),
    ).toEqual({ kind: 'refused', reason: 'some reason' })
  })
})

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildProject } from '../../src/project-runtime.js'
import { plannedExpressionFunction } from '../../src/query/expression-functions.js'
import type { CheckExecutionContext } from '../../src/codegen/shared/check-rust-evaluator.js'
import { checkRustValueEntryNames } from '../../src/codegen/shared/check-rust-names.js'
import { prepareCheckRustValueGroup } from '../../src/codegen/shared/check-rust-source.js'
import {
  createExpressionModuleOutcomeAnalyzer,
  hasSqlError,
  isFallibleOutcome,
  unwrapDomainBaseType,
  type BinaryParameterInputFact,
  type EncodedTextFact,
  type ExpressionOutcomeSummary,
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
        `schema: schema.sql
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
        return plannedExpressionFunction(b.function.planning, context)
      })
      const textReads = textPlanned.flatMap((p, i) => (p.bind ? [{ i, bind: p.bind }] : []))
      const textGroup = prepareCheckRustValueGroup(
        [
          ...ordered.map((a, i) => ({
            expression: textPlanned[i]!.value,
            type: 'pg_catalog.text',
            ...checkRustValueEntryNames('expression', a.query.name),
          })),
          ...textReads.map(({ i, bind }) => ({
            expression: bind,
            type: 'pg_catalog.text',
            ...checkRustValueEntryNames('bind', ordered[i]!.query.name),
          })),
        ],
        context,
      )
      const textBindMap = new Map(
        textReads.map(({ i }, at) => [i, textGroup.values[ordered.length + at]!]),
      )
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
            bindEntry: bind?.kind === 'supported' ? bind : null,
            executionContext: context,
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
            bindEntry: bind?.kind === 'supported' ? bind : null,
            executionContext: context,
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
        unsupported: false,
        conversion: false,
        openSqlError: false,
        sqlCodes: [],
      })
      expect(goOutcomes.get('Parsed')).toMatchObject({
        database: false,
        unsupported: false,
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
        return plannedExpressionFunction(b.function.planning, context)
      })
      const binReads = binPlanned.flatMap((p, i) => (p.bind ? [{ i, bind: p.bind }] : []))
      const binGroup = prepareCheckRustValueGroup(
        [
          ...ordered.map((a, i) => ({
            expression: binPlanned[i]!.value,
            type: 'pg_catalog.bytea',
            ...checkRustValueEntryNames('expression', a.query.name),
          })),
          ...binReads.map(({ i, bind }) => ({
            expression: bind,
            type: 'pg_catalog.bytea',
            ...checkRustValueEntryNames('bind', ordered[i]!.query.name),
          })),
        ],
        context,
      )
      const binBindMap = new Map(
        binReads.map(({ i }, at) => [i, binGroup.values[ordered.length + at]!]),
      )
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
                ? { rustName: 'sql__pg_catalog__textrecv__df5v', extraArgs: [true, true] }
                : undefined,
            describedType: base,
          }
        })
        rustOutcomes.set(
          a.query.name,
          binAnalyzer.analyzeBinaryExpression({
            entry,
            bindEntry: bind?.kind === 'supported' ? bind : null,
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

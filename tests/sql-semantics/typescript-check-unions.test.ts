import { strictestDiagnostics } from '../support/strictest-typescript.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { buildProject } from '../../src/project-runtime.js'

// CHECK-derived narrowing of generated types: literal sets become literal unions, and CHECKs
// tying columns together become discriminated unions, in rows read, parameters written and
// table types. Each type the usage file rejects is a row the server rejects too.
const schema = `CREATE TYPE pay_kind AS ENUM ('paid', 'pending', 'refunded');
CREATE TABLE payments (
  id integer PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('open', 'closed')),
  kind pay_kind NOT NULL,
  paid_at date,
  level integer CHECK (level IN (1, 2)),
  delta bigint CHECK (delta IN (-5, 7)),
  settled boolean NOT NULL DEFAULT false,
  note text,
  CHECK ((kind = 'paid') = (paid_at IS NOT NULL)),
  CHECK (settled OR note IS NULL)
);
CREATE TABLE owners (id integer PRIMARY KEY, payment integer);
CREATE VIEW paid_view AS SELECT id, kind, paid_at FROM payments;
CREATE TYPE step AS ENUM ('in progress', '1', 'done');
CREATE TABLE steps (
  id integer PRIMARY KEY, step step NOT NULL, note text, CHECK ((step = 'done') = (note IS NULL))
);
CREATE TABLE marks (
  id integer PRIMARY KEY, step step NOT NULL CHECK (step IN ('1', 'done')), note text,
  CHECK ((step = '1') = (note IS NULL))
);
CREATE DOMAIN final_kind AS pay_kind CHECK (VALUE <> 'pending');
CREATE TABLE settlements (
  id integer PRIMARY KEY, kind final_kind NOT NULL, paid_at date,
  CHECK ((kind::pay_kind = 'paid') = (paid_at IS NOT NULL))
);
CREATE DOMAIN tier AS text CHECK (VALUE IN ('gold', 'silver'));
CREATE TABLE members (id integer PRIMARY KEY, tier tier NOT NULL);
CREATE TABLE drafts (id integer PRIMARY KEY, state text);
ALTER TABLE drafts ADD CHECK (state IN ('new')) NOT VALID;
`
const queries = `-- name: GetPayment :one
SELECT id, status, kind, paid_at, level, delta, settled, note FROM payments WHERE id = @id;
-- name: OwnerPayments :many
SELECT o.id, p.kind, p.paid_at FROM owners o LEFT JOIN payments p ON p.id = o.payment;
-- name: Either :many
SELECT kind, paid_at, status FROM payments UNION ALL SELECT kind, paid_at, status FROM payments;
-- name: Mixed :many
SELECT status FROM payments UNION SELECT 'other';
-- name: AddPayment :exec
INSERT INTO payments (id, status, kind, paid_at, level, delta, settled, note)
VALUES (@id, @status, @kind, @paid_at, @level, @delta, @settled, @note);
-- name: SetPaid :exec
UPDATE payments SET kind = @kind, paid_at = @paid_at WHERE id = @id;
-- name: GetStep :one
SELECT step, note FROM steps WHERE id = @id;
-- name: GetMark :one
SELECT step, note FROM marks WHERE id = @id;
-- name: AddMark :exec
INSERT INTO marks (id, step, note) VALUES (@id, @step, @note);
-- name: AnyKind :many
SELECT kind FROM payments WHERE kind = @kind;
-- name: GetSettlement :one
SELECT kind, paid_at FROM settlements WHERE id = @id;
-- name: GetMember :one
SELECT tier FROM members WHERE id = @id;
-- name: AddMember :exec
INSERT INTO members (id, tier) VALUES (@id, @tier);
-- name: GetDraft :one
SELECT state FROM drafts WHERE id = @id;
-- name: AddDraft :exec
INSERT INTO drafts (id, state) VALUES (@id, @state);
`

const usage = `import type { GetPaymentRow } from './generated/types/q/GetPayment.js'
import type { OwnerPaymentsRow } from './generated/types/q/OwnerPayments.js'
import type { EitherRow } from './generated/types/q/Either.js'
import type { MixedRow } from './generated/types/q/Mixed.js'
import type { AddPaymentParams } from './generated/types/q/AddPayment.js'
import type { SetPaidParams } from './generated/types/q/SetPaid.js'
import type { GetDraftRow } from './generated/types/q/GetDraft.js'
import type { GetMemberRow } from './generated/types/q/GetMember.js'
import type { AddMemberParams } from './generated/types/q/AddMember.js'
import type { AddDraftParams } from './generated/types/q/AddDraft.js'
import type { Payments, PaidView } from './generated/schema/public/tables.js'
import type { InferInsert, InferSelect, InferUpdate } from './generated/schema/helpers.js'
import type { GetStepRow } from './generated/types/q/GetStep.js'
import type { GetMarkRow } from './generated/types/q/GetMark.js'
import type { AddMarkParams } from './generated/types/q/AddMark.js'
import type { PayKind, Step } from './generated/schema/public/enums.js'
import { payKind, step, tier } from './generated/schema/public/types.js'
import * as pg from '@pgsid/runtime/pg'
declare function expectType<T>(value: T): void
// An integer is its type's value, which its constructor makes; a member of an integer literal set
// is that value narrowed to the literal, which nothing makes yet but a cast.
const int4 = (value: number) => pg.must(pg.int4(value)).value
const int4Member = <L extends number>(value: L) => int4(value) as L & pg.Int4
const int8Member = <L extends bigint>(value: L) => pg.must(pg.int8(value)).value as L & pg.Int8
const day = pg.must(pg.date(2024, 1, 1))
declare const row: GetPaymentRow
expectType<'open' | 'closed'>(row.status)
// An integer literal set narrows the integer type and keeps it.
expectType<1 | 2 | null>(row.level)
expectType<-5n | 7n | null>(row.delta)
expectType<pg.Int4 | null>(row.level)
expectType<pg.Int8 | null>(row.delta)
if (row.kind === 'paid') expectType<pg.Date>(row.paid_at)
else expectType<null>(row.paid_at)
if (row.kind === payKind.paid) expectType<pg.Date>(row.paid_at)
else expectType<null>(row.paid_at)
// @ts-expect-error A pending payment has no payment date.
if (row.kind === payKind.pending) expectType<pg.Date>(row.paid_at)
expectType<PayKind>(row.kind)
const byText = (from: GetPaymentRow): pg.Date | null => {
  switch (from.kind) {
    case 'paid':
      return from.paid_at satisfies pg.Date
    case 'pending':
    case 'refunded':
      return from.paid_at satisfies null
  }
  // @ts-expect-error Texts do not exhaust an enum's members to the compiler, as constants do.
  return from satisfies never
}
const byConstant = (from: GetPaymentRow): pg.Date | null => {
  switch (from.kind) {
    case payKind.paid:
      return from.paid_at satisfies pg.Date
    case payKind.pending:
    case payKind.refunded:
      return from.paid_at satisfies null
    default:
      return from satisfies never
  }
}
declare const titles: Record<PayKind, string>
expectType<string>(titles[row.kind])
void [byText, byConstant]
// @ts-expect-error A label's text is no value of the enum.
const text: SetPaidParams = { id: int4(1), kind: 'refunded', paid_at: null }
void text
if (!row.settled) expectType<null>(row.note)
// @ts-expect-error A paid row has a payment date.
const unpaid: GetPaymentRow = { ...row, kind: payKind.paid, paid_at: null }
void unpaid

declare const owned: OwnerPaymentsRow
if (owned.kind === 'paid') expectType<pg.Date>(owned.paid_at)
if (owned.kind === null) expectType<null>(owned.paid_at)

// A set operation's rows come from either branch: literals join, and cases are not read.
declare const either: EitherRow
expectType<pg.Date | null>(either.paid_at)
expectType<'open' | 'closed'>(either.status)
declare const mixed: MixedRow
expectType<string>(mixed.status)
// @ts-expect-error A branch writes another value.
expectType<'open' | 'closed'>(mixed.status)

const add: AddPaymentParams = {
  id: int4(1), status: 'open', kind: payKind.paid, paid_at: day, level: int4Member(1), delta: int8Member(-5n), settled: false, note: null,
}
void add
// @ts-expect-error The level CHECK admits 1 and 2 only.
const badLevel: AddPaymentParams = { ...add, level: int4Member(3) }
// @ts-expect-error The delta CHECK admits -5 and 7 only.
const badDelta: AddPaymentParams = { ...add, delta: int8Member(5n) }
void [badLevel, badDelta]
// @ts-expect-error The status CHECK admits open and closed only.
const badStatus: AddPaymentParams = { ...add, status: 'other' }
// @ts-expect-error A pending payment has no payment date.
const badPending: AddPaymentParams = { ...add, kind: payKind.pending, paid_at: day }
// @ts-expect-error An unsettled payment has no note.
const badNote: AddPaymentParams = { ...add, settled: false, note: 'n' }
void [badStatus, badPending, badNote]
const setPaid: SetPaidParams = { id: int4(1), kind: payKind.refunded, paid_at: null }
void setPaid
// @ts-expect-error A refunded payment has no payment date.
const badSetPaid: SetPaidParams = { id: int4(1), kind: payKind.refunded, paid_at: day }
void badSetPaid

declare const stored: InferSelect<Payments>
if (stored.kind !== 'paid') expectType<null>(stored.paid_at)
const insert: InferInsert<Payments> = { id: int4(2), status: 'closed', kind: payKind.pending }
void insert
// @ts-expect-error A paid payment cannot leave its payment date to NULL.
const badInsert: InferInsert<Payments> = { id: int4(2), status: 'closed', kind: payKind.paid }
void badInsert
const update: InferUpdate<Payments> = { status: 'closed', paid_at: null }
void update
// @ts-expect-error The status CHECK binds updates too.
const badUpdate: InferUpdate<Payments> = { status: 'other' }
void badUpdate

declare const viewed: InferSelect<PaidView>
if (viewed.kind === 'paid') expectType<pg.Date>(viewed.paid_at)

// Labels that are no identifier, or that spell a number, tell the members apart too.
declare const stepped: GetStepRow
if (stepped.step === 'done') expectType<null>(stepped.note)
else expectType<string>(stepped.note)
if (stepped.step === step['1']) expectType<string>(stepped.note)
if (stepped.step === step['in progress']) expectType<string>(stepped.note)
declare const mark: GetMarkRow
expectType<Extract<Step, '1' | 'done'>>(mark.step)
if (mark.step === '1') expectType<null>(mark.note)
else expectType<string>(mark.note)
const addMark: AddMarkParams = { id: int4(1), step: step['1'], note: null }
void addMark
// @ts-expect-error The step CHECK admits 1 and done only.
const badMark: AddMarkParams = { id: int4(1), step: step['in progress'], note: 'n' }
void badMark
// @ts-expect-error A step of 1 has no note.
const badMarkNote: AddMarkParams = { id: int4(1), step: step['1'], note: 'n' }
void badMarkNote

// A domain's CHECKs narrow its alias, and so every value of the domain.
declare const member: GetMemberRow
expectType<'gold' | 'silver'>(member.tier)
const addMember: AddMemberParams = { id: int4(1), tier: tier.gold }
void addMember
// @ts-expect-error The tier domain admits gold and silver only.
void ({ id: int4(1), tier: tier.bronze } satisfies AddMemberParams)
// @ts-expect-error A text is no value of the domain.
void ({ id: int4(1), tier: 'gold' } satisfies AddMemberParams)

// A NOT VALID CHECK binds writes, while stored rows may predate it.
declare const draft: GetDraftRow
expectType<string | null>(draft.state)
const addDraft: AddDraftParams = { id: int4(1), state: 'new' }
void addDraft
// @ts-expect-error New drafts are new.
const badDraft: AddDraftParams = { id: int4(1), state: 'old' }
void badDraft
`

// Without a schema's modules each query's module declares the enums it names.
const usageAlone = `import type { GetPaymentRow } from './generated/types/q/GetPayment.js'
import type { SetPaidParams } from './generated/types/q/SetPaid.js'
import type { AnyKindParams, AnyKindRow } from './generated/types/q/AnyKind.js'
import type { GetStepRow } from './generated/types/q/GetStep.js'
import { getMarkRowSchema, type GetMarkRow } from './generated/runtime/q/GetMark.js'
import type { GetSettlementRow } from './generated/types/q/GetSettlement.js'
import * as pg from '@pgsid/runtime/pg'
declare function expectType<T>(value: T): void
declare const id: SetPaidParams['id']
declare const row: GetPaymentRow
if (row.kind === 'paid') expectType<pg.Date>(row.paid_at)
else expectType<null>(row.paid_at)
switch (row.kind) {
  case 'paid':
    expectType<pg.Date>(row.paid_at)
    break
  case 'pending':
  case 'refunded':
    expectType<null>(row.paid_at)
}
// A label one query gave is one another takes.
declare const other: AnyKindRow
export const given: AnyKindParams = { kind: row.kind }
expectType<GetPaymentRow['kind']>(other.kind)
if (row.kind !== 'paid') expectType<SetPaidParams>({ id, kind: row.kind, paid_at: null })
// @ts-expect-error A label's text is no value of the enum.
const text: AnyKindParams = { kind: 'paid' }
void text
declare const stepped: GetStepRow
declare const mark: GetMarkRow
if (stepped.step === '1') expectType<string>(stepped.note)
if (mark.step === '1') expectType<null>(mark.note)
expectType<GetStepRow['step']>(mark.step)
// @ts-expect-error A step of another table may be one a mark is not.
expectType<GetMarkRow['step']>(stepped.step)
// @ts-expect-error A label of one enum is none of another.
expectType<AnyKindRow['kind']>(stepped.step)
declare const settled: GetSettlementRow
if (settled.kind === 'paid') expectType<pg.Date>(settled.paid_at)
else expectType<null>(settled.paid_at)
// @ts-expect-error A value of the domain is told from one of the enum beneath it.
expectType<AnyKindRow['kind']>(settled.kind)
// The declarations of a program that exports what it infers name the labels' types.
export const inferred = { kind: row.kind, step: mark.step, list: [stepped.step] }
export const parsed = getMarkRowSchema.parse({ step: 'done', note: null })
expectType<GetMarkRow['step']>(parsed.step)
export const titles = (all: Record<AnyKindRow['kind'], string>) => all[row.kind]
`
// Modules that declare one enum are exported from one.
const barrel = `export * from './generated/types/q/GetPayment.js'
export * from './generated/types/q/AnyKind.js'
export * from './generated/runtime/q/SetPaid.js'
`

let root: string
let alone: string
let db: PGlite

const generated = async (schemaOutput: string): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'pgsid-check-unions-'))
  await mkdir(join(directory, 'queries'))
  await symlink(join(process.cwd(), 'node_modules'), join(directory, 'node_modules'))
  await writeFile(join(directory, 'package.json'), '{"type":"module"}\n')
  await writeFile(join(directory, 'schema.sql'), schema)
  await writeFile(join(directory, 'queries/q.sql'), queries)
  await writeFile(
    join(directory, 'pgsid.yaml'),
    `migrations: [{ tool: sql, paths: [schema.sql] }]
sql:
  paths: [queries/*.sql]
  typecheck: { plpgsql: false }
  codegen:
    typescript:
${schemaOutput}      queries:
        zod: true
        out:
          queries:
            types: generated/types
            runtime: generated/runtime
`,
  )
  const built = await buildProject({ baseDirectory: directory })
  expect(built.state.diagnostics).toEqual([])
  return directory
}

beforeAll(async () => {
  root = await generated('      schema: { outDir: generated/schema }\n')
  alone = await generated('')
  db = new PGlite()
  await db.exec(schema)
}, 300_000)
afterAll(async () => {
  await db?.close()
  for (const directory of [root, alone])
    if (directory) await rm(directory, { recursive: true, force: true })
})

describe('CHECK-derived TypeScript unions', () => {
  it('narrows rows, parameters and table types as the CHECKs do', async () => {
    await writeFile(join(root, 'usage.ts'), usage)
    expect(strictestDiagnostics([join(root, 'usage.ts')])).toEqual([])
  }, 120_000)

  it('narrows them by enums each module declares, where no schema is generated', async () => {
    await writeFile(join(alone, 'usage.ts'), usageAlone)
    await writeFile(join(alone, 'barrel.ts'), barrel)
    expect(strictestDiagnostics([join(alone, 'usage.ts'), join(alone, 'barrel.ts')])).toEqual([])
  }, 120_000)

  it('rejects on the server every write the types reject', async () => {
    const insert = (values: string) =>
      db.exec(`BEGIN; INSERT INTO payments VALUES ${values}; ROLLBACK`).then(
        () => 'accepted',
        async (error: { code?: string }) => {
          await db.exec('ROLLBACK')
          return error.code
        },
      )
    expect(await insert(`(1, 'open', 'paid', '2024-01-01', 1, -5, false, NULL)`)).toBe('accepted')
    for (const values of [
      `(1, 'other', 'paid', '2024-01-01', 1, -5, false, NULL)`,
      `(1, 'open', 'pending', '2024-01-01', 1, -5, false, NULL)`,
      `(1, 'open', 'paid', NULL, 1, -5, false, NULL)`,
      `(1, 'open', 'paid', '2024-01-01', 3, -5, false, NULL)`,
      `(1, 'open', 'paid', '2024-01-01', 1, 5, false, NULL)`,
      `(1, 'open', 'paid', '2024-01-01', 1, -5, false, 'n')`,
    ])
      expect(await insert(values), values).toBe('23514')
    for (const values of [`(1, 'in progress', 'n')`, `(1, '1', 'n')`])
      await expect(db.exec(`INSERT INTO marks VALUES ${values}`)).rejects.toThrow(/check/)
    await expect(db.exec(`INSERT INTO drafts VALUES (1, 'old')`)).rejects.toThrow(/check/)
    await expect(db.exec(`INSERT INTO members VALUES (1, 'bronze')`)).rejects.toThrow(/check/)
  })
})

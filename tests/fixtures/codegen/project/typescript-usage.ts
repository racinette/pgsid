import type { EventId, DefaultEventId } from './generated/typescript/types/schema/public/domains.js'
import type { EventId as BillingEventId } from './generated/typescript/types/schema/billing/domains.js'
import type { EventState } from './generated/typescript/types/schema/public/enums.js'
import type { EventState as BillingEventState } from './generated/typescript/types/schema/billing/enums.js'
import type {
  EventPayload,
  EventPayloadActor,
} from './generated/typescript/types/jsonschemas/EventPayload.js'
import type { GetEventRow } from './generated/typescript/types/queries/events/GetEvent.js'
import type {
  getEvent,
  getEventRowSchema,
} from './generated/typescript/runtime/queries/events/GetEvent.js'
import type { deleteFinishedEventsParamsSchema } from './generated/typescript/runtime/queries/events/DeleteFinishedEvents.js'
import type { DeleteFinishedEventsParams } from './generated/typescript/types/queries/events/DeleteFinishedEvents.js'
import type { getBillingEventRowSchema } from './generated/typescript/runtime/queries/events/GetBillingEvent.js'
import type { z } from 'zod/v4'
import * as pg from '@pgsid/runtime/pg'
import type { GetEventTypesRow } from './generated/typescript/types/queries/events/GetEventTypes.js'
import type { GetBillingEventRow } from './generated/typescript/types/queries/events/GetBillingEvent.js'
import type { Events as BillingEvents } from './generated/typescript/types/schema/billing/tables.js'
import {
  openState,
  earlyEventId,
  eventState,
  eventStateType,
} from './generated/typescript/types/schema/public/types.js'
import type { PublicEventIdCheckInput } from './generated/typescript/types/schema/public/checks.js'

declare function expectType<T>(value: T): void

declare const event: GetEventRow
expectType<EventId>(event.id)
expectType<EventState>(event.state)
// JSON values are containers of the server's text, read as their schema's type or as the
// reason they do not parse or match it.
const payload = event.payload.value()
if (payload.ok) expectType<EventPayload>(payload.value)
else expectType<Error>(payload.error)
const actor = event.actor?.value()
if (actor?.ok) expectType<EventPayloadActor>(actor.value)
expectType<string>(event.payload.toString())

// A query returns its rows or the error that stopped it, and throws only for an argument of the
// wrong shape.
declare const fetched: Awaited<ReturnType<typeof getEvent>>
if (fetched.ok) expectType<GetEventRow | undefined>(fetched.value)
else expectType<'validation' | 'sql' | 'driver' | 'conversion'>(fetched.error.kind)

declare const types: GetEventTypesRow
expectType<DefaultEventId | null>(types.default_id)
expectType<pg.PgArray<EventState, 1> | null>(types.states)
expectType<pg.PgArray<pg.Int4, 1>>(types.numbers)
expectType<(number | null)[]>(types.numbers.toList())
const nullableMembers: GetEventTypesRow['numbers'] = pg.must(pg.array(pg.int4Type, [1, null]))
void nullableMembers
const labels: GetEventTypesRow['states'] = pg.must(pg.array(eventStateType, [eventState.ready]))
void labels
// @ts-expect-error A label's text is not a value of the enum.
const text: EventState = 'ready'
void text
// @ts-expect-error Nor is the same label of another enum.
const foreign: BillingEventState = eventState.ready
void foreign
// @ts-expect-error Array member types remain constrained.
const wrongMembers = pg.array(pg.int4Type, ['bad'])
void wrongMembers
// @ts-expect-error A list is no array.
const list: GetEventTypesRow['numbers'] = [1]
void list

type IsNever = [DefaultEventId] extends [never] ? true : false
const inhabitable: IsNever = false
void inhabitable
// A domain over another is one of it, and not the other way.
const beneath: EventId | null = types.default_id
// @ts-expect-error A domain is not one of a domain over it.
const over: DefaultEventId = beneath!
void over
// @ts-expect-error Plain scalars cannot be assigned to domain values.
const plain: EventId = 1n
void plain
const early: DefaultEventId = pg.must(earlyEventId(beneath!))
void early
const open: EventState = pg.must(openState({}, eventState.ready))
void open

// A zod schema takes the labels of the enum its field's type names, not of one sharing its name.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const rowEnum: Same<z.output<typeof getEventRowSchema>['state'], EventState> = true
void rowEnum
const parameterEnum: Same<
  z.output<typeof deleteFinishedEventsParamsSchema>['state'],
  DeleteFinishedEventsParams['state']
> = true
void parameterEnum
const billingEnum: Same<z.output<typeof getBillingEventRowSchema>['state'], BillingEventState> =
  true
void billingEnum

declare const billing: GetBillingEventRow
expectType<BillingEventId>(billing.id)
expectType<EventId>(billing.source_id)
expectType<BillingEventState>(billing.state)
declare const billingTable: BillingEvents['select']
expectType<BillingEventId>(billingTable.id)
expectType<EventId>(billingTable.source_id)
// @ts-expect-error Identically named domains in different schemas remain distinct.
const wrongSchema: EventId = billing.id
void wrongSchema

const recursive: EventPayload = {
  actor: { id: 1 },
  flags: [],
  next: { actor: { id: 2 }, flags: [], next: { actor: { id: 3 }, flags: [] } },
}
void recursive
const invalidRecursiveValue = {
  actor: { id: 1 },
  flags: [],
  next: { actor: { id: 2 }, flags: [], next: { actor: { id: 'bad' }, flags: [] } },
}
// @ts-expect-error Recursive JSON schemas preserve deep property constraints.
const invalidRecursive: EventPayload = invalidRecursiveValue
void invalidRecursive

const partialCheck: PublicEventIdCheckInput = { value: null }
void partialCheck
// @ts-expect-error CHECK candidates preserve the domain value type.
const invalidCheck: PublicEventIdCheckInput = { value: 'not an event id' }
void invalidCheck

import type { GetArraysRow } from './generated/typescript/types/queries/arrays/GetArrays.js'
import type { GetNestedRow } from './generated/typescript/types/queries/arrays/GetNested.js'
import type { GetViewRow } from './generated/typescript/types/queries/arrays/GetView.js'
import type { GetAccessRow } from './generated/typescript/types/queries/arrays/GetAccess.js'
import type { GetChoiceRow } from './generated/typescript/types/queries/arrays/GetChoice.js'
import type { InsertFromCteParams } from './generated/typescript/types/queries/arrays/InsertFromCte.js'
import type { UserId } from './generated/typescript/types/schema/public/domains.js'
import { userId, userIdType } from './generated/typescript/types/schema/public/types.js'
import * as pg from '@pgsid/runtime/pg'

declare function expectType<T>(value: T): void
declare const row: GetArraysRow
expectType<pg.PgArray<pg.Int4, 1>>(row.ordinary)
expectType<(number | null)[]>(row.ordinary.toList())
expectType<pg.PgArray<pg.Int4, 2>>(row.matrix)
expectType<(number | null)[][]>(row.matrix.toList())
expectType<number | null>(row.matrix.at(1, 2))
// @ts-expect-error A matrix takes a subscript for each dimension.
void row.matrix.at(1)
expectType<pg.PgArray<pg.Int4, 3> | null>(row.cube)
type Flexible = pg.PgArray<pg.Int4, 1> | pg.PgArray<pg.Int4, 2>
expectType<Flexible>(row.flexible)
expectType<pg.PgArray<UserId, 2>>(row.owners)
declare const nested: GetNestedRow
expectType<pg.PgArray<pg.Int4, 2>>(nested.renamed)
declare const view: GetViewRow
expectType<pg.PgArray<pg.Int4, 2>>(view.matrix)
declare const access: GetAccessRow
expectType<number | null>(access.element)
expectType<number | null>(access.incomplete)
expectType<pg.PgArray<pg.Int4, 2> | null>(access.sliced)
declare const choice: GetChoiceRow
expectType<Flexible>(choice.mixed)
declare const input: InsertFromCteParams
expectType<pg.PgArray<pg.Int4, 2> | null>(input.matrix)
expectType<Flexible | null>(input.flexible)
// A list is only read, so a frozen one is accepted.
const frozen: readonly (readonly number[])[] = Object.freeze([Object.freeze([1])])
const accepted: InsertFromCteParams['matrix'] = pg.must(pg.array(pg.int4Type, frozen))
void accepted
const owner: UserId = pg.must(userId(1))
const owners: GetArraysRow['owners'] = pg.must(pg.array(userIdType, [[owner, null]]))
// @ts-expect-error An element of a domain is one its constructor made.
pg.array(userIdType, [1])
void owners

// Several declared dimension counts are told apart by the count.
const vector: GetArraysRow['flexible'] = pg.must(pg.array(pg.int4Type, [1, null]))
const matrix: GetArraysRow['flexible'] = pg.must(
  pg.array(pg.int4Type, [
    [1, null],
    [2, 3],
  ]),
)
void vector
void matrix
if (row.flexible.dimensionCount === 2) expectType<pg.PgArray<pg.Int4, 2>>(row.flexible)
const made = pg.must(
  pg.arrayOf(
    pg.int4Type,
    [
      { lower: 0, length: 1 },
      { lower: 1, length: 1 },
    ],
    [1],
  ),
)
expectType<pg.PgArray<pg.Int4, 2>>(made)
// @ts-expect-error The union does not include three dimensions.
const cube: GetArraysRow['flexible'] = pg.must(pg.array(pg.int4Type, [[[1]]]))
void cube
// @ts-expect-error A list is no array.
const untagged: GetArraysRow['flexible'] = [1, null]
void untagged
// @ts-expect-error A fixed matrix cannot be a vector.
const wrongMatrix: GetArraysRow['matrix'] = pg.must(pg.array(pg.int4Type, [1, 2]))
void wrongMatrix
// @ts-expect-error NULL elements occur at the leaf level.
const nullRow: GetArraysRow['matrix'] = pg.must(pg.array(pg.int4Type, [null]))
void nullRow

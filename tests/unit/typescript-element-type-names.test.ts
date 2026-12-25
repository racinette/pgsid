import { expect, it } from 'vitest'
import {
  elementTypeNames,
  type DeclaredElementType,
} from '../../src/codegen/typescript/element-types.js'

// The names a schema's module exports for its types: a constructor has its type's own, and what else a type has gives
// way to it.

const domain = (name: string, schema = 'app'): DeclaredElementType => ({
  schema,
  name,
  type: { kind: 'domain', base: 'text', collation: null },
})
const label = (name: string): DeclaredElementType => ({
  schema: 'app',
  name,
  type: { kind: 'enum', labels: ['a'] },
})
const named = (declared: readonly DeclaredElementType[]) =>
  Object.fromEntries(
    [...elementTypeNames(declared)].map(([{ schema, name }, names]) => [
      `${schema}.${name}`,
      names,
    ]),
  )

it('names the constant and the constructor of a domain', () => {
  expect(named([domain('work_email')])).toEqual({
    'app.work_email': { constant: 'workEmailType', make: 'workEmail' },
  })
})

it('ends with an underscore what another type of the schema has', () => {
  expect(
    named([
      domain('email'),
      domain('parse_mood'),
      domain('email_type'),
      domain('level_compare'),
      label('level'),
      label('mood'),
    ]),
  ).toEqual({
    'app.email': { constant: 'emailType_', make: 'email' },
    'app.email_type': { constant: 'emailTypeType', make: 'emailType' },
    'app.level': {
      constant: 'levelType',
      make: 'level',
      parse: 'parseLevel',
      compare: 'levelCompare_',
    },
    'app.level_compare': {
      constant: 'levelCompareType',
      make: 'levelCompare',
    },
    'app.mood': {
      constant: 'moodType',
      make: 'mood',
      parse: 'parseMood_',
      compare: 'moodCompare',
    },
    'app.parse_mood': { constant: 'parseMoodType', make: 'parseMood' },
  })
})

it('ends with one a constructor no program could name, and no two schemas share names', () => {
  expect(
    named([domain('default'), domain('row_types'), domain('email'), domain('email', 'other')]),
  ).toEqual({
    'app.default': { constant: 'defaultType', make: 'default_' },
    'app.row_types': { constant: 'rowTypesType', make: 'rowTypes_' },
    'app.email': { constant: 'emailType', make: 'email' },
    'other.email': { constant: 'emailType', make: 'email' },
  })
})
